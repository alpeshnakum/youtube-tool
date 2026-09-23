import { readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { runFfmpeg } from './ffmpeg';
import type { JobControl, JobResult } from './jobs';
import { ensureAudio, ensureSource, isCached, sourcePath } from './media';
import { createLimiter, makeTempDir } from './shared';
import { ClipError, runYtDlp, videoFormat } from './ytdlp';

const MIN_TIMEOUT_MS = 240_000;
// Past this, downloading the whole video and cutting it locally beats yt-dlp's section download,
// which reads through the stream in real time (a 3:40 section took 120s; the full video 8s).
const SECTION_MAX_SECONDS = 60;

const limit = createLimiter(
  Number(process.env.CLIP_CONCURRENCY ?? 2),
  Number(process.env.CLIP_QUEUE ?? 8),
  'Too many clips are being prepared right now. Try again in a moment.'
);

export interface Range {
  startSeconds: number;
  endSeconds: number;
}

interface Span {
  start: number;
  end: number;
}

interface ClipOptions {
  maxHeight?: number;
  audioOnly?: boolean;
  control?: JobControl;
}

function stamp(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, '0')}m${String(s).padStart(2, '0')}s`;
}

// A null range means the whole video.
export async function downloadClip(
  videoId: string,
  range: Range | null,
  { maxHeight = 1080, audioOnly = false, control }: ClipOptions = {}
): Promise<JobResult> {
  const start = range ? Math.max(0, Math.floor(range.startSeconds)) : 0;
  const end = range ? Math.ceil(range.endSeconds) : 0;
  if (range && (!Number.isFinite(start) || !Number.isFinite(end) || end <= start)) {
    throw new ClipError('Invalid clip range.', 400);
  }

  const span = range ? { start, end } : null;
  const stampPart = span ? `_${stamp(start)}-${stamp(end)}` : '';
  const filename = audioOnly ? `${videoId}${stampPart}.mp3` : `${videoId}${stampPart}_${maxHeight}p.mp4`;

  const signal = control?.signal;
  return limit(async () => {
    if (audioOnly) return audioClip(videoId, span, filename, control);

    const cached = await isCached(sourcePath(videoId, maxHeight));
    if (!span || cached || end - start > SECTION_MAX_SECONDS) {
      control?.stage('Downloading video');
      const source = await ensureSource(videoId, maxHeight, control?.progress, signal);
      if (!span) return { file: source, filename };
      return cut(source, span, filename, control);
    }
    return sectionClip(videoId, span, maxHeight, filename, control);
  }, signal);
}

async function inTempDir(filename: string, work: (file: string) => Promise<void>): Promise<JobResult> {
  const tempDir = await makeTempDir('clip');
  const file = path.join(tempDir, filename);
  try {
    await work(file);
  } catch (error) {
    await rm(tempDir, { recursive: true, force: true });
    throw error;
  }
  return { file, filename, tempDir };
}

function cut(source: string, { start, end }: Span, filename: string, control?: JobControl): Promise<JobResult> {
  control?.stage('Cutting');
  // Stream copy takes about a second for any length. The cut starts at the keyframe at or before
  // `start`, exactly like yt-dlp's own section download.
  return inTempDir(filename, (file) =>
    runFfmpeg(['-ss', String(start), '-to', String(end), '-i', source, '-c', 'copy', '-avoid_negative_ts', 'make_zero', file], {
      durationSeconds: end - start,
      onProgress: control?.progress,
      signal: control?.signal,
    })
  );
}

async function audioClip(videoId: string, span: Span | null, filename: string, control?: JobControl): Promise<JobResult> {
  control?.stage('Downloading audio');
  const audio = await ensureAudio(videoId, control?.progress, control?.signal);
  control?.stage('Converting to MP3');
  return inTempDir(filename, (file) =>
    runFfmpeg(
      [...(span ? ['-ss', String(span.start), '-to', String(span.end)] : []), '-i', audio, '-vn', '-c:a', 'libmp3lame', '-q:a', '0', file],
      { durationSeconds: span ? span.end - span.start : undefined, onProgress: control?.progress, signal: control?.signal }
    )
  );
}

// Short ranges of videos that are not cached yet: only that window is fetched from YouTube.
async function sectionClip(videoId: string, { start, end }: Span, maxHeight: number, filename: string, control?: JobControl): Promise<JobResult> {
  control?.stage('Downloading clip');
  const tempDir = await makeTempDir('clip');
  try {
    await runYtDlp(
      [
        '--download-sections',
        `*${start}-${end}`,
        '-f',
        videoFormat(maxHeight),
        '--merge-output-format',
        'mp4',
        '-o',
        path.join(tempDir, 'clip.%(ext)s'),
        `https://www.youtube.com/watch?v=${videoId}`,
      ],
      { timeoutMs: Math.max(MIN_TIMEOUT_MS, (end - start) * 4000), onProgress: control?.progress, streams: 2, signal: control?.signal }
    );
    const produced = (await readdir(tempDir)).find((name) => name.startsWith('clip.'));
    if (!produced) throw new ClipError('yt-dlp produced no output file.');
    return { file: path.join(tempDir, produced), filename, tempDir };
  } catch (error) {
    await rm(tempDir, { recursive: true, force: true });
    throw error;
  }
}
