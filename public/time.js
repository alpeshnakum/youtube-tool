export function formatTime(seconds) {
  const total = Math.max(0, Math.round(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

export function parseTime(text) {
  const raw = String(text).trim();
  if (!raw) return NaN;
  // Mobile numeric keypads have no colon, so "149" means 01:49 and "10149" means 1:01:49.
  const clock = /^\d{3,6}$/.test(raw) ? raw.padStart(raw.length + (raw.length % 2), '0').match(/\d\d/g).join(':') : raw;
  const parts = clock.split(':').map((p) => Number(p));
  if (parts.some((n) => !Number.isFinite(n) || n < 0)) return NaN;
  return parts.reduce((total, n) => total * 60 + n, 0);
}
