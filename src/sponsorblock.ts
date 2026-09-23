import { createHash } from 'node:crypto';
import { diskCached } from './shared';

// SponsorBlock: viewer-submitted segments. Only a 4-character hash prefix leaves the machine, so
// the service never learns which video is being looked at.
const API = 'https://sponsor.ajay.app/api/skipSegments';
const SKIP = ['sponsor', 'selfpromo', 'interaction', 'intro', 'outro'] as const;
const CATEGORIES = [...SKIP, 'poi_highlight'];
const MAX_AGE_MS = 24 * 60 * 60_000;

export interface SponsorSegments {
  // Ranges not worth clipping: ads, self-promotion, "like and subscribe", intros and outros.
  skip: { start: number; end: number; category: string }[];
  // The moment viewers marked as the video's highlight.
  highlights: number[];
}

export function sponsorSegments(videoId: string): Promise<SponsorSegments> {
  return diskCached('sponsorblock', videoId, MAX_AGE_MS, () => fetchSegments(videoId)).catch(() => ({ skip: [], highlights: [] }));
}

async function fetchSegments(videoId: string): Promise<SponsorSegments> {
  const prefix = createHash('sha256').update(videoId).digest('hex').slice(0, 4);
  const response = await fetch(`${API}/${prefix}?categories=${encodeURIComponent(JSON.stringify(CATEGORIES))}`, {
    signal: AbortSignal.timeout(8000),
  });
  // 404 means no video with this prefix has segments.
  if (response.status === 404) return { skip: [], highlights: [] };
  if (!response.ok) throw new Error(`SponsorBlock answered ${response.status}.`);
  const list = (await response.json()) as { videoID: string; segments: { category: string; segment: [number, number] }[] }[];
  const segments = list.find((v) => v.videoID === videoId)?.segments ?? [];
  return {
    skip: segments
      .filter((s) => (SKIP as readonly string[]).includes(s.category))
      .map((s) => ({ start: s.segment[0], end: s.segment[1], category: s.category })),
    highlights: segments.filter((s) => s.category === 'poi_highlight').map((s) => s.segment[0]),
  };
}
