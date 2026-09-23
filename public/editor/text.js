import { parseTime } from '../time.js';
import { clock } from './timeline.js';
import { registerTool, registerInspector } from './shell.js';
import { FONTS, SCRIPTS, fontByName, assColor, assText } from './ass.js';
import { clamp, newId } from './util.js';

const BASE = {
  font: 'Montserrat ExtraBold',
  size: 6,
  color: '#ffffff',
  outline: '#000000',
  outlineWidth: 3,
  shadow: 0,
  shadowColor: '#000000',
  box: false,
  boxColor: '#000000',
  boxOpacity: 100,
  bold: false,
  italic: false,
  uppercase: false,
  align: 'center',
  animation: 'none',
};

const noLine = { outlineWidth: 0 };
// Hooks open the clip: big, animated, just below the apps' top bar (TikTok's safe zone starts at
// ~8% of the height, Reels' at ~14%).
const HOOK = { size: 7.5, animation: 'pop' };
const HOOK_Y = 0.2;
const HOOK_SECONDS = 3;
const TABS = [
  {
    id: 'hook',
    label: 'Hook',
    presets: [
      { id: 'hook-pop', label: 'Pop', hook: true, style: { ...HOOK, font: 'Montserrat Black', outlineWidth: 7, uppercase: true } },
      { id: 'hook-yellow', label: 'Yellow', hook: true, style: { ...HOOK, font: 'Montserrat Black', color: '#111114', box: true, boxColor: '#ffd43b' } },
      { id: 'hook-red', label: 'Red', hook: true, style: { ...HOOK, font: 'Anton', box: true, boxColor: '#ff3b5c', uppercase: true } },
      { id: 'hook-white', label: 'White', hook: true, style: { ...HOOK, font: 'Poppins Black', color: '#111114', box: true, boxColor: '#ffffff' } },
      { id: 'hook-punch', label: 'Punch', hook: true, style: { ...HOOK, font: 'Anton', color: '#ffd43b', outlineWidth: 7, uppercase: true } },
      { id: 'hook-rise', label: 'Rise', hook: true, style: { ...HOOK, font: 'Poppins Black', ...noLine, shadow: 7, shadowColor: '#000000', animation: 'rise' } },
    ],
  },
  {
    id: 'trending',
    label: 'Trending',
    presets: [
      { id: 'pop', label: 'Pop', style: { font: 'Montserrat Black', outlineWidth: 6, uppercase: true, animation: 'pop' } },
      { id: 'punch', label: 'Punch', style: { font: 'Anton', color: '#ffd43b', outlineWidth: 6, uppercase: true } },
      { id: 'candy', label: 'Candy', style: { font: 'Poppins Black', outline: '#ff3b5c', outlineWidth: 6 } },
      { id: 'drop', label: 'Drop', style: { font: 'Poppins Black', ...noLine, shadow: 7, shadowColor: '#ff3b5c' } },
      { id: 'comic', label: 'Comic', style: { font: 'Bebas Neue', outlineWidth: 4, shadow: 6, uppercase: true } },
      { id: 'mint', label: 'Mint', style: { font: 'Montserrat Black', color: '#0b0b0f', outline: '#7cffcb', outlineWidth: 6 } },
    ],
  },
  {
    id: 'basic',
    label: 'Basic',
    presets: [
      { id: 'classic', label: 'Classic', style: {} },
      { id: 'plain', label: 'Plain', style: { font: 'Inter', ...noLine, shadow: 3 } },
      { id: 'ink', label: 'Ink', style: { font: 'Inter', color: '#111114', ...noLine } },
      { id: 'bebas', label: 'Bebas', style: { font: 'Bebas Neue', uppercase: true } },
      { id: 'anton', label: 'Anton', style: { font: 'Anton' } },
      { id: 'poppins', label: 'Poppins', style: { font: 'Poppins' } },
    ],
  },
  {
    id: 'outline',
    label: 'Outline',
    presets: [
      { id: 'thick', label: 'Thick', style: { font: 'Montserrat Black', outlineWidth: 10 } },
      { id: 'yellow-line', label: 'Yellow', style: { font: 'Montserrat Black', color: '#111114', outline: '#ffd43b', outlineWidth: 8 } },
      { id: 'pink-line', label: 'Pink', style: { font: 'Poppins Black', outline: '#ff3b5c', outlineWidth: 8 } },
      { id: 'blue-line', label: 'Blue', style: { font: 'Poppins Black', outline: '#3b82f6', outlineWidth: 8 } },
      { id: 'red-white', label: 'Red', style: { font: 'Anton', color: '#ff3b5c', outline: '#ffffff', outlineWidth: 7, uppercase: true } },
      { id: 'green-line', label: 'Green', style: { font: 'Anton', outline: '#16a34a', outlineWidth: 7, uppercase: true } },
    ],
  },
  {
    id: 'background',
    label: 'Box',
    presets: [
      { id: 'black-box', label: 'Black', style: { font: 'Poppins', box: true, boxOpacity: 85 } },
      { id: 'white-box', label: 'White', style: { font: 'Poppins', color: '#111114', box: true, boxColor: '#ffffff' } },
      { id: 'red-box', label: 'Red', style: { font: 'Montserrat Black', box: true, boxColor: '#ff3b5c' } },
      { id: 'yellow-box', label: 'Yellow', style: { font: 'Montserrat Black', color: '#111114', box: true, boxColor: '#ffd43b' } },
      { id: 'blue-box', label: 'Blue', style: { font: 'Inter', box: true, boxColor: '#3b82f6' } },
      { id: 'glass-box', label: 'Glass', style: { font: 'Inter', box: true, boxOpacity: 55 } },
    ],
  },
];
const PRESETS = TABS.flatMap((tab) => tab.presets);
const DEFAULT_PRESET = 'classic';

