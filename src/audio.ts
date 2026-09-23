import { randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream, readFileSync } from 'node:fs';
import { copyFile, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Request } from 'express';
import { runFfmpeg } from './ffmpeg';
import type { JobControl, JobResult } from './jobs';
import { ASSETS_DIR, MEDIA_DIR, anySource, ensureAudio } from './media';
import { createLimiter, makeTempDir } from './shared';
import { fetchHeatmap } from './youtube';
import { ClipError } from './ytdlp';

const MAX_UPLOAD_BYTES = 200 * 1024 ** 2;
const SAMPLE_RATE = 8000;
const PEAKS_PER_SECOND = 50;
const UPLOAD_FORMATS = 'mov,mp4,m4a,3gp,3g2,mj2,mp3,matroska,webm,ogg,wav,flac,aac,aiff,caf,avi,asf';

const limit = createLimiter(2, 16, 'Too much audio is processing right now. Try again in a moment.');
const inFlight = new Map<string, Promise<Waveform>>();

export interface Waveform {
  duration: number;
  peaksPerSecond: number;
  peaks: number[];
}

export interface AudioAsset {
  assetId: string;
  name: string;
  duration: number;
}

export const isAssetId = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(value);
export const assetPath = (id: string) => path.join(ASSETS_DIR, `${id}.m4a`);
const metaPath = (id: string) => path.join(ASSETS_DIR, `${id}.json`);
const waveformPath = (id: string) => path.join(ASSETS_DIR, `${id}.waveform.json`);

// Synchronous because export validation runs synchronously in the request handler.
export function readAssetSync(id: unknown): AudioAsset | null {
  if (!isAssetId(id)) return null;
  try {
    return JSON.parse(readFileSync(metaPath(id), 'utf8'));
  } catch {
    return null;
  }
}

export async function listAssets(): Promise<AudioAsset[]> {
  const files = (await readdir(ASSETS_DIR).catch(() => [])).filter((f) => /^[A-Za-z0-9_-]+\.json$/.test(f));
  const entries = await Promise.all(
    files.map(async (f) => {
      const file = path.join(ASSETS_DIR, f);
      const [text, info] = await Promise.all([readFile(file, 'utf8'), stat(file)]).catch(() => [null, null]);
      return text && info ? { asset: JSON.parse(text) as AudioAsset, added: info.mtimeMs } : null;
    })
  );
  return entries
    .filter((e) => e !== null)
    .sort((a, b) => b.added - a.added)
    .map(({ asset }) => ({ assetId: asset.assetId, name: asset.name, duration: asset.duration }));
}

export async function deleteAsset(id: string): Promise<void> {
  await Promise.all([assetPath(id), metaPath(id), waveformPath(id)].map((f) => rm(f, { force: true })));
}

// Decoded from the video the editor already has, so opening the editor doesn't start a second
// YouTube download just for the audio.
export async function videoWaveform(videoId: string): Promise<Waveform> {
  return waveform(await anySource(videoId), path.join(MEDIA_DIR, videoId, 'waveform.json'));
}

export function assetWaveform(id: string): Promise<Waveform> {
  if (!readAssetSync(id)) throw new ClipError('That audio file was not found.', 404);
  return waveform(assetPath(id), waveformPath(id));
}

function waveform(source: string, cache: string): Promise<Waveform> {
  let pending = inFlight.get(cache);
  if (!pending) {
    pending = cachedWaveform(source, cache).finally(() => inFlight.delete(cache));
    inFlight.set(cache, pending);
  }
  return pending;
}

async function cachedWaveform(source: string, cache: string): Promise<Waveform> {
  const cached = await readFile(cache, 'utf8')
    .then((text) => JSON.parse(text) as Waveform)
    .catch(() => null);
  if (cached) return cached;
  const result = await limit(() => decodePeaks(source));
  // Written aside and renamed so a crash mid-write can't leave a truncated cache behind.
  await writeFile(`${cache}.tmp`, JSON.stringify(result));
  await rename(`${cache}.tmp`, cache);
  return result;
}

