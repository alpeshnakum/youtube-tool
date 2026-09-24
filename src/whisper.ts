import { spawn } from 'node:child_process';
import { readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { type Segment, type Transcript, type Word, declaredLanguage } from './captions';
import { runFfmpeg } from './ffmpeg';
import type { JobControl, JobResult } from './jobs';
import { ensureAudio } from './media';
import { createLimiter, diskCached, exists, isVideoId, makeTempDir } from './shared';
import { ClipError, cancelled, killGroup } from './ytdlp';
import { fetchHeatmap } from './youtube';

const TOOLS_DIR = path.resolve(process.cwd(), '.tools');
const WHISPER_BIN = path.join(TOOLS_DIR, 'whisper.cpp/build/bin/whisper-cli');
const MODELS_DIR = path.join(TOOLS_DIR, 'models');
const DEMUCS_BIN = path.join(TOOLS_DIR, 'demucs/bin/demucs');
const PREFERRED_MODEL = 'small';
// whisper.cpp scales with physical cores; hyperthreads add little.
const THREADS = Math.max(1, Math.floor(os.availableParallelism() / 2));

export interface TranscribeRequest {
  videoId: string;
  start: number;
  end: number;
  language: string;
  separateVocals: boolean;
}

// Demucs alone can take several GB of RAM; one transcription at a time.
const limit = createLimiter(1, 4, 'A transcription is already running. Try again when it finishes.');

export async function listModels(): Promise<string[]> {
  const files = await readdir(MODELS_DIR).catch(() => []);
  return files.filter((f) => /^ggml-.+\.bin$/.test(f)).map((f) => f.slice(5, -4));
}

export async function toolStatus() {
  const models = await listModels();
  return {
    whisper: (await exists(WHISPER_BIN)) && models.length > 0,
    demucs: await exists(DEMUCS_BIN),
    models,
  };
}

export function validateTranscribe(body: Partial<TranscribeRequest>): TranscribeRequest {
  const { videoId, start, end, language = 'auto', separateVocals = false } = body;
  if (!isVideoId(videoId)) throw new ClipError('Invalid video id.', 400);
  if (typeof start !== 'number' || typeof end !== 'number' || !(start >= 0) || !(end > start)) {
    throw new ClipError('Invalid range.', 400);
  }
  if (typeof language !== 'string' || !/^(auto|[a-z]{2,3})$/.test(language)) throw new ClipError('Invalid language.', 400);
  return { videoId, start, end, language, separateVocals: separateVocals === true };
}

function run(bin: string, args: string[], timeoutMs: number, onStderr: (text: string) => void, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(cancelled());
    const child = spawn(bin, args, { stdio: ['ignore', 'ignore', 'pipe'], detached: true });
    let tail = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      killGroup(child.pid);
    }, timeoutMs);
    const abort = () => killGroup(child.pid);
    signal.addEventListener('abort', abort, { once: true });
    child.stderr.on('data', (chunk) => {
      const text = String(chunk);
      tail = (tail + text).slice(-2000);
      onStderr(text);
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      reject(new ClipError(`${path.basename(bin)}: ${error.message}`, 503));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      if (signal.aborted) reject(cancelled());
      else if (timedOut) reject(new ClipError(`${path.basename(bin)} timed out.`, 504));
      else if (code === 0) resolve();
      else reject(new ClipError(`${path.basename(bin)} failed: ${tail.trim().split('\n').at(-1) ?? code}`));
    });
  });
}

// Whisper leaves out non-speech tags unless the context already has some; with this prompt it
// marks laughter and applause the way TED captions do (checked against a talk's manual captions:
// the same five laughs within a second). Transcripts in other languages come out unchanged.
// Scripts that belong to one language each: a title written in one tells the language when
// YouTube has none on record (whisper's small model hears Gujarati as Hindi).
const TITLE_SCRIPTS: [RegExp, string][] = [
  [/[\u0A80-\u0AFF]/g, 'gu'],
  [/[\u0980-\u09FF]/g, 'bn'],
  [/[\u0A00-\u0A7F]/g, 'pa'],
  [/[\u0B80-\u0BFF]/g, 'ta'],
  [/[\u0C00-\u0C7F]/g, 'te'],
  [/[\u0C80-\u0CFF]/g, 'kn'],
  [/[\u0D00-\u0D7F]/g, 'ml'],
];

