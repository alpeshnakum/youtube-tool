import { rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { runFfmpeg } from './ffmpeg';
import type { JobControl, JobResult } from './jobs';
import { ensureSource } from './media';
import { HEIGHTS, createLimiter, isVideoId, makeTempDir } from './shared';
import { ClipError } from './ytdlp';

const MAX_KEYFRAMES = 5000;
const limit = createLimiter(1, 4, 'An export is already rendering. Try again when it finishes.');

export const FONTS_DIR = path.resolve(process.cwd(), 'public/fonts');

// Crop rectangle as fractions of the source frame, so it is independent of the source quality.
interface Crop {
  x: number;
  y: number;
  w: number;
  h: number;
}

// Auto-reframe path: crop top-left at time t (seconds from the clip start).
interface Keyframe {
  t: number;
  x: number;
  y: number;
}

export interface ExportRequest {
  videoId: string;
  height: number;
  start: number;
  end: number;
  crop: Crop;
  keyframes?: Keyframe[];
  output: { width: number; height: number };
  ass?: string;
}

const fraction = (n: unknown) => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 1;

export function validateExport(body: Partial<ExportRequest>): ExportRequest {
  const { videoId, height, start, end, crop, keyframes, output, ass } = body;
  if (!isVideoId(videoId)) throw new ClipError('Invalid video id.', 400);
  if (!HEIGHTS.includes(Number(height ?? 1080))) throw new ClipError('Invalid quality.', 400);
  if (typeof start !== 'number' || typeof end !== 'number' || !(start >= 0) || !(end > start)) {
    throw new ClipError('Invalid clip range.', 400);
  }
  if (!crop || ![crop.x, crop.y, crop.w, crop.h].every(fraction) || crop.w === 0 || crop.h === 0) {
    throw new ClipError('Invalid crop.', 400);
  }
  const side = (n: unknown) => Number.isInteger(n) && (n as number) >= 64 && (n as number) <= 3840 && (n as number) % 2 === 0;
  if (!output || !side(output.width) || !side(output.height)) {
    throw new ClipError('Invalid output size (even, 64–3840).', 400);
  }
  if (
    keyframes &&
    (!Array.isArray(keyframes) ||
      keyframes.length > MAX_KEYFRAMES ||
      !keyframes.every((k, i) => Number.isFinite(k.t) && fraction(k.x) && fraction(k.y) && (i === 0 || k.t >= keyframes[i - 1].t)))
  ) {
    throw new ClipError('Invalid reframe keyframes.', 400);
  }
  if (ass !== undefined && typeof ass !== 'string') throw new ClipError('Invalid captions.', 400);
  return { videoId, height: Number(height ?? 1080), start, end, crop, keyframes, output, ass };
}

// Piecewise-linear position over time as an ffmpeg expression, evaluated per frame by `crop`.
// The if() chain is split as a balanced tree: ffmpeg's parser rejects nesting deeper than ~100,
// which a linear chain hits at ~50s of 2-per-second keyframes.
function track(keyframes: Keyframe[], axis: 'x' | 'y', size: 'iw' | 'ih'): string {
  const hold = (k: Keyframe) => `${size}*${k[axis].toFixed(5)}`;
  const lerp = (a: Keyframe, b: Keyframe) => {
    const span = Math.max(0.001, b.t - a.t);
    return `${size}*(${a[axis].toFixed(5)}+(${(b[axis] - a[axis]).toFixed(5)})*(t-${a.t.toFixed(3)})/${span.toFixed(3)})`;
  };
  // Segment i spans keyframes[i]..keyframes[i+1]; before the first and after the last it holds.
  const tree = (lo: number, hi: number): string => {
    if (lo === hi) return lerp(keyframes[lo], keyframes[lo + 1]);
    const mid = (lo + hi) >> 1;
    return `if(lt(t,${keyframes[mid + 1].t.toFixed(3)}),${tree(lo, mid)},${tree(mid + 1, hi)})`;
  };
  if (keyframes.length === 1) return hold(keyframes[0]);
  const first = keyframes[0];
  const last = keyframes.at(-1)!;
  return `if(lt(t,${first.t.toFixed(3)}),${hold(first)},if(gte(t,${last.t.toFixed(3)}),${hold(last)},${tree(0, keyframes.length - 2)}))`;
}

const filterPath = (file: string) => file.replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'");

export function renderExport(req: ExportRequest, control: JobControl): Promise<JobResult> {
  control.stage('Waiting for the previous export');
  return limit(() => render(req, control));
}

async function render(req: ExportRequest, control: JobControl): Promise<JobResult> {
  control.stage('Downloading video');
  const source = await ensureSource(req.videoId, req.height, control.progress);

  const tempDir = await makeTempDir('export');
  const { crop, output } = req;
  const keyframes = req.keyframes?.length ? req.keyframes : null;
  const x = keyframes ? track(keyframes, 'x', 'iw') : `iw*${crop.x.toFixed(5)}`;
  const y = keyframes ? track(keyframes, 'y', 'ih') : `ih*${crop.y.toFixed(5)}`;

  const filters = [
    `crop=w=iw*${crop.w.toFixed(5)}:h=ih*${crop.h.toFixed(5)}:x='${x}':y='${y}'`,
    `scale=${output.width}:${output.height}:flags=lanczos`,
    'setsar=1',
  ];

  try {
    if (req.ass) {
      const assFile = path.join(tempDir, 'captions.ass');
      await writeFile(assFile, req.ass);
      // `ass` shapes complex scripts (Devanagari conjuncts, joined Arabic/Urdu); `subtitles` uses
      // libass's simple shaper and breaks them.
      filters.push(`ass='${filterPath(assFile)}':fontsdir='${filterPath(FONTS_DIR)}'`);
    }

    // Long reframe expressions go through a file: one argv string is capped at 128 KB on Linux.
    const filterFile = path.join(tempDir, 'filter.txt');
    await writeFile(filterFile, filters.join(','));

    const filename = `${req.videoId}_${output.width}x${output.height}.mp4`;
    const file = path.join(tempDir, filename);
    control.stage('Rendering');
    await runFfmpeg(
      [
        '-ss', String(req.start), '-to', String(req.end), '-i', source,
        '-filter_script:v', filterFile,
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p',
        '-c:a', 'aac', '-b:a', '192k',
        '-movflags', '+faststart',
        file,
      ],
      { durationSeconds: req.end - req.start, onProgress: control.progress }
    );
    return { file, filename, tempDir };
  } catch (error) {
    await rm(tempDir, { recursive: true, force: true });
    throw error;
  }
}
