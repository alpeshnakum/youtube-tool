import { access, mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { ClipError, cancelled } from './ytdlp';

export const HEIGHTS = [360, 480, 720, 1080, 1440, 2160];

export const isVideoId = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9_-]{11}$/.test(value);

export const exists = (file: string) =>
  access(file).then(
    () => true,
    () => false
  );

// Every job's scratch files live here, so anything left by a crash or dev-server restart is wiped
// on the next start instead of piling up in /tmp.
const TEMP_ROOT = path.resolve(process.cwd(), 'data/tmp');

export async function resetTempRoot(): Promise<void> {
  await rm(TEMP_ROOT, { recursive: true, force: true });
  await mkdir(TEMP_ROOT, { recursive: true });
}

export async function makeTempDir(prefix: string): Promise<string> {
  await mkdir(TEMP_ROOT, { recursive: true });
  return mkdtemp(path.join(TEMP_ROOT, `${prefix}-`));
}

// Caps how many heavy jobs of one kind run at once; extra requests wait, and past `queue` they are
// turned away instead of piling up. A cancelled job leaves the queue without taking a slot.
export function createLimiter(max: number, queue: number, busyMessage: string) {
  let active = 0;
  const waiting: Array<() => void> = [];

  return async function limit<T>(work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (signal?.aborted) throw cancelled();
    if (active >= max) {
      if (waiting.length >= queue) throw new ClipError(busyMessage, 429);
      await new Promise<void>((resolve, reject) => {
        const turn = () => {
          signal?.removeEventListener('abort', leave);
          resolve();
        };
        const leave = () => {
          waiting.splice(waiting.indexOf(turn), 1);
          reject(cancelled());
        };
        waiting.push(turn);
        signal?.addEventListener('abort', leave, { once: true });
      });
    }
    active++;
    try {
      return await work();
    } finally {
      active--;
      waiting.shift()?.();
    }
  };
}
