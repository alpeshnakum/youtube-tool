import { readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { type Segment, type Transcript, youtubeCaptions } from './captions';
import { findPeaks } from './heatmap';
import type { JobControl, JobResult } from './jobs';
import { ensureSource, isCached, sourcePath } from './media';
import { ollamaJson, ollamaStatus } from './moments';
import { findCuts } from './scenes';
import { HEIGHTS, MAX_CLIP, MIN_CLIP, isVideoId, makeTempDir } from './shared';
import { type Chapter, type Signal, type Signals, collectSignals } from './signals';
import { type SponsorSegments, sponsorSegments } from './sponsorblock';
import { transcribe } from './whisper';
import { fetchHeatmap } from './youtube';
import { chatActivity } from './livechat';
import { ClipError, throwIfCancelled } from './ytdlp';

export const CATEGORIES = ['funny', 'useful', 'quotable', 'hook'] as const;
export type Category = (typeof CATEGORIES)[number];

export interface FindRequest {
  videoId: string;
  duration: number;
  categories: Category[];
  count: number;
  transcribe: boolean;
  language: string;
}

export interface FoundPick {
  start: number;
  end: number;
  category: Category;
  score: number;
  title: string;
  reason: string;
  signals: string[];
}

const LENGTHS = [20, 30, 45, 60];
const CANDIDATES = 10;
const SNAP = 2;
// Sentence edges may be a little further back than forward: opening early on the setup is fine,
// opening after its first line is not.
const REACH_BACK = 5;
const REACTION = /^[[(].*[\])]$/;
const SENTENCE_END = /([.?!…。？！।۔؟]["'”’)\]]*|^[[(].*[\])])$/;
// A 3B model on CPU reads ~60 tokens/s and writes ~9, about 55 per rating: ten excerpts of
// ~90 tokens keep the one request near a minute.
const EXCERPT_HEAD = 130;
const EXCERPT_TAIL = 190;
const REASON_CHARS = 64;
const AI_WEIGHT = 0.6;
// Cut snapping downloads a 360p copy when nothing is cached; past this length that is not worth it.
const CUT_DOWNLOAD_MAX = 30 * 60;
const CAPTIONS_TTL_MS = 10 * 60_000;

type Feature =
  | 'heat'
  | 'comments'
  | 'commentsFunny'
  | 'commentsUseful'
  | 'commentsHook'
  | 'commentsQuote'
  | 'laughter'
  | 'applause'
  | 'loudness'
  | 'music'
  | 'speech'
  | 'chapter'
  | 'question'
  | 'highlight';

// A window's signal score per category is half general interest (the same for every category)
// and half the features that tell the categories apart, each 0–1. Music counts against the
// spoken ones.
const INTEREST: Partial<Record<Feature, number>> = { heat: 0.45, comments: 0.35, loudness: 0.2, highlight: 0.4 };
const WEIGHTS: Record<Category, Partial<Record<Feature, number>>> = {
  funny: { laughter: 0.65, commentsFunny: 0.35 },
  useful: { chapter: 0.25, commentsUseful: 0.75, music: -0.3 },
  quotable: { applause: 0.6, commentsQuote: 0.4, music: -0.3 },
  hook: { question: 0.3, commentsHook: 0.4, loudness: 0.3 },
};
// Speech is nearly constant in a talk, so it scales the spoken categories instead of adding to
// them; without a transcript every window counts as half spoken.
const SPEECH_GATED: Category[] = ['useful', 'quotable'];
// A window with nothing category-specific is a tie: a plain stretch of talk is more likely useful
// than funny, a stretch of music more likely a hook.
const TIE_ORDER: Category[] = ['useful', 'hook', 'quotable', 'funny'];
const MUSIC_TIE_ORDER: Category[] = ['hook', 'quotable', 'funny', 'useful'];

const bestCategory = (scores: Record<Category, number>, categories: Category[], music: boolean) =>
  (music ? MUSIC_TIE_ORDER : TIE_ORDER).filter((c) => categories.includes(c)).reduce((a, b) => (scores[b] > scores[a] ? b : a));

const LABELS: Record<Category, string> = { funny: 'Funny', useful: 'Useful', quotable: 'Quotable', hook: 'Hook' };

// Comment labels come from signals.ts; the hints also accept raw emoji and words.
const FUNNY_HINT = /funny|😂|🤣|lol|lmao|haha/i;
const USEFUL_HINT = /useful|tip|learn|advice|💡/i;
const HOOK_HINT = /wow|best part|🔥|🤯|insane/i;
const QUOTE_HINT = /emotional|best part|quote|💯/i;
const LABEL_TITLES: Record<string, string> = {
  funny: 'Viewers laughed here',
  wow: 'Viewers were wowed',
  emotional: 'Emotional moment',
  'best part': 'Viewers’ favourite part',
};
const SKIP_CHAPTER = /^\s*(intro|introduction|outro|sponsor|ad|ads|credits|end( screen)?)\b/i;

export function validateFind(body: Record<string, unknown>): FindRequest {
  const { videoId, duration, categories = CATEGORIES, count = 8, transcribe = false, language = 'auto' } = body;
  if (!isVideoId(videoId)) throw new ClipError('Invalid video id.', 400);
  if (typeof duration !== 'number' || !Number.isFinite(duration) || duration <= 0) throw new ClipError('Invalid duration.', 400);
  const picked = Array.isArray(categories) ? CATEGORIES.filter((c) => categories.includes(c)) : [];
  if (picked.length === 0) throw new ClipError('Pick at least one category.', 400);
  if (typeof language !== 'string' || !/^(auto|[a-z]{2,3})$/.test(language)) throw new ClipError('Invalid language.', 400);
  return {
    videoId,
    duration,
    categories: picked,
    count: Math.max(1, Math.min(CANDIDATES, Math.round(Number(count) || 8))),
    transcribe: transcribe === true,
    language,
  };
}

// The panel asks whether captions exist before offering whisper, and the job right after reuses
// the same answer instead of asking yt-dlp twice.
const captionCache = new Map<string, { at: number; segments: Promise<Segment[] | null> }>();

export function captionsFor(videoId: string): Promise<Segment[] | null> {
  const hit = captionCache.get(videoId);
  if (hit && Date.now() - hit.at < CAPTIONS_TTL_MS) return hit.segments;
  const segments = youtubeCaptions(videoId).then(
    (t) => t.segments,
    (error) => {
      if (error instanceof ClipError && error.status === 404) return null;
      captionCache.delete(videoId);
      throw error;
    }
  );
  captionCache.set(videoId, { at: Date.now(), segments });
  return segments;
}

export async function findMoments(req: FindRequest, control: JobControl): Promise<JobResult> {
  const { videoId, duration } = req;
  // A stream recording without replay data falls back to its chat: activity as the heatmap and
  // laughing or cheering chat as comment-like reactions.
  const info = fetchHeatmap(videoId).catch(() => null);
  const chat = info.then((r) => (r?.wasLive && !r.heatmap.length ? chatActivity(videoId, duration).catch(() => null) : null));
  const heatmap = Promise.all([info, chat]).then(([r, c]) => (r?.heatmap.length ? r.heatmap : (c?.heatmap ?? [])));
  const cutSource = pickCutSource(videoId, duration, control.signal);
  const sponsor = sponsorSegments(videoId);
  const ai = ollamaStatus();

  control.stage('Reading captions');
  let transcript = await captionsFor(videoId).catch(() => null);
  let transcriptSource: 'youtube' | 'whisper' | 'none' = transcript?.length ? 'youtube' : 'none';
  if (!transcript?.length && req.transcribe) {
    const result = await transcribe({ videoId, start: 0, end: duration, language: req.language, separateVocals: false }, control);
    try {
      // Whisper's laughter/applause tags join the lines the way they appear in manual captions.
      const whisper = JSON.parse(await readFile(result.file, 'utf8')) as Transcript;
      transcriptSource = whisper.segments.length ? 'whisper' : 'none';
      transcript = [...whisper.segments, ...(whisper.reactions ?? [])];
    } finally {
      if (result.tempDir) await rm(result.tempDir, { recursive: true, force: true });
    }
  }
  throwIfCancelled(control.signal);
  const segments = (transcript ?? []).filter((s) => s.text.trim()).sort((a, b) => a.start - b.start);

  control.stage('Collecting signals');
  let lastStage = '';
  const signals = await collectSignals(videoId, {
    duration,
    transcript: segments.length ? { segments } : undefined,
    onProgress(fraction, stage) {
      if (stage && stage !== lastStage) control.stage((lastStage = stage));
      control.progress(fraction);
    },
    signal: control.signal,
  }).catch((): Signals => ({ comments: [], reactions: [], loudness: [], chapters: [], commentCount: 0 }));

  throwIfCancelled(control.signal);
  control.stage('Scoring moments');
  const points = await heatmap;
  const fromChat = Boolean(points.length && (await chat));
  const chatReactions = (await chat)?.reactions ?? [];
  const loudestChat = Math.max(1, ...chatReactions.map((r) => r.count));
  signals.comments.push(...chatReactions.map((r) => ({ time: r.time, weight: r.count / loudestChat, kind: 'comment' as const, label: r.label })));
  const skips = await sponsor;
  const tracks = buildTracks(duration, signals, points, segments, skips);
  const peaks = findPeaks(points, 8);
  const candidates = pickCandidates(duration, tracks, signals.chapters, segments, req.categories, skips);

  let usedAi = false;
  if (segments.length && candidates.length && (await ai).available) {
    control.stage('Rating with AI');
    usedAi = await rateWithAi(candidates, segments, req.categories, control);
    throwIfCancelled(control.signal);
  }

  const best = Math.max(1e-6, ...candidates.flatMap((c) => req.categories.map((cat) => c.signal[cat])));
  for (const c of candidates) {
    for (const cat of req.categories) {
      const relative = c.signal[cat] / best;
      c.blended[cat] = c.ai ? (1 - AI_WEIGHT) * relative + (AI_WEIGHT * c.ai[cat]) / 10 : relative;
    }
    c.category = bestCategory(c.blended, req.categories, c.features.music > 0);
  }
  candidates.sort((a, b) => b.blended[b.category] - a.blended[a.category]);

  control.stage('Snapping to sentences and cuts');
  const cutsHeight = await cutSource;
  const picks: FoundPick[] = [];
  for (const c of candidates) {
    if (picks.length === req.count) break;
    const cuts = cutsHeight ? await findCuts(videoId, cutsHeight, c.start - REACH_BACK * 2 - 1, c.start + SNAP * 2).catch(() => []) : [];
    const { start, end } = snap(c.start, c.end, duration, segments, cuts);
    if (picks.some((p) => start < p.end && end > p.start) || inSkip(skips, start, end)) continue;
    const tags = describe(c, start, end, tracks, peaks, signals.chapters).map((t) => (fromChat && t === 'replay peak' ? 'chat spike' : t));
    picks.push({
      start,
      end,
      category: c.category,
      score: Math.round(Math.max(0, Math.min(1, c.blended[c.category])) * 100),
      title: c.title || fallbackTitle(c, start, end, tags, signals),
      reason: c.reason || fallbackReason(c, tags),
      signals: tags,
    });
    control.progress(picks.length / req.count);
  }

  const tempDir = await makeTempDir('moments');
  const file = path.join(tempDir, 'moments.json');
  await writeFile(file, JSON.stringify({ picks, transcriptSource, commentCount: signals.commentCount, usedAi }));
  return { file, filename: `${videoId}_moments.json`, tempDir };
}

async function pickCutSource(videoId: string, duration: number, signal: AbortSignal): Promise<number | null> {
  for (const height of HEIGHTS) {
    if (await isCached(sourcePath(videoId, height))) return height;
  }
  if (duration > CUT_DOWNLOAD_MAX) return null;
  return ensureSource(videoId, 360, undefined, signal).then(() => 360, () => null);
}

type Tracks = Record<Feature, Float64Array> & { commentCount: Float64Array };

// Per-second tracks with prefix sums, so any window's total is two lookups.
// More than a couple of seconds of an ad, intro or outro sinks a clip.
const inSkip = (skips: SponsorSegments, start: number, end: number) =>
  skips.skip.some((s) => Math.min(end, s.end) - Math.max(start, s.start) > 2);

function buildTracks(
  duration: number,
  signals: Signals,
  heatmap: { startSeconds: number; endSeconds: number; intensity: number }[],
  segments: Segment[],
  skips: SponsorSegments
): Tracks {
  const n = Math.ceil(duration) + 1;
  const raw = Object.fromEntries(
    ['heat', 'comments', 'commentsFunny', 'commentsUseful', 'commentsHook', 'commentsQuote', 'laughter', 'applause', 'loudness', 'music', 'speech', 'chapter', 'question', 'highlight', 'commentCount'].map((k) => [k, new Float64Array(n)])
  ) as Tracks;
  const at = (t: number) => Math.max(0, Math.min(n - 1, Math.floor(t)));
  const add = (track: Float64Array, s: Signal) => (track[at(s.time)] += Math.max(0, s.weight));

  const topHeat = Math.max(1e-6, ...heatmap.map((p) => p.intensity));
  for (const p of heatmap) {
    for (let t = at(p.startSeconds); t < Math.min(n, Math.ceil(p.endSeconds)); t++) raw.heat[t] = Math.max(raw.heat[t], p.intensity / topHeat);
  }
  for (const s of signals.comments) {
    add(raw.comments, s);
    raw.commentCount[at(s.time)] += 1;
    if (s.label && FUNNY_HINT.test(s.label)) add(raw.commentsFunny, s);
    if (s.label && USEFUL_HINT.test(s.label)) add(raw.commentsUseful, s);
    if (s.label && HOOK_HINT.test(s.label)) add(raw.commentsHook, s);
    if (s.label && QUOTE_HINT.test(s.label)) add(raw.commentsQuote, s);
  }
  for (const s of signals.reactions) {
    if (s.kind === 'laughter' || s.kind === 'applause' || s.kind === 'music') add(raw[s.kind], s);
  }
  for (const s of signals.loudness) add(raw.loudness, s);
  for (const seg of segments) {
    for (let t = at(seg.start); t < Math.min(n, Math.ceil(seg.end)); t++) raw.speech[t] = 1;
    if (seg.text.includes('?')) raw.question[at(seg.start)] = 1;
  }
  for (const t of skips.highlights) if (t < duration) raw.highlight[at(t)] = 1;
  // Every chapter list starts at 0:00, so that one says nothing.
  for (const ch of signals.chapters) if (ch.start > 0 && !SKIP_CHAPTER.test(ch.title)) raw.chapter[at(ch.start)] = 1;

  for (const track of Object.values(raw)) {
    for (let i = 1; i < n; i++) track[i] += track[i - 1];
  }
  return raw;
}

const sum = (track: Float64Array, from: number, to: number) => {
  const a = Math.max(0, Math.floor(from));
  const b = Math.min(track.length - 1, Math.floor(to));
  return b < a ? 0 : track[b] - (a > 0 ? track[a - 1] : 0);
};

interface Candidate {
  start: number;
  end: number;
  signal: Record<Category, number>;
  features: Record<Feature, number>;
  ai?: Record<Category, number>;
  blended: Record<Category, number>;
  category: Category;
  title?: string;
  reason?: string;
}

function windowFeatures(tracks: Tracks, start: number, end: number): Record<Feature, number> {
  const len = end - start;
  // Totals grow with length; dividing by √length keeps a 60s window from winning on size alone.
  const scale = Math.sqrt(len / 30);
  return {
    heat: sum(tracks.heat, start, end - 1) / len,
    comments: sum(tracks.comments, start - 2, end + 2) / scale,
    commentsFunny: sum(tracks.commentsFunny, start - 2, end + 2) / scale,
    commentsUseful: sum(tracks.commentsUseful, start - 2, end + 2) / scale,
    commentsHook: sum(tracks.commentsHook, start - 2, end + 2) / scale,
    commentsQuote: sum(tracks.commentsQuote, start - 2, end + 2) / scale,
    // Laughs and applause follow the line that caused them, so a few seconds past the end count.
    laughter: sum(tracks.laughter, start, end + 3) / scale,
    applause: sum(tracks.applause, start, end + 3) / scale,
    loudness: sum(tracks.loudness, start, end) / scale,
    music: sum(tracks.music, start, end) / scale,
    speech: sum(tracks.speech, start, end - 1) / len,
    chapter: sum(tracks.chapter, start - 1, start + 3) > 0 ? 1 : 0,
    question: sum(tracks.question, start, start + 6) > 0 ? 1 : 0,
    highlight: sum(tracks.highlight, start - 1, end) > 0 ? 1 : 0,
  };
}

const weigh = (weights: Partial<Record<Feature, number>>, features: Record<Feature, number>) =>
  Object.entries(weights).reduce((total, [f, weight]) => total + weight * features[f as Feature], 0);

function pickCandidates(
  duration: number,
  tracks: Tracks,
  chapters: Chapter[],
  segments: Segment[],
  categories: Category[],
  skips: SponsorSegments
): Candidate[] {
  const windows: { start: number; end: number }[] = [];
  const seen = new Set<string>();
  const addWindow = (start: number, len: number) => {
    const length = Math.min(len, duration);
    const s = Math.round(Math.max(0, Math.min(start, duration - length)));
    const e = Math.round(Math.min(duration, s + length));
    const key = `${s}:${e}`;
    if (e - s >= Math.min(MIN_CLIP, duration) && !seen.has(key) && !inSkip(skips, s, e)) {
      seen.add(key);
      windows.push({ start: s, end: e });
    }
  };

  // Every second with any signal is a seed (rounded to 5s), plus a 15s grid so transcript-only
  // videos still get windows everywhere.
  const seeds = new Set<number>();
  for (let t = 0; t < duration; t += 15) seeds.add(t);
  for (const track of [tracks.comments, tracks.laughter, tracks.applause, tracks.loudness]) {
    for (let t = 1; t < track.length; t++) if (track[t] > track[t - 1]) seeds.add(Math.round(t / 5) * 5);
  }
  const heatDiff = (t: number) => tracks.heat[t] - (t > 0 ? tracks.heat[t - 1] : 0);
  for (let t = 0; t < tracks.heat.length; t += 5) if (heatDiff(t) >= 0.6) seeds.add(t);
  for (const t of skips.highlights) seeds.add(Math.round(t));
  for (const seed of seeds) {
    for (const len of LENGTHS) for (const lead of [0.2, 0.5, 0.85]) addWindow(seed - lead * len, len);
  }
  for (const ch of chapters) for (const len of LENGTHS) addWindow(ch.start, len);
  for (const seg of segments) if (seg.text.includes('?')) addWindow(seg.start, 30);

  const scored = windows.map((w) => {
    const features = windowFeatures(tracks, w.start, w.end);
    return { ...w, features };
  });
  const top = Object.fromEntries(
    (Object.keys(scored[0]?.features ?? {}) as Feature[]).map((f) => [f, Math.max(1e-9, ...scored.map((w) => w.features[f]))])
  ) as Record<Feature, number>;

  const candidates: Candidate[] = scored.map((w) => {
    const normal = Object.fromEntries((Object.keys(w.features) as Feature[]).map((f) => [f, w.features[f] / top[f]])) as Record<Feature, number>;
    const spoken = segments.length ? w.features.speech : 0.5;
    const signal = Object.fromEntries(
      CATEGORIES.map((cat) => {
        const own = weigh(WEIGHTS[cat], normal);
        return [cat, (weigh(INTEREST, normal) + (SPEECH_GATED.includes(cat) ? own * spoken : own)) / 2];
      })
    ) as Record<Category, number>;
    const category = bestCategory(signal, categories, w.features.music > 0);
    return { start: w.start, end: w.end, signal, features: w.features, blended: { ...signal }, category };
  });
  candidates.sort((a, b) => b.signal[b.category] - a.signal[a.category]);

  // First pass shares the slots between the requested categories, the second fills what's left.
  const kept: Candidate[] = [];
  const quota = Math.ceil(CANDIDATES / categories.length);
  const free = (c: Candidate) => kept.every((k) => c.end <= k.start || c.start >= k.end);
  for (const cat of categories) {
    const byCat = [...candidates].sort((a, b) => b.signal[cat] - a.signal[cat]);
    let taken = 0;
    for (const c of byCat) {
      if (taken >= quota || kept.length >= CANDIDATES) break;
      if (c.signal[cat] > 0 && free(c)) {
        kept.push(c);
        taken++;
      }
    }
  }
  for (const c of candidates) {
    if (kept.length >= CANDIDATES) break;
    if (c.signal[c.category] > 0 && free(c)) kept.push(c);
  }
  return kept;
}

function excerpt(segments: Segment[], start: number, end: number): string {
  const text = segments
    .filter((s) => s.end > start && s.start < end)
    .map((s) => s.text)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
  // The setup opens a clip and the punchline closes it, so the middle is what gets dropped.
  return text.length > EXCERPT_HEAD + EXCERPT_TAIL + 5 ? `${text.slice(0, EXCERPT_HEAD)} … ${text.slice(-EXCERPT_TAIL)}` : text;
}

const RATE_PROMPT = (categories: Category[]) => `You judge candidate clips from one long video for posting as short vertical videos.
For each candidate, score its transcript excerpt from 0 (not at all) to 10 (excellent) on:
${categories
  .map(
    (c) =>
      ({
        funny: 'funny: a joke, punchline or laugh-out-loud moment',
        useful: 'useful: a tip, explanation or insight a viewer can take away',
        quotable: 'quotable: a memorable, punchy line people would share',
        hook: 'hook: the opening grabs attention and makes you keep watching',
      })[c]
  )
  .join('\n')}
Use the whole range. Ads, intros and channel housekeeping score low.
Title: a catchy 3-6 word headline in your own words, specific to that excerpt; no two titles alike. Reason: one short sentence of 6-10 words on why it works.
Answer with one rating per candidate, in order.`;

async function rateWithAi(candidates: Candidate[], segments: Segment[], categories: Category[], control: JobControl): Promise<boolean> {
  const items = candidates.map((c, i) => ({ id: i + 1, c, text: excerpt(segments, c.start, c.end) })).filter((x) => x.text);
  const schema = {
    type: 'object',
    properties: {
      ratings: {
        type: 'array',
        minItems: items.length,
        maxItems: items.length,
        items: {
          type: 'object',
          properties: {
            id: { type: 'integer' },
            title: { type: 'string', maxLength: 40 },
            ...Object.fromEntries(categories.map((c) => [c, { type: 'integer' }])),
            reason: { type: 'string', maxLength: REASON_CHARS },
          },
          required: ['id', 'title', ...categories, 'reason'],
        },
      },
    },
    required: ['ratings'],
  };

  let parsed: unknown;
  try {
    parsed = await ollamaJson(
      [
        { role: 'system', content: RATE_PROMPT(categories) },
        { role: 'user', content: items.map((x) => `Candidate ${x.id} (${Math.round(x.c.end - x.c.start)}s):\n${x.text}`).join('\n\n') },
      ],
      schema,
      control.signal,
      (text) => control.progress((text.match(/"reason"/g)?.length ?? 0) / items.length)
    );
  } catch {
    return false;
  }
  const ratings = (parsed as { ratings?: unknown })?.ratings;
  if (!Array.isArray(ratings)) return false;
  for (const r of ratings as Record<string, unknown>[]) {
    const item = items.find((x) => x.id === Number(r?.id));
    if (!item) continue;
    item.c.ai = Object.fromEntries(categories.map((c) => [c, Math.max(0, Math.min(10, Number(r[c]) || 0))])) as Record<Category, number>;
    item.c.title = String(r.title ?? '').trim().replace(/^(funny|useful|quotable|hook)\s*[:–-]\s*/i, '');
    const reason = String(r.reason ?? '').trim();
    item.c.reason = reason.length >= REASON_CHARS ? `${reason.slice(0, reason.lastIndexOf(' '))}…` : reason;
  }
  return items.some((x) => x.c.ai);
}

// Sentence starts: after end punctuation or a pause. Auto captions have no punctuation, so the
// pause is what usually counts there.
function isSentenceStart(segments: Segment[], i: number): boolean {
  if (i === 0) return true;
  const prev = segments[i - 1];
  return SENTENCE_END.test(prev.text.trim()) || segments[i].start - prev.end >= 0.5;
}

function isSentenceEnd(segments: Segment[], i: number): boolean {
  if (i === segments.length - 1) return true;
  return SENTENCE_END.test(segments[i].text.trim()) || segments[i + 1].start - segments[i].end >= 0.5;
}

function closest(values: number[], target: number, back: number, forward: number): number | null {
  let best: number | null = null;
  for (const v of values) {
    if (v >= target - back && v <= target + forward && (best === null || Math.abs(v - target) < Math.abs(best - target))) best = v;
  }
  return best;
}

function snap(start: number, end: number, duration: number, segments: Segment[], cuts: number[]): { start: number; end: number } {
  const spoken = (i: number) => !REACTION.test(segments[i].text.trim());
  const starts = segments.flatMap((x, i) => (spoken(i) && isSentenceStart(segments, i) ? [x.start] : []));
  let s =
    closest(starts, start, REACH_BACK, SNAP) ??
    closest(starts, start, REACH_BACK * 2, SNAP * 2) ??
    closest(segments.map((x) => x.start), start, SNAP, SNAP) ??
    start;
  // A cut just before the first word opens on a clean shot without clipping speech.
  const cut = cuts.filter((c) => c <= s && s - c <= 1).at(-1) ?? (s === start ? closest(cuts, start, SNAP, SNAP) : null);
  if (cut !== null) s = Math.max(0, cut);

  const fits = (e: number) => e - s >= Math.min(MIN_CLIP, duration) && e - s <= MAX_CLIP;
  const ends = segments.flatMap((x, i) => (isSentenceEnd(segments, i) && fits(x.end) ? [x.end] : []));
  let e =
    closest(ends, end, REACH_BACK, SNAP) ??
    closest(ends, end, REACH_BACK * 2, SNAP * 3) ??
    closest(segments.map((x) => x.end).filter(fits), end, SNAP, SNAP) ??
    end;
  // A laugh or applause right after the last line belongs to the clip.
  const after = segments.find((x) => x.start >= e - 0.05 && x.start <= e + 0.5);
  if (after && !spoken(segments.indexOf(after)) && fits(after.end)) e = after.end;
  e = Math.min(duration, Math.max(e, s + Math.min(MIN_CLIP, duration)), s + MAX_CLIP);
  return { start: Math.round(s * 10) / 10, end: Math.round(e * 10) / 10 };
}

function describe(
  c: Candidate,
  start: number,
  end: number,
  tracks: Tracks,
  peaks: { startSeconds: number; endSeconds: number }[],
  chapters: Chapter[]
): string[] {
  const tags: string[] = [];
  const mentions = Math.round(sum(tracks.commentCount, start - 2, end + 2));
  if (mentions > 0) tags.push(`${mentions} comment mention${mentions === 1 ? '' : 's'}`);
  if (peaks.some((p) => p.startSeconds < end && p.endSeconds > start)) tags.push('replay peak');
  if (c.features.highlight > 0) tags.push('viewer highlight');
  if (c.features.laughter > 0) tags.push('laughter');
  if (c.features.applause > 0) tags.push('applause');
  if (sum(tracks.loudness, start, end) > 0) tags.push('loud');
  if (c.features.music > 0) tags.push('music');
  const chapter = chapters.find((ch) => ch.start >= start - 1 && ch.start <= start + 3 && !SKIP_CHAPTER.test(ch.title));
  if (chapter) tags.push(`chapter: ${chapter.title}`);
  return tags;
}

function fallbackTitle(c: Candidate, start: number, end: number, tags: string[], signals: Signals): string {
  const chapter = signals.chapters.find((ch) => ch.start <= (start + end) / 2 && ch.end > (start + end) / 2 && !SKIP_CHAPTER.test(ch.title));
  if (chapter) return chapter.title;
  const labels = new Map<string, number>();
  for (const s of signals.comments) if (s.label && s.time >= start - 2 && s.time <= end + 2) labels.set(s.label, (labels.get(s.label) ?? 0) + 1);
  const label = [...labels].sort((a, b) => b[1] - a[1])[0]?.[0];
  if (label) return LABEL_TITLES[label] ?? `Viewers: ${label}`;
  if (tags.includes('laughter')) return 'Big laugh';
  if (tags.includes('applause')) return 'Applause moment';
  if (tags.some((t) => t.includes('comment'))) return 'Viewers point here';
  if (tags.includes('viewer highlight')) return 'Viewers’ highlight';
  if (tags.includes('replay peak')) return 'Most replayed part';
  if (tags.includes('chat spike')) return 'Chat lit up';
  return `${LABELS[c.category]} moment`;
}

function fallbackReason(c: Candidate, tags: string[]): string {
  const f = c.features;
  const chapter = tags.find((t) => t.startsWith('chapter: '));
  const why = [
    f.laughter > 0 && 'the audience laughs',
    f.applause > 0 && 'it gets applause',
    f.commentsFunny > 0 && 'commenters call it funny',
    f.commentsHook + f.commentsQuote > 0 && 'commenters single it out',
    f.question > 0 && c.category === 'hook' && 'it opens on a question',
    chapter && `it starts the chapter “${chapter.slice('chapter: '.length)}”`,
    tags.includes('viewer highlight') && 'SponsorBlock viewers marked it as the highlight',
    tags.includes('replay peak') && 'viewers replay it most',
    tags.includes('chat spike') && 'the live chat peaks here',
    tags.some((t) => t.includes('comment')) && 'viewers timestamp it in comments',
    tags.includes('loud') && 'the energy peaks',
  ].filter((x): x is string => typeof x === 'string');
  if (why.length === 0) return 'Steady speech with no stronger signal nearby.';
  const text = why.slice(0, 3).join(', ');
  return `${text[0].toUpperCase()}${text.slice(1)}.`;
}
