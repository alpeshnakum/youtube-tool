import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { type AudioAsset, addAsset } from './audio';
import { probeDuration, runFfmpeg } from './ffmpeg';
import type { JobControl, JobResult } from './jobs';
import { ensureAudio } from './media';
import { exists, makeTempDir } from './shared';
import { ClipError, cancelled, killGroup } from './ytdlp';


const TOOLS_DIR = path.resolve(process.cwd(), '.tools');
const PYTHON = path.join(TOOLS_DIR, 'audio-events/bin/python');
const VOICES_DIR = path.join(TOOLS_DIR, 'voices');
const DEMUCS = path.join(TOOLS_DIR, 'demucs/bin/demucs');
// A dubbed line may be sped up this much to fit its caption; past that it runs over.
const MAX_TEMPO = 1.5;

export interface Voice {
  id: string;
  language: string;
  label: string;
}

export async function listVoices(): Promise<Voice[]> {
  const files = (await readdir(VOICES_DIR).catch(() => [])).filter((f) => f.endsWith('.onnx'));
  if (!(await exists(PYTHON))) return [];
  return Promise.all(
    files.map(async (f) => {
      const id = f.slice(0, -5);
      const meta = JSON.parse(await readFile(path.join(VOICES_DIR, `${f}.json`), 'utf8').catch(() => '{}'));
      const code: string = meta.language?.code ?? id.split('-')[0];
      return { id, language: code.split('_')[0], label: `${meta.language?.name_english ?? code} · ${id.split('-')[1] ?? id}` };
    })
  );
}

const voicePath = async (voice: string) => {
  const file = path.join(VOICES_DIR, `${voice}.onnx`);
  if (!/^[A-Za-z0-9_-]+$/.test(voice) || !(await exists(file))) throw new ClipError('That voice is not installed. Run scripts/setup-tts.sh.', 400);
  return file;
};

function speak(voice: string, text: string, out: string, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(cancelled());
    const child = spawn(PYTHON, ['-m', 'piper', '-m', voice, '-f', out], { stdio: ['pipe', 'ignore', 'pipe'], detached: true });
    const stop = () => killGroup(child.pid);
    signal.addEventListener('abort', stop, { once: true });
    const timer = setTimeout(stop, 5 * 60_000);
    let err = '';
    child.stderr.on('data', (chunk) => (err = (err + chunk).slice(-2000)));
    child.on('error', (error) => reject(new ClipError(`Piper: ${error.message}`, 503)));
    child.on('close', (code) => {
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
      if (signal.aborted) reject(cancelled());
      else if (code === 0) resolve();
      else reject(new ClipError(`Text to speech failed: ${err.trim().split('\n').at(-1) ?? code}`));
    });
    child.stdin.end(text.replace(/\s+/g, ' ').trim());
  });
}

const encode = (input: string, out: string, signal: AbortSignal, filters = 'anull') =>
  runFfmpeg(['-i', input, '-af', filters, '-ac', '2', '-ar', '48000', '-c:a', 'aac', '-b:a', '160k', out], { signal });

async function asJob(assets: AudioAsset[], tempDir: string): Promise<JobResult> {
  const file = path.join(tempDir, 'assets.json');
  await writeFile(file, JSON.stringify(assets));
  return { file, filename: 'assets.json', tempDir };
}

// Text read by a Piper voice, saved as a sound in the library.
export async function voiceover({ text, voice }: { text: string; voice: string }, control: JobControl): Promise<JobResult> {
  const model = await voicePath(voice);
  const tempDir = await makeTempDir('tts');
  try {
    control.stage('Speaking');
    const wav = path.join(tempDir, 'speech.wav');
    await speak(model, text, wav, control.signal);
    const m4a = path.join(tempDir, 'speech.m4a');
    await encode(wav, m4a, control.signal);
    const name = `Voice · ${text.replace(/\s+/g, ' ').trim().slice(0, 40)}`;
    return asJob([await addAsset(`tts-${randomBytes(6).toString('hex')}`, m4a, name)], tempDir);
  } catch (error) {
    await rm(tempDir, { recursive: true, force: true });
    throw error;
  }
}

interface DubRequest {
  videoId: string;
  start: number;
  end: number;
  voice: string;
  lines: { start: number; end: number; text: string }[];
  background: boolean;
}

