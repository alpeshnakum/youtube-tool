import { spawn } from 'node:child_process';
import { readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { FFMPEG, runFfmpeg } from './ffmpeg';
import { ensureAudio } from './media';
import { diskCached, exists, isVideoId, makeTempDir } from './shared';
import { ClipError, runYtDlp } from './ytdlp';

export interface Signal {
  time: number;
  weight: number;
  kind: 'comment' | 'laughter' | 'applause' | 'music' | 'loudness';
  label?: string;
}

export interface Chapter {
  start: number;
  end: number;
  title: string;
}

export interface Signals {
  comments: Signal[];
  reactions: Signal[];
  loudness: Signal[];
  chapters: Chapter[];
  commentCount: number;
}

interface Options {
  duration: number;
  transcript?: { segments: { start: number; end: number; text: string }[] };
  onProgress?: (fraction: number, stage: string) => void;
  signal?: AbortSignal;
}

interface CommentData {
  mentions: { time: number; likes: number; share: number; label?: string }[];
  chapters: Chapter[];
  commentCount: number;
}

// Replies rarely add timestamps but cost a request per thread; 500 top-level comments take ~13s.
const MAX_COMMENTS = 500;
const COMMENTS_TIMEOUT_MS = 3 * 60_000;
const LOUDNESS_TIMEOUT_MS = 10 * 60_000;
// Comments keep coming in; the audio (and so its loudness) never changes.
const COMMENTS_MAX_AGE_MS = 24 * 60 * 60_000;
const MEDIAN_WINDOW = 30;
const MIN_Z = 1.5;
const MIN_RISE_LU = 3;
const MIN_SPACING = 5;
const MAX_PEAKS = 100;
const RUN_GAP = 5;

const TOOLS_DIR = path.resolve(process.cwd(), '.tools');
const EVENTS_PYTHON = path.join(TOOLS_DIR, 'audio-events/bin/python');
const EVENTS_SCRIPT = path.resolve(process.cwd(), 'scripts/audio_events.py');
const YAMNET = path.join(TOOLS_DIR, 'models/yamnet.tflite');
const YAMNET_CLASSES = path.join(TOOLS_DIR, 'models/yamnet_class_map.csv');
// YAMNet scores for a quiet audience laugh sit around 0.1 (a comedy club reaches 0.5), while
// talk without laughter stays below 0.06.
const EVENT_MIN = 0.08;
const EVENTS_MAX_SECONDS = 3 * 60 * 60;

const LABELS: [string, RegExp][] = [
  ['funny', /😂|🤣|💀|😆|\blo+l\b|\blmf?ao+\b|\bha(ha)+\b|\bfunn(y|iest)\b|\bhilarious\b|\bdied\b|\bdying\b/i],
  ['wow', /🔥|😱|🤯|😮|\bwo+w\b|\binsane\b|\bcrazy\b|\bomg\b|\bgoosebumps\b|\bchills\b|\bunreal\b|\bepic\b/i],
  ['emotional', /😭|🥺|😢|❤️|\bcry(ing)?\b|\bcried\b|\btears\b|\bbeautiful\b/i],
  ['best part', /\bbest (part|moment|line|bit)\b|\bfavou?rite\b|\bpeak\b|\blegendary\b|\biconic\b|\bgoat\b/i],
];

const REACTIONS: [Signal['kind'], string, RegExp][] = [
  ['laughter', 'laughter', /laugh|chuckl|giggl/i],
  ['applause', 'cheering', /cheer|whoop|crowd roar/i],
  ['applause', 'applause', /applau|clap/i],
  ['music', 'music', /music|song|singing|♪|🎵|🎶/i],
];

export async function collectSignals(videoId: string, opts: Options): Promise<Signals> {
  if (!isVideoId(videoId)) throw new ClipError('Invalid video id.', 400);
  const { duration, transcript, onProgress, signal } = opts;
  const parts = { comments: 0, audio: 0, loudness: 0 };
  const report = () => {
    const stage = parts.comments < 1 ? 'Reading comments' : parts.audio < 1 ? 'Downloading audio' : 'Measuring loudness';
    onProgress?.((parts.comments + parts.audio + parts.loudness) / 3, stage);
  };
  report();

  const [comments, loudness, events] = await Promise.allSettled([
    abortable(fetchComments(videoId), signal).finally(() => {
      parts.comments = 1;
      report();
    }),
    abortable(
      measureLoudness(videoId, duration, (stage, fraction) => {
        parts[stage] = fraction;
        report();
      }),
      signal
    ),
    abortable(audioEvents(videoId, duration), signal),
  ]);
  if (signal?.aborted) throw new ClipError('Cancelled.', 499);
  if (comments.status === 'rejected' && loudness.status === 'rejected') throw comments.reason;

  const data = comments.status === 'fulfilled' ? comments.value : { mentions: [], chapters: [], commentCount: 0 };
  // Caption tags are what a person heard; when there are none (auto captions, whisper, no
  // captions at all) the sound itself says where the audience laughed or clapped.
  const tagged = transcript ? reactionSignals(transcript.segments) : [];
  const heard = events.status === 'fulfilled' ? events.value.filter((s) => s.time <= duration) : [];
  const hasTags = tagged.some((s) => s.kind === 'laughter' || s.kind === 'applause');
  return {
    comments: commentSignals(data, duration),
    reactions: hasTags ? tagged : [...tagged.filter((s) => s.kind === 'music'), ...heard].sort((a, b) => a.time - b.time),
    loudness: loudness.status === 'fulfilled' ? loudness.value.filter((s) => s.time <= duration) : [],
    chapters: data.chapters,
    commentCount: data.commentCount,
  };
}

// The child processes keep running after an abort; their results still land in the cache.
function abortable<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return work;
  return new Promise((resolve, reject) => {
    const cancel = () => reject(new ClipError('Cancelled.', 499));
    if (signal.aborted) return cancel();
    signal.addEventListener('abort', cancel, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', cancel));
  });
}

function fetchComments(videoId: string): Promise<CommentData> {
  return diskCached('comments', videoId, COMMENTS_MAX_AGE_MS, async () => {
    const dir = await makeTempDir('signals');
    try {
      // With --write-comments yt-dlp overwrites comment_count with the number it fetched; the real
      // total is only visible before that post-extraction step.
      await runYtDlp(
        [
          '--skip-download',
          '--ignore-no-formats-error',
          '--write-comments',
          '--write-info-json',
          '--extractor-args',
          `youtube:max_comments=${MAX_COMMENTS},all,0,0;comment_sort=top`,
          '--print-to-file',
          'pre_process:%(comment_count)s',
          path.join(dir, 'count.txt'),
          '-o',
          path.join(dir, 'info.%(ext)s'),
          `https://www.youtube.com/watch?v=${videoId}`,
        ],
        { timeoutMs: COMMENTS_TIMEOUT_MS }
      );
      const info = JSON.parse(await readFile(path.join(dir, 'info.info.json'), 'utf8'));
      const count = Number((await readFile(path.join(dir, 'count.txt'), 'utf8').catch(() => '')).trim());
      const list: { text?: string; like_count?: number }[] = Array.isArray(info.comments) ? info.comments : [];
      return {
        mentions: list.flatMap((comment) => parseComment(videoId, comment.text ?? '', comment.like_count ?? 0)),
        chapters: (Array.isArray(info.chapters) ? info.chapters : []).map((c: { start_time: number; end_time: number; title?: string }) => ({
          start: c.start_time,
          end: c.end_time,
          title: String(c.title ?? ''),
        })),
        commentCount: Number.isFinite(count) && count > 0 ? count : list.length,
      };
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
}

function parseComment(videoId: string, text: string, likes: number): CommentData['mentions'] {
  const times = new Set<number>();
  const plain = text.replace(/https?:\/\/\S+/g, (link) => {
    const time = linkTime(videoId, link);
    if (time !== null) times.add(time);
    return ' ';
  });
  for (const match of plain.matchAll(/(?<![\d:.])(?:(\d{1,2}):)?(\d{1,2}):([0-5]\d)(?![\d:])(?!\s?[ap]\.?m\b)/gi)) {
    const [, h, m, s] = match;
    if (h && Number(m) > 59) continue;
    times.add(Number(h ?? 0) * 3600 + Number(m) * 60 + Number(s));
  }
  if (!times.size) return [];
  const label = LABELS.find(([, pattern]) => pattern.test(plain))?.[0];
  // A comment listing many timestamps is an index of the video, not a reaction to one moment.
  const share = 1 / Math.sqrt(times.size);
  return [...times].map((time) => ({ time, likes, share, label }));
}

function linkTime(videoId: string, link: string): number | null {
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    return null;
  }
  const id = url.hostname.endsWith('youtu.be') ? url.pathname.slice(1, 12) : url.searchParams.get('v');
  if (id !== videoId) return null;
  const t = url.searchParams.get('t') ?? url.hash.match(/t=([\dhms]+)/)?.[1];
  const match = t?.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/);
  if (!t || !match) return null;
  return Number(match[1] ?? 0) * 3600 + Number(match[2] ?? 0) * 60 + Number(match[3] ?? 0);
}

function commentSignals(data: CommentData, duration: number): Signal[] {
  const signals = data.mentions
    .filter((m) => m.time <= duration)
    .map((m): Signal => ({ time: m.time, weight: (1 + Math.log10(1 + m.likes)) * m.share, kind: 'comment', label: m.label }));
  return normalise(signals).sort((a, b) => a.time - b.time);
}

function reactionSignals(segments: { start: number; end: number; text: string }[]): Signal[] {
  const tags: { time: number; kind: Signal['kind']; label: string }[] = [];
  for (const segment of segments) {
    for (const match of segment.text.matchAll(/[[(]([^\])]{1,40})[\])]|[♪🎵🎶]/gu)) {
      const reaction = REACTIONS.find(([, , pattern]) => pattern.test(match[1] ?? match[0]));
      if (!reaction) continue;
      const offset = segment.text.length ? match.index / segment.text.length : 0;
      tags.push({ time: segment.start + (segment.end - segment.start) * offset, kind: reaction[0], label: reaction[1] });
    }
  }
  tags.sort((a, b) => a.time - b.time);

  // A long laugh or a whole song shows up as a tag on every caption line; each run becomes one
  // signal at its start, weighted by how long it kept going.
  const runs: { time: number; kind: Signal['kind']; label: string; last: number; count: number }[] = [];
  const open = new Map<string, (typeof runs)[number]>();
  for (const tag of tags) {
    const run = open.get(tag.label);
    if (run && tag.time - run.last <= RUN_GAP) {
      run.last = tag.time;
      run.count++;
    } else {
      const fresh = { ...tag, last: tag.time, count: 1 };
      runs.push(fresh);
      open.set(tag.label, fresh);
    }
  }
  const signals: Signal[] = [];
  for (const kind of ['laughter', 'applause', 'music'] as const) {
    const ofKind = runs.filter((r) => r.kind === kind);
    signals.push(...normalise(ofKind.map(({ time, label, count }) => ({ time: round(time), weight: Math.log2(1 + count), kind, label }))));
  }
  return signals.sort((a, b) => a.time - b.time);
}

