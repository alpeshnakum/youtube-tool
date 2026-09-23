import { runFfmpeg } from './ffmpeg';
import { ensureSource } from './media';

// scdet scores on a 160px-wide frame: hard cuts score 7 and up (most above 15), lens flares and
// flashes mostly below. A flash can fire twice within a few frames, so hits closer than MIN_GAP
// count once.
const THRESHOLD = 7;
const MIN_GAP = 0.25;
const MARGIN = 10;
const CACHE_SIZE = 200;
const TIMEOUT_MS = 10 * 60_000;

const cache = new Map<string, Promise<number[]>>();

export function findCuts(videoId: string, height: number, start: number, end: number): Promise<number[]> {
  const from = Math.max(0, Math.floor(start - MARGIN));
  const to = Math.ceil(end + MARGIN);
  const key = `${videoId}:${height}:${from}:${to}`;
  const cached = cache.get(key);
  if (cached) return cached;

  const job = ensureSource(videoId, height).then((file) => detect(file, from, to));
  job.catch(() => cache.delete(key));
  cache.set(key, job);
  if (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value!);
  return job;
}

async function detect(file: string, from: number, to: number): Promise<number[]> {
  const hits: { time: number; score: number }[] = [];
  let buffer = '';
  await runFfmpeg(
    ['-ss', String(from), '-t', String(to - from), '-i', file, '-an', '-sn', '-vf', `scale=160:-2,scdet=threshold=${THRESHOLD}`, '-f', 'null', '-'],
    {
      timeoutMs: TIMEOUT_MS,
      onStderr(text) {
        buffer += text;
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';
        for (const line of lines) {
          const match = line.match(/lavfi\.scd\.score: ([\d.]+), lavfi\.scd\.time: ([\d.]+)/);
          if (match) hits.push({ score: Number(match[1]), time: from + Number(match[2]) });
        }
      },
    }
  );
  return dedupe(hits);
}

function dedupe(hits: { time: number; score: number }[]): number[] {
  const kept: { time: number; score: number }[] = [];
  for (const hit of hits) {
    const last = kept.at(-1);
    if (!last || hit.time - last.time >= MIN_GAP) kept.push(hit);
    else if (hit.score > last.score) kept[kept.length - 1] = hit;
  }
  return kept.map((hit) => Math.round(hit.time * 1000) / 1000);
}
