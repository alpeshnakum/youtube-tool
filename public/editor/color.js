import { registerTool } from './shell.js';
import { el } from './util.js';

const ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9" /><path d="M12 3v18M12 3a9 9 0 0 1 0 18" fill="currentColor" fill-opacity="0.35" /></svg>';

export const DEFAULT_COLOR = { brightness: 1, contrast: 1, saturation: 1, warmth: 0, lut: null, lutName: '' };

const PRESETS = [
  ['none', 'Original', {}],
  ['vivid', 'Vivid', { brightness: 1.03, contrast: 1.1, saturation: 1.35 }],
  ['punch', 'Punch', { brightness: 0.98, contrast: 1.25, saturation: 1.2 }],
  ['warm', 'Warm', { brightness: 1.02, contrast: 1.05, saturation: 1.1, warmth: 0.6 }],
  ['cool', 'Cool', { contrast: 1.05, saturation: 1.05, warmth: -0.6 }],
  ['fade', 'Faded', { brightness: 1.06, contrast: 0.82, saturation: 0.8 }],
  ['mono', 'Mono', { contrast: 1.15, saturation: 0 }],
];

const SLIDERS = [
  ['brightness', 'Bright', 0.5, 1.5, 0.01],
  ['contrast', 'Contrast', 0.5, 1.5, 0.01],
  ['saturation', 'Colour', 0, 2, 0.01],
  ['warmth', 'Warmth', -1, 1, 0.01],
];

// Brightness, then saturation (the CSS/SVG saturate matrix), then warmth (red up, blue down), as
// one 3×3 matrix; contrast is a slope around mid-grey applied after it. The export gets these
// same numbers, so ffmpeg's colorchannelmixer + lutrgb reproduce the preview.
export function gradeOf(color) {
  const { brightness: b, saturation: s, warmth: w, contrast } = { ...DEFAULT_COLOR, ...color };
  const sat = [0.213 + 0.787 * s, 0.715 - 0.715 * s, 0.072 - 0.072 * s, 0.213 - 0.213 * s, 0.715 + 0.285 * s, 0.072 - 0.072 * s, 0.213 - 0.213 * s, 0.715 - 0.715 * s, 0.072 + 0.928 * s];
  const warm = [1 + 0.15 * w, 1, 1 - 0.15 * w];
  const matrix = sat.map((v, i) => v * b * warm[Math.floor(i / 3)]);
  return { matrix, contrast };
}

export const isNeutral = (color) => {
  const c = { ...DEFAULT_COLOR, ...color };
  return c.brightness === 1 && c.contrast === 1 && c.saturation === 1 && c.warmth === 0 && !c.lut;
};

// The preview's SVG filter: the matrix in sRGB (not the default linearRGB, which would not match
// ffmpeg), then the contrast slope.
function svgFilter() {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('aria-hidden', 'true');
  svg.style.cssText = 'position:absolute;width:0;height:0;overflow:hidden;pointer-events:none';
  svg.innerHTML = `<filter id="ed-grade" color-interpolation-filters="sRGB"><feColorMatrix type="matrix" /><feComponentTransfer><feFuncR type="linear" /><feFuncG type="linear" /><feFuncB type="linear" /></feComponentTransfer></filter>`;
  document.body.append(svg);
  const matrixEl = svg.querySelector('feColorMatrix');
  const funcs = [...svg.querySelectorAll('feFuncR, feFuncG, feFuncB')];
  return ({ matrix: m, contrast }) => {
    matrixEl.setAttribute('values', `${m[0]} ${m[1]} ${m[2]} 0 0 ${m[3]} ${m[4]} ${m[5]} 0 0 ${m[6]} ${m[7]} ${m[8]} 0 0 0 0 0 1 0`);
    for (const f of funcs) {
      f.setAttribute('slope', String(contrast));
      f.setAttribute('intercept', String(0.5 - 0.5 * contrast));
    }
  };
}

function parseCube(text) {
  const lines = text.split('\n');
  const size = Number(/LUT_3D_SIZE\s+(\d+)/.exec(text)?.[1]);
  const table = new Float32Array(size ** 3 * 3);
  let i = 0;
  for (const line of lines) {
    if (!/^-?[\d.]/.test(line)) continue;
    for (const v of line.split(' ')) table[i++] = Number(v);
  }
  return { size, table };
}

// Trilinear lookup over the picture's pixels, like ffmpeg's lut3d=interp=trilinear.
function lutPass({ size, table }) {
  const n = size - 1;
  return (c, w, h) => {
    const image = c.getImageData(0, 0, w, h);
    const px = image.data;
    const at = (r, g, b, k) => table[((b * size + g) * size + r) * 3 + k];
    for (let p = 0; p < px.length; p += 4) {
      const fr = (px[p] / 255) * n;
      const fg = (px[p + 1] / 255) * n;
      const fb = (px[p + 2] / 255) * n;
      const r0 = Math.min(n - 1, Math.floor(fr));
      const g0 = Math.min(n - 1, Math.floor(fg));
      const b0 = Math.min(n - 1, Math.floor(fb));
      const dr = fr - r0;
      const dg = fg - g0;
      const db = fb - b0;
      for (let k = 0; k < 3; k++) {
        const c00 = at(r0, g0, b0, k) * (1 - dr) + at(r0 + 1, g0, b0, k) * dr;
        const c10 = at(r0, g0 + 1, b0, k) * (1 - dr) + at(r0 + 1, g0 + 1, b0, k) * dr;
        const c01 = at(r0, g0, b0 + 1, k) * (1 - dr) + at(r0 + 1, g0, b0 + 1, k) * dr;
        const c11 = at(r0, g0 + 1, b0 + 1, k) * (1 - dr) + at(r0 + 1, g0 + 1, b0 + 1, k) * dr;
        px[p + k] = ((c00 * (1 - dg) + c10 * dg) * (1 - db) + (c01 * (1 - dg) + c11 * dg) * db) * 255;
      }
    }
    c.putImageData(image, 0, 0);
  };
}

