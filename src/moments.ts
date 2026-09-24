import { MAX_CLIP, MIN_CLIP } from './shared';
import { ClipError } from './ytdlp';

const OLLAMA_URL = (process.env.OLLAMA_URL ?? 'http://127.0.0.1:11434').replace(/\/+$/, '');
export const OLLAMA_MODEL = process.env.OLLAMA_MODEL ?? 'qwen2.5:3b';

// Small models on CPU read ~100 tokens/s, so long transcripts are condensed to roughly this
// many characters (≈2.5k tokens) to keep a request around a minute.
const TRANSCRIPT_CHARS = 9000;
const MAX_LINES = 160;
const TIMEOUT_MS = 5 * 60_000;

export interface Segment {
  start: number;
  end: number;
  text: string;
}

export interface Peak {
  startSeconds: number;
  endSeconds: number;
  intensity: number;
}

export interface Pick {
  start: number;
  end: number;
  title: string;
  reason: string;
  score: number;
}

export async function ollamaStatus(): Promise<{ available: boolean; model: string; reason?: string }> {
  try {
    const response = await fetch(`${OLLAMA_URL}/api/tags`, { signal: AbortSignal.timeout(2000) });
    if (!response.ok) return { available: false, model: OLLAMA_MODEL, reason: 'Ollama did not answer.' };
    const { models = [] } = (await response.json()) as { models?: { name?: string; model?: string }[] };
    const installed = models.some((m) => [m.name, m.model].some((name) => name === OLLAMA_MODEL || name === `${OLLAMA_MODEL}:latest`));
    return installed
      ? { available: true, model: OLLAMA_MODEL }
      : { available: false, model: OLLAMA_MODEL, reason: `Model ${OLLAMA_MODEL} is not pulled.` };
  } catch {
    return { available: false, model: OLLAMA_MODEL, reason: 'Ollama is not running.' };
  }
}

export async function suggestMoments(
  duration: number,
  transcript: Segment[],
  peaks: Peak[],
  count: number,
  signal?: AbortSignal
): Promise<Pick[]> {
  const parsed = await ollamaJson(
    [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: userPrompt(duration, transcript, peaks, count) },
    ],
    PICKS_SCHEMA,
    signal
  );
  const raw = Array.isArray(parsed) ? parsed : (parsed as { picks?: unknown })?.picks;
  if (!Array.isArray(raw)) throw new ClipError('The AI model answered without picks. Try again.');
  return cleanPicks(raw, duration, count);
}

