import { readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { findPeaks } from './heatmap';
import type { JobControl, JobResult } from './jobs';
import { createLimiter, makeTempDir } from './shared';
import { fetchHeatmap } from './youtube';
import { ClipError, runYtDlp, throwIfCancelled } from './ytdlp';

const MAX_VIDEOS = 100;
const LOOKUPS = 4;
const START_MARKERS = 3;

export interface ScannedVideo {
  videoId: string;
  title: string;
  durationSeconds: number;
  viewCount: number;
  hasHeatmap: boolean;
  // How far the top replay peak stands above the video's typical level, 0..1.
  spike: number;
  peaks: { startSeconds: number; endSeconds: number; intensity: number }[];
}

// Channel pages (@handle, /channel/…, /c/…, /user/…) and playlists; a watch link that also carries a
// playlist stays a single video.
export function collectionUrl(input: string): string | null {
  let url: URL;
  try {
    url = new URL(input.trim().includes('://') ? input.trim() : `https://${input.trim()}`);
  } catch {
    return null;
  }
  if (!/(^|\.)youtube\.com$/.test(url.hostname)) return null;
  const list = url.searchParams.get('list');
  if (list && !url.searchParams.get('v') && /^[A-Za-z0-9_-]{10,}$/.test(list)) return `https://www.youtube.com/playlist?list=${list}`;
  const channel = /^\/(@[^/]+|channel\/[A-Za-z0-9_-]+|c\/[^/]+|user\/[^/]+)(\/(videos|streams|shorts))?\/?$/.exec(url.pathname);
  if (!channel) return null;
  return `https://www.youtube.com/${channel[1]}/${channel[3] ?? 'videos'}`;
}

const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
};

export async function scanCollection(url: string, limit: number, control: JobControl): Promise<JobResult> {
  const tempDir = await makeTempDir('scan');
  try {
    control.stage('Listing videos');
    const listFile = path.join(tempDir, 'list.tsv');
    await runYtDlp(
      [
        '--yes-playlist',
        '--flat-playlist',
        '--playlist-end', String(limit),
        '--print-to-file', '%(id)s\t%(duration|0)s\t%(view_count|0)s\t%(playlist_title|)s\t%(title)s', listFile,
        url,
      ],
      { timeoutMs: 3 * 60_000, signal: control.signal }
    );
    const rows = (await readFile(listFile, 'utf8').catch(() => ''))
      .split('\n')
      .map((line) => line.split('\t'))
      .filter(([id]) => /^[A-Za-z0-9_-]{11}$/.test(id ?? ''));
    if (!rows.length) throw new ClipError('No videos found there.', 404);

    control.stage('Reading replay data');
    const lookup = createLimiter(LOOKUPS, MAX_VIDEOS, 'Busy.');
    let done = 0;
    const videos = await Promise.all(
      rows.map(([videoId, duration, views, , title]) =>
        lookup(async (): Promise<ScannedVideo> => {
          const info = await fetchHeatmap(videoId).catch(() => null);
          control.progress(++done / rows.length);
          const heat = info?.heatmap ?? [];
          // Nearly every video is replayed at its very start (people rewatch the opening while
          // settling in), so the first markers say nothing about a standout moment.
          const body = heat.slice(START_MARKERS);
          const peaks = findPeaks(heat, 4).filter((p) => p.startSeconds > (heat[START_MARKERS - 1]?.endSeconds ?? 0)).slice(0, 3);
          const top = Math.max(0, ...body.map((p) => p.intensity));
          return {
            videoId,
            title: info?.title || title || videoId,
            durationSeconds: info?.durationSeconds || Number(duration) || 0,
            viewCount: info?.viewCount || Number(views) || 0,
            hasHeatmap: heat.length > 0,
            spike: body.length ? Math.round((top - median(body.map((p) => p.intensity))) * 1000) / 1000 : 0,
            peaks,
          };
        }, control.signal)
      )
    );
    throwIfCancelled(control.signal);
    videos.sort((a, b) => Number(b.hasHeatmap) - Number(a.hasHeatmap) || b.spike - a.spike);

    const file = path.join(tempDir, 'scan.json');
    await writeFile(file, JSON.stringify({ title: rows[0][3] || '', videos }));
    return { file, filename: 'scan.json', tempDir };
  } catch (error) {
    await rm(tempDir, { recursive: true, force: true });
    throw error;
  }
}

export function validateScan(body: Record<string, unknown>): { url: string; limit: number } {
  const url = typeof body.url === 'string' ? collectionUrl(body.url) : null;
  if (!url) throw new ClipError('Paste a channel or playlist link.', 400);
  return { url, limit: Math.max(1, Math.min(MAX_VIDEOS, Math.round(Number(body.limit) || 30))) };
}
