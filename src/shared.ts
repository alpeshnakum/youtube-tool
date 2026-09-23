import { access, mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ClipError, cancelled } from './ytdlp';

export const HEIGHTS = [360, 480, 720, 1080, 1440, 2160];

// Length of a suggested clip, for every picker (AI suggestions and the moment finder).
export const MIN_CLIP = 15;
export const MAX_CLIP = 90;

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

// Small JSON results worth keeping across restarts (YouTube lookups, audio analysis). Callers
// asking while one is being made share it; failures are not stored.
const CACHE_ROOT = path.resolve(process.cwd(), 'data/cache');
const making = new Map<string, Promise<unknown>>();

export function diskCached<T>(kind: string, key: string, maxAgeMs: number, make: () => Promise<T>): Promise<T> {
  const file = path.join(CACHE_ROOT, kind, `${key}.json`);
  const pending = making.get(file);
  if (pending) return pending as Promise<T>;
  const job = (async () => {
    const info = await stat(file).catch(() => null);
    if (info && Date.now() - info.mtimeMs < maxAgeMs) {
      const hit = await readFile(file, 'utf8').then((text) => JSON.parse(text) as T, () => null);
      if (hit !== null) return hit;
    }
    const value = await make();
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(`${file}.tmp`, JSON.stringify(value));
    await rename(`${file}.tmp`, file);
    return value;
  })().finally(() => making.delete(file));
  making.set(file, job);
  return job;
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
