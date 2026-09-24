import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { type SpeechPoint, assetPath, readAssetSync, speechCurve } from './audio';
import { FFMPEG, probeFps, runFfmpeg } from './ffmpeg';
import type { JobControl, JobResult } from './jobs';
import { ensureAudio, ensureSource } from './media';
import { HEIGHTS, createLimiter, exists, isVideoId, makeTempDir } from './shared';
import { writeZip } from './zip';
import { lutExists, lutPath } from './luts';
import { imageExists, imagePath } from './images';
import { ClipError, cancelled } from './ytdlp';

const MAX_KEYFRAMES = 5000;
// Shorts, Reels and TikTok play back around -14 LUFS; quieter uploads sound weak next to others.
const LOUDNESS = 'I=-14:TP=-1.5:LRA=11';
// x264 settings per export quality: high for uploading, small for chat apps and quick shares.
const QUALITY = {
  high: { preset: 'medium', crf: '18', audio: '192k' },
  standard: { preset: 'veryfast', crf: '20', audio: '192k' },
  small: { preset: 'veryfast', crf: '27', audio: '128k' },
} as const;
type Quality = keyof typeof QUALITY;
const MAX_TRACKS = 8;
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

interface AudioTrack {
  assetId: string;
  // Seconds from the clip start.
  start: number;
  trimStart: number;
  duration: number;
  volumeDb: number;
  fadeIn: number;
  fadeOut: number;
  // How far the track drops while the original audio speaks; 0 = no ducking.
  duckDb: number;
}

interface AudioMix {
  // clean: the voice clean-up chain (CLEAN_VOICE) on the video's own sound.
  original: { volumeDb: number; muted: boolean; clean?: boolean };
  tracks: AudioTrack[];
}

// Colour grade from the page: a 3×3 matrix (rows R, G, B) and a contrast slope around mid-grey,
// the same numbers its preview filter uses, then an optional .cube LUT.
interface Grade {
  matrix: number[];
  contrast: number;
  lut?: string;
}

// An image drawn over the picture (under the captions), placed in output pixels by the page:
// an uploaded image id or "sticker:<code>" for a bundled emoji; start/end (clip time) limit it.
interface Logo {
  image: string;
  x: number;
  y: number;
  width: number;
  opacity: number;
  start?: number;
  end?: number;
}

const STICKERS_DIR = path.resolve(process.cwd(), 'public/stickers');
const stickerFile = (image: string) => /^sticker:[0-9a-f]{2,6}$/.test(image) ? path.join(STICKERS_DIR, `${image.slice(8)}.png`) : null;
const overlayFile = (image: string) => stickerFile(image) ?? imagePath(image);
const overlayExists = (image: unknown) => typeof image === 'string' && (stickerFile(image) ? existsSync(stickerFile(image)!) : imageExists(image));

// A punch-in: the picture zooms by `s` around the crop centre from t for d seconds (clip time).
interface Punch {
  t: number;
  d: number;
  s: number;
}

// A stretch removed from the finished clip (clip time), for jump cuts.
interface Cut {
  start: number;
  end: number;
}

// Two-person layout: two crops (fractions of the source) stacked, each half the output height.
interface Split {
  top: Crop;
  bottom: Crop;
}

// Person cut-out: everything the segmenter doesn't see as a person is blurred or painted over.
interface Background {
  mode: 'blur' | 'color';
  color: string;
  // Blur radius as a fraction of the output width.
  blur: number;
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
  audio?: AudioMix;
  normalize: boolean;
  quality: Quality;
  // null keeps the source frame rate.
  fps: 30 | 60 | null;
  filename: string;
  grade?: Grade;
  logos?: Logo[];
  // A cover or thumbnail: one PNG of the frame at this time (absolute seconds) instead of a video.
  still?: number;
  punches?: Punch[];
  cuts?: Cut[];
  split?: Split;
  background?: Background;
}

const fraction = (n: unknown) => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 1;
const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
const decibels = (n: unknown): n is number => finite(n) && n >= -60 && n <= 12;

