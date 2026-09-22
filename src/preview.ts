import { rm } from 'node:fs/promises';
import { downloadClip } from './clip';

const MAX_CACHED = 12;

interface Cached {
  dir: string;
  file: string;
}

// Previews are replayed constantly while picking a section, so each rendered
// range is kept on disk until it falls out of the cache.
const cache = new Map<string, Cached>();
const inFlight = new Map<string, Promise<Cached>>();

export async function getPreview(videoId: string, startSeconds: number, endSeconds: number): Promise<string> {
  const start = Math.max(0, Math.floor(startSeconds));
  const end = Math.ceil(endSeconds);
  const key = `${videoId}:${start}:${end}`;

  const hit = cache.get(key);
  if (hit) {
    cache.delete(key);
    cache.set(key, hit);
    return hit.file;
  }

  const pending = inFlight.get(key);
  if (pending) return (await pending).file;

  const job = downloadClip(videoId, start, end, 480).then(({ dir, file }) => ({ dir, file }));
  inFlight.set(key, job);

  try {
    const entry = await job;
    cache.set(key, entry);

    while (cache.size > MAX_CACHED) {
      const oldestKey = cache.keys().next().value as string;
      const oldest = cache.get(oldestKey)!;
      cache.delete(oldestKey);
      void rm(oldest.dir, { recursive: true, force: true });
    }

    return entry.file;
  } finally {
    inFlight.delete(key);
  }
}

function cleanup(): void {
  for (const entry of cache.values()) {
    try {
      require('node:fs').rmSync(entry.dir, { recursive: true, force: true });
    } catch {}
  }
  cache.clear();
}

process.on('exit', cleanup);
process.on('SIGINT', () => {
  cleanup();
  process.exit(0);
});
