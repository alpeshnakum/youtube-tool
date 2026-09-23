import { diskCached } from './shared';

const INNERTUBE_BASE = 'https://www.youtube.com/youtubei/v1';
const CLIENT_VERSION = '2.20260918.00.00';
const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';

const CONTEXT = {
  client: {
    clientName: 'WEB',
    clientVersion: CLIENT_VERSION,
    hl: 'en',
    gl: 'US',
  },
};

export interface HeatmapPoint {
  startSeconds: number;
  endSeconds: number;
  intensity: number;
}

export interface HeatmapResult {
  videoId: string;
  title: string;
  author: string;
  viewCount: number;
  isLive: boolean;
  // Streamed live once (a stream recording), so it may have a live chat replay.
  wasLive: boolean;
  thumbnails: string[];
  durationSeconds: number;
  heatmap: HeatmapPoint[];
}

const ID_PATTERN = /^[A-Za-z0-9_-]{11}$/;
const PATH_PREFIXES = ['/shorts/', '/embed/', '/live/', '/v/'];

export function extractVideoId(input: string): string | null {
  const raw = input.trim();
  if (!raw) return null;
  if (ID_PATTERN.test(raw)) return raw;

  let url: URL;
  try {
    url = new URL(raw.includes('://') ? raw : `https://${raw}`);
  } catch {
    return null;
  }

  const host = url.hostname.replace(/^www\./, '');

  if (host === 'youtu.be') {
    const id = url.pathname.slice(1).split('/')[0];
    return ID_PATTERN.test(id) ? id : null;
  }

  if (!/(^|\.)youtube(-nocookie)?\.com$/.test(host)) return null;

  const v = url.searchParams.get('v');
  if (v && ID_PATTERN.test(v)) return v;

  for (const prefix of PATH_PREFIXES) {
    if (url.pathname.startsWith(prefix)) {
      const id = url.pathname.slice(prefix.length).split('/')[0];
      return ID_PATTERN.test(id) ? id : null;
    }
  }

  return null;
}

function pickThumbnails(details: any): string[] {
  const list = details?.thumbnail?.thumbnails;
  if (!Array.isArray(list)) return [];
  return [...list]
    .sort((a, b) => Number(b.width ?? 0) - Number(a.width ?? 0))
    .map((t) => String(t.url ?? ''))
    .filter(Boolean);
}

async function innertube(endpoint: string, videoId: string): Promise<any> {
  const res = await fetch(`${INNERTUBE_BASE}/${endpoint}?prettyPrint=false`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'User-Agent': USER_AGENT,
      'Accept-Language': 'en-US,en;q=0.9',
      'X-Youtube-Client-Name': '1',
      'X-Youtube-Client-Version': CLIENT_VERSION,
      Origin: 'https://www.youtube.com',
    },
    body: JSON.stringify({ videoId, context: CONTEXT }),
  });

  if (!res.ok) throw new Error(`YouTube returned HTTP ${res.status} for /${endpoint}.`);
  return res.json();
}

function parseHeatmapMarkers(next: any): HeatmapPoint[] {
  const mutations = next?.frameworkUpdates?.entityBatchUpdate?.mutations ?? [];

  for (const mutation of mutations) {
    const list = mutation?.payload?.macroMarkersListEntity?.markersList;
    if (list?.markerType !== 'MARKER_TYPE_HEATMAP') continue;

    const markers = Array.isArray(list.markers) ? list.markers : [];
    return markers
      .map((marker: any): HeatmapPoint => {
        const start = Number(marker.startMillis ?? 0) / 1000;
        const duration = Number(marker.durationMillis ?? 0) / 1000;
        return {
          startSeconds: start,
          endSeconds: start + duration,
          intensity: Number(marker.intensityScoreNormalized ?? 0),
        };
      })
      .filter((point: HeatmapPoint) => Number.isFinite(point.startSeconds) && Number.isFinite(point.intensity))
      .sort((a: HeatmapPoint, b: HeatmapPoint) => a.startSeconds - b.startSeconds);
  }

  return [];
}

// Replay data and view counts drift slowly; every page, finder run and audio import asks again.
const HEATMAP_MAX_AGE_MS = 6 * 60 * 60_000;

export function fetchHeatmap(videoId: string): Promise<HeatmapResult> {
  return diskCached('heatmap', videoId, HEATMAP_MAX_AGE_MS, () => fetchHeatmapNow(videoId));
}

async function fetchHeatmapNow(videoId: string): Promise<HeatmapResult> {
  const [player, next] = await Promise.all([innertube('player', videoId), innertube('next', videoId)]);

  const details = player?.videoDetails;
  if (!details) {
    const reason = player?.playabilityStatus?.reason ?? 'Video unavailable.';
    throw new Error(String(reason));
  }

  const heatmap = parseHeatmapMarkers(next);
  const reportedDuration = Number(details.lengthSeconds);
  const durationSeconds =
    Number.isFinite(reportedDuration) && reportedDuration > 0
      ? reportedDuration
      : (heatmap.at(-1)?.endSeconds ?? 0);

  return {
    videoId,
    title: String(details.title ?? ''),
    author: String(details.author ?? ''),
    viewCount: Number(details.viewCount ?? 0) || 0,
    isLive: Boolean(details.isLive) || (Boolean(details.isLiveContent) && reportedDuration > 86400),
    wasLive: Boolean(details.isLiveContent),
    thumbnails: pickThumbnails(details),
    durationSeconds,
    heatmap,
  };
}