// With onText the answer streams in, so callers can show progress through a long generation.
export async function ollamaJson(
  messages: { role: string; content: string }[],
  format: object,
  signal?: AbortSignal,
  onText?: (text: string) => void
): Promise<unknown> {
  const body = {
    model: OLLAMA_MODEL,
    stream: Boolean(onText),
    format,
    options: { temperature: 0.3, num_ctx: 8192 },
    messages,
  };

  let response: Response;
  try {
    response = await fetch(`${OLLAMA_URL}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]) : AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    if (error instanceof Error && error.name === 'TimeoutError') throw new ClipError('The AI model took too long to answer.', 504);
    if (signal?.aborted) throw new ClipError('Cancelled.', 499);
    throw new ClipError(`Ollama is not running at ${OLLAMA_URL}. Start it, or run scripts/setup-ai.sh.`, 503);
  }

  if (!response.ok) {
    const data = (await response.json().catch(() => ({}))) as { error?: string };
    const missing = response.status === 404 && /not found/i.test(data.error ?? '');
    throw new ClipError(
      missing ? `Model ${OLLAMA_MODEL} is not pulled. Run scripts/setup-ai.sh.` : `Ollama: ${data.error ?? response.statusText}`,
      missing ? 503 : 502
    );
  }

  let content = '';
  try {
    if (onText && response.body) {
      let buffer = '';
      for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
        buffer += chunk;
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';
        for (const line of lines) {
          if (!line.trim()) continue;
          const part = JSON.parse(line) as { error?: string; message?: { content?: string } };
          if (part.error) throw new ClipError(`Ollama: ${part.error}`);
          content += part.message?.content ?? '';
        }
        onText(content);
      }
    } else {
      content = ((await response.json().catch(() => ({}))) as { message?: { content?: string } }).message?.content ?? '';
    }
  } catch (error) {
    if (error instanceof ClipError) throw error;
    if (error instanceof Error && error.name === 'TimeoutError') throw new ClipError('The AI model took too long to answer.', 504);
    if (signal?.aborted) throw new ClipError('Cancelled.', 499);
    throw new ClipError('The AI model stopped answering. Try again.');
  }

  try {
    return JSON.parse(content);
  } catch {
    throw new ClipError('The AI model answered with invalid JSON. Try again.');
  }
}

const SYSTEM_PROMPT = `You find the best moments in a long video to cut into short vertical clips (YouTube Shorts, Reels, TikTok).
A good clip stands on its own: it opens with a hook in the first seconds, keeps one clear topic, and ends on a payoff, punchline or complete thought — never mid-sentence.
Each clip is ${MIN_CLIP} to ${MAX_CLIP} seconds long (30-60 is ideal) and covers the whole moment: setup and payoff. Clips must not overlap. Skip intros, outros and channel housekeeping.
Times are in seconds from the start of the video; start and end should fall on transcript line boundaries.
Title: a catchy on-screen title of at most 8 words in your own words, not copied from the transcript. Reason: one short sentence on why it works. Score: 0-100, how likely it is to perform well as a short.
Answer with JSON only: {"picks":[{"start":0,"end":0,"title":"","reason":"","score":0}]}`;

const PICKS_SCHEMA = {
  type: 'object',
  properties: {
    picks: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          start: { type: 'number' },
          end: { type: 'number' },
          title: { type: 'string' },
          reason: { type: 'string' },
          score: { type: 'number' },
        },
        required: ['start', 'end', 'title', 'reason', 'score'],
      },
    },
  },
  required: ['picks'],
};

function userPrompt(duration: number, transcript: Segment[], peaks: Peak[], count: number): string {
  const parts = [`Video length: ${Math.round(duration)} seconds. Suggest the ${count} best clips.`];
  if (peaks.length > 0) {
    parts.push(
      'Most replayed parts (real YouTube audience replay data — a strong signal that viewers found these moments worth rewatching; prefer clips that include them when the transcript supports it):\n' +
        peaks.map((p) => `- ${Math.round(p.startSeconds)}-${Math.round(p.endSeconds)} (replay intensity ${p.intensity.toFixed(2)})`).join('\n')
    );
  }
  parts.push(`Transcript, one line per stretch as "start-end: text":\n${condense(transcript)}`);
  return parts.join('\n\n');
}

function condense(transcript: Segment[]): string {
  const sorted = [...transcript].sort((a, b) => a.start - b.start);
  const span = sorted.at(-1)!.end - sorted[0].start;
  const blockSeconds = Math.max(0, span / MAX_LINES);
  const blocks: Segment[] = [];
  for (const segment of sorted) {
    const last = blocks.at(-1);
    if (last && segment.start - last.start < blockSeconds) {
      last.end = Math.max(last.end, segment.end);
      last.text += ` ${segment.text}`;
    } else {
      blocks.push({ ...segment });
    }
  }
  const perLine = Math.max(40, Math.floor(TRANSCRIPT_CHARS / blocks.length));
  return blocks
    .map((b) => {
      const text = b.text.replace(/\s+/g, ' ').trim();
      return `${Math.round(b.start)}-${Math.round(b.end)}: ${text.length > perLine ? `${text.slice(0, perLine - 1)}…` : text}`;
    })
    .join('\n');
}

function cleanPicks(raw: unknown[], duration: number, count: number): Pick[] {
  const picks: Pick[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const p = item as Record<string, unknown>;
    let start = seconds(p.start);
    let end = seconds(p.end);
    if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
    if (end < start) [start, end] = [end, start];
    if (start >= duration) continue;
    start = Math.max(0, Math.min(start, duration - MIN_CLIP));
    end = Math.min(duration, Math.max(end, start + MIN_CLIP), start + MAX_CLIP);
    if (end - start < Math.min(MIN_CLIP, duration)) continue;

    let score = Number(p.score);
    if (!Number.isFinite(score)) score = 0;
    if (score > 0 && score <= 1) score *= 100;
    picks.push({
      start: Math.round(start * 10) / 10,
      end: Math.round(end * 10) / 10,
      title: String(p.title ?? '').trim().slice(0, 80) || 'Untitled moment',
      reason: String(p.reason ?? '').trim().slice(0, 240),
      score: Math.round(Math.max(0, Math.min(100, score))),
    });
  }

  const kept: Pick[] = [];
  for (const pick of picks.sort((a, b) => b.score - a.score)) {
    if (kept.every((k) => pick.end <= k.start || pick.start >= k.end)) kept.push(pick);
  }
  return kept.slice(0, count);
}

// Small models sometimes answer "1:23" instead of 83.
function seconds(value: unknown): number {
  if (typeof value === 'number') return value;
  if (typeof value !== 'string' || !value.trim()) return NaN;
  const parts = value.trim().split(':').map(Number);
  if (parts.length > 3 || parts.some((n) => !Number.isFinite(n))) return NaN;
  return parts.reduce((total, n) => total * 60 + n, 0);
}

export interface ClipMeta {
  title: string;
  description: string;
  hashtags: string[];
}

const META_PROMPT = `You write the upload text for one short vertical clip (YouTube Shorts, Reels, TikTok) cut from a longer video.
Title: at most 60 characters, a hook that makes people want to watch, true to what is said; no quotes, no hashtags.
Description: one or two sentences, at most 200 characters, saying what the viewer gets from the clip.
Hashtags: 3 to 6, lowercase, no spaces, specific to the topic first, then broad ones; each starts with #.
Write in the language of the transcript.`;

const META_SCHEMA = {
  type: 'object',
  properties: {
    title: { type: 'string', maxLength: 80 },
    description: { type: 'string', maxLength: 260 },
    hashtags: { type: 'array', items: { type: 'string' }, maxItems: 8 },
  },
  required: ['title', 'description', 'hashtags'],
};

const META_CHARS = 3000;

export async function clipMeta(videoTitle: string, text: string, signal?: AbortSignal): Promise<ClipMeta> {
  const transcript = text.length > META_CHARS ? `${text.slice(0, META_CHARS / 2)} … ${text.slice(-META_CHARS / 2)}` : text;
  const parsed = (await ollamaJson(
    [
      { role: 'system', content: META_PROMPT },
      { role: 'user', content: `Full video: ${videoTitle || 'unknown'}\n\nClip transcript:\n${transcript}` },
    ],
    META_SCHEMA,
    signal
  )) as Partial<Record<keyof ClipMeta, unknown>>;
  const hashtags = (Array.isArray(parsed.hashtags) ? parsed.hashtags : [])
    .map((tag) => `#${String(tag).toLowerCase().replace(/[^\p{L}\p{N}_]/gu, '')}`)
    .filter((tag) => tag.length > 1);
  return {
    title: String(parsed.title ?? '').replace(/#\S+/g, '').replace(/^["“']|["”']$/g, '').trim().slice(0, 100),
    description: String(parsed.description ?? '').trim().slice(0, 300),
    hashtags: [...new Set(hashtags)].slice(0, 8),
  };
}

// Caption translation stays on scripts the bundled fonts cover (Latin, Devanagari, Gujarati, Urdu).
export const TRANSLATE_TO: Record<string, string> = {
  en: 'English',
  es: 'Spanish',
  pt: 'Portuguese',
  fr: 'French',
  de: 'German',
  it: 'Italian',
  id: 'Indonesian',
  tr: 'Turkish',
  hi: 'Hindi (Devanagari script)',
  gu: 'Gujarati (Gujarati script)',
  ur: 'Urdu (Arabic script)',
};

const CHUNK_LINES = 25;

// Line by line, so every caption keeps its own timing. The small model sometimes answers out of
// order, so each line comes back with its number and is put back in place by it.
export async function translateLines(lines: string[], target: string, onProgress: (f: number) => void, signal: AbortSignal): Promise<string[]> {
  const language = TRANSLATE_TO[target];
  const out: string[] = [];
  for (let i = 0; i < lines.length; i += CHUNK_LINES) {
    const chunk = lines.slice(i, i + CHUNK_LINES);
    const parsed = (await ollamaJson(
      [
        {
          role: 'system',
          content: `You are a professional subtitle translator. Translate video captions into ${language}. Output ${language} only, in its native script, in a casual spoken tone, about as short as the original. Never merge, split or skip lines.`,
        },
        {
          role: 'user',
          content: `Translate each of these ${chunk.length} caption lines into ${language}, keeping each line's number:\n${chunk.map((line, j) => `${j + 1}. ${line}`).join('\n')}`,
        },
      ],
      {
        type: 'object',
        properties: {
          lines: {
            type: 'array',
            minItems: chunk.length,
            maxItems: chunk.length,
            items: { type: 'object', properties: { n: { type: 'integer' }, text: { type: 'string' } }, required: ['n', 'text'] },
          },
        },
        required: ['lines'],
      },
      signal
    )) as { lines?: { n?: unknown; text?: unknown }[] };
    const byNumber = new Map<number, string>();
    for (const item of Array.isArray(parsed.lines) ? parsed.lines : []) {
      const text = String(item?.text ?? '').replace(/^\s*\d+[.)]\s*/, '').trim();
      if (Number.isInteger(item?.n) && text) byNumber.set(Number(item.n), text);
    }
    // A line the model dropped keeps its original words rather than shifting the rest.
    out.push(...chunk.map((line, j) => byNumber.get(j + 1) ?? line));
    onProgress(out.length / lines.length);
  }
  return out;
}
