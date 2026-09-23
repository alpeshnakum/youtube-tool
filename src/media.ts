import { createReadStream } from 'node:fs';
import { mkdir, readdir, rm, stat, utimes } from 'node:fs/promises';
import path from 'node:path';
import { Transform } from 'node:stream';
import type { Request, Response } from 'express';
import { type Patch, idrSyncPatch } from './keyframes';
import { HEIGHTS, createLimiter, exists } from './shared';
import { cancelled, runYtDlp, videoFormat } from './ytdlp';

export const MEDIA_DIR = path.resolve(process.cwd(), 'data/media');
// User audio lives beside the video cache but is never pruned.
export const ASSETS_DIR = path.join(MEDIA_DIR, 'assets');
const CACHE_BYTES = Number(process.env.MEDIA_CACHE_GB ?? 10) * 1024 ** 3;
const SOURCE_TIMEOUT_MS = 3 * 60 * 60_000;
const TOUCH_EVERY_MS = 60_000;

const limit = createLimiter(2, 16, 'Too many downloads are running right now. Try again in a moment.');

// Full downloads are kept so every later clip, export and editor session for the same video
// reuses them instead of going back to YouTube. Callers asking for a file that is already
// downloading share that download and all receive its progress. The download stops only when
// every caller that shares it has cancelled; a caller without a signal keeps it going.
interface Download {
  done: Promise<string>;
  listeners: Set<(f: number) => void>;
  abort: AbortController;
  waiters: number;
  pinned: boolean;
}
const inFlight = new Map<string, Download>();
const lastTouched = new Map<string, number>();
const patches = new Map<string, Promise<Patch | null>>();

export function sourcePath(videoId: string, height: number): string {
  return path.join(MEDIA_DIR, videoId, `${height}.mp4`);
}

export function audioPath(videoId: string): string {
  return path.join(MEDIA_DIR, videoId, 'audio.m4a');
}

export async function isCached(file: string): Promise<boolean> {
  return !inFlight.has(file) && exists(file);
}

// Pruning goes by modification time, so every use bumps it (throttled for the editor's many
// range requests) and the least recently used video is the one that goes.
export function touchMedia(relative: string): void {
  const file = path.join(MEDIA_DIR, path.normalize(relative));
  if (!file.startsWith(MEDIA_DIR + path.sep)) return;
  const now = Date.now();
  if (now - (lastTouched.get(file) ?? 0) < TOUCH_EVERY_MS) return;
  lastTouched.set(file, now);
  void utimes(file, now / 1000, now / 1000).catch(() => {});
}

// For thumbnails and waveforms any cached quality will do, so the smallest one wins; otherwise
// wait for the quality the editor is already downloading rather than start a second download.
export async function anySource(videoId: string, height = 360): Promise<string> {
  for (const h of HEIGHTS) if (await isCached(sourcePath(videoId, h))) return sourcePath(videoId, h);
  return ensureSource(videoId, height);
}

export function ensureSource(videoId: string, height: number, onProgress?: (f: number) => void, signal?: AbortSignal): Promise<string> {
  return ensure(sourcePath(videoId, height), onProgress, signal, 2, [
    '-f',
    videoFormat(height),
    '--merge-output-format',
    'mp4',
  ]);
}

export function ensureAudio(videoId: string, onProgress?: (f: number) => void, signal?: AbortSignal): Promise<string> {
  return ensure(audioPath(videoId), onProgress, signal, 1, ['-f', 'ba[ext=m4a]/ba', '-x', '--audio-format', 'm4a']);
}

function ensure(file: string, onProgress: ((f: number) => void) | undefined, signal: AbortSignal | undefined, streams: number, format: string[]): Promise<string> {
  if (signal?.aborted) return Promise.reject(cancelled());
  const download = inFlight.get(file) ?? startDownload(file, streams, format);
  if (onProgress) download.listeners.add(onProgress);
  if (!signal) {
    download.pinned = true;
    return download.done;
  }
  download.waiters++;
  return new Promise((resolve, reject) => {
    const leave = () => {
      if (onProgress) download.listeners.delete(onProgress);
      if (--download.waiters === 0 && !download.pinned) {
        download.abort.abort();
        // The next caller starts afresh instead of joining a download that is being killed.
        if (inFlight.get(file) === download) inFlight.delete(file);
      }
      reject(cancelled());
    };
    signal.addEventListener('abort', leave, { once: true });
    download.done.then(resolve, reject).finally(() => signal.removeEventListener('abort', leave));
  });
}

