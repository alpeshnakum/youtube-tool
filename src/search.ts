import { spawn } from 'node:child_process';
import { MISSING_MESSAGE, YTDLP } from './ytdlp';

const SEARCH_TIMEOUT_MS = 20_000;
const SEARCH_CONCURRENCY = Number(process.env.SEARCH_CONCURRENCY ?? 3);

export interface SearchResult {
  videoId: string;
  title: string;
  channel: string;
  durationSeconds: number;
  viewCount: number;
}

function makeCache<T>(ttlMs: number) {
  const entries = new Map<string, { value: T; expires: number }>();
  return {
    get(key: string): T | undefined {
      const hit = entries.get(key);
      if (!hit) return undefined;
      if (Date.now() > hit.expires) {
        entries.delete(key);
        return undefined;
      }
      return hit.value;
    },
    set(key: string, value: T): void {
      if (entries.size > 300) entries.clear();
      entries.set(key, { value, expires: Date.now() + ttlMs });
    },
  };
}

const suggestCache = makeCache<string[]>(30 * 60_000);
const searchCache = makeCache<SearchResult[]>(5 * 60_000);

let activeSearches = 0;

export async function fetchSuggestions(query: string): Promise<string[]> {
  const q = query.trim().slice(0, 100);
  if (!q) return [];

  const key = q.toLowerCase();
  const cached = suggestCache.get(key);
  if (cached) return cached;

  const url = `https://suggestqueries.google.com/complete/search?client=firefox&ds=yt&q=${encodeURIComponent(q)}`;

  try {
    const response = await fetch(url, {
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' },
      signal: AbortSignal.timeout(4000),
    });
    if (!response.ok) return [];

    const body = await response.json();
    const list = Array.isArray(body) && Array.isArray(body[1]) ? body[1] : [];
    const suggestions = list.slice(0, 10).map((item: unknown) => String(item));
    suggestCache.set(key, suggestions);
    return suggestions;
  } catch {
    return [];
  }
}

export async function searchVideos(query: string, limit = 12): Promise<SearchResult[]> {
  const q = query.trim().slice(0, 120);
  if (!q) return [];

  const count = Math.min(Math.max(limit, 1), 20);
  const key = `${count}:${q.toLowerCase()}`;
  const cached = searchCache.get(key);
  if (cached) return cached;

  if (activeSearches >= SEARCH_CONCURRENCY) {
    throw new Error('Search is busy right now. Try again in a moment.');
  }

  activeSearches++;
  try {
    const stdout = await run(['--no-warnings', '--flat-playlist', '--dump-json', `ytsearch${count}:${q}`]);

    const results: SearchResult[] = [];
    for (const line of stdout.split('\n')) {
      if (!line.trim()) continue;

      let entry: any;
      try {
        entry = JSON.parse(line);
      } catch {
        continue;
      }

      const id = String(entry.id ?? '');
      if (!/^[A-Za-z0-9_-]{11}$/.test(id) || entry._type === 'playlist' || !entry.title) continue;

      results.push({
        videoId: id,
        title: String(entry.title),
        channel: String(entry.channel ?? entry.uploader ?? ''),
        durationSeconds: Number(entry.duration ?? 0) || 0,
        viewCount: Number(entry.view_count ?? 0) || 0,
      });
    }

    searchCache.set(key, results);
    return results;
  } finally {
    activeSearches--;
  }
}

function run(args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(YTDLP, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), SEARCH_TIMEOUT_MS);

    child.stdout.on('data', (chunk) => {
      out += String(chunk);
    });
    child.stderr.on('data', (chunk) => {
      err += String(chunk);
    });

    child.on('error', (error: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      reject(new Error(error.code === 'ENOENT' ? MISSING_MESSAGE : error.message));
    });

    child.on('close', (code, signal) => {
      clearTimeout(timer);
      if (signal === 'SIGKILL') reject(new Error('Search timed out.'));
      else if (code !== 0) reject(new Error(err.split('\n').find((l) => l.includes('ERROR:')) ?? 'Search failed.'));
      else resolve(out);
    });
  });
}