export function registerColor({ preview }) {
  registerTool({
    id: 'color',
    label: 'Color',
    order: 55,
    icon: ICON,
    mount(panel, ctx) {
      const { store } = ctx;
      const color = () => ({ ...DEFAULT_COLOR, ...store.get().color });
      const set = (patch, history = true) => store.set({ color: { ...color(), ...patch } }, { history });
      const setFilter = svgFilter();
      const luts = new Map();

      const tiles = PRESETS.map(([id, label, values]) => {
        const tile = el('button', { type: 'button', className: 'co-tile', textContent: label });
        tile.dataset.preset = id;
        tile.addEventListener('click', () => set({ ...DEFAULT_COLOR, lut: color().lut, lutName: color().lutName, ...values }));
        return [values, tile];
      });
      const sliders = SLIDERS.map(([key, label, min, max, step]) => {
        const input = el('input', { type: 'range', min, max, step, ariaLabel: label });
        const out = el('output', { className: 'mono' });
        input.addEventListener('input', () => set({ [key]: Number(input.value) }, false));
        input.addEventListener('change', () => store.commit());
        input.addEventListener('dblclick', () => set({ [key]: DEFAULT_COLOR[key] }));
        return { key, input, out, row: el('div', { className: 'tx-row' }, [el('span', { textContent: label }), input, out]) };
      });
      const file = el('input', { type: 'file', accept: '.cube', hidden: true });
      const lutBtn = el('button', { type: 'button', className: 'btn btn--sm btn--ghost', textContent: 'Load .cube LUT' });
      const lutName = el('span', { className: 'co-lut__name' });
      const lutRemove = el('button', { type: 'button', className: 'cap-link', textContent: 'Remove' });
      const note = el('p', { className: 'ed-note', hidden: true });

      panel.replaceChildren(
        el('h2', { className: 'ed-panel__title', textContent: 'Color' }),
        el('div', { className: 'co-tiles' }, tiles.map(([, t]) => t)),
        el('h3', { className: 'ed-sub', textContent: 'Adjust' }),
        ...sliders.map((s) => s.row),
        el('p', { className: 'ed-hint', textContent: 'Double-click a slider to reset it.' }),
        el('h3', { className: 'ed-sub', textContent: 'LUT' }),
        el('div', { className: 'co-lut' }, [lutBtn, lutName, lutRemove, file]),
        note
      );

      lutBtn.addEventListener('click', () => file.click());
      lutRemove.addEventListener('click', () => set({ lut: null, lutName: '' }));
      file.addEventListener('change', async () => {
        const picked = file.files[0];
        file.value = '';
        if (!picked) return;
        note.hidden = true;
        try {
          const response = await fetch('/api/luts', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: await picked.text() });
          const payload = await response.json().catch(() => ({}));
          if (!response.ok) throw new Error(payload.error || 'Could not read that LUT.');
          set({ lut: payload.lutId, lutName: picked.name.replace(/\.cube$/i, '') });
        } catch (error) {
          note.textContent = error.message;
          note.hidden = false;
        }
      });

      async function lutFor(id) {
        if (!luts.has(id)) {
          luts.set(
            id,
            fetch(`/api/luts/${id}`).then((r) => (r.ok ? r.text() : Promise.reject(new Error('missing')))).then((text) => lutPass(parseCube(text)))
          );
        }
        return luts.get(id);
      }

      let applied = '';
      async function apply() {
        const c = color();
        const key = JSON.stringify(c);
        if (key === applied) return;
        applied = key;
        setFilter(gradeOf(c));
        const pass = c.lut ? await lutFor(c.lut).catch(() => null) : null;
        if (applied !== key) return;
        if (c.lut && !pass) {
          note.textContent = 'That LUT is no longer on this computer; load it again.';
          note.hidden = false;
        }
        preview.setGrade({ filter: isNeutral({ ...c, lut: null }) ? 'none' : 'url(#ed-grade)', apply: pass });
      }

      function render() {
        const c = color();
        for (const s of sliders) {
          if (document.activeElement !== s.input) s.input.value = String(c[s.key]);
          s.out.textContent = s.key === 'warmth' ? c[s.key].toFixed(2) : `${Math.round(c[s.key] * 100)}%`;
        }
        for (const [values, tile] of tiles) {
          const on = SLIDERS.every(([key]) => (values[key] ?? DEFAULT_COLOR[key]) === c[key]);
          tile.setAttribute('aria-pressed', String(on));
        }
        lutName.textContent = c.lut ? c.lutName || 'LUT' : 'None';
        lutRemove.hidden = !c.lut;
        apply();
      }

      store.subscribe((next, prev) => next.color !== prev.color && render());
      render();
    },
  });

  // Added to the export body only when the picture is graded.
  return (body, state) => {
    const color = { ...DEFAULT_COLOR, ...state.color };
    if (isNeutral(color)) return;
    body.grade = { ...gradeOf(color), ...(color.lut ? { lut: color.lut } : {}) };
  };
}
