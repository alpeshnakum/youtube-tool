export const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

export const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export const el = (tag, props = {}, children = []) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};

// crypto.randomUUID needs a secure context, and phones reach the app over plain http on the LAN.
export const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, '0')).join('');

// Covers the visible part of a timeline lane, sized for the screen's pixel ratio.
export function placeCanvas(canvas, vp, height) {
  canvas.style.left = `${vp.left}px`;
  canvas.style.width = `${vp.visibleWidth}px`;
  canvas.style.height = `${height}px`;
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.max(1, Math.round(vp.visibleWidth * dpr));
  canvas.height = Math.max(1, Math.round(height * dpr));
  const c = canvas.getContext('2d');
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  return c;
}