function startDownload(file: string, streams: number, format: string[]): Download {
  const listeners = new Set<(f: number) => void>();
  const report = (fraction: number) => listeners.forEach((listener) => listener(fraction));
  const videoId = path.basename(path.dirname(file));
  const abort = new AbortController();

  const done = (async () => {
    if (await exists(file)) {
      lastTouched.delete(file);
      touchMedia(path.relative(MEDIA_DIR, file));
      report(1);
      return file;
    }
    await limit(async () => {
      await mkdir(path.dirname(file), { recursive: true });
      const base = path.join(path.dirname(file), path.parse(file).name);
      await runYtDlp([...format, '-o', `${base}.%(ext)s`, `https://www.youtube.com/watch?v=${videoId}`], {
        timeoutMs: SOURCE_TIMEOUT_MS,
        onProgress: report,
        streams,
        signal: abort.signal,
      });
    }, abort.signal);
    if (!(await exists(file))) throw new Error('yt-dlp produced no output file.');
    patches.delete(file);
    await prune(videoId);
    return file;
  })().finally(() => {
    if (inFlight.get(file) === download) inFlight.delete(file);
  });
  // Waiters get the rejection through their own promise; this copy only must not go unhandled.
  done.catch(() => {});

  const download: Download = { done, listeners, abort, waiters: 0, pinned: false };
  inFlight.set(file, download);
  return download;
}

// Serves cached media with Range support. MP4 video gets the IDR-only `stss` from keyframes.ts
// spliced in on the way out, so Chrome can seek anywhere while the file on disk keeps the
// original index that ffmpeg's stream-copy cuts rely on.
export async function serveMedia(req: Request, res: Response): Promise<void> {
  const file = path.join(MEDIA_DIR, path.normalize(req.path));
  const info = file.startsWith(MEDIA_DIR + path.sep) ? await stat(file).catch(() => null) : null;
  if (!info?.isFile() || inFlight.has(file)) {
    res.sendStatus(404);
    return;
  }
  touchMedia(path.relative(MEDIA_DIR, file));

  let start = 0;
  let end = info.size - 1;
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
  if (range) {
    start = range[1] ? Number(range[1]) : Math.max(0, info.size - Number(range[2]));
    end = range[1] && range[2] ? Math.min(Number(range[2]), info.size - 1) : info.size - 1;
    if (start > end) {
      res.status(416).set('Content-Range', `bytes */${info.size}`).end();
      return;
    }
  }

  res.status(range ? 206 : 200).set({
    'Content-Type': file.endsWith('.m4a') ? 'audio/mp4' : 'video/mp4',
    'Accept-Ranges': 'bytes',
    'Content-Length': String(end - start + 1),
    ...(range ? { 'Content-Range': `bytes ${start}-${end}/${info.size}` } : {}),
  });
  if (req.method === 'HEAD') {
    res.end();
    return;
  }

  const patch = file.endsWith('.mp4') ? await patchFor(file) : null;
  let position = start;
  const splice = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      if (patch && position < patch.offset + patch.bytes.length && position + chunk.length > patch.offset) {
        const from = Math.max(patch.offset, position);
        const to = Math.min(patch.offset + patch.bytes.length, position + chunk.length);
        patch.bytes.copy(chunk, from - position, from - patch.offset, to - patch.offset);
      }
      position += chunk.length;
      done(null, chunk);
    },
  });
  createReadStream(file, { start, end }).pipe(splice).pipe(res);
}

function patchFor(file: string): Promise<Patch | null> {
  let patch = patches.get(file);
  if (!patch) {
    patch = idrSyncPatch(file).catch(() => null);
    patches.set(file, patch);
  }
  return patch;
}

// The audio library is the user's own material: it neither counts toward nor gets pruned from
// the video cache.
async function prune(keep: string): Promise<void> {
  const dirs = (await readdir(MEDIA_DIR).catch(() => [])).filter((name) => path.join(MEDIA_DIR, name) !== ASSETS_DIR);
  const entries = await Promise.all(
    dirs.map(async (name) => {
      const dir = path.join(MEDIA_DIR, name);
      const files = await readdir(dir).catch(() => []);
      const stats = await Promise.all(files.map((f) => stat(path.join(dir, f)).catch(() => null)));
      const bytes = stats.reduce((sum, s) => sum + (s?.size ?? 0), 0);
      const touched = Math.max(0, ...stats.map((s) => s?.mtimeMs ?? 0));
      return { name, dir, bytes, touched };
    })
  );

  let total = entries.reduce((sum, e) => sum + e.bytes, 0);
  const busy = new Set([...inFlight.keys()].map((f) => path.basename(path.dirname(f))));
  // Anything used in the last few minutes is likely still open in the editor or mid-download.
  const recent = Date.now() - 10 * 60_000;
  for (const entry of entries.sort((a, b) => a.touched - b.touched)) {
    if (total <= CACHE_BYTES) break;
    if (entry.name === keep || busy.has(entry.name) || entry.touched > recent) continue;
    await rm(entry.dir, { recursive: true, force: true });
    for (const file of patches.keys()) if (file.startsWith(entry.dir + path.sep)) patches.delete(file);
    total -= entry.bytes;
  }
}