function validateAudio(audio: Partial<AudioMix>): AudioMix {
  const { original, tracks } = audio ?? {};
  if (
    !original ||
    !decibels(original.volumeDb) ||
    typeof original.muted !== 'boolean' ||
    (original.clean !== undefined && typeof original.clean !== 'boolean') ||
    !Array.isArray(tracks) ||
    tracks.length > MAX_TRACKS
  ) {
    throw new ClipError('Invalid audio mix.', 400);
  }
  return {
    original: { volumeDb: original.volumeDb, muted: original.muted, clean: original.clean === true },
    tracks: tracks.map((t: AudioTrack) => {
      const asset = readAssetSync(t?.assetId);
      if (!asset) throw new ClipError('An audio track refers to a missing file.', 400);
      const { start, trimStart, duration, volumeDb, fadeIn, fadeOut, duckDb = 0 } = t;
      if (
        ![start, trimStart, duration, fadeIn, fadeOut].every(finite) ||
        !decibels(volumeDb) ||
        start < 0 ||
        fadeIn < 0 ||
        fadeOut < 0 ||
        !(duration > 0) ||
        !(trimStart >= 0 && trimStart < asset.duration) ||
        !(finite(duckDb) && duckDb <= 0 && duckDb >= -40)
      ) {
        throw new ClipError('Invalid audio track.', 400);
      }
      return { assetId: asset.assetId, start, trimStart, duration: Math.min(duration, asset.duration - trimStart), volumeDb, fadeIn, fadeOut, duckDb };
    }),
  };
}

