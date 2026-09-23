import { parseTime } from '../time.js';
import { clock } from './timeline.js';
import { registerExportHook, registerInspector, registerTool } from './shell.js';
import { clamp, el, newId } from './util.js';

const ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9" /><path d="M8.5 14.5a4.5 4.5 0 0 0 7 0M9 9.5h.01M15 9.5h.01" /></svg>';

// Noto Emoji (Apache 2.0) bundled in public/stickers; the ffmpeg overlay uses the same PNGs.
const EMOJI = [
  '1f602', '1f923', '1f60d', '1f62d', '1f631', '1f92f', '1f60e', '1f973', '1f914', '1f62e', '1f644', '1f621', '1f480', '1f440', '1f525', '1f4af',
  '2764', '1f494', '1f44d', '1f44f', '1f64c', '1f64f', '1f4aa', '1f449', '1f447', '2705', '274c', '26a0', '2753', '2757', '2b50', '2728',
  '1f389', '1f4a1', '1f4b0', '1f680', '1f3af', '1f4c8', '23f0', '1f92b',
];
const MAX_LANES = 3;

const srcOf = (image) => (image.startsWith('sticker:') ? `/stickers/${image.slice(8)}.png` : `/api/images/${image}`);

// Size is a % of the output width; x/y place the sticker's centre as fractions of the output.
function boxOf(item, output) {
  const w = Math.max(2, Math.round((output.width * item.size) / 100 / 2) * 2);
  const h = Math.max(2, Math.round((w * item.ratio) / 2) * 2);
  return { w, h, x: Math.round(item.x * output.width - w / 2), y: Math.round(item.y * output.height - h / 2) };
}

export function registerStickers({ preview }) {
  const images = new Map();
  const imageFor = (image) => {
    if (!images.has(image)) {
      const img = new Image();
      img.src = srcOf(image);
      img.decode().then(preview.redraw, () => {});
      images.set(image, img);
    }
    return images.get(image);
  };
  let store = null;

  preview.addDecoration((c, width, _height, time) => {
    const state = store?.get();
    if (!state?.stickers?.length) return;
    const t = time - state.range.start;
    const k = width / state.output.width;
    for (const item of state.stickers) {
      if (t < item.start || t >= item.end) continue;
      const img = imageFor(item.image);
      if (!img.complete || !img.naturalWidth) continue;
      const box = boxOf(item, state.output);
      c.drawImage(img, box.x * k, box.y * k, box.w * k, box.h * k);
      if (state.selection?.type === 'sticker' && state.selection.id === item.id) {
        c.setLineDash([6, 4]);
        c.strokeStyle = '#fff';
        c.lineWidth = 2;
        c.strokeRect(box.x * k - 3, box.y * k - 3, box.w * k + 6, box.h * k + 6);
        c.setLineDash([]);
      }
    }
  });

  registerExportHook((body, state) => {
    const length = state.range.end - state.range.start;
    const list = (state.stickers ?? []).filter((s) => s.start < length);
    if (!list.length) return;
    body.logos = [
      ...(body.logos ?? []),
      ...list.map((s) => {
        const box = boxOf(s, state.output);
        return { image: s.image, x: box.x, y: box.y, width: box.w, opacity: 1, start: s.start, end: Math.min(s.end, length) };
      }),
    ];
  });

  let api = null;
  registerTool({
    id: 'stickers',
    label: 'Stickers',
    order: 22,
    icon: ICON,
    mount(panel, ctx) {
      store = ctx.store;
      api = mountStickers(panel, ctx, imageFor);
    },
  });
  registerInspector({
    type: 'sticker',
    mount(panel, ctx) {
      mountInspector(panel, ctx, api);
    },
  });
}