const ANIMATIONS = [
  ['none', 'None'],
  ['fade', 'Fade'],
  ['pop', 'Pop'],
  ['rise', 'Rise'],
];

const ALIGN = { left: 4, center: 5, right: 6 };
const MAX_LANES = 3;

const ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M5 7V5h14v2M12 5v14M9 19h6" /></svg>';

const family = (font) => `tx ${font.name}`;

const measurer = document.createElement('canvas').getContext('2d');

function fontFor(style, text) {
  const font = fontByName(style.font) ?? fontByName(BASE.font);
  const script = SCRIPTS.find((s) => !font.scripts.includes(s.id) && s.pattern.test(text));
  return script ? { font: script.font, scale: script.scale ?? 1 } : { font, scale: 1 };
}

// Lines are wrapped here (and libass told not to wrap with \q2) so the ASS and the on-screen
// selection box agree on where lines break.
function layout(item, { width, height }) {
  const style = { ...BASE, ...item.style };
  const raw = style.uppercase ? item.text.toLocaleUpperCase() : item.text;
  const { font, scale } = fontFor(style, raw);
  const size = Math.round(((height * style.size) / 100) * scale);
  const unit = height / 1000;
  const pad = style.box ? Math.round(size * 0.22) : style.outlineWidth * unit;
  const bold = font.bold || style.bold;
  measurer.font = `${style.italic ? 'italic ' : ''}${bold ? 700 : 400} ${size * font.em}px "${family(font)}"`;
  const measure = (text) => measurer.measureText(text).width;
  const maxWidth = width * 0.9 - pad * 2;

  const lines = [];
  for (const paragraph of raw.split('\n')) {
    const words = paragraph.split(/\s+/).filter(Boolean);
    let line = '';
    for (const word of words) {
      const next = line ? `${line} ${word}` : word;
      if (line && measure(next) > maxWidth) {
        lines.push(line);
        line = word;
      } else {
        line = next;
      }
    }
    if (line) lines.push(line);
  }
  const textWidth = Math.max(0, ...lines.map(measure));
  return { style, font, size, unit, pad, bold, lines, textWidth, textHeight: lines.length * size };
}

