import { parseTime } from '../time.js';
import { clock } from './timeline.js';
import { clamp, el, newId } from './util.js';

const HIGHLIGHTED = ['karaoke', 'highlight', 'reveal', 'grow', 'bounce'];

// The user's own looks, shared by every project in this browser.
const USER_KEY = 'editor:captionPresets';

function readUserPresets() {
  try {
    const list = JSON.parse(localStorage.getItem(USER_KEY));
    return Array.isArray(list) ? list.filter((p) => p && typeof p.id === 'string' && typeof p.label === 'string' && p.style && typeof p.style === 'object') : [];
  } catch {
    return [];
  }
}

function writeUserPresets(list) {
  try {
    localStorage.setItem(USER_KEY, JSON.stringify(list));
    return true;
  } catch {
    return false;
  }
}

function hexAlpha(hex, alpha) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return `rgba(${r},${g},${b},${alpha})`;
}

// Draws two sample words with the style's font, colours, outline, shadow, glow and box, scaled
// from the export size (1080×1920) down to the tile.
function drawSample(canvas, style, family) {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth || 84;
  const h = canvas.clientHeight || 64;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  const c = canvas.getContext('2d');
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  const bg = c.createLinearGradient(0, 0, w, h);
  bg.addColorStop(0, '#3a3a48');
  bg.addColorStop(1, '#16161c');
  c.fillStyle = bg;
  c.fillRect(0, 0, w, h);

  const words = style.uppercase ? ['YOUR', 'TEXT'] : ['Your', 'text'];
  let size = clamp(style.size * 2.9, 11, 24);
  c.font = `${size}px "${family}"`;
  size *= Math.min(1, (w - 12) / c.measureText(words.join(' ')).width);
  c.font = `${size}px "${family}"`;
  c.textBaseline = 'middle';
  const unit = (size / ((1920 * style.size) / 100)) * 1.92;
  const space = c.measureText(' ').width;
  const widths = words.map((word) => c.measureText(word).width);
  const total = widths[0] + space + widths[1];
  const x0 = (w - total) / 2;
  const y = h / 2 + 1;
  const xs = [x0, x0 + widths[0] + space];

  const colour = (i) => {
    if (!HIGHLIGHTED.includes(style.animation)) return style.color;
    if (style.animation === 'karaoke') return i === 0 ? style.highlight : style.color;
    return i === 1 ? style.highlight : style.color;
  };

  if (style.box) {
    const pad = size * 0.25;
    c.fillStyle = hexAlpha(style.boxColor, style.boxOpacity / 100);
    c.fillRect(x0 - pad, y - size * 0.62 - pad / 2, total + pad * 2, size * 1.24 + pad);
  }
  if (style.shadow > 0) {
    const d = Math.max(1, style.shadow * unit);
    c.fillStyle = 'rgba(0,0,0,0.5)';
    words.forEach((word, i) => c.fillText(word, xs[i] + d, y + d));
  }
  const outline = style.box ? 0 : style.outlineWidth * unit;
  if (outline > 0) {
    c.lineJoin = 'round';
    c.lineWidth = Math.max(1, outline * 2);
    c.strokeStyle = style.outline;
    if (style.blur > 0) c.filter = `blur(${Math.max(0.5, style.blur * unit)}px)`;
    words.forEach((word, i) => c.strokeText(word, xs[i], y));
    c.filter = 'none';
  }
  words.forEach((word, i) => {
    c.fillStyle = colour(i);
    c.fillText(word, xs[i], y);
  });
}

const fontFamily = (font) => `cap-${font.file}`;
let fontsLoading = null;

function loadFonts(fonts) {
  fontsLoading ??= Promise.all(
    fonts.map((font) => {
      const face = new FontFace(fontFamily(font), `url(/fonts/${font.file})`);
      document.fonts.add(face);
      return face.load().catch(() => {});
    })
  );
  return fontsLoading;
}

