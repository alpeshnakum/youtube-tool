import { spawn } from 'node:child_process';
import { ClipError, cancelled } from './ytdlp';

export const FFMPEG = process.env.FFMPEG_BIN ?? 'ffmpeg';

interface RunOptions {
  // Output duration, used to turn ffmpeg's out_time into a 0..1 fraction.
  durationSeconds?: number;
  onProgress?: (fraction: number) => void;
  onStderr?: (text: string) => void;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export function runFfmpeg(args: string[], { durationSeconds, onProgress, onStderr, timeoutMs = 3 * 60 * 60_000, signal }: RunOptions = {}): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(cancelled());
    const child = spawn(FFMPEG, ['-hide_banner', '-nostats', '-progress', 'pipe:1', '-y', ...args], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    const abort = () => child.kill('SIGKILL');
    signal?.addEventListener('abort', abort, { once: true });

    child.stdout.on('data', (chunk) => {
      if (!onProgress || !durationSeconds) return;
      const match = String(chunk).match(/out_time_us=(\d+)/g)?.at(-1);
      if (match) onProgress(Math.min(1, Number(match.slice(12)) / 1e6 / durationSeconds));
    });

    child.stderr.on('data', (chunk) => {
      stderr = (stderr + String(chunk)).slice(-4000);
      onStderr?.(String(chunk));
    });

    child.on('error', (error: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      reject(new ClipError(error.code === 'ENOENT' ? 'ffmpeg was not found. Install it or set FFMPEG_BIN.' : error.message, 503));
    });

    child.on('close', (code, killed) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      if (signal?.aborted) reject(cancelled());
      else if (killed === 'SIGKILL') reject(new ClipError('ffmpeg timed out.', 504));
      else if (code !== 0) reject(new ClipError(lastError(stderr)));
      else resolve();
    });
  });
}

function lastError(stderr: string): string {
  const lines = stderr.trim().split('\n').filter(Boolean);
  return lines.at(-1)?.trim() || 'ffmpeg failed.';
}

export async function probeFps(file: string): Promise<number> {
  let stderr = '';
  await runFfmpeg(['-i', file, '-t', '0', '-f', 'null', '-'], { onStderr: (text) => (stderr += text), timeoutMs: 30_000 });
  const fps = Number(/, ([\d.]+) fps,/.exec(stderr)?.[1]);
  return Number.isFinite(fps) && fps > 0 ? fps : 30;
}

export async function probeDuration(file: string): Promise<number> {
  let stderr = '';
  await runFfmpeg(['-i', file, '-t', '0', '-f', 'null', '-'], { onStderr: (text) => (stderr += text), timeoutMs: 30_000 });
  const match = /Duration: (\d+):(\d+):([\d.]+)/.exec(stderr);
  if (!match) throw new ClipError('Could not read the media duration.', 400);
  return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
}