function styleLine(name, m) {
  const { style, font, size, unit, pad, bold } = m;
  const boxAlpha = 255 * (1 - style.boxOpacity / 100);
  const primary = assColor(style.color);
  const outlineColour = style.box ? assColor(style.boxColor, boxAlpha) : assColor(style.outline);
  const back = assColor(style.shadowColor, 0x40);
  const outline = style.box ? pad : (style.outlineWidth * unit).toFixed(1);
  const shadow = (style.shadow * unit).toFixed(1);
  return `Style: ${name},${font.name},${size},${primary},${primary},${outlineColour},${back},${bold ? -1 : 0},${style.italic ? -1 : 0},0,0,100,100,0,0,${style.box ? 3 : 1},${outline},${shadow},5,0,0,0,1`;
}

function eventTags(item, m, output) {
  const cx = item.x * output.width;
  const cy = item.y * output.height;
  const align = ALIGN[m.style.align] ?? 5;
  const x = Math.round(cx + (align === 4 ? -m.textWidth / 2 : align === 6 ? m.textWidth / 2 : 0));
  const y = Math.round(cy);
  let tags = `\\q2\\an${align}`;
  const animation = m.style.animation;
  if (animation === 'rise') {
    tags += `\\move(${x},${Math.round(y + output.height * 0.04)},${x},${y},0,320)\\fad(320,0)`;
  } else {
    tags += `\\pos(${x},${y})`;
    if (animation === 'fade') tags += '\\fad(200,200)';
    if (animation === 'pop') tags += '\\fscx60\\fscy60\\t(0,90,\\fscx108\\fscy108)\\t(90,170,\\fscx100\\fscy100)';
  }
  return tags;
}

function textLayer(state) {
  const { output, range, texts = [] } = state;
  const length = range.end - range.start;
  const styles = [];
  const events = [];
  texts.forEach((item, i) => {
    if (item.start >= length) return;
    const m = layout(item, output);
    if (!m.lines.length) return;
    const name = `Text${i + 1}`;
    styles.push(styleLine(name, m));
    events.push({
      start: range.start + item.start,
      end: range.start + Math.min(item.end, length),
      style: name,
      layer: 10 + i,
      text: `{${eventTags(item, m, output)}}${m.lines.map(assText).join('\\N')}`,
    });
  });
  return { styles, events };
}

// Box around the rendered text in output px (outline or background padding included).
function boundsOf(item, output) {
  const m = layout(item, output);
  const w = Math.max(m.textWidth, m.size * 0.5) + m.pad * 2;
  const h = Math.max(m.textHeight, m.size) + m.pad * 2;
  return { x: item.x * output.width - w / 2, y: item.y * output.height - h / 2, w, h };
}

function tileSample(preset) {
  const style = { ...BASE, ...preset.style };
  const font = fontByName(style.font) ?? fontByName(BASE.font);
  // Same proportions as the ASS: outline and shadow in 1/1000 of the height, size in % of it.
  const line = 30;
  const unit = line / (10 * style.size);
  const sample = document.createElement('span');
  sample.className = 'tx-tile__sample';
  sample.textContent = style.uppercase ? 'TEXT' : 'Text';
  Object.assign(sample.style, {
    fontFamily: `"${family(font)}"`,
    fontWeight: String(font.bold || style.bold ? 700 : 400),
    fontStyle: style.italic ? 'italic' : 'normal',
    fontSize: `${line * font.em}px`,
    lineHeight: `${line}px`,
    color: style.color,
  });
  if (style.box) {
    const alpha = style.boxOpacity / 100;
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(style.boxColor.slice(i, i + 2), 16));
    sample.style.background = `rgba(${r}, ${g}, ${b}, ${alpha})`;
    sample.style.padding = `${Math.round(line * 0.22)}px`;
  } else if (style.outlineWidth) {
    sample.style.webkitTextStroke = `${(style.outlineWidth * unit * 2).toFixed(1)}px ${style.outline}`;
  }
  if (style.shadow) {
    const d = (style.shadow * unit).toFixed(1);
    sample.style.textShadow = `${d}px ${d}px 0 ${style.shadowColor}c0`;
  }
  return sample;
}