export function validateExport(body: Partial<ExportRequest>): ExportRequest {
  const { videoId, height, start, end, crop, keyframes, output, ass, audio, normalize = true, quality = 'standard', fps = null, filename, grade, logos, still, punches, cuts, split, background } = body;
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
  if (typeof normalize !== 'boolean') throw new ClipError('Invalid loudness setting.', 400);
  if (!Object.hasOwn(QUALITY, quality)) throw new ClipError('Invalid quality preset.', 400);
  if (fps !== null && fps !== 30 && fps !== 60) throw new ClipError('Invalid frame rate.', 400);
  if (filename !== undefined && typeof filename !== 'string') throw new ClipError('Invalid file name.', 400);
  if (
    grade !== undefined &&
    (!Array.isArray(grade.matrix) ||
      grade.matrix.length !== 9 ||
      !grade.matrix.every((n) => finite(n) && Math.abs(n) <= 4) ||
      !(finite(grade.contrast) && grade.contrast >= 0 && grade.contrast <= 4) ||
      (grade.lut !== undefined && !lutExists(grade.lut)))
  ) {
    throw new ClipError('Invalid colour settings.', 400);
  }
  if (
    logos !== undefined &&
    (!Array.isArray(logos) ||
      logos.length > 60 ||
      !logos.every(
        (l) =>
          overlayExists(l?.image) &&
          [l.x, l.y].every(finite) &&
          Number.isInteger(l.width) &&
          l.width >= 2 &&
          l.width <= 3840 &&
          finite(l.opacity) &&
          l.opacity >= 0 &&
          l.opacity <= 1 &&
          (l.start === undefined || (finite(l.start) && finite(l.end) && l.end > l.start))
      ))
  ) {
    throw new ClipError('Invalid logo.', 400);
  }
  if (still !== undefined && !(finite(still) && still >= start && still <= end)) throw new ClipError('Invalid cover time.', 400);
  if (
    punches !== undefined &&
    (!Array.isArray(punches) || punches.length > 60 || !punches.every((p) => [p?.t, p?.d, p?.s].every(finite) && p.t >= 0 && p.d > 0 && p.s >= 1 && p.s <= 2))
  ) {
    throw new ClipError('Invalid zooms.', 400);
  }
  if (
    background !== undefined &&
    (!['blur', 'color'].includes(background?.mode) || typeof background.color !== 'string' || !/^#[0-9a-f]{6}$/i.test(background.color) || !(finite(background.blur) && background.blur > 0 && background.blur <= 0.2))
  ) {
    throw new ClipError('Invalid background.', 400);
  }
  const cropOk = (c: Crop | undefined) => Boolean(c) && [c!.x, c!.y, c!.w, c!.h].every(fraction) && c!.w > 0 && c!.h > 0;
  if (split !== undefined && !(cropOk(split?.top) && cropOk(split?.bottom))) throw new ClipError('Invalid split layout.', 400);
  const length = end - start;
  if (
    cuts !== undefined &&
    (!Array.isArray(cuts) || cuts.length > 2000 || !cuts.every((c) => [c?.start, c?.end].every(finite) && c.start >= 0 && c.end > c.start && c.start < length))
  ) {
    throw new ClipError('Invalid cuts.', 400);
  }
  return {
    videoId,
    height: Number(height ?? 1080),
    start,
    end,
    crop,
    keyframes,
    output,
    ass,
    audio: audio === undefined ? undefined : validateAudio(audio),
    normalize,
    quality,
    fps,
    grade,
    logos,
    still,
    punches: punches?.length ? punches : undefined,
    cuts: cuts?.length ? mergeCuts(cuts, length) : undefined,
    split,
    background,
    filename: (safeFilename(filename) ?? `${videoId}_${output.width}x${output.height}.mp4`).replace(/\.mp4$/, still === undefined ? '.mp4' : '.png'),
  };
}

// A name the page suggests (title, times, size), kept to characters every file system accepts.
function safeFilename(name: string | undefined): string | null {
  const base = (name ?? '')
    .normalize('NFC')
    .replace(/\.mp4$/i, '')
    .replace(/[\\/:*?"<>|\x00-\x1f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
    .slice(0, 120)
    .trim();
  return base ? `${base}.mp4` : null;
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

// Voice clean-up: rumble below 80 Hz off, then non-local-means denoising (fans, hiss, room tone).
// Built into ffmpeg, so there is no model to download. On a talk with pink noise added it took the
// noise down ~23 dB and kept the speech level, where afftdn managed 5 dB; it runs ~10× real time
// and delays the sound by 8 ms.
export const CLEAN_VOICE = 'highpass=f=80,anlmdn=s=7:p=0.002:r=0.006';

// Sorted, overlapping or touching cuts joined, clamped to the clip.
function mergeCuts(cuts: Cut[], length: number): Cut[] {
  const merged: Cut[] = [];
  for (const c of [...cuts].sort((a, b) => a.start - b.start)) {
    const cut = { start: Math.max(0, c.start), end: Math.min(length, c.end) };
    const last = merged.at(-1);
    if (last && cut.start <= last.end + 0.01) last.end = Math.max(last.end, cut.end);
    else if (cut.end > cut.start) merged.push(cut);
  }
  return merged;
}

// What is left of the clip between the cuts.
function keptSpans(cuts: Cut[], length: number): Cut[] {
  const kept: Cut[] = [];
  let from = 0;
  for (const c of cuts) {
    if (c.start > from) kept.push({ start: from, end: c.start });
    from = Math.max(from, c.end);
  }
  if (from < length) kept.push({ start: from, end: length });
  return kept.filter((k) => k.end - k.start > 0.01);
}

// Ducked gain over clip time t: piecewise linear through the speech points, split as a balanced
// if() tree like the reframe track.
function duckGain(points: SpeechPoint[], duckDb: number): string {
  const depth = 1 - 10 ** (duckDb / 20);
  const gain = (p: SpeechPoint) => (1 - p.s * depth).toFixed(4);
  const lerp = (a: SpeechPoint, b: SpeechPoint) =>
    `${gain(a)}+(${(Number(gain(b)) - Number(gain(a))).toFixed(4)})*(t-${a.t.toFixed(3)})/${Math.max(0.001, b.t - a.t).toFixed(3)}`;
  const tree = (lo: number, hi: number): string => {
    if (lo === hi) return lerp(points[lo], points[lo + 1]);
    const mid = (lo + hi) >> 1;
    return `if(lt(t,${points[mid + 1].t.toFixed(3)}),${tree(lo, mid)},${tree(mid + 1, hi)})`;
  };
  if (points.length < 2) return points.length ? gain(points[0]) : '1';
  return `if(gte(t,${points.at(-1)!.t.toFixed(3)}),${gain(points.at(-1)!)},${tree(0, points.length - 2)})`;
}

// Input 0 is the clip; track i is input i + 1. Delayed tracks start at a later pts rather than
// with leading silence, so a silent bed of exactly the clip length anchors the mix and sets its length.
function audioGraph({ original, tracks }: AudioMix, length: number, out: string, speech: SpeechPoint[]): string {
  const chains = [`anullsrc=r=48000:cl=stereo,atrim=duration=${length.toFixed(3)}[bed]`];
  const labels = ['[bed]'];
  if (!original.muted) {
    chains.push(`[0:a]${original.clean ? `${CLEAN_VOICE},` : ''}volume=${original.volumeDb}dB[a0]`);
    labels.push('[a0]');
  }
  tracks.forEach((t, i) => {
    const fadeIn = Math.min(t.fadeIn, t.duration);
    const fadeOut = Math.min(t.fadeOut, t.duration);
    chains.push(
      [
        `[${i + 1}:a]atrim=start=${t.trimStart.toFixed(3)}:duration=${t.duration.toFixed(3)}`,
        'asetpts=PTS-STARTPTS',
        ...(fadeIn > 0 ? [`afade=t=in:st=0:d=${fadeIn.toFixed(3)}`] : []),
        ...(fadeOut > 0 ? [`afade=t=out:st=${(t.duration - fadeOut).toFixed(3)}:d=${fadeOut.toFixed(3)}`] : []),
        `volume=${t.volumeDb}dB`,
        `adelay=delays=${Math.round(t.start * 1000)}:all=1`,
        // After adelay the track's timestamps are clip time, the time base of the speech points.
        ...(t.duckDb < 0 && !original.muted && speech.length ? [`volume='${duckGain(speech, t.duckDb)}':eval=frame`] : []),
      ].join(',') + `[t${i}]`
    );
    labels.push(`[t${i}]`);
  });
  chains.push(`${labels.join('')}amix=inputs=${labels.length}:normalize=0:duration=first[${out}]`);
  return chains.join(';');
}

// colorchannelmixer takes coefficients from -2 to 2, and strong settings (bright + saturated +
// warm) go past that; the mixer then gets the matrix divided by a gain that lutrgb multiplies back,
// clamping at white first, as the preview's filter does, before the contrast.
function gradeFilters({ matrix, contrast, lut }: Grade): string[] {
  const n = (v: number) => v.toFixed(5);
  const gain = Math.max(1, ...matrix.map((v) => Math.abs(v) / 2));
  const m = matrix.map((v) => v / gain);
  const slope = (channel: string) => `${channel}='clip((min(val*${n(gain)},255)-127.5)*${n(contrast)}+127.5,0,255)'`;
  return [
    `colorchannelmixer=rr=${n(m[0])}:rg=${n(m[1])}:rb=${n(m[2])}:gr=${n(m[3])}:gg=${n(m[4])}:gb=${n(m[5])}:br=${n(m[6])}:bg=${n(m[7])}:bb=${n(m[8])}`,
    ...(contrast !== 1 || gain > 1 ? [`lutrgb=${['r', 'g', 'b'].map(slope).join(':')}`] : []),
    ...(lut ? [`lut3d=file='${filterPath(lutPath(lut))}':interp=trilinear`] : []),
  ];
}

const SEGMENT_PYTHON = path.resolve(process.cwd(), '.tools/audio-events/bin/python');
const SEGMENT_SCRIPT = path.resolve(process.cwd(), 'scripts/segment.py');
const SEGMENT_MODEL = path.resolve(process.cwd(), 'public/models/selfie_segmenter.tflite');
const MASK = 256;

// Person masks for the clip as it will look (same crop, zoom, split and grade), from MediaPipe's
// selfie segmenter on LiteRT: frames go in letterboxed to 256×256 and come back as a lossless gray
// video with one mask per frame; `box` is the crop that undoes the letterbox.
async function personMask(inputs: string[], filters: string[], output: { width: number; height: number }, still: boolean, tempDir: string, control: JobControl): Promise<{ file: string; box: string }> {
  if (!(await exists(SEGMENT_PYTHON))) throw new ClipError('Background removal needs scripts/setup-audio-events.sh (LiteRT).', 503);
  const fw = output.width >= output.height ? MASK : Math.max(2, Math.round((MASK * output.width) / output.height / 2) * 2);
  const fh = output.width >= output.height ? Math.max(2, Math.round((MASK * output.height) / output.width / 2) * 2) : MASK;
  const px = (MASK - fw) / 2;
  const py = (MASK - fh) / 2;
  const file = path.join(tempDir, 'mask.mkv');
  const fps = /fps=([\d.]+)/.exec(filters.join(','))?.[1] ?? String(await probeFps(inputs[inputs.indexOf('-i') + 1]));
  // A file, like the main graph: reframe expressions can outgrow one argv string.
  const script = path.join(tempDir, 'mask-filter.txt');
  await writeFile(script, `${filters.join(',')},scale=${fw}:${fh},pad=${MASK}:${MASK}:${px}:${py}`);
  await new Promise<void>((resolve, reject) => {
    const decode = spawn(FFMPEG, ['-v', 'error', ...inputs, '-map', '0:v', '-filter_script:v', script, ...(still ? ['-frames:v', '1'] : []), '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], {
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const segment = spawn(SEGMENT_PYTHON, [SEGMENT_SCRIPT, SEGMENT_MODEL], { stdio: ['pipe', 'pipe', 'ignore'] });
    const encode = spawn(FFMPEG, ['-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'gray', '-s', `${MASK}x${MASK}`, '-r', fps, '-i', '-', '-c:v', 'ffv1', file], { stdio: ['pipe', 'ignore', 'pipe'] });
    decode.stdout.pipe(segment.stdin);
    segment.stdout.pipe(encode.stdin);
    const stop = () => [decode, segment, encode].forEach((p) => p.kill('SIGKILL'));
    control.signal.addEventListener('abort', stop, { once: true });
    let err = '';
    encode.stderr.on('data', (chunk) => (err = (err + chunk).slice(-1000)));
    encode.on('close', (code) => {
      control.signal.removeEventListener('abort', stop);
      if (control.signal.aborted) reject(cancelled());
      else if (code === 0) resolve();
      else reject(new ClipError(`Finding the person failed: ${err.trim() || code}`));
    });
  });
  return { file, box: `${fw}:${fh}:${px}:${py}` };
}

// First pass of loudnorm: measures the finished mix so the second pass can apply one linear gain
// (single-pass loudnorm rides the level up and down through the clip).
async function measureLoudness(inputs: string[], mix: string, length: number, control: JobControl): Promise<string | null> {
  let stderr = '';
  await runFfmpeg([...inputs, '-filter_complex', `${mix};[mix]loudnorm=${LOUDNESS}:print_format=json[out]`, '-map', '[out]', '-f', 'null', '-'], {
    durationSeconds: length,
    onProgress: control.progress,
    onStderr: (text) => (stderr = (stderr + text).slice(-8000)),
    signal: control.signal,
  });
  const json = stderr.slice(stderr.lastIndexOf('{'), stderr.lastIndexOf('}') + 1);
  const m = JSON.parse(json) as Record<string, string>;
  // Silence (a muted original with no music) has nothing to normalise.
  if (!(Number(m.input_i) > -70)) return null;
  return `loudnorm=${LOUDNESS}:measured_I=${m.input_i}:measured_TP=${m.input_tp}:measured_LRA=${m.input_lra}:measured_thresh=${m.input_thresh}:offset=${m.target_offset}:linear=true,aresample=48000`;
}

const filterPath = (file: string) => file.replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'");

export function renderExport(req: ExportRequest, control: JobControl): Promise<JobResult> {
  control.stage('Waiting for the previous export');
  return limit(() => render(req, control), control.signal);
}

const MAX_BATCH = 20;

export function validateBatch(body: { exports?: unknown; name?: unknown }): { exports: ExportRequest[]; name: string } {
  const list = body.exports;
  if (!Array.isArray(list) || list.length === 0 || list.length > MAX_BATCH) throw new ClipError(`Send 1 to ${MAX_BATCH} clips.`, 400);
  const exports = list.map((item) => validateExport(item ?? {}));
  const name = (safeFilename(typeof body.name === 'string' ? body.name : undefined) ?? 'clips.mp4').replace(/\.mp4$/, '.zip');
  return { exports, name };
}

// Several clips in one job, rendered one after another, handed over as one ZIP.
export function renderBatch({ exports, name }: { exports: ExportRequest[]; name: string }, control: JobControl): Promise<JobResult> {
  control.stage('Waiting for the previous export');
  return limit(async () => {
    const rendered: JobResult[] = [];
    try {
      for (const [i, req] of exports.entries()) {
        const clip: JobControl = {
          stage: (stage) => control.stage(`Clip ${i + 1}/${exports.length} · ${stage}`),
          progress: (f) => control.progress(f),
          signal: control.signal,
        };
        rendered.push(await render(req, clip));
      }
      control.stage('Packing the ZIP');
      const tempDir = await makeTempDir('batch');
      const file = path.join(tempDir, 'clips.zip');
      // Two picks can share a title; the ZIP needs distinct names.
      const seen = new Map<string, number>();
      const entries = rendered.map((r) => {
        const n = (seen.get(r.filename) ?? 0) + 1;
        seen.set(r.filename, n);
        return { name: n > 1 ? r.filename.replace(/\.mp4$/, ` (${n}).mp4`) : r.filename, file: r.file };
      });
      await writeZip(file, entries);
      return { file, filename: name, tempDir };
    } finally {
      await Promise.all(rendered.map((r) => r.tempDir && rm(r.tempDir, { recursive: true, force: true })));
    }
  }, control.signal);
}

async function render(req: ExportRequest, control: JobControl): Promise<JobResult> {
  control.stage('Downloading video');
  const source = await ensureSource(req.videoId, req.height, control.progress, control.signal);

  const tempDir = await makeTempDir('export');
  const { crop, output } = req;
  const keyframes = req.keyframes?.length ? req.keyframes : null;
  const x = keyframes ? track(keyframes, 'x', 'iw') : `iw*${crop.x.toFixed(5)}`;
  const y = keyframes ? track(keyframes, 'y', 'ih') : `ih*${crop.y.toFixed(5)}`;

  // Punch-ins zoom the cropped picture around its centre, the way the preview shrinks the crop.
  // zoompan's own scaler also brings it to the output size; it emits frames at the rate it is
  // given, so that is the source's (or the chosen) rate.
  // A still only needs the zoom in force at its own time.
  const at = req.still === undefined ? null : req.still - req.start;
  const punches = (req.punches ?? []).filter((p) => at === null || (at >= p.t && at < p.t + p.d));
  const z = at === null ? `${punches.map((p) => `if(between(it,${p.t.toFixed(3)},${(p.t + p.d).toFixed(3)}),${p.s.toFixed(3)},`).join('')}1${')'.repeat(punches.length)}` : punches[0]?.s.toFixed(3);
  const zoom = punches.length
    ? `zoompan=z='${z}':x='iw/2-iw/zoom/2':y='ih/2-ih/zoom/2':d=1:s=${output.width}x${output.height}:fps=${req.fps ?? (await probeFps(source))}`
    : `scale=${output.width}:${output.height}:flags=lanczos`;
  // The split layout stacks two fixed crops, each scaled to half the output height.
  const half = Math.round(output.height / 4) * 2;
  const part = (c: Crop, h: number) => `crop=w=iw*${c.w.toFixed(5)}:h=ih*${c.h.toFixed(5)}:x=iw*${c.x.toFixed(5)}:y=ih*${c.y.toFixed(5)},scale=${output.width}:${h}:flags=lanczos,setsar=1`;
  const head = req.split
    ? `split[st][sb];[st]${part(req.split.top, half)}[vt];[sb]${part(req.split.bottom, output.height - half)}[vb];[vt][vb]vstack`
    : `crop=w=iw*${crop.w.toFixed(5)}:h=ih*${crop.h.toFixed(5)}:x='${x}':y='${y}',${zoom}`;
  const filters = [
    head,
    'setsar=1',
    ...(req.fps ? [`fps=${req.fps}`] : []),
    ...(req.grade ? gradeFilters(req.grade) : []),
  ];

  try {
    let subtitles = '';
    if (req.ass) {
      const assFile = path.join(tempDir, 'captions.ass');
      await writeFile(assFile, req.ass);
      // `ass` shapes complex scripts (Devanagari conjuncts, joined Arabic/Urdu); `subtitles` uses
      // libass's simple shaper and breaks them.
      subtitles = `ass='${filterPath(assFile)}':fontsdir='${filterPath(FONTS_DIR)}'`;
    }

    const length = req.end - req.start;
    const { audio } = req;
    // Track inputs are cut short so a long file is not decoded past the part the mix uses.
    const logos = req.logos ?? [];
    const still = req.still !== undefined;
    const tracks = still ? [] : (audio?.tracks ?? []);
    const inputs = [
      ...(still ? ['-ss', String(req.still), '-i', source] : ['-ss', String(req.start), '-to', String(req.end), '-i', source]),
      ...tracks.flatMap((t) => ['-t', (t.trimStart + t.duration).toFixed(3), '-i', assetPath(t.assetId)]),
      ...logos.flatMap((l) => ['-i', overlayFile(l.image)]),
    ];
    // Logos go over the graded picture and under the captions; each image input is one frame
    // that overlay keeps showing to the end.
    const firstLogo = 1 + tracks.length;
    const video = [`[0:v]${filters.join(',')}[${req.background ? 'base' : 'p0'}]`];
    if (req.background) {
      control.stage('Finding the person');
      const mask = await personMask(inputs.slice(0, still ? 4 : 6), filters, output, still, tempDir, control);
      inputs.push('-i', mask.file);
      const bg =
        req.background.mode === 'blur'
          ? `boxblur=luma_radius=${Math.max(1, Math.round(output.width * req.background.blur))}:luma_power=2:chroma_radius=${Math.max(1, Math.round((output.width * req.background.blur) / 2))}:chroma_power=2`
          : `drawbox=x=0:y=0:w=iw:h=ih:color=${req.background.color}:t=fill`;
      video.push(
        `[${firstLogo + logos.length}:v]crop=${mask.box},scale=${output.width}:${output.height},format=gray,boxblur=${Math.max(1, Math.round(output.width / 400))}[mask]`,
        `[base]split[fg][under]`,
        `[under]${bg}[bg]`,
        `[fg][mask]alphamerge[person]`,
        `[bg][person]overlay=format=auto,format=yuv420p[p0]`
      );
    }
    logos.forEach((l, i) => {
      video.push(`[${firstLogo + i}:v]scale=${l.width}:-2,format=rgba,colorchannelmixer=aa=${l.opacity.toFixed(3)}[l${i}]`);
      const when = l.start === undefined || still ? '' : `:enable='between(t,${l.start.toFixed(3)},${l.end!.toFixed(3)})'`;
      video.push(`[p${i}][l${i}]overlay=x=${Math.round(l.x)}:y=${Math.round(l.y)}:eval=init${when}[p${i + 1}]`);
    });
    // Jump cuts come last: everything above is laid out on the clip's own timeline, then the
    // stretches between the cuts are trimmed out of the finished picture and mix and joined.
    const cuts = still ? [] : (req.cuts ?? []);
    const kept = cuts.length ? keptSpans(cuts, req.end - req.start) : [];
    video.push(`[p${logos.length}]${subtitles || 'null'}[${kept.length ? 'vfull' : 'v'}]`);

    if (still) {
      const filterFile = path.join(tempDir, 'filter.txt');
      await writeFile(filterFile, video.join(';'));
      const file = path.join(tempDir, 'cover.png');
      control.stage('Rendering');
      await runFfmpeg([...inputs, '-filter_complex_script', filterFile, '-map', '[v]', '-frames:v', '1', '-update', '1', file], { signal: control.signal });
      return { file, filename: req.filename, tempDir };
    }

    const ducked = audio && !audio.original.muted && audio.tracks.some((t) => t.duckDb < 0);
    const speech = ducked ? await speechCurve(req.videoId, req.start, req.end) : [];
    const mix = audio ? audioGraph(audio, length, 'mix', speech) : '[0:a]anull[mix]';
    let level = 'anull';
    if (req.normalize) {
      control.stage('Measuring loudness');
      level = (await measureLoudness(inputs, mix, length, control)) ?? 'anull';
    }

    // Long reframe expressions go through a file: one argv string is capped at 128 KB on Linux.
    const filterFile = path.join(tempDir, 'filter.txt');
    // Picture and sound are trimmed in pairs and joined by one concat, so rounding to whole frames
    // never adds up across many cuts (select/aselect would drift, and aselect passes every frame
    // in ffmpeg 8.0).
    const n = kept.length;
    const cutGraph = n
      ? [
          `[vfull]split=${n}${kept.map((_, i) => `[vs${i}]`).join('')}`,
          `[afull]asplit=${n}${kept.map((_, i) => `[as${i}]`).join('')}`,
          ...kept.flatMap((k, i) => [
            `[vs${i}]trim=start=${k.start.toFixed(3)}:end=${k.end.toFixed(3)},setpts=PTS-STARTPTS[vk${i}]`,
            `[as${i}]atrim=start=${k.start.toFixed(3)}:end=${k.end.toFixed(3)},asetpts=PTS-STARTPTS[ak${i}]`,
          ]),
          `${kept.map((_, i) => `[vk${i}][ak${i}]`).join('')}concat=n=${n}:v=1:a=1[v][a]`,
        ].join(';')
      : '';
    await writeFile(filterFile, `${video.join(';')};${mix};[mix]${level}[${n ? 'afull' : 'a'}]${n ? `;${cutGraph}` : ''}`);

    const { filename } = req;
    const file = path.join(tempDir, 'export.mp4');
    const q = QUALITY[req.quality];
    control.stage('Rendering');
    await runFfmpeg(
      [
        ...inputs,
        '-filter_complex_script', filterFile, '-map', '[v]', '-map', '[a]',
        '-c:v', 'libx264', '-preset', q.preset, '-crf', q.crf, '-pix_fmt', 'yuv420p',
        '-c:a', 'aac', '-b:a', q.audio,
        '-movflags', '+faststart',
        file,
      ],
      { durationSeconds: length - cuts.reduce((sum, c) => sum + c.end - c.start, 0), onProgress: control.progress, signal: control.signal }
    );
    return { file, filename, tempDir };
  } catch (error) {
    await rm(tempDir, { recursive: true, force: true });
    throw error;
  }
}

// The most representative frame of a stretch (ffmpeg's thumbnail filter: closest to the average
// colour histogram, which skips blurry transitions and flashes), sampled twice a second.
export async function bestFrame(videoId: string, height: number, start: number, end: number): Promise<number> {
  const source = await ensureSource(videoId, height);
  const frames = Math.max(1, Math.round((end - start) * 2));
  let time = NaN;
  await runFfmpeg(['-ss', String(start), '-to', String(end), '-i', source, '-an', '-sn', '-vf', `fps=2,scale=320:-2,thumbnail=n=${frames},showinfo`, '-f', 'null', '-'], {
    timeoutMs: 5 * 60_000,
    onStderr: (text) => {
      const match = /pts_time:([\d.]+)/.exec(text);
      if (match && Number.isNaN(time)) time = Number(match[1]);
    },
  });
  if (!Number.isFinite(time)) throw new ClipError('Could not pick a frame.', 502);
  return Math.min(end, start + time);
}

// The clip's own sound with the clean-up applied, for hearing the difference before exporting.
export async function cleanPreview(videoId: string, start: number, end: number): Promise<string> {
  const dir = await makeTempDir('clean');
  const file = path.join(dir, 'clean.m4a');
  const audio = await ensureAudio(videoId);
  await runFfmpeg(['-ss', String(start), '-to', String(end), '-i', audio, '-vn', '-af', CLEAN_VOICE, '-c:a', 'aac', '-b:a', '160k', file], { timeoutMs: 5 * 60_000 });
  setTimeout(() => void rm(dir, { recursive: true, force: true }), 10 * 60_000).unref();
  return file;
}
