/* Heat ramp: dark violet -> magenta -> red -> amber. Shared by the analyzer and the editor. */

const RAMP = [
  [0.0, [45, 26, 77]],
  [0.3, [125, 31, 114]],
  [0.58, [209, 48, 90]],
  [0.8, [247, 80, 60]],
  [1.0, [255, 176, 62]],
];

export const PAD_TOP = 14;
export const PAD_BOTTOM = 2;

export function ramp(t) {
  const v = Math.max(0, Math.min(1, t));
  for (let i = 0; i < RAMP.length - 1; i++) {
    const [s0, c0] = RAMP[i];
    const [s1, c1] = RAMP[i + 1];
    if (v <= s1) {
      const k = (v - s0) / (s1 - s0);
      return `rgb(${c0.map((c, j) => Math.round(c + (c1[j] - c) * k)).join(',')})`;
    }
  }
  return `rgb(${RAMP.at(-1)[1].join(',')})`;
}

export function heatPoints(heatmap, duration, width, height) {
  const usable = height - PAD_TOP - PAD_BOTTOM;
  return heatmap.map((point, i) => {
    const mid = (point.startSeconds + point.endSeconds) / 2;
    let x = (mid / duration) * width;
    if (i === 0) x = 0;
    if (i === heatmap.length - 1) x = width;
    const t = Math.max(0, Math.min(1, point.intensity));
    return { x, y: height - PAD_BOTTOM - t * usable, intensity: t };
  });
}

export function curve(c, points) {
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[i - 1] || points[i];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[i + 2] || p2;
    c.bezierCurveTo(
      p1.x + (p2.x - p0.x) / 6,
      p1.y + (p2.y - p0.y) / 6,
      p2.x - (p3.x - p1.x) / 6,
      p2.y - (p3.y - p1.y) / 6,
      p2.x,
      p2.y
    );
  }
}

export function gradient(c, points, width) {
  const g = c.createLinearGradient(0, 0, width, 0);
  for (const point of points) {
    g.addColorStop(Math.max(0, Math.min(1, point.x / width)), ramp(point.intensity));
  }
  return g;
}

// Sizes a canvas to its CSS box and draws the compact curve used on range tracks.
export function drawMiniHeat(canvas, heatmap, duration) {
  const rect = canvas.getBoundingClientRect();
  if (rect.width < 2) return;

  const c = canvas.getContext('2d');
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.round(rect.width * dpr);
  canvas.height = Math.round(rect.height * dpr);
  c.setTransform(dpr, 0, 0, dpr, 0, 0);

  const w = rect.width;
  const h = rect.height;
  c.clearRect(0, 0, w, h);

  if (heatmap.length === 0) {
    c.fillStyle = '#17171d';
    c.fillRect(0, 0, w, h);
    c.fillStyle = '#6d6d7c';
    c.font = '500 12px Inter, system-ui, sans-serif';
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillText('No heatmap for this video', w / 2, h / 2);
    return;
  }

  const points = heatPoints(heatmap, duration, w, h);

  c.beginPath();
  c.moveTo(0, h);
  c.lineTo(points[0].x, points[0].y);
  curve(c, points);
  c.lineTo(w, h);
  c.closePath();
  c.fillStyle = gradient(c, points, w);
  c.fill();

  c.beginPath();
  c.moveTo(points[0].x, points[0].y);
  curve(c, points);
  c.lineWidth = 1.5;
  c.lineJoin = 'round';
  c.strokeStyle = 'rgba(255,255,255,0.72)';
  c.stroke();
}