export function mountCaptionInspector(panel, api) {
  const { store, fonts, presets, animations, defaultOffset, resolveStyle, applyStyle, updateSegment, retime, setCaptions } = api;

  const state = () => store.get();
  const segment = () => {
    const { selection, captions } = state();
    return selection?.type === 'caption' ? captions.segments.find((s) => s.id === selection.id) : null;
  };
  const current = () => resolveStyle(segment()?.style ?? state().captions.style);
  const fontOf = (name) => fonts.find((f) => f.name === name) ?? fonts[2];

  const text = el('textarea', { className: 'cap-insp__text', rows: 2, ariaLabel: 'Caption text', spellcheck: false });
  const startInput = el('input', { type: 'text', className: 'mono', inputMode: 'decimal', spellcheck: false });
  const endInput = el('input', { type: 'text', className: 'mono', inputMode: 'decimal', spellcheck: false });
  const override = el('p', { className: 'cap-insp__override', hidden: true });
  const resetBtn = el('button', { type: 'button', className: 'cap-link', textContent: 'Use shared style' });
  override.append(el('span', { textContent: 'This caption has its own style.' }), resetBtn);

  const tabs = ['basic', 'advanced'].map((id) =>
    el('button', { type: 'button', role: 'tab', className: 'cap-tab', id: `cap-tab-${id}`, textContent: id === 'basic' ? 'Basic' : 'Advanced' })
  );
  const grid = el('div', { className: 'cap-presets-grid', role: 'group', ariaLabel: 'Caption presets' });
  const mineGrid = el('div', { className: 'cap-presets-grid', role: 'group', ariaLabel: 'Your caption presets' });
  const mineEmpty = el('p', { className: 'cap-hint', textContent: 'Save the current look to reuse it on any clip.' });
  const nameInput = el('input', { type: 'text', className: 'cap-mine__name', placeholder: 'Preset name', maxLength: 40, ariaLabel: 'Preset name' });
  const saveBtn = el('button', { type: 'button', className: 'btn btn--sm btn--ghost', textContent: 'Save style' });
  const basic = el('div', { role: 'tabpanel', className: 'cap-tabpanel' }, [
    grid,
    el('h3', { className: 'ed-sub', textContent: 'Your presets' }),
    mineGrid,
    mineEmpty,
    el('div', { className: 'cap-mine__save' }, [nameInput, saveBtn]),
  ]);
  const advanced = el('div', { role: 'tabpanel', className: 'cap-tabpanel', hidden: true });
  const applyAll = el('input', { type: 'checkbox' });

  panel.replaceChildren(
    el('h2', { className: 'ed-panel__title', textContent: 'Caption' }),
    text,
    el('div', { className: 'ed-fields ed-fields--row cap-insp__times' }, [
      el('label', { className: 'field' }, [el('span', { textContent: 'Start' }), startInput]),
      el('label', { className: 'field' }, [el('span', { textContent: 'End' }), endInput]),
    ]),
    el('div', { className: 'cap-tabs', role: 'tablist', ariaLabel: 'Caption style' }, tabs),
    basic,
    advanced,
    override,
    el('label', { className: 'cap-check cap-insp__all' }, [applyAll, 'Apply to all captions'])
  );

  tabs.forEach((tab, i) => {
    tab.addEventListener('click', () => {
      tabs.forEach((t, j) => t.setAttribute('aria-selected', String(i === j)));
      basic.hidden = i !== 0;
      advanced.hidden = i !== 1;
    });
  });
  tabs[0].setAttribute('aria-selected', 'true');
  tabs[1].setAttribute('aria-selected', 'false');

  text.addEventListener('input', () => {
    const s = segment();
    if (s) updateSegment(s.id, { text: text.value.replace(/\s+/g, ' ').trim() }, { history: false });
  });
  text.addEventListener('change', () => store.commit());

  for (const [input, key] of [[startInput, 'start'], [endInput, 'end']]) {
    input.addEventListener('change', () => {
      const s = segment();
      const value = parseTime(input.value);
      if (s && Number.isFinite(value)) {
        if (key === 'start') retime(s.id, value, value + (s.end - s.start));
        else retime(s.id, s.start, value);
      }
      render(true);
    });
  }

  const tiles = presets.map((preset) => {
    const style = resolveStyle({ ...preset.style, preset: preset.id });
    const canvas = el('canvas', { className: 'cap-tile__sample' });
    const tile = el('button', { type: 'button', className: `cap-tile${preset.id === 'none' ? ' cap-tile--none' : ''}`, title: preset.label }, [
      preset.id === 'none'
        ? el('span', {
            className: 'cap-tile__sample cap-tile__none',
            innerHTML: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><circle cx="12" cy="12" r="8" /><path d="M6.5 17.5l11-11" /></svg>',
          })
        : canvas,
      el('span', { className: 'cap-tile__label', textContent: preset.label }),
    ]);
    tile.addEventListener('click', () => applyStyle({ ...preset.style, preset: preset.id }));
    grid.append(tile);
    return { preset, tile, draw: () => preset.id !== 'none' && drawSample(canvas, style, fontFamily(fontOf(style.font))) };
  });
  let userPresets = readUserPresets();
  let userTiles = [];
  function renderUserPresets() {
    userTiles = userPresets.map((preset) => {
      const style = resolveStyle(preset.style);
      const canvas = el('canvas', { className: 'cap-tile__sample' });
      const remove = el('button', { type: 'button', className: 'cap-tile__remove', ariaLabel: `Delete ${preset.label}`, title: 'Delete preset', textContent: '×' });
      const tile = el('button', { type: 'button', className: 'cap-tile', title: preset.label }, [canvas, el('span', { className: 'cap-tile__label', textContent: preset.label })]);
      tile.addEventListener('click', () => applyStyle({ ...preset.style, preset: `user:${preset.id}` }));
      remove.addEventListener('click', () => {
        userPresets = userPresets.filter((p) => p.id !== preset.id);
        writeUserPresets(userPresets);
        renderUserPresets();
      });
      return { preset: { id: `user:${preset.id}` }, tile, wrap: el('div', { className: 'cap-tile-wrap' }, [tile, remove]), draw: () => drawSample(canvas, style, fontFamily(fontOf(style.font))) };
    });
    mineGrid.replaceChildren(...userTiles.map((t) => t.wrap));
    mineEmpty.hidden = userTiles.length > 0;
    loadFonts(fonts).then(() => userTiles.forEach((t) => t.draw()));
    render();
  }

  saveBtn.addEventListener('click', () => {
    const { preset: _, ...style } = current();
    const label = nameInput.value.trim() || `My style ${userPresets.length + 1}`;
    userPresets = [...userPresets, { id: newId(), label, style }];
    if (!writeUserPresets(userPresets)) api.notify('Browser storage is unavailable; the preset lasts until you leave.');
    nameInput.value = '';
    renderUserPresets();
  });
  nameInput.addEventListener('keydown', (event) => event.key === 'Enter' && saveBtn.click());

  const drawTiles = () => tiles.forEach((t) => t.draw());
  loadFonts(fonts).then(drawTiles);

  const controls = {};
  const control = (key, label, input) => {
    controls[key] = input;
    input.addEventListener('input', () => {
      let value = input.type === 'checkbox' ? input.checked : input.type === 'range' || input.type === 'number' ? Number(input.value) : input.value;
      if (key === 'maxWords') {
        if (!(value >= 1)) return;
        value = clamp(Math.round(value), 1, 20);
      }
      const next = { ...current(), [key]: value, preset: null };
      if (key === 'position') next.offset = defaultOffset[value];
      applyStyle(next, { history: false });
    });
    input.addEventListener('change', () => store.commit());
    return el('label', { className: `cap-field${input.type === 'checkbox' ? ' cap-field--check' : ''}` }, [el('span', { textContent: label }), input]);
  };
  const range = (min, max, step) => el('input', { type: 'range', min, max, step });
  const color = () => el('input', { type: 'color' });
  const select = (options) => el('select', {}, options.map(([value, label]) => el('option', { value, textContent: label })));

  advanced.append(
    el('div', { className: 'cap-grid' }, [
      control('font', 'Font', select(fonts.map((f) => [f.name, f.label]))),
      control('animation', 'Animation', select(animations)),
      control('size', 'Size', range(2, 12, 0.1)),
      control('maxWords', 'Words / line', el('input', { type: 'number', min: 1, max: 20, step: 1 })),
      control('color', 'Text', color()),
      control('highlight', 'Highlight', color()),
      control('outline', 'Outline', color()),
      control('outlineWidth', 'Outline width', range(0, 12, 0.5)),
      control('shadow', 'Shadow', range(0, 12, 0.5)),
      control('blur', 'Glow', range(0, 10, 0.5)),
      control('box', 'Box', el('input', { type: 'checkbox' })),
      control('uppercase', 'Uppercase', el('input', { type: 'checkbox' })),
      control('speakerColors', 'Colour by speaker', el('input', { type: 'checkbox' })),
      control('boxColor', 'Box colour', color()),
      control('boxOpacity', 'Box opacity', range(0, 100, 5)),
      control('position', 'Position', select([['top', 'Top'], ['middle', 'Middle'], ['bottom', 'Bottom']])),
      control('offset', 'Offset', range(0, 45, 1)),
    ])
  );

  applyAll.addEventListener('change', () => {
    // Turning it on shares the style of the caption being edited with every caption.
    if (applyAll.checked) setCaptions({ applyToAll: true, style: segment()?.style ?? state().captions.style, segments: state().captions.segments.map(({ style: _, ...s }) => s) });
    else setCaptions({ applyToAll: false });
  });

  resetBtn.addEventListener('click', () => {
    const s = segment();
    if (!s) return;
    const { style: _, ...rest } = s;
    setCaptions({ segments: state().captions.segments.map((x) => (x.id === s.id ? rest : x)) });
  });

  function render(force = false) {
    const s = segment();
    if (!s) return;
    const style = current();
    if (force === true || document.activeElement !== text) text.value = s.text;
    if (force === true || document.activeElement !== startInput) startInput.value = clock(s.start);
    if (force === true || document.activeElement !== endInput) endInput.value = clock(s.end);
    applyAll.checked = state().captions.applyToAll;
    override.hidden = !s.style;
    for (const { preset, tile } of [...tiles, ...userTiles]) tile.setAttribute('aria-pressed', String(style.preset === preset.id));
    for (const [key, input] of Object.entries(controls)) {
      if (document.activeElement === input && input.type !== 'checkbox') continue;
      if (input.type === 'checkbox') input.checked = style[key];
      else input.value = style[key];
    }
    const middle = style.position === 'middle';
    controls.offset.min = middle ? -30 : 0;
    controls.offset.max = middle ? 30 : 45;
    controls.offset.value = style.offset;
    for (const key of ['boxColor', 'boxOpacity']) controls[key].disabled = !style.box;
    controls.outlineWidth.disabled = style.box;
  }

  store.subscribe((next, prev) => {
    if (next.captions !== prev.captions || next.selection !== prev.selection) render();
  });
  renderUserPresets();

  return {
    focusText() {
      text.focus();
      text.select();
    },
  };
}