// YAMNet over the whole soundtrack (0.48 s hop): laughter, applause and cheering as reaction
// signals, one per burst, weighted by its strongest window.
function audioEvents(videoId: string, duration: number): Promise<Signal[]> {
  return diskCached('audioevents', videoId, Infinity, async () => {
    if (!(await exists(EVENTS_PYTHON)) || !(await exists(YAMNET))) return [];
    const file = await ensureAudio(videoId);
    const output = await new Promise<string>((resolve, reject) => {
      const decode = spawn(FFMPEG, ['-v', 'error', '-t', String(Math.min(duration, EVENTS_MAX_SECONDS)), '-i', file, '-ac', '1', '-ar', '16000', '-f', 's16le', '-'], {
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      const tag = spawn(EVENTS_PYTHON, [EVENTS_SCRIPT, YAMNET, YAMNET_CLASSES], { stdio: ['pipe', 'pipe', 'pipe'] });
      decode.stdout.pipe(tag.stdin);
      let out = '';
      let err = '';
      const timer = setTimeout(() => {
        decode.kill('SIGKILL');
        tag.kill('SIGKILL');
      }, 20 * 60_000);
      tag.stdout.on('data', (chunk) => (out += chunk));
      tag.stderr.on('data', (chunk) => (err = (err + chunk).slice(-2000)));
      tag.on('error', reject);
      tag.on('close', (code) => {
        clearTimeout(timer);
        if (code === 0) resolve(out);
        else reject(new ClipError(`Audio tagging failed: ${err.trim().split('\n').at(-1) ?? code}`));
      });
    });
    const { hop, scores } = JSON.parse(output) as { hop: number; scores: Record<string, number[]> };
    const signals: Signal[] = [];
    for (const [kind, groups] of [['laughter', ['laughter']], ['applause', ['applause', 'cheering']]] as const) {
      const series = scores[groups[0]].map((_, i) => Math.max(...groups.map((g) => scores[g][i] ?? 0)));
      let run: { time: number; peak: number; last: number } | null = null;
      const close = () => run && signals.push({ time: round(run.time), weight: run.peak, kind, label: kind });
      series.forEach((score, i) => {
        const time = i * hop + 0.48;
        if (score < EVENT_MIN) return;
        if (run && time - run.last <= RUN_GAP) {
          run.last = time;
          run.peak = Math.max(run.peak, score);
        } else {
          close();
          run = { time, peak: score, last: time };
        }
      });
      close();
    }
    const byKind = (kind: Signal['kind']) => normalise(signals.filter((s) => s.kind === kind));
    return [...byKind('laughter'), ...byKind('applause')].sort((a, b) => a.time - b.time);
  });
}

function measureLoudness(videoId: string, duration: number, onProgress: (stage: 'audio' | 'loudness', fraction: number) => void): Promise<Signal[]> {
  return diskCached('loudness', videoId, Infinity, async () => {
    const file = await ensureAudio(videoId, (f) => onProgress('audio', f));
    onProgress('audio', 1);
    const power: number[] = [];
    const frames: number[] = [];
    let buffer = '';
    let time = 0;
    // ebur128 momentary loudness comes every 100ms; it is averaged per second in the power domain.
    await runFfmpeg(['-i', file, '-vn', '-sn', '-af', 'ebur128=metadata=1,ametadata=print:key=lavfi.r128.M', '-f', 'null', '-'], {
      timeoutMs: LOUDNESS_TIMEOUT_MS,
      durationSeconds: duration,
      onProgress: (f) => onProgress('loudness', f),
      onStderr(text) {
        buffer += text;
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';
        for (const line of lines) {
          const pts = line.match(/pts_time:([\d.]+)/);
          if (pts) time = Number(pts[1]);
          const value = line.match(/lavfi\.r128\.M=(-?[\d.]+|-inf)/);
          if (!value) continue;
          const second = Math.max(0, Math.floor(time - 0.2));
          power[second] = (power[second] ?? 0) + 10 ** (Math.max(-70, Number(value[1]) || -70) / 10);
          frames[second] = (frames[second] ?? 0) + 1;
        }
      },
    });
    onProgress('loudness', 1);
    const curve = Array.from(power, (p, i) => (frames[i] ? 10 * Math.log10(p / frames[i]) : -70));
    return loudnessPeaks(curve);
  });
}

function loudnessPeaks(curve: number[]): Signal[] {
  const smooth = curve.map((_, i) => {
    const window = curve.slice(Math.max(0, i - 1), i + 2);
    return window.reduce((a, b) => a + b, 0) / window.length;
  });
  const candidates: { time: number; z: number }[] = [];
  for (let i = 0; i < smooth.length; i++) {
    if (smooth[i] < (smooth[i - 1] ?? -Infinity) || smooth[i] < (smooth[i + 1] ?? -Infinity)) continue;
    const window = smooth.slice(Math.max(0, i - MEDIAN_WINDOW), i + MEDIAN_WINDOW + 1);
    const med = median(window);
    // MAD is a spread estimate that the peaks themselves barely move; the 1 LU floor keeps
    // near-constant stretches (steady music, room tone) from turning tiny wiggles into peaks.
    const spread = Math.max(1, 1.4826 * median(window.map((v) => Math.abs(v - med))));
    const z = (smooth[i] - med) / spread;
    if (z >= MIN_Z && smooth[i] - med >= MIN_RISE_LU) candidates.push({ time: i, z });
  }

  const kept: { time: number; z: number }[] = [];
  for (const candidate of candidates.sort((a, b) => b.z - a.z)) {
    if (kept.length >= MAX_PEAKS) break;
    if (kept.every((k) => Math.abs(k.time - candidate.time) >= MIN_SPACING)) kept.push(candidate);
  }
  return normalise(kept.map(({ time, z }): Signal => ({ time: time + 0.5, weight: z, kind: 'loudness' }))).sort((a, b) => a.time - b.time);
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function normalise(signals: Signal[]): Signal[] {
  const max = Math.max(0, ...signals.map((s) => s.weight));
  return signals.map((s) => ({ ...s, weight: max > 0 ? round(s.weight / max) : 0 }));
}

function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}