// Every caption line spoken by the voice at the line's own time (sped up to at most 1.5× when it
// is longer than the time until the next line), mixed into one track the length of the clip.
// With `background`, Demucs also takes the voice out of the original sound so the music and
// effects stay under the dub.
export async function dub(req: DubRequest, control: JobControl): Promise<JobResult> {
  const model = await voicePath(req.voice);
  const tempDir = await makeTempDir('dub');
  const length = req.end - req.start;
  try {
    const lines = req.lines
      .filter((l) => l.text.trim() && l.end > req.start && l.start < req.end)
      .sort((a, b) => a.start - b.start);
    if (!lines.length) throw new ClipError('No captions in the clip to dub.', 400);
    const parts: { file: string; at: number; tempo: number }[] = [];
    for (const [i, line] of lines.entries()) {
      control.stage(`Speaking line ${i + 1}/${lines.length}`);
      const wav = path.join(tempDir, `line${i}.wav`);
      await speak(model, line.text, wav, control.signal);
      const at = Math.max(0, line.start - req.start);
      const slot = Math.max(0.3, (lines[i + 1] ? lines[i + 1].start - req.start : length) - at);
      const spoken = await probeDuration(wav);
      parts.push({ file: wav, at, tempo: Math.min(MAX_TEMPO, Math.max(1, spoken / slot)) });
      control.progress((i + 1) / lines.length);
    }

    control.stage('Mixing the dub');
    const mixFile = path.join(tempDir, 'dub.m4a');
    const graph = [
      `anullsrc=r=48000:cl=stereo,atrim=duration=${length.toFixed(3)}[bed]`,
      ...parts.map((p, i) => `[${i}:a]aresample=48000,atempo=${p.tempo.toFixed(3)},adelay=delays=${Math.round(p.at * 1000)}:all=1[p${i}]`),
      `[bed]${parts.map((_, i) => `[p${i}]`).join('')}amix=inputs=${parts.length + 1}:normalize=0:duration=first,atrim=duration=${length.toFixed(3)}[a]`,
    ].join(';');
    const graphFile = path.join(tempDir, 'dub.txt');
    await writeFile(graphFile, graph);
    await runFfmpeg([...parts.flatMap((p) => ['-i', p.file]), '-filter_complex_script', graphFile, '-map', '[a]', '-ac', '2', '-c:a', 'aac', '-b:a', '160k', mixFile], {
      signal: control.signal,
    });
    const voiceName = req.voice.split('-')[1] ?? req.voice;
    const assets = [await addAsset(`dub-${randomBytes(6).toString('hex')}`, mixFile, `Dub · ${voiceName}`)];

    if (req.background && (await exists(DEMUCS))) {
      control.stage('Taking the voice out of the original');
      const audio = await ensureAudio(req.videoId, undefined, control.signal);
      const mix = path.join(tempDir, 'mix.wav');
      await runFfmpeg(['-ss', String(req.start), '-to', String(req.end), '-i', audio, '-ac', '2', '-ar', '44100', mix], { signal: control.signal });
      const outDir = path.join(tempDir, 'separated');
      await new Promise<void>((resolve, reject) => {
        const child = spawn(DEMUCS, ['-n', 'htdemucs', '--two-stems', 'vocals', '-d', 'cpu', '-o', outDir, mix], { stdio: ['ignore', 'ignore', 'pipe'], detached: true });
        const stop = () => killGroup(child.pid);
        control.signal.addEventListener('abort', stop, { once: true });
        let err = '';
        child.stderr.on('data', (chunk) => {
          err = (err + chunk).slice(-2000);
          const percent = [...String(chunk).matchAll(/(\d+)%\|/g)].at(-1);
          if (percent) control.progress(Number(percent[1]) / 100);
        });
        child.on('close', (code) => {
          control.signal.removeEventListener('abort', stop);
          if (control.signal.aborted) reject(cancelled());
          else if (code === 0) resolve();
          else reject(new ClipError(`Demucs failed: ${err.trim().split('\n').at(-1) ?? code}`));
        });
      });
      const background = path.join(tempDir, 'background.m4a');
      await encode(path.join(outDir, 'htdemucs', 'mix', 'no_vocals.wav'), background, control.signal);
      assets.push(await addAsset(`bg-${randomBytes(6).toString('hex')}`, background, 'Background (voice removed)'));
    }
    return asJob(assets, tempDir);
  } catch (error) {
    await rm(tempDir, { recursive: true, force: true });
    throw error;
  }
}

export function validateDub(body: Record<string, unknown>): DubRequest {
  const { videoId, start, end, voice, lines, background } = body;
  if (typeof videoId !== 'string' || !/^[A-Za-z0-9_-]{11}$/.test(videoId)) throw new ClipError('Invalid video id.', 400);
  if (typeof start !== 'number' || typeof end !== 'number' || !(start >= 0) || !(end > start) || end - start > 600) throw new ClipError('Invalid range.', 400);
  if (typeof voice !== 'string') throw new ClipError('Pick a voice.', 400);
  if (!Array.isArray(lines) || lines.length > 400 || !lines.every((l) => l && Number.isFinite(l.start) && Number.isFinite(l.end) && typeof l.text === 'string' && l.text.length <= 500)) {
    throw new ClipError('Invalid lines.', 400);
  }
  return { videoId, start, end, voice, lines, background: background === true };
}