async function titleLanguage(videoId: string): Promise<string | null> {
  const title = await fetchHeatmap(videoId).then((r) => r.title, () => '');
  const counts = TITLE_SCRIPTS.map(([pattern, code]) => [title.match(pattern)?.length ?? 0, code] as const).sort((a, b) => b[0] - a[0]);
  return counts[0][0] >= 3 ? counts[0][1] : null;
}

// Languages with a script of their own: a transcript in them must mostly be in that script.
const SCRIPT_OF: Record<string, RegExp> = {
  gu: /[\u0A80-\u0AFF]/g,
  bn: /[\u0980-\u09FF]/g,
  pa: /[\u0A00-\u0A7F]/g,
  ta: /[\u0B80-\u0BFF]/g,
  te: /[\u0C00-\u0C7F]/g,
  kn: /[\u0C80-\u0CFF]/g,
  ml: /[\u0D00-\u0D7F]/g,
  hi: /[\u0900-\u097F]/g,
  mr: /[\u0900-\u097F]/g,
};

// Only used for English: the tags are English words, and on songs the prompt costs words.
const REACTION_PROMPT = '(Laughter) So, as I said... (Applause)';

// Tags can span several word tokens ("(audience", "laughing)"); asterisk forms become brackets.
function splitReactions(tokens: Word[]): { words: Word[]; reactions: Word[] } {
  const words: Word[] = [];
  const reactions: Word[] = [];
  let open = null as Word | null;
  for (const token of tokens) {
    const text = token.text.replace(/^\*(.+)\*$/, '($1)');
    if (open) {
      open = { ...open, end: token.end, text: `${open.text} ${text}` };
      if (/[\])]$/.test(text)) {
        reactions.push(open);
        open = null;
      }
    } else if (/^[[(]/.test(text)) {
      if (/[\])]$/.test(text)) reactions.push({ ...token, text });
      else open = { ...token, text };
    } else {
      words.push(token);
    }
  }
  if (open) reactions.push(open);
  return { words, reactions };
}

const lastPercent = (text: string, pattern: RegExp) => {
  const match = [...text.matchAll(pattern)].at(-1);
  return match ? Number(match[1]) / 100 : null;
};