function mountStickers(panel, ctx, imageFor) {
  const { store, video, timeline } = ctx;
  const state = () => store.get();
  const selectedId = () => (state().selection?.type === 'sticker' ? state().selection.id : null);

  function update(id, patch, history = true) {
    store.set((s) => ({ stickers: s.stickers.map((x) => (x.id === id ? { ...x, ...patch } : x)) }), { history });
  }

  function remove(id) {
    store.set((s) => ({ stickers: s.stickers.filter((x) => x.id !== id), selection: { type: null, id: null } }));
  }

  function select(id) {
    store.set({ selection: { type: 'sticker', id } }, { history: false });
    const item = state().stickers.find((x) => x.id === id);
    const t = video.currentTime - state().range.start;
    if (item && (t < item.start || t >= item.end)) ctx.seek(state().range.start + item.start + 0.05);
  }

  function add(image, ratio) {
    const { range, stickers } = state();
    const length = range.end - range.start;
    const duration = Math.min(2, length);
    const start = clamp(video.currentTime - range.start, 0, Math.max(0, length - duration));
    const stacked = stickers.filter((s) => s.start < start + duration && s.end > start).length;
    const item = { id: newId(), image, ratio, start, end: start + duration, x: 0.5 + (stacked % 3) * 0.12, y: 0.4, size: 22 };
    store.set((s) => ({ stickers: [...s.stickers, item], selection: { type: 'sticker', id: item.id } }));
  }

  const grid = el('div', { className: 'st-grid' });
  for (const code of EMOJI) {
    const button = el('button', { type: 'button', className: 'st-tile', title: 'Add at the playhead' }, [el('img', { src: `/stickers/${code}.png`, alt: '', loading: 'lazy', width: 40, height: 40 })]);
    button.addEventListener('click', () => add(`sticker:${code}`, 1));
    grid.append(button);
  }
  const file = el('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp', hidden: true });
  const uploadBtn = el('button', { type: 'button', className: 'btn btn--sm btn--ghost', textContent: 'Upload an image sticker' });
  const note = el('p', { className: 'ed-note', hidden: true });
  panel.replaceChildren(
    el('h2', { className: 'ed-panel__title', textContent: 'Stickers' }),
    grid,
    el('div', { className: 'ed-row' }, [uploadBtn, file]),
    note,
    el('p', { className: 'ed-hint', textContent: 'Stickers appear at the playhead for 2 seconds; drag them on the timeline, size and place them in the inspector.' })
  );
  uploadBtn.addEventListener('click', () => file.click());
  file.addEventListener('change', async () => {
    const picked = file.files[0];
    file.value = '';
    if (!picked) return;
    note.hidden = true;
    try {
      const response = await fetch('/api/images', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: picked });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.error || 'Could not load that image.');
      const img = imageFor(payload.imageId);
      await img.decode();
      add(payload.imageId, img.naturalHeight / img.naturalWidth);
    } catch (error) {
      note.textContent = error.message;
      note.hidden = false;
    }
  });

  // Overlapping stickers go on separate rows of the track.
  function lanesOf(items) {
    const ends = [];
    const lanes = new Map();
    for (const item of [...items].sort((a, b) => a.start - b.start)) {
      let lane = ends.findIndex((end) => end <= item.start + 0.001);
      if (lane === -1) lane = Math.min(ends.length, MAX_LANES - 1);
      ends[lane] = Math.max(ends[lane] ?? 0, item.end);
      lanes.set(item.id, lane);
    }
    return { lanes, count: Math.max(1, ends.length) };
  }

  const track = timeline.addTrack({
    id: 'stickers',
    label: 'Stickers',
    order: 5,
    height: 36,
    keys: ['stickers', 'selection', 'range'],
    render(lane) {
      const { stickers, range } = state();
      const { lanes, count } = lanesOf(stickers);
      // The row only takes timeline space once there is a sticker.
      track.row.hidden = !stickers.length;
      track.row.style.height = `${10 + count * 26}px`;
      timeline.blocks(lane, stickers, {
        getStart: (s) => s.start,
        getEnd: (s) => s.end,
        label: () => '',
        className: (s) => `st-block tx-lane-${lanes.get(s.id)}`,
        selectedId: selectedId(),
        offset: range.start,
        bounds: { min: 0, max: range.end - range.start },
        minDuration: 0.3,
        onSelect: select,
        onDelete: remove,
        onMove: (id, start, end, { done }) => update(id, { start, end }, done),
      });
      for (const block of lane.querySelectorAll('.st-block')) {
        const item = stickers.find((s) => s.id === block.__id);
        if (item && !block.querySelector('img')) block.prepend(el('img', { src: srcOf(item.image), alt: '', className: 'st-block__img' }));
      }
    },
  });

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Delete' && event.key !== 'Backspace') return;
    if (event.defaultPrevented || event.target.closest('input, textarea, select, [contenteditable="true"], .tl-block')) return;
    const id = selectedId();
    if (!id) return;
    event.preventDefault();
    remove(id);
  });

  store.subscribe((next, prev) => {
    if (next.stickers !== prev.stickers || next.selection !== prev.selection) ctx.preview.redraw();
  });

  return { update, remove, selectedId };
}

