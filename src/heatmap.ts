import type { HeatmapPoint } from './youtube';

export interface PeakRegion {
  startSeconds: number;
  endSeconds: number;
  intensity: number;
}

function percentile(sorted: number[], q: number): number {
  const index = Math.floor(q * (sorted.length - 1));
  return sorted[Math.max(0, Math.min(sorted.length - 1, index))];
}

export function findPeaks(heatmap: HeatmapPoint[], topN = 5): PeakRegion[] {
  if (heatmap.length === 0) return [];

  const values = heatmap.map((point) => point.intensity);
  const sorted = [...values].sort((a, b) => a - b);
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  const threshold = Math.max(percentile(sorted, 0.75), mean);

  const regions: PeakRegion[] = [];
  let open: { from: number; to: number } | null = null;
  // One sub-threshold marker is allowed inside a region so a single dip does not split a peak.
  let gap = 0;

  for (let i = 0; i < heatmap.length; i++) {
    if (values[i] >= threshold) {
      if (open) {
        open.to = i;
      } else {
        open = { from: i, to: i };
      }
      gap = 0;
      continue;
    }

    if (open) {
      gap++;
      if (gap > 1) {
        regions.push(toRegion(heatmap, open));
        open = null;
        gap = 0;
      }
    }
  }

  if (open) regions.push(toRegion(heatmap, open));

  return regions
    .sort((a, b) => b.intensity - a.intensity || b.endSeconds - b.startSeconds - (a.endSeconds - a.startSeconds))
    .slice(0, topN);
}

function toRegion(heatmap: HeatmapPoint[], span: { from: number; to: number }): PeakRegion {
  let intensity = 0;
  for (let i = span.from; i <= span.to; i++) {
    intensity = Math.max(intensity, heatmap[i].intensity);
  }
  return {
    startSeconds: heatmap[span.from].startSeconds,
    endSeconds: heatmap[span.to].endSeconds,
    intensity,
  };
}
