import { readFile, readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { diskCached, makeTempDir } from './shared';
import { ClipError, runYtDlp } from './ytdlp';

export interface Word {
  start: number;
  end: number;
  text: string;
}

export interface Segment extends Word {
  words?: Word[];
}

export interface Transcript {
  language: string;
  kind?: 'manual' | 'auto';
  segments: Segment[];
  // Audience sounds whisper heard ("(Laughter)", "(Applause)"): moment signals, not captions.
  reactions?: Word[];
}

interface Json3 {
  events?: {
    tStartMs?: number;
    dDurationMs?: number;
    aAppend?: number;
    segs?: { utf8?: string; tOffsetMs?: number }[];
  }[];
}

interface Info {
  language?: string | null;
  subtitles?: Record<string, unknown>;
  automatic_captions?: Record<string, unknown>;
}

const round = (n: number) => Math.round(n * 1000) / 1000;
const base = (lang: string) => lang.split('-')[0].toLowerCase();

// Manual tracks in the video's own language (or English) beat YouTube's speech recognition;
// auto captions are only kept in the spoken language, never machine translations.
function pickTrack(info: Info): { lang: string; kind: 'manual' | 'auto' } | null {
  const original = info.language ? base(info.language) : null;
  const manual = Object.keys(info.subtitles ?? {}).filter((l) => l !== 'live_chat');
  const preferred = [original, 'en'].filter(Boolean) as string[];
  for (const want of preferred) {
    const hit = manual.find((l) => base(l) === want);
    if (hit) return { lang: hit, kind: 'manual' };
  }
  if (manual.length) return { lang: manual[0], kind: 'manual' };

  const auto = Object.keys(info.automatic_captions ?? {});
  const orig = auto.find((l) => l.endsWith('-orig'));
  if (orig) return { lang: orig, kind: 'auto' };
  if (original && auto.includes(original)) return { lang: original, kind: 'auto' };
  return null;
}

export function parseJson3(data: Json3): Segment[] {
  const events = (data.events ?? []).filter((e) => !e.aAppend && e.segs?.some((s) => s.utf8?.trim()));
  const segments: Segment[] = [];

  events.forEach((event, i) => {
    const start = (event.tStartMs ?? 0) / 1000;
    const next = events[i + 1]?.tStartMs;
    // Auto captions roll two lines, so each event's duration overlaps the next one.
    const endMs = Math.min((event.tStartMs ?? 0) + (event.dDurationMs ?? 0), next ?? Infinity);
    const end = Math.max(start + 0.1, endMs / 1000);
    const segs = event.segs!.filter((s) => s.utf8 && s.utf8 !== '\n');
    const text = segs.map((s) => s.utf8).join('').replace(/\s+/g, ' ').trim();
    if (!text) return;

    const segment: Segment = { start: round(start), end: round(end), text };
    if (segs.length > 1 && segs.some((s) => s.tOffsetMs !== undefined)) {
      segment.words = segs
        .map((s, j) => {
          const wordStart = start + (s.tOffsetMs ?? 0) / 1000;
          const nextOffset = segs[j + 1]?.tOffsetMs;
          const wordEnd = nextOffset !== undefined ? start + nextOffset / 1000 : end;
          return { start: round(wordStart), end: round(Math.max(wordStart + 0.05, wordEnd)), text: s.utf8!.trim() };
        })
        .filter((w) => w.text);
    }
    segments.push(segment);
  });
  return segments;
}

// Two yt-dlp runs per lookup; captions on a published video rarely change.
const CAPTIONS_MAX_AGE_MS = 24 * 60 * 60_000;

export function youtubeCaptions(videoId: string): Promise<Transcript> {
  return diskCached('captions', videoId, CAPTIONS_MAX_AGE_MS, () => fetchCaptions(videoId));
}

async function fetchCaptions(videoId: string): Promise<Transcript> {
  const tempDir = await makeTempDir('subs');
  try {
    const out = path.join(tempDir, 'video');
    const url = `https://www.youtube.com/watch?v=${videoId}`;
    await runYtDlp(['--skip-download', '--write-info-json', '-o', out, url], { timeoutMs: 90_000 });
    const infoFile = `${out}.info.json`;
    const info: Info = JSON.parse(await readFile(infoFile, 'utf8'));
    const track = pickTrack(info);
    if (!track) throw new ClipError('This video has no captions on YouTube.', 404);

    await runYtDlp(
      [
        '--skip-download',
        '--load-info-json', infoFile,
        track.kind === 'manual' ? '--write-subs' : '--write-auto-subs',
        '--sub-langs', track.lang,
        '--sub-format', 'json3',
        '-o', out,
      ],
      { timeoutMs: 90_000 }
    );
    const file = (await readdir(tempDir)).find((f) => f.endsWith('.json3'));
    if (!file) throw new ClipError('YouTube returned no caption file.', 502);
    const segments = parseJson3(JSON.parse(await readFile(path.join(tempDir, file), 'utf8')));
    if (!segments.length) throw new ClipError('This video has no captions on YouTube.', 404);
    return { language: base(track.lang), kind: track.kind, segments };
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

// The spoken language YouTube has on record for a video ("en", "hi"…), or null when the uploader
// never set one.
export function declaredLanguage(videoId: string): Promise<string | null> {
  return diskCached('language', videoId, Infinity, async () => {
    const tempDir = await makeTempDir('language');
    try {
      const file = path.join(tempDir, 'language.txt');
      await runYtDlp(['--skip-download', '--print-to-file', '%(language)s', file, `https://www.youtube.com/watch?v=${videoId}`], { timeoutMs: 90_000 });
      const code = (await readFile(file, 'utf8')).trim();
      return /^[a-z]{2,3}(-[A-Za-z]+)?$/.test(code) ? base(code) : null;
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });
}