async function decodePeaks(source: string): Promise<Waveform> {
  const tempDir = await makeTempDir('waveform');
  try {
    const raw = path.join(tempDir, 'audio.pcm');
    await runFfmpeg(['-i', source, '-vn', '-ac', '1', '-ar', String(SAMPLE_RATE), '-f', 's16le', raw], { timeoutMs: 10 * 60_000 });
    // Streamed in chunks: hours of PCM would otherwise sit in memory and block the event loop.
    const bucket = SAMPLE_RATE / PEAKS_PER_SECOND;
    const peaks: number[] = [];
    let samples = 0;
    let carry: Buffer | null = null;
    for await (const chunk of createReadStream(raw) as AsyncIterable<Buffer>) {
      const data: Buffer = carry ? Buffer.concat([carry, chunk]) : chunk;
      const whole = data.length & ~1;
      for (let offset = 0; offset < whole; offset += 2, samples++) {
        const value = Math.abs(data.readInt16LE(offset));
        const b = Math.floor(samples / bucket);
        if (b === peaks.length) peaks.push(0);
        if (value > peaks[b]) peaks[b] = value;
      }
      carry = whole < data.length ? data.subarray(whole) : null;
    }
    if (!samples) throw new ClipError('That file has no audio.', 400);
    const loudest = peaks.reduce((max, p) => Math.max(max, p), 1);
    return {
      duration: samples / SAMPLE_RATE,
      peaksPerSecond: PEAKS_PER_SECOND,
      peaks: peaks.map((p) => Math.round((p / loudest) * 1000) / 1000),
    };
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

// Moves a ready m4a into the library; decoding its waveform also gives the exact duration.
export async function addAsset(assetId: string, file: string, name: string): Promise<AudioAsset> {
  await mkdir(ASSETS_DIR, { recursive: true });
  await rename(file, assetPath(assetId));
  const { duration } = await waveform(assetPath(assetId), waveformPath(assetId));
  const asset = { assetId, name, duration };
  await writeFile(metaPath(assetId), JSON.stringify(asset));
  return asset;
}

function displayName(header: unknown): string {
  let name = typeof header === 'string' ? header : '';
  try {
    name = decodeURIComponent(name);
  } catch {}
  return path.basename(name).replace(/\.[^.]+$/, '').trim().slice(0, 200) || 'Audio';
}

// The body is streamed to disk by hand: a pipeline would destroy the socket on the size limit,
// and the client would never see the 413.
function receive(req: Request, file: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const out = createWriteStream(file);
    let bytes = 0;
    req.on('data', (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes <= MAX_UPLOAD_BYTES) return;
      req.unpipe(out);
      req.pause();
      out.destroy();
      reject(new ClipError('That file is larger than 200 MB.', 413));
    });
    req.on('close', () => {
      if (!req.complete) reject(new ClipError('The upload was interrupted.', 400));
    });
    req.on('error', reject);
    out.on('error', reject);
    out.on('finish', resolve);
    req.pipe(out);
  });
}

