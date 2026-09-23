import { rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { probeDuration, runFfmpeg } from './ffmpeg';
import { MEDIA_DIR, anySource, touchMedia } from './media';
import { createLimiter, exists, makeTempDir } from './shared';
import { ClipError } from './ytdlp';

const FRAME_HEIGHT = 160;
// Seeking costs about one GOP decode per frame, decoding the whole span costs per second of
// video; at 360p they break even around one frame every ~6s.
const SEEK_MIN_STEP = 5;

const limit = createLimiter(2, 32, 'Too many filmstrips are rendering. Try again in a moment.');
const inFlight = new Map<string, Promise<string>>();
const durations = new Map<string, Promise<number>>();

export interface FilmstripRequest {
  videoId: string;
  height?: number;
  start: number;
  end: number;
  count: number;
}

export function filmstrip(req: FilmstripRequest): Promise<string> {
  const file = path.join(MEDIA_DIR, req.videoId, `filmstrip_${req.start}_${req.end}_${req.count}.jpg`);
  let pending = inFlight.get(file);
  if (!pending) {
    pending = build(file, req).finally(() => inFlight.delete(file));
    inFlight.set(file, pending);
  }
  return pending;
}

function durationOf(file: string): Promise<number> {
  let duration = durations.get(file);
  if (!duration) {
    duration = probeDuration(file);
    duration.catch(() => durations.delete(file));
    durations.set(file, duration);
  }
  return duration;
}

async function build(file: string, req: FilmstripRequest): Promise<string> {
  if (await exists(file)) {
    touchMedia(path.relative(MEDIA_DIR, file));
    return file;
  }
  const source = await anySource(req.videoId, req.height);
  const end = Math.min(req.end, (await durationOf(source)) - 0.05);
  if (!(end > req.start)) throw new ClipError('That range is outside the video.', 400);
  const { start, count } = req;
  const step = (end - start) / count;
  const scale = `scale=-2:${FRAME_HEIGHT}`;

  let args: string[];
  if (step >= SEEK_MIN_STEP) {
    const times = Array.from({ length: count }, (_, i) => start + (i + 0.5) * step);
    const scaled = times.map((_, i) => `[${i}:v]${scale}[f${i}]`).join(';');
    const graph = count === 1 ? `[0:v]${scale}` : `${scaled};${times.map((_, i) => `[f${i}]`).join('')}hstack=inputs=${count}`;
    // One decoder thread per input: with dozens of inputs, thread start-up dominates otherwise.
    args = [...times.flatMap((t) => ['-threads', '1', '-ss', t.toFixed(3), '-i', source]), '-filter_complex', graph];
  } else {
    args = ['-ss', (start + step / 2).toFixed(3), '-to', end.toFixed(3), '-i', source, '-an', '-vf', `fps=1/${step.toFixed(5)},${scale},tile=${count}x1`];
  }

  const tempDir = await makeTempDir('filmstrip');
  try {
    const out = path.join(tempDir, 'strip.jpg');
    await limit(() => runFfmpeg([...args, '-frames:v', '1', '-q:v', '4', out], { timeoutMs: 60_000 }));
    await rename(out, file);
    return file;
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}