// Word timings come from -ml 1 -sow: whisper then emits one segment per whole word, which keeps
// multi-byte scripts intact (raw tokens can split a character). Sentences are rebuilt here.
function groupWords(words: Word[]): Segment[] {
  const segments: Segment[] = [];
  let current: Word[] = [];
  const flush = () => {
    if (!current.length) return;
    segments.push({
      start: current[0].start,
      end: current.at(-1)!.end,
      text: current.map((w) => w.text).join(' '),
      words: current,
    });
    current = [];
  };
  for (const word of words) {
    const prev = current.at(-1);
    if (prev && (word.start - prev.end > 0.8 || word.end - current[0].start > 6 || current.length >= 12)) flush();
    current.push(word);
    if (/[.?!।۔؟]["')\]]?$/.test(word.text)) flush();
  }
  flush();
  return segments;
}

interface WhisperJson {
  result?: { language?: string };
  transcription?: { offsets: { from: number; to: number }; text: string }[];
}

export function transcribe(req: TranscribeRequest, control: JobControl): Promise<JobResult> {
  control.stage('Waiting for the previous transcription');
  return limit(() => transcribeNow(req, control), control.signal);
}

// A transcript of the same stretch never changes, and whisper costs about half real time.
async function transcribeNow(req: TranscribeRequest, control: JobControl): Promise<JobResult> {
  const key = [req.videoId, req.start, req.end, req.language, req.separateVocals ? 'vocals' : 'mix'].join('_');
  const transcript = await diskCached('transcripts', key, Infinity, () => runWhisper(req, control));
  const tempDir = await makeTempDir('transcribe');
  const file = path.join(tempDir, 'captions.json');
  await writeFile(file, JSON.stringify(transcript));
  return { file, filename: `${req.videoId}_captions.json`, tempDir };
}

async function runWhisper(req: TranscribeRequest, control: JobControl): Promise<Transcript> {
  const models = await listModels();
  const model = models.includes(PREFERRED_MODEL) ? PREFERRED_MODEL : models[0];
  if (!(await exists(WHISPER_BIN)) || !model) {
    throw new ClipError('whisper.cpp is not installed. Run scripts/setup-captions.sh.', 503);
  }
  const separate = req.separateVocals && (await exists(DEMUCS_BIN));

  control.stage('Downloading audio');
  const { signal } = control;
  const audio = await ensureAudio(req.videoId, control.progress, signal);

  const tempDir = await makeTempDir('transcribe');
  try {
    const duration = req.end - req.start;
    // Generous: Demucs on CPU runs around 1–2× real time, whisper faster.
    const timeoutMs = Math.max(10 * 60_000, duration * 20_000);
    const wav = path.join(tempDir, 'speech.wav');
    let input = audio;
    let inputArgs = ['-ss', String(req.start), '-to', String(req.end)];

    if (separate) {
      control.stage('Isolating vocals');
      const mix = path.join(tempDir, 'mix.wav');
      await runFfmpeg([...inputArgs, '-i', audio, '-ac', '2', '-ar', '44100', mix], { signal });
      const outDir = path.join(tempDir, 'separated');
      await run(DEMUCS_BIN, ['-n', 'htdemucs', '--two-stems', 'vocals', '-d', 'cpu', '-o', outDir, mix], timeoutMs, (text) => {
        const fraction = lastPercent(text, /(\d+)%\|/g);
        if (fraction !== null) control.progress(fraction);
      }, signal);
      input = path.join(outDir, 'htdemucs', 'mix', 'vocals.wav');
      inputArgs = [];
    }

    await runFfmpeg([...inputArgs, '-i', input, '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', wav], { signal });

    const modelFile = path.join(MODELS_DIR, `ggml-${model}.bin`);
    // "Detect language": YouTube's own record of the spoken language first. whisper's guess is
    // shaky: the small model hears British English as Welsh with 95% confidence, and it judges
    // from the first 30 s, which a song may open in another language; so when YouTube has no
    // record, it listens to the middle of the clip.
    let language = req.language;
    if (language === 'auto') language = (await declaredLanguage(req.videoId).catch(() => null)) ?? (await titleLanguage(req.videoId)) ?? 'auto';
    if (language === 'auto') {
      control.stage('Detecting the language');
      const probe = path.join(tempDir, 'probe.wav');
      await runFfmpeg(['-ss', String(Math.max(0, duration / 2 - 15)), '-t', '30', '-i', wav, probe], { signal });
      await run(WHISPER_BIN, ['-m', modelFile, '-f', probe, '-l', 'auto', '-dl', '-t', String(THREADS)], timeoutMs, (text) => {
        const match = /auto-detected language: ([a-z]+)/.exec(text);
        if (match) language = match[1];
      }, signal);
    }

    const transcribeWith = async (prompt: boolean) => {
      control.stage('Transcribing');
      const outBase = path.join(tempDir, prompt ? 'prompted' : 'transcript');
      await run(
        WHISPER_BIN,
        ['-m', modelFile, '-f', wav, '-l', language, '-t', String(THREADS), '-ml', '1', '-sow', '-oj', '-of', outBase, '-pp', ...(prompt ? ['--prompt', REACTION_PROMPT] : [])],
        timeoutMs,
        (text) => {
          const fraction = lastPercent(text, /progress =\s*(\d+)%/g);
          if (fraction !== null) control.progress(fraction);
        },
        signal
      );
      const data: WhisperJson = JSON.parse(await readFile(`${outBase}.json`, 'utf8'));
      return { data, ...splitReactions(
        (data.transcription ?? [])
          .map((t) => ({
            start: Math.round((req.start + t.offsets.from / 1000) * 1000) / 1000,
            end: Math.round((req.start + Math.min(t.offsets.to / 1000, duration)) * 1000) / 1000,
            text: t.text.trim(),
          }))
          .filter((w) => w.text)
      ) };
    };

    // The reaction prompt is English and only helps speech; on music it can talk whisper into
    // hearing nothing but "(Music)", so an empty result is redone without it.
    let result = await transcribeWith(language === 'en');
    if (!result.words.length && language === 'en') result = await transcribeWith(false);
    const { data, words, reactions } = result;
    // A model that can't read the language writes another script instead (small hears Gujarati
    // and answers in Telugu letters); that is garbage, not captions.
    const script = SCRIPT_OF[language];
    if (script && words.length) {
      const letters = words.map((w) => w.text).join('').replace(/[\s\p{P}\p{N}]/gu, '');
      const inScript = (letters.match(script) ?? []).length;
      if (inScript < letters.length * 0.5) {
        throw new ClipError(`The installed whisper model (${model}) cannot transcribe this language; it answered in another script. A larger model (large-v3-turbo) is needed.`, 422);
      }
    }

    return {
      language: data.result?.language ?? (language === 'auto' ? 'und' : language),
      segments: groupWords(words),
      reactions,
    };
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}