function mountInspector(panel, { store }, api) {
  panel.innerHTML = `
    <h2 class="ed-panel__title">Sticker</h2>
    <div class="tx-row"><span>Size</span><input data-s="size" type="range" min="5" max="80" step="1" aria-label="Sticker size" /><output data-s="size-value" class="mono"></output></div>
    <div class="tx-row"><span>Across</span><input data-s="x" type="range" min="0" max="1" step="0.005" aria-label="Horizontal position" /><output data-s="x-value" class="mono"></output></div>
    <div class="tx-row"><span>Down</span><input data-s="y" type="range" min="0" max="1" step="0.005" aria-label="Vertical position" /><output data-s="y-value" class="mono"></output></div>
    <div class="ed-fields ed-fields--row">
      <label class="field"><span>Start</span><input data-s="start" type="text" inputmode="decimal" spellcheck="false" class="mono" /></label>
      <label class="field"><span>End</span><input data-s="end" type="text" inputmode="decimal" spellcheck="false" class="mono" /></label>
    </div>
    <button data-s="delete" class="btn btn--sm btn--ghost" type="button">Delete sticker</button>`;
  const s = (name) => panel.querySelector(`[data-s="${name}"]`);
  const item = () => store.get().stickers.find((x) => x.id === api.selectedId());

  for (const key of ['size', 'x', 'y']) {
    s(key).addEventListener('input', () => item() && api.update(item().id, { [key]: Number(s(key).value) }, false));
    s(key).addEventListener('change', () => store.commit());
  }
  for (const key of ['start', 'end']) {
    s(key).addEventListener('change', () => {
      const it = item();
      const value = parseTime(s(key).value);
      if (it && Number.isFinite(value)) {
        const length = store.get().range.end - store.get().range.start;
        if (key === 'start') api.update(it.id, { start: clamp(value, 0, it.end - 0.3) });
        else api.update(it.id, { end: clamp(value, it.start + 0.3, length) });
      }
      render(true);
    });
  }
  s('delete').addEventListener('click', () => item() && api.remove(item().id));

  function render(force = false) {
    const it = item();
    if (!it) return;
    for (const key of ['size', 'x', 'y']) if (document.activeElement !== s(key)) s(key).value = String(it[key]);
    s('size-value').textContent = `${it.size}%`;
    s('x-value').textContent = `${Math.round(it.x * 100)}%`;
    s('y-value').textContent = `${Math.round(it.y * 100)}%`;
    for (const key of ['start', 'end']) if (force || document.activeElement !== s(key)) s(key).value = clock(it[key]);
  }
  store.subscribe((next, prev) => (next.stickers !== prev.stickers || next.selection !== prev.selection) && render());
  render();
}
