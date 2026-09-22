import { spawn } from 'node:child_process';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { MISSING_MESSAGE, YTDLP } from './ytdlp';

const MAX_CLIP_SECONDS = Number(process.env.CLIP_MAX_SECONDS ?? 180);
const MAX_CONCURRENT = Number(process.env.CLIP_CONCURRENCY ?? 2);
const MAX_QUEUED = Number(process.env.CLIP_QUEUE ?? 8);
const TIMEOUT_MS = 240_000;

let active = 0;
const waiting: Array<() => void> = [];

async function acquireSlot(): Promise<void> {
  if (active >= MAX_CONCURRENT) {
    if (waiting.length >= MAX_QUEUED) {
      throw new ClipError('Too many clips are being prepared right now. Try again in a moment.', 429);
    }
    await new Promise<void>((resolve) => waiting.push(resolve));
  }
  active++;
}

function releaseSlot(): void {
  active--;
  waiting.shift()?.();
}

export class ClipError extends Error {
  status: number;

  constructor(message: string, status = 502) {
    super(message);
    this.status = status;
  }
}

export interface Clip {
  dir: string;
  file: string;
  filename: string;
}

function stamp(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, '0')}m${String(s).padStart(2, '0')}s`;
}

export async function downloadClip(
  videoId: string,
  startSeconds: number,
  endSeconds: number,
  maxHeight = 720
): Promise<Clip> {
  const start = Math.max(0, Math.floor(startSeconds));
  const end = Math.ceil(endSeconds);

  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
    throw new ClipError('Invalid clip range.', 400);
  }
  if (end - start > MAX_CLIP_SECONDS) {
    throw new ClipError(`Clips are limited to ${MAX_CLIP_SECONDS / 60} minutes.`, 400);
  }

  await acquireSlot();

  const dir = await mkdtemp(path.join(os.tmpdir(), 'yt-clip-'));

  const args = [
    '--no-playlist',
    '--no-warnings',
    '--no-progress',
    '--download-sections',
    `*${start}-${end}`,
    '-f',
    `bv*[vcodec^=avc1][height<=${maxHeight}]+ba[ext=m4a]/bv*[height<=${maxHeight}]+ba/b[height<=${maxHeight}]/b`,
    '--merge-output-format',
    'mp4',
    '-o',
    path.join(dir, 'clip.%(ext)s'),
    `https://www.youtube.com/watch?v=${videoId}`,
  ];

  const stderr = await new Promise<string>((resolve, reject) => {
    const child = spawn(YTDLP, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), TIMEOUT_MS);

    child.stderr.on('data', (chunk) => {
      err += String(chunk);
    });

    child.on('error', (error: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      reject(
        error.code === 'ENOENT' ? new ClipError(MISSING_MESSAGE, 503) : new ClipError(error.message)
      );
    });

    child.on('close', (code, signal) => {
      clearTimeout(timer);
      if (signal === 'SIGKILL') reject(new ClipError('Clip download timed out.', 504));
      else if (code !== 0) reject(new ClipError(readableError(err)));
      else resolve(err);
    });
  }).catch(async (error) => {
    await rm(dir, { recursive: true, force: true });
    releaseSlot();
    throw error;
  });

  void stderr;

  releaseSlot();

  const produced = (await readdir(dir)).find((name) => name.startsWith('clip.'));
  if (!produced) {
    await rm(dir, { recursive: true, force: true });
    throw new ClipError('yt-dlp produced no output file.');
  }

  return {
    dir,
    file: path.join(dir, produced),
    filename: `${videoId}_${stamp(start)}-${stamp(end)}${path.extname(produced)}`,
  };
}

function readableError(stderr: string): string {
  const text = stderr.toLowerCase();
  if (text.includes('sign in to confirm')) {
    return 'YouTube blocked the download from this network (bot check). This usually means a datacenter IP.';
  }
  if (text.includes('video unavailable') || text.includes('private video')) {
    return 'That video is unavailable for download.';
  }
  if (text.includes('ffmpeg')) {
    return 'ffmpeg is required for clipping and was not found.';
  }
  const line = stderr.split('\n').find((l) => l.trim().startsWith('ERROR:'));
  return line ? line.replace(/^ERROR:\s*/, '').trim() : 'yt-dlp failed to download the clip.';
}
