import { clamp } from './util.js';

const FRAME = 1 / 30;
const RATES = [1, 1.5, 2];

const SHEET = [
  ['Playback', [
    ['Space / K', 'Play or pause'],
    ['L', 'Play; again for 1.5× and 2×'],
    ['J', 'Back 5 seconds'],
    ['← / →', 'One frame back / forward'],
    ['Shift + ← / →', 'One second back / forward'],
    ['Home / End', 'Clip start / end'],
  ]],
  ['Editing', [
    ['I / O', 'Set the clip start / end at the playhead'],
    ['S', 'Split the caption under the playhead'],
    ['Delete', 'Delete the selected item'],
    ['Esc', 'Clear the selection'],
    ['Ctrl + Z', 'Undo'],
    ['Ctrl + Shift + Z / Ctrl + Y', 'Redo'],
  ]],
  ['Timeline', [
    ['+ / −', 'Zoom in / out'],
    ['0', 'Fit the clip'],
    ['?', 'Show this list'],
  ]],
];

export function mountShortcuts({ store, preview, video, timeline, setRange, getCaptions, onHistory, button }) {
  const dialog = document.createElement('dialog');
  dialog.className = 'ed-keys';
  dialog.setAttribute('aria-label', 'Keyboard shortcuts');
  dialog.innerHTML = `<div class="ed-keys__head"><h2>Keyboard shortcuts</h2><button type="button" class="ed-round" aria-label="Close">✕</button></div>`;
  for (const [title, rows] of SHEET) {
    const section = document.createElement('section');
    const h = document.createElement('h3');
    h.textContent = title;
    const list = document.createElement('dl');
    for (const [keys, what] of rows) {
      const dt = document.createElement('dt');
      for (const [i, part] of keys.split(' / ').entries()) {
        if (i) dt.append(' / ');
        part.split(' + ').forEach((key, j) => {
          if (j) dt.append(' + ');
          const kbd = document.createElement('kbd');
          kbd.textContent = key;
          dt.append(kbd);
        });
      }
      const dd = document.createElement('dd');
      dd.textContent = what;
      list.append(dt, dd);
    }
    section.append(h, list);
    dialog.append(section);
  }
  document.body.append(dialog);
  dialog.querySelector('button').addEventListener('click', () => dialog.close());
  dialog.addEventListener('click', (event) => event.target === dialog && dialog.close());
  button.addEventListener('click', () => dialog.showModal());

  const range = () => store.get().range;
  const nudge = (seconds) => {
    video.pause();
    preview.seek(clamp(video.currentTime + seconds, range().start, range().end));
  };

  // Space plays unless a keyboard user tabbed onto a control that Space activates.
  let tabbing = false;
  document.addEventListener('pointerdown', () => (tabbing = false), true);

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Tab') tabbing = true;
    if (dialog.open) return;
    const typing = event.target.closest('input, textarea, select, [contenteditable="true"]');
    if ((event.ctrlKey || event.metaKey) && !event.altKey && (event.key === 'z' || event.key === 'Z' || event.key === 'y')) {
      if (typing && event.target.matches('input[type="text"], input:not([type]), textarea, [contenteditable="true"]')) return;
      event.preventDefault();
      if (event.key === 'y' || event.shiftKey) store.redo();
      else store.undo();
      onHistory();
      return;
    }
    if (typing || event.ctrlKey || event.metaKey || event.altKey) return;
    const control = event.target.closest('button, [role="slider"], [role="switch"], .tl-block');
    if (event.key === ' ' && control && tabbing) return;
    // Arrow keys belong to focused sliders and timeline blocks (they nudge handles and blocks).
    if (event.key.startsWith('Arrow') && event.target.closest('[role="slider"], .tl-block, input[type="range"]')) return;

    const t = video.currentTime;
    const action = {
      ' ': () => preview.togglePlay(),
      k: () => {
        video.pause();
        video.playbackRate = 1;
      },
      l: () => {
        if (video.paused) {
          video.playbackRate = 1;
          preview.play();
        } else {
          video.playbackRate = RATES[(RATES.indexOf(video.playbackRate) + 1) % RATES.length];
        }
      },
      j: () => preview.seek(Math.max(range().start, t - 5)),
      ArrowLeft: () => nudge(event.shiftKey ? -1 : -FRAME),
      ArrowRight: () => nudge(event.shiftKey ? 1 : FRAME),
      Home: () => preview.seek(range().start),
      End: () => preview.seek(range().end),
      i: () => setRange(t, Math.max(range().end, t + 1)),
      o: () => setRange(Math.min(range().start, t - 1), t),
      s: () => getCaptions()?.splitAtPlayhead(),
      '+': () => timeline.zoomIn(),
      '=': () => timeline.zoomIn(),
      '-': () => timeline.zoomOut(),
      0: () => timeline.fit(),
      '?': () => dialog.showModal(),
      Escape: () => store.get().selection?.type && store.set({ selection: { type: null, id: null } }, { history: false }),
    }[event.key.length === 1 ? event.key.toLowerCase() : event.key];
    if (!action) return;
    event.preventDefault();
    action();
  });
}