export function registerText() {
  let api = null;

  registerTool({
    id: 'text',
    label: 'Text',
    order: 20,
    icon: ICON,
    mount(panel, ctx) {
      api = mountText(panel, ctx);
    },
  });

  registerInspector({
    type: 'text',
    mount(panel, ctx) {
      mountInspector(panel, ctx, api);
    },
  });
}

function mountText(panel, ctx) {
  const { store, video, timeline } = ctx;
  const state = () => store.get();
  const selectedId = () => (state().selection?.type === 'text' ? state().selection.id : null);
  const itemById = (id) => state().texts.find((t) => t.id === id);
  const clipLength = () => state().range.end - state().range.start;

  function update(id, patch, history = true) {
    store.set((s) => ({ texts: s.texts.map((t) => (t.id === id ? { ...t, ...patch } : t)) }), { history });
  }

  function updateStyle(id, patch, history = true) {
    store.set((s) => ({ texts: s.texts.map((t) => (t.id === id ? { ...t, style: { ...t.style, ...patch } } : t)) }), { history });
  }

  function select(id) {
    store.set({ selection: { type: 'text', id } }, { history: false });
    const item = itemById(id);
    const t = video.currentTime - state().range.start;
    // A little past the start: ASS times are rounded to 1/100 s.
    if (item && (t < item.start || t >= item.end)) ctx.seek(state().range.start + Math.min(item.start + 0.05, (item.start + item.end) / 2));
  }

  function add(presetId) {
    const length = clipLength();
    const preset = PRESETS.find((p) => p.id === presetId);
    const duration = Math.min(preset.hook ? HOOK_SECONDS : 3, length);
    // A hook always opens the clip, worded like the Publish title when there is one.
    const start = preset.hook ? 0 : clamp(video.currentTime - state().range.start, 0, Math.max(0, length - duration));
    const stacked = state().texts.filter((t) => t.start < start + duration && t.end > start).length;
    const item = {
      id: newId(),
      start,
      end: start + duration,
      text: preset.hook ? (state().meta?.title ?? '').trim() || 'Wait for the end…' : 'Your text',
      x: 0.5,
      y: (preset.hook ? HOOK_Y : 0.3) + (stacked % 5) * 0.08,
      preset: preset.id,
      style: { ...BASE, ...preset.style },
    };
    store.set((s) => ({ texts: [...s.texts, item], selection: { type: 'text', id: item.id } }));
    select(item.id);
  }

  function remove(id) {
    store.set((s) => ({ texts: s.texts.filter((t) => t.id !== id), selection: { type: null, id: null } }));
  }

  function applyPreset(presetId) {
    const id = selectedId();
    const item = id && itemById(id);
    if (!item) {
      add(presetId);
      return;
    }
    const preset = PRESETS.find((p) => p.id === presetId);
    const { size, align } = { ...BASE, ...item.style };
    update(id, { preset: presetId, style: { ...BASE, ...preset.style, size, align } });
  }

  panel.innerHTML = `
    <h2 class="ed-panel__title">Text</h2>
    <div class="ed-row tx-adds">
      <button class="btn btn--sm btn--primary tx-add" type="button">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
        Add text
      </button>
      <button class="btn btn--sm btn--ghost tx-hook" type="button" title="Big title over the first 3 seconds">Add hook</button>
    </div>
    <h3 class="ed-sub">Presets</h3>
    <div class="tx-tabs" role="tablist" aria-label="Preset groups"></div>
    <div class="tx-grid"></div>
    <p class="ed-hint tx-hint"></p>`;

  const tabsEl = panel.querySelector('.tx-tabs');
  const grid = panel.querySelector('.tx-grid');
  const hint = panel.querySelector('.tx-hint');
  panel.querySelector('.tx-add').addEventListener('click', () => add(DEFAULT_PRESET));
  panel.querySelector('.tx-hook').addEventListener('click', () => add('hook-pop'));

  let activeTab = 'trending';
  const tabButtons = TABS.map((tab) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'tx-tab';
    button.setAttribute('role', 'tab');
    button.textContent = tab.label;
    button.addEventListener('click', () => {
      activeTab = tab.id;
      renderGrid();
    });
    tabsEl.append(button);
    return [tab.id, button];
  });

  const tiles = new Map();
  for (const preset of PRESETS) {
    const tile = document.createElement('button');
    tile.type = 'button';
    tile.className = 'tx-tile';
    tile.title = preset.label;
    tile.setAttribute('aria-label', `${preset.label} text style`);
    tile.append(tileSample(preset));
    tile.addEventListener('click', () => applyPreset(preset.id));
    tiles.set(preset.id, tile);
  }

  function renderGrid() {
    for (const [id, button] of tabButtons) button.setAttribute('aria-selected', String(id === activeTab));
    grid.replaceChildren(...TABS.find((t) => t.id === activeTab).presets.map((p) => tiles.get(p.id)));
    syncPanel();
  }

  function syncPanel() {
    const item = itemById(selectedId());
    for (const [id, tile] of tiles) tile.setAttribute('aria-pressed', String(item?.preset === id));
    hint.textContent = item ? 'Pick a style to restyle the selected text.' : 'Pick a style to add text at the playhead.';
  }

  renderGrid();

  // Overlapping texts go on separate rows of the track, like stacked layers.
  function lanesOf(texts) {
    const ends = [];
    const lanes = new Map();
    for (const item of [...texts].sort((a, b) => a.start - b.start)) {
      let lane = ends.findIndex((end) => end <= item.start + 0.001);
      if (lane === -1) lane = Math.min(ends.length, MAX_LANES - 1);
      ends[lane] = Math.max(ends[lane] ?? 0, item.end);
      lanes.set(item.id, lane);
    }
    return { lanes, count: Math.max(1, ends.length) };
  }

  const track = timeline.addTrack({
    id: 'text',
    label: 'Text',
    order: 4,
    height: 36,
    keys: ['texts', 'selection', 'range'],
    render(lane) {
      const { texts, range } = state();
      const { lanes, count } = lanesOf(texts);
      track.row.style.height = `${10 + count * 26}px`;
      timeline.blocks(lane, texts, {
        getStart: (t) => t.start,
        getEnd: (t) => t.end,
        label: (t) => t.text.split('\n')[0],
        className: (t) => `tx-block tx-lane-${lanes.get(t.id)}`,
        selectedId: selectedId(),
        offset: range.start,
        bounds: { min: 0, max: range.end - range.start },
        minDuration: 0.3,
        onSelect: select,
        onDelete: remove,
        onMove: (id, start, end, { done }) => update(id, { start, end }, done),
      });
    },
  });

  const overlay = ctx.overlayCanvas;
  const box = overlay.parentElement;
  const frame = document.createElement('div');
  frame.className = 'tx-frame';
  frame.hidden = true;
  frame.innerHTML = '<i></i><i></i><i></i><i></i>';
  const guides = ['x', 'y'].map((axis) => {
    const guide = document.createElement('div');
    guide.className = `tx-guide tx-guide--${axis}`;
    guide.hidden = true;
    return guide;
  });
  box.append(frame, ...guides);

  const scale = () => box.clientWidth / state().output.width;
  const visible = (item) => {
    const t = video.currentTime - state().range.start;
    return t >= item.start && t < item.end && t < clipLength();
  };
  const showsText = () => !overlay.hidden && overlay.style.visibility !== 'hidden';

  function hitTest(event) {
    if (!showsText()) return null;
    const rect = box.getBoundingClientRect();
    const k = scale();
    const px = (event.clientX - rect.left) / k;
    const py = (event.clientY - rect.top) / k;
    const slop = 8 / k;
    const texts = state().texts.filter(visible);
    const selected = texts.find((t) => t.id === selectedId());
    for (const item of selected ? [selected, ...texts.reverse()] : texts.reverse()) {
      const b = boundsOf(item, state().output);
      if (px >= b.x - slop && px <= b.x + b.w + slop && py >= b.y - slop && py <= b.y + b.h + slop) return item;
    }
    return null;
  }

  let frameKey = '';
  function syncFrame() {
    const item = itemById(selectedId());
    const show = Boolean(item && showsText() && visible(item));
    const key = show ? JSON.stringify([item, state().output, box.clientWidth, box.clientHeight]) : '';
    if (key === frameKey) return;
    frameKey = key;
    frame.hidden = !show;
    if (!show) return;
    const k = scale();
    const b = boundsOf(item, state().output);
    const margin = 4;
    Object.assign(frame.style, {
      left: `${b.x * k - margin}px`,
      top: `${b.y * k - margin}px`,
      width: `${b.w * k + margin * 2}px`,
      height: `${b.h * k + margin * 2}px`,
    });
  }

  // Capture phase so a press on the selected text never reaches the crop drag underneath.
  box.addEventListener(
    'pointerdown',
    (event) => {
      if (event.button !== 0) return;
      const item = hitTest(event);
      if (!item) return;
      if (item.id !== selectedId()) {
        // Unselected text: the crop drag still runs; a click without a drag selects the text.
        const from = { x: event.clientX, y: event.clientY };
        box.addEventListener(
          'pointerup',
          (e) => {
            if (Math.hypot(e.clientX - from.x, e.clientY - from.y) < 4) select(item.id);
          },
          { once: true }
        );
        return;
      }
      event.stopPropagation();
      event.preventDefault();
      box.setPointerCapture(event.pointerId);
      const rect = box.getBoundingClientRect();
      const from = { x: event.clientX, y: event.clientY, cx: item.x, cy: item.y };
      const snapX = 8 / rect.width;
      const snapY = 8 / rect.height;
      // Keep the whole text on screen: its centre stays half a box away from every edge.
      const { output } = state();
      const b = boundsOf(item, output);
      const half = { x: Math.min(0.5, b.w / 2 / output.width), y: Math.min(0.5, b.h / 2 / output.height) };
      let moved = false;
      frame.classList.add('is-dragging');

      const move = (e) => {
        if (!moved && Math.hypot(e.clientX - from.x, e.clientY - from.y) < 3) return;
        moved = true;
        let x = clamp(from.cx + (e.clientX - from.x) / rect.width, half.x, 1 - half.x);
        let y = clamp(from.cy + (e.clientY - from.y) / rect.height, half.y, 1 - half.y);
        const onX = Math.abs(x - 0.5) < snapX;
        const onY = Math.abs(y - 0.5) < snapY;
        if (onX) x = 0.5;
        if (onY) y = 0.5;
        guides[0].hidden = !onX;
        guides[1].hidden = !onY;
        update(item.id, { x, y }, false);
      };
      const up = () => {
        frame.classList.remove('is-dragging');
        for (const guide of guides) guide.hidden = true;
        box.removeEventListener('pointermove', move);
        box.removeEventListener('pointerup', up);
        box.removeEventListener('pointercancel', up);
        if (moved) store.commit();
      };
      box.addEventListener('pointermove', move);
      box.addEventListener('pointerup', up);
      box.addEventListener('pointercancel', up);
    },
    true
  );

  const editors = new Set();
  box.addEventListener('dblclick', (event) => {
    const item = hitTest(event);
    if (!item) return;
    select(item.id);
    for (const fn of editors) fn();
  });

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Delete' && event.key !== 'Backspace') return;
    if (event.defaultPrevented || event.target.closest('input, textarea, select, [contenteditable="true"], .tl-block')) return;
    const id = selectedId();
    if (!id) return;
    event.preventDefault();
    remove(id);
  });

  // Captions mount first (tool order) and own the subtitle renderer.
  ctx.captions.addAssLayer(textLayer);
  ctx.captions.requestRender();

  function loop() {
    syncFrame();
    requestAnimationFrame(loop);
  }
  requestAnimationFrame(loop);

  // Canvas measures with fallback metrics until the TTFs are in, which would move line breaks.
  Promise.all(FONTS.map((f) => document.fonts.load(`${f.weight} 40px "${family(f)}"`)))
    .catch(() => {})
    .then(() => {
      frameKey = '';
      ctx.captions?.requestRender?.();
    });

  store.subscribe((next, prev) => {
    if (next.texts !== prev.texts || next.output !== prev.output || next.range !== prev.range) ctx.captions?.requestRender?.();
    if (next.selection !== prev.selection || next.texts !== prev.texts) syncPanel();
  });

  return { update, updateStyle, remove, itemById, selectedId, onEdit: (fn) => editors.add(fn) };
}