export async function uploadAsset(req: Request): Promise<AudioAsset> {
  if (!/^(audio|video)\//.test(req.headers['content-type'] ?? '')) {
    throw new ClipError('Upload an audio or video file.', 415);
  }
  if (Number(req.headers['content-length']) > MAX_UPLOAD_BYTES) throw new ClipError('That file is larger than 200 MB.', 413);

  const tempDir = await makeTempDir('upload');
  try {
    const upload = path.join(tempDir, 'upload');
    await receive(req, upload);
    const encoded = path.join(tempDir, 'audio.m4a');
    try {
      await limit(() =>
        // Only real media containers: auto-detection would also accept playlists (HLS, concat)
        // that make ffmpeg read other files on this machine.
        runFfmpeg(['-format_whitelist', UPLOAD_FORMATS, '-i', upload, '-map', '0:a:0', '-vn', '-ac', '2', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', encoded], {
          timeoutMs: 10 * 60_000,
        })
      );
    } catch (error) {
      if (error instanceof ClipError && error.status !== 502) throw error;
      throw new ClipError('That file has no readable audio.', 400);
    }
    return await addAsset(randomBytes(8).toString('hex'), encoded, displayName(req.headers['x-filename']));
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

export async function importYoutubeAudio(videoId: string, control: JobControl): Promise<JobResult> {
  const assetId = `yt-${videoId}`;
  const tempDir = await makeTempDir('audio-import');
  try {
    let asset = readAssetSync(assetId);
    if (!asset) {
      control.stage('Downloading audio');
      const audio = await ensureAudio(videoId, control.progress, control.signal);
      control.stage('Preparing audio');
      const title = await fetchHeatmap(videoId).then(
        (info) => info.title,
        () => ''
      );
      const copy = path.join(tempDir, 'audio.m4a');
      await copyFile(audio, copy);
      asset = await addAsset(assetId, copy, title || videoId);
    }
    const file = path.join(tempDir, 'asset.json');
    await writeFile(file, JSON.stringify(asset));
    return { file, filename: `${assetId}.json`, tempDir };
  } catch (error) {
    await rm(tempDir, { recursive: true, force: true });
    throw error;
  }
}

export interface SpeechPoint {
  // Seconds from the clip start.
  t: number;
  // 0 = no speech, 1 = speech: how far ducked music goes down at this moment.
  s: number;
}

const STEP = 0.1;
const HOLD_STEPS = 3;
const RELEASE_STEPS = 5;

// When the original audio is speaking, from its waveform peaks: one value per 0.1 s, held briefly
// across the gaps between words, dropping at once and recovering over half a second (a ducker's
// attack and release). The preview and the export both follow these points, so they duck alike.
export async function speechCurve(videoId: string, start: number, end: number): Promise<SpeechPoint[]> {
  const { peaks, peaksPerSecond } = await videoWaveform(videoId);
  const per = Math.round(STEP * peaksPerSecond);
  const levels: number[] = [];
  for (let t = start; t < end; t += STEP) {
    const from = Math.floor(t * peaksPerSecond);
    levels.push(Math.max(0, ...peaks.slice(from, from + per)));
  }
  const sorted = [...levels].sort((a, b) => a - b);
  const threshold = Math.max(0.05, 0.35 * (sorted[Math.floor(sorted.length * 0.95)] ?? 0));
  // Only the corners of the curve are kept: both ends of every flat stretch.
  const points: SpeechPoint[] = [];
  let held = 0;
  let s = 0;
  let prev: SpeechPoint | null = null;
  levels.forEach((level, i) => {
    held = level > threshold ? HOLD_STEPS : Math.max(0, held - 1);
    s = held > 0 ? 1 : Math.max(0, s - 1 / RELEASE_STEPS);
    const point = { t: Math.round(i * STEP * 1000) / 1000, s: Math.round(s * 1000) / 1000 };
    if (prev && prev.s !== point.s && points.at(-1) !== prev) points.push(prev);
    if (!prev || prev.s !== point.s || i === levels.length - 1) points.push(point);
    prev = point;
  });
  return points;
}

// Loudest moments of a clip for punch-in zooms: momentary loudness (400 ms) every 0.1 s, peaks at
// least 4 LU over the clip's median and 4 s apart, strongest first. Times are from the clip start.
export async function loudMoments(videoId: string, start: number, end: number): Promise<{ t: number; lu: number }[]> {
  const audio = await ensureAudio(videoId);
  const levels: number[] = [];
  let time = 0;
  let buffer = '';
  await runFfmpeg(['-ss', String(start), '-to', String(end), '-i', audio, '-vn', '-af', 'ebur128=metadata=1,ametadata=print:key=lavfi.r128.M', '-f', 'null', '-'], {
    timeoutMs: 5 * 60_000,
    onStderr(text) {
      buffer += text;
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        const pts = /pts_time:([\d.]+)/.exec(line);
        if (pts) time = Number(pts[1]);
        const value = /lavfi\.r128\.M=(-?[\d.]+|-inf)/.exec(line);
        if (value) levels[Math.round(time * 10)] = Math.max(-70, Number(value[1]) || -70);
      }
    },
  });
  const filled = Array.from(levels, (v) => v ?? -70);
  const sorted = [...filled].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)] ?? -70;
  const peaks: { t: number; lu: number }[] = [];
  filled.forEach((v, i) => {
    // The first half second is the meter filling its 400 ms window, not the audio.
    if (i >= 5 && v - median >= 4 && v >= (filled[i - 1] ?? -Infinity) && v >= (filled[i + 1] ?? -Infinity)) peaks.push({ t: Math.max(0, i / 10 - 0.3), lu: v - median });
  });
  const kept: { t: number; lu: number }[] = [];
  for (const p of peaks.sort((a, b) => b.lu - a.lu)) if (kept.every((k) => Math.abs(k.t - p.t) >= 4)) kept.push(p);
  return kept.map((p) => ({ t: Math.round(p.t * 100) / 100, lu: Math.round(p.lu * 10) / 10 }));
}

// Pauses in the clip's speech for jump cuts: stretches at least `min` seconds long and 30 dB under
// the clip's loudest moments (silencedetect's noise floor, set per clip so quiet and loud videos
// behave alike), clip-relative, each shrunk by a little padding so words keep their edges.
export async function silences(videoId: string, start: number, end: number, min: number): Promise<{ start: number; end: number }[]> {
  const audio = await ensureAudio(videoId);
  let peak = -Infinity;
  await runFfmpeg(['-ss', String(start), '-to', String(end), '-i', audio, '-vn', '-af', 'astats=measure_overall=Peak_level:measure_perchannel=none', '-f', 'null', '-'], {
    timeoutMs: 5 * 60_000,
    onStderr: (text) => {
      const match = /Peak level dB: (-?[\d.]+)/.exec(text);
      if (match) peak = Number(match[1]);
    },
  });
  const floor = Math.max(-60, (Number.isFinite(peak) ? peak : 0) - 30);
  const found: { start: number; end: number }[] = [];
  let open: number | null = null;
  await runFfmpeg(['-ss', String(start), '-to', String(end), '-i', audio, '-vn', '-af', `silencedetect=noise=${floor.toFixed(1)}dB:d=${min}`, '-f', 'null', '-'], {
    timeoutMs: 5 * 60_000,
    onStderr: (text) => {
      for (const match of text.matchAll(/silence_(start|end): (-?[\d.]+)/g)) {
        if (match[1] === 'start') open = Math.max(0, Number(match[2]));
        else if (open !== null) {
          found.push({ start: open, end: Number(match[2]) });
          open = null;
        }
      }
    },
  });
  if (open !== null) found.push({ start: open, end: end - start });
  const PAD = 0.12;
  return found
    .map((s) => ({ start: Math.round((s.start + PAD) * 100) / 100, end: Math.round((s.end - PAD) * 100) / 100 }))
    .filter((s) => s.end - s.start >= 0.2);
}
