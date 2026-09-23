import { spawn } from 'node:child_process';

export const YTDLP = process.env.YTDLP_BIN ?? 'yt-dlp';

export const MISSING_MESSAGE =
  'yt-dlp was not found. Install it (and ffmpeg), or point YTDLP_BIN at it.';

// Without a JS runtime yt-dlp falls back to clients whose stream URLs intermittently 403.
// Deno wins when installed; node is the fallback.
export const BASE_ARGS = ['--js-runtimes', `node:${process.execPath}`, '--no-playlist', '--no-warnings'];

export class ClipError extends Error {
  status: number;

  constructor(message: string, status = 502) {
    super(message);
    this.status = status;
  }
}

export const cancelled = () => new ClipError('Cancelled.', 499);

export function throwIfCancelled(signal?: AbortSignal): void {
  if (signal?.aborted) throw cancelled();
}

export function videoFormat(maxHeight: number): string {
  return `bv*[vcodec^=avc1][height<=${maxHeight}]+ba[ext=m4a]/bv*[height<=${maxHeight}]+ba/b[height<=${maxHeight}]/b`;
}

interface RunOptions {
  timeoutMs: number;
  // 0..1 across every stream yt-dlp downloads for this call.
  onProgress?: (fraction: number) => void;
  streams?: number;
  signal?: AbortSignal;
}

// YouTube occasionally answers a freshly extracted stream URL with 403; a new extraction
// almost always gets a working one.
export async function runYtDlp(args: string[], options: RunOptions): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await runOnce(args, options);
    } catch (error) {
      if (attempt >= 3 || options.signal?.aborted || !(error instanceof ClipError) || !error.message.includes('403')) throw error;
    }
  }
}

function runOnce(args: string[], { timeoutMs, onProgress, streams = 1, signal }: RunOptions): Promise<void> {
  const progressArgs = onProgress
    ? ['--newline', '--progress-template', 'download:@@%(progress._percent_str)s']
    : ['--no-progress'];

  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(cancelled());
    const child = spawn(YTDLP, [...BASE_ARGS, ...progressArgs, ...args], { stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    let stderr = '';
    let stream = -1;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      killGroup(child.pid);
    }, timeoutMs);
    const abort = () => killGroup(child.pid);
    signal?.addEventListener('abort', abort, { once: true });

    child.stdout.on('data', (chunk) => {
      for (const line of String(chunk).split('\n')) {
        if (line.includes('Destination:')) stream++;
        const match = line.match(/^@@\s*([\d.]+)%/);
        if (match && onProgress) {
          const done = Math.max(0, stream) + Number(match[1]) / 100;
          onProgress(Math.min(1, done / streams));
        }
      }
    });

    child.stderr.on('data', (chunk) => {
      stderr += String(chunk);
    });

    child.on('error', (error: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      reject(error.code === 'ENOENT' ? new ClipError(MISSING_MESSAGE, 503) : new ClipError(error.message));
    });

    child.on('close', (code, killed) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      if (signal?.aborted) reject(cancelled());
      else if (timedOut || killed === 'SIGKILL') reject(new ClipError('Download timed out.', 504));
      else if (code !== 0) reject(new ClipError(readableError(stderr)));
      else resolve();
    });
  });
}

// yt-dlp runs ffmpeg as its own child for merges and section downloads; killing only yt-dlp
// would leave that ffmpeg running. The child is spawned detached, so it leads its own group.
export function killGroup(pid: number | undefined): void {
  if (!pid) return;
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {}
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
