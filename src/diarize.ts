import { spawn } from 'node:child_process';
import path from 'node:path';
import { FFMPEG } from './ffmpeg';
import { ensureAudio } from './media';
import { diskCached, exists } from './shared';
import { ClipError, cancelled } from './ytdlp';

const TOOLS_DIR = path.resolve(process.cwd(), '.tools');
const PYTHON = path.join(TOOLS_DIR, 'audio-events/bin/python');
const SCRIPT = path.resolve(process.cwd(), 'scripts/diarize.py');
const SEGMENTATION = path.join(TOOLS_DIR, 'models/sherpa-onnx-pyannote-segmentation-3-0/model.onnx');
const EMBEDDING = path.join(TOOLS_DIR, 'models/3dspeaker_campplus_sv_zh_en_16k.onnx');

export interface SpeakerTurn {
  start: number;
  end: number;
  speaker: number;
}

export async function diarizationReady(): Promise<boolean> {
  return (await exists(SCRIPT)) && (await exists(PYTHON)) && (await exists(SEGMENTATION)) && (await exists(EMBEDDING));
}

// Speaker turns of a stretch (absolute seconds), from sherpa-onnx; cached, since the voices in a
// stretch never change. About 13× real time on 4 threads.
export function speakerTurns(videoId: string, start: number, end: number, signal: AbortSignal): Promise<SpeakerTurn[]> {
  return diskCached('speakers', `${videoId}_${start}_${end}`, Infinity, async () => {
    if (!(await diarizationReady())) throw new ClipError('Speaker labels need scripts/setup-diarization.sh.', 503);
    const audio = await ensureAudio(videoId, undefined, signal);
    const output = await new Promise<string>((resolve, reject) => {
      const decode = spawn(FFMPEG, ['-v', 'error', '-ss', String(start), '-to', String(end), '-i', audio, '-ac', '1', '-ar', '16000', '-f', 's16le', '-'], {
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      const run = spawn(PYTHON, [SCRIPT, SEGMENTATION, EMBEDDING], { stdio: ['pipe', 'pipe', 'pipe'] });
      decode.stdout.pipe(run.stdin);
      const stop = () => {
        decode.kill('SIGKILL');
        run.kill('SIGKILL');
      };
      const timer = setTimeout(stop, Math.max(5 * 60_000, (end - start) * 1000));
      signal.addEventListener('abort', stop, { once: true });
      let out = '';
      let err = '';
      run.stdout.on('data', (chunk) => (out += chunk));
      run.stderr.on('data', (chunk) => (err = (err + chunk).slice(-2000)));
      run.on('error', reject);
      run.on('close', (code) => {
        clearTimeout(timer);
        signal.removeEventListener('abort', stop);
        if (signal.aborted) reject(cancelled());
        else if (code === 0) resolve(out);
        else reject(new ClipError(`Speaker labelling failed: ${err.trim().split('\n').at(-1) ?? code}`));
      });
    });
    return (JSON.parse(output) as SpeakerTurn[]).map((s) => ({ start: start + s.start, end: start + s.end, speaker: s.speaker }));
  });
}