function mountInspector(panel, ctx, api) {
  const { store } = ctx;
  const state = () => store.get();

  panel.innerHTML = `
    <div class="tx-insp__head">
      <h2 class="ed-panel__title">Text</h2>
      <button class="tx-delete" type="button" data-t="delete" aria-label="Delete text" title="Delete (Del)">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3" /></svg>
      </button>
    </div>
    <textarea class="tx-input" data-t="text" rows="3" aria-label="Text" spellcheck="true"></textarea>

    <div class="tx-sec">Font</div>
    <select class="tx-select" data-t="font" aria-label="Font"></select>
    <div class="tx-row"><span>Size</span><input data-t="size" type="range" min="2" max="16" step="0.1" aria-label="Size" /><output data-t="size-value" class="mono"></output></div>
    <div class="tx-toolbar">
      <div class="tx-seg" role="group" aria-label="Text style">
        <button type="button" data-t="bold" aria-pressed="false" title="Bold"><b>B</b></button>
        <button type="button" data-t="italic" aria-pressed="false" title="Italic"><i>I</i></button>
        <button type="button" data-t="uppercase" aria-pressed="false" title="Uppercase">AA</button>
      </div>
      <div class="tx-seg" role="group" aria-label="Alignment">
        <button type="button" data-align="left" aria-pressed="false" title="Align left"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4 6h16M4 12h10M4 18h13" /></svg></button>
        <button type="button" data-align="center" aria-pressed="false" title="Align centre"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4 6h16M7 12h10M5.5 18h13" /></svg></button>
        <button type="button" data-align="right" aria-pressed="false" title="Align right"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4 6h16M10 12h10M7 18h13" /></svg></button>
      </div>
    </div>

    <div class="tx-sec">Colour</div>
    <div class="tx-row"><span>Text</span><input data-t="color" type="color" aria-label="Text colour" /></div>
    <div class="tx-row" data-group="outline"><span>Outline</span><input data-t="outline" type="color" aria-label="Outline colour" /><input data-t="outlineWidth" type="range" min="0" max="14" step="0.5" aria-label="Outline width" /><output data-t="outlineWidth-value" class="mono"></output></div>
    <div class="tx-row"><span>Shadow</span><input data-t="shadowColor" type="color" aria-label="Shadow colour" /><input data-t="shadow" type="range" min="0" max="20" step="0.5" aria-label="Shadow distance" /><output data-t="shadow-value" class="mono"></output></div>

    <div class="ed-switch-row tx-box-row">
      <span><strong>Background</strong><small>Box behind the text</small></span>
      <button data-t="box" class="ed-switch" type="button" role="switch" aria-checked="false" aria-label="Background box"></button>
    </div>
    <div class="tx-row" data-t="box-opts"><span>Box</span><input data-t="boxColor" type="color" aria-label="Box colour" /><input data-t="boxOpacity" type="range" min="0" max="100" step="5" aria-label="Box opacity" /><output data-t="boxOpacity-value" class="mono"></output></div>

    <div class="tx-sec">Animation</div>
    <div class="tx-seg tx-seg--wide" role="group" aria-label="Entrance animation" data-t="animation"></div>

    <div class="tx-sec">Timing</div>
    <div class="ed-fields">
      <label class="field"><span>Start</span><input data-t="start" type="text" inputmode="decimal" spellcheck="false" class="mono" /></label>
      <label class="field"><span>End</span><input data-t="end" type="text" inputmode="decimal" spellcheck="false" class="mono" /></label>
    </div>`;

  const t = (name) => panel.querySelector(`[data-t="${name}"]`);
  const text = t('text');
  const fontSelect = t('font');
  const animationGroup = t('animation');
  const alignButtons = [...panel.querySelectorAll('[data-align]')];
  const toggles = ['bold', 'italic', 'uppercase'].map((key) => [key, t(key)]);
  const sliders = ['size', 'outlineWidth', 'shadow', 'boxOpacity'].map((key) => [key, t(key), t(`${key}-value`)]);
  const colors = ['color', 'outline', 'shadowColor', 'boxColor'].map((key) => [key, t(key)]);
  const boxSwitch = t('box');
  const times = { start: t('start'), end: t('end') };

  fontSelect.append(
    ...FONTS.map((f) => {
      const option = document.createElement('option');
      option.value = f.name;
      option.textContent = f.label;
      return option;
    })
  );

  const animationButtons = ANIMATIONS.map(([value, label]) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.value = value;
    button.textContent = label;
    animationGroup.append(button);
    return button;
  });

  const id = () => api.selectedId();
  const current = () => api.itemById(id());
  const setStyle = (patch, history = true) => id() && api.updateStyle(id(), { ...patch }, history);
  // Style edits by hand leave the preset, so its tile is no longer shown as picked.
  const restyle = (patch, history = true) => id() && api.update(id(), { preset: null, style: { ...current().style, ...patch } }, history);

  text.addEventListener('input', () => id() && api.update(id(), { text: text.value }, false));
  text.addEventListener('change', () => store.commit());

  fontSelect.addEventListener('change', () => restyle({ font: fontSelect.value }));

  for (const [key, button] of toggles) {
    button.addEventListener('click', () => restyle({ [key]: !current().style[key] }));
  }
  for (const button of alignButtons) {
    button.addEventListener('click', () => setStyle({ align: button.dataset.align }));
  }
  for (const button of animationButtons) {
    button.addEventListener('click', () => setStyle({ animation: button.dataset.value }));
  }
  for (const [key, input] of sliders) {
    input.addEventListener('input', () => (key === 'size' ? setStyle : restyle)({ [key]: Number(input.value) }, false));
    input.addEventListener('change', () => store.commit());
  }
  for (const [key, input] of colors) {
    input.addEventListener('input', () => restyle({ [key]: input.value }, false));
    input.addEventListener('change', () => store.commit());
  }
  boxSwitch.addEventListener('click', () => restyle({ box: !current().style.box }));

  for (const [key, input] of Object.entries(times)) {
    input.addEventListener('change', () => {
      const item = current();
      const seconds = parseTime(input.value);
      if (item && Number.isFinite(seconds)) {
        const length = state().range.end - state().range.start;
        if (key === 'start') {
          const start = clamp(seconds, 0, item.end - 0.3);
          api.update(item.id, { start });
        } else {
          api.update(item.id, { end: clamp(seconds, item.start + 0.3, length) });
        }
      }
      render(true);
    });
  }

  t('delete').addEventListener('click', () => id() && api.remove(id()));

  api.onEdit(() => {
    text.focus();
    text.select();
  });

  function render(force = false) {
    const item = current();
    if (!item) return;
    const style = { ...BASE, ...item.style };
    const idle = (input) => force === true || document.activeElement !== input;
    if (idle(text) && text.value !== item.text) text.value = item.text;
    fontSelect.value = style.font;
    for (const [key, button] of toggles) button.setAttribute('aria-pressed', String(Boolean(style[key])));
    for (const button of alignButtons) button.setAttribute('aria-pressed', String(button.dataset.align === style.align));
    for (const button of animationButtons) button.setAttribute('aria-pressed', String(button.dataset.value === style.animation));
    for (const [key, input, output] of sliders) {
      if (idle(input)) input.value = String(style[key]);
      output.textContent = key === 'boxOpacity' ? `${style[key]}%` : String(style[key]);
    }
    for (const [key, input] of colors) if (idle(input)) input.value = style[key];
    boxSwitch.setAttribute('aria-checked', String(style.box));
    t('box-opts').hidden = !style.box;
    for (const el of panel.querySelectorAll('[data-group="outline"]')) el.classList.toggle('tx-off', style.box);
    for (const [key, input] of Object.entries(times)) if (idle(input)) input.value = clock(item[key]);
  }

  store.subscribe((next, prev) => {
    if (next.texts !== prev.texts || next.selection !== prev.selection) render();
  });
  render(true);
}
