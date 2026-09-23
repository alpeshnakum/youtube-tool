import { registerExportHook, registerTool } from './shell.js';
import { assColor, assText } from './ass.js';
import { DEFAULT_BACKGROUND } from './background.js';

const ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2.5" /><path d="M3 16h9" stroke-width="3" /></svg>';

export const DEFAULT_PROGRESS = { enabled: false, position: 'bottom', color: '#ff3b5c', size: 1, track: true };
export const DEFAULT_WATERMARK = { text: '', image: null, ratio: 1, position: 'top-left', size: 16, opacity: 0.85 };

const CORNERS = [
  ['top-left', 'Top left'],
  ['top-right', 'Top right'],
  ['center', 'Centre'],
  ['bottom-left', 'Bottom left'],
  ['bottom-right', 'Bottom right'],
];

// Where a w×h box sits in the output for a corner, 4% of the width in from the edges.
function place(position, w, h, output) {
  const m = Math.round(output.width * 0.04);
  const x = position.endsWith('right') ? output.width - w - m : position === 'center' ? (output.width - w) / 2 : m;
  const y = position.startsWith('bottom') ? output.height - h - m : position === 'center' ? (output.height - h) / 2 : m;
  return { x: Math.round(x), y: Math.round(y) };
}

// Width of the logo in output px (size is a % of the output width) and its even-rounded height,
// the size ffmpeg's scale=w:-2 gives it.
function logoBox(watermark, output) {
  const w = Math.max(2, Math.round((output.width * watermark.size) / 100 / 2) * 2);
  const h = Math.max(2, Math.round((w * watermark.ratio) / 2) * 2);
  return { w, h, ...place(watermark.position, w, h, output) };
}

// The text watermark is an ASS line in a corner, so preview and export draw the same glyphs.
function watermarkLayer(state) {
  const { output, range, watermark = DEFAULT_WATERMARK } = state;
  const text = watermark.text.trim();
  if (!text) return null;
  const size = Math.round((output.width * watermark.size) / 100 / 3.2);
  const m = Math.round(output.width * 0.04);
  const align = { 'top-left': 7, 'top-right': 9, center: 5, 'bottom-left': 1, 'bottom-right': 3 }[watermark.position];
  const x = align === 5 ? output.width / 2 : [7, 1].includes(align) ? m : output.width - m;
  // With a logo in the same corner the text sits just below it (above it at the bottom).
  const logo = watermark.image ? logoBox(watermark, output).h + Math.round(m / 2) : 0;
  const y = align === 5 ? output.height / 2 + (logo ? logo / 2 + size / 2 : 0) : [7, 9].includes(align) ? m + logo : output.height - m - logo;
  const alpha = Math.round(255 * (1 - watermark.opacity));
  return {
    styles: [`Style: Watermark,Inter,${size},&H00FFFFFF&,&H00FFFFFF&,&H00000000&,&H80000000&,-1,0,0,0,100,100,0,0,1,${(size / 18).toFixed(1)},0,${align},0,0,0,1`],
    events: [{ start: range.start, end: range.end, style: 'Watermark', layer: 42, text: `{\\an${align}\\pos(${Math.round(x)},${Math.round(y)})\\alpha&H${alpha.toString(16).padStart(2, '0').toUpperCase()}&}${assText(text)}` }],
  };
}

// A bar that fills across the clip, drawn as an ASS vector shape growing with \t(\fscx) from the
// left edge; the same event renders in the preview (JASSUB) and the export (libass).
function progressLayer(state) {
  const { output, range, progress = DEFAULT_PROGRESS } = state;
  if (!progress.enabled) return null;
  const w = output.width;
  const h = Math.max(2, Math.round((output.height * progress.size) / 100));
  const y = progress.position === 'top' ? 0 : output.height - h;
  const ms = Math.round((range.end - range.start) * 1000);
  const shape = `m 0 0 l ${w} 0 ${w} ${h} 0 ${h}`;
  const style = (name, color, alpha) => `Style: ${name},Inter,20,${assColor(color, alpha)},${assColor(color, alpha)},&H00000000&,&H00000000&,0,0,0,0,100,100,0,0,1,0,0,7,0,0,0,1`;
  const events = [{ start: range.start, end: range.end, style: 'ProgressBar', layer: 41, text: `{\\an7\\pos(0,${y})\\fscx0\\t(0,${ms},\\fscx100)\\p1}${shape}{\\p0}` }];
  const styles = [style('ProgressBar', progress.color, 0)];
  if (progress.track) {
    styles.push(style('ProgressTrack', '#ffffff', 0xb3));
    events.push({ start: range.start, end: range.end, style: 'ProgressTrack', layer: 40, text: `{\\an7\\pos(0,${y})\\p1}${shape}{\\p0}` });
  }
  return { styles, events };
}

export function registerOverlays({ preview }) {
  const images = new Map();
  const imageFor = (id) => {
    if (!images.has(id)) {
      const img = new Image();
      img.src = `/api/images/${id}`;
      images.set(id, img);
      img.decode().then(preview.redraw, () => {});
    }
    return images.get(id);
  };

  let store = null;
  // The picture canvas has the output's aspect, so one scale maps output px onto it.
  preview.addDecoration((c, width) => {
    const { watermark = DEFAULT_WATERMARK, output } = store?.get() ?? {};
    const img = watermark?.image && imageFor(watermark.image);
    if (!img?.complete || !img.naturalWidth) return;
    const box = logoBox(watermark, output);
    const k = width / output.width;
    c.globalAlpha = watermark.opacity;
    c.drawImage(img, box.x * k, box.y * k, box.w * k, box.h * k);
    c.globalAlpha = 1;
  });

  registerExportHook(async (body, state) => {
    const watermark = { ...DEFAULT_WATERMARK, ...state.watermark };
    if (!watermark.image) return;
    const img = imageFor(watermark.image);
    await img.decode().catch(() => {});
    if (!img.naturalWidth) throw new Error('The logo image is missing; load it again.');
    const box = logoBox(watermark, state.output);
    body.logos = [...(body.logos ?? []), { image: watermark.image, x: box.x, y: box.y, width: box.w, opacity: watermark.opacity }];
  });

  registerTool({
    id: 'overlays',
    label: 'Overlays',
    order: 25,
    icon: ICON,
    mount(panel, ctx) {
      store = ctx.store;
      const progress = () => ({ ...DEFAULT_PROGRESS, ...store.get().progress });
      const watermark = () => ({ ...DEFAULT_WATERMARK, ...store.get().watermark });
      const setMark = (patch, history = true) => store.set({ watermark: { ...watermark(), ...patch } }, { history });
      const set = (patch, history = true) => store.set({ progress: { ...progress(), ...patch } }, { history });

      panel.innerHTML = `
        <h2 class="ed-panel__title">Overlays</h2>
        <div class="ed-switch-row ov-first">
          <span><strong>Progress bar</strong><small>Fills up as the clip plays</small></span>
          <button data-o="enabled" class="ed-switch" type="button" role="switch" aria-checked="false" aria-label="Progress bar"></button>
        </div>
        <div data-o="settings">
          <div class="tx-row"><span>Place</span>
            <div class="ed-seg" role="group" aria-label="Progress bar position">
              <button type="button" data-position="top" aria-pressed="false">Top</button>
              <button type="button" data-position="bottom" aria-pressed="false">Bottom</button>
            </div>
          </div>
          <div class="tx-row"><span>Colour</span><input data-o="color" type="color" aria-label="Progress bar colour" /></div>
          <div class="tx-row"><span>Height</span><input data-o="size" type="range" min="0.3" max="3" step="0.1" aria-label="Progress bar height" /><output data-o="size-value" class="mono"></output></div>
          <label class="tx-row"><span>Track</span><input data-o="track" type="checkbox" /> Show the unfilled part</label>
        </div>
        <h3 class="ed-sub">Background</h3>
        <div class="ed-seg" role="group" aria-label="Background behind the person">
          <button type="button" data-bg="none" aria-pressed="true">Keep</button>
          <button type="button" data-bg="blur" aria-pressed="false">Blur</button>
          <button type="button" data-bg="color" aria-pressed="false">Colour</button>
        </div>
        <div class="tx-row" data-b="color-row"><span>Colour</span><input data-b="color" type="color" aria-label="Background colour" /></div>
        <div class="tx-row" data-b="blur-row"><span>Blur</span><input data-b="blur" type="range" min="0.01" max="0.08" step="0.005" aria-label="Background blur" /></div>
        <p class="ed-hint">Finds the person in every frame (on this computer) and blurs or paints over the rest.</p>
        <h3 class="ed-sub">Watermark</h3>
        <input data-w="text" class="tx-input pb-input" type="text" maxlength="60" placeholder="@yourhandle" aria-label="Watermark text" />
        <div class="co-lut ov-logo">
          <button data-w="pick" class="btn btn--sm btn--ghost" type="button">Logo image</button>
          <span data-w="name" class="co-lut__name">None</span>
          <button data-w="remove" class="cap-link" type="button" hidden>Remove</button>
          <input data-w="file" type="file" accept="image/png,image/jpeg,image/webp" hidden />
        </div>
        <div class="tx-row"><span>Place</span><select data-w="position" class="tx-select">${CORNERS.map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}</select></div>
        <div class="tx-row"><span>Size</span><input data-w="size" type="range" min="5" max="50" step="1" aria-label="Watermark size" /><output data-w="size-value" class="mono"></output></div>
        <div class="tx-row"><span>Opacity</span><input data-w="opacity" type="range" min="0.1" max="1" step="0.05" aria-label="Watermark opacity" /><output data-w="opacity-value" class="mono"></output></div>
        <p data-w="note" class="ed-note" hidden></p>`;
      const o = (name) => panel.querySelector(`[data-o="${name}"]`);
      const w = (name) => panel.querySelector(`[data-w="${name}"]`);
      const bgEl = (name) => panel.querySelector(`[data-b="${name}"]`);
      const bgButtons = [...panel.querySelectorAll('[data-bg]')];
      const background = () => ({ ...DEFAULT_BACKGROUND, ...store.get().background });
      const setBackground = (patch, history = true) => store.set({ background: { ...background(), ...patch } }, { history });
      for (const b of bgButtons) b.addEventListener('click', () => setBackground({ mode: b.dataset.bg }));
      bgEl('color').addEventListener('input', () => setBackground({ color: bgEl('color').value }, false));
      bgEl('color').addEventListener('change', () => store.commit());
      bgEl('blur').addEventListener('input', () => setBackground({ blur: Number(bgEl('blur').value) }, false));
      bgEl('blur').addEventListener('change', () => store.commit());
      const positions = [...panel.querySelectorAll('[data-position]')];

      function render() {
        const p = progress();
        o('enabled').setAttribute('aria-checked', String(p.enabled));
        o('settings').hidden = !p.enabled;
        for (const b of positions) b.setAttribute('aria-pressed', String(b.dataset.position === p.position));
        o('color').value = p.color;
        if (document.activeElement !== o('size')) o('size').value = String(p.size);
        o('size-value').textContent = `${p.size.toFixed(1)}%`;
        o('track').checked = p.track;
        const bgNow = background();
        for (const b of bgButtons) b.setAttribute('aria-pressed', String(b.dataset.bg === bgNow.mode));
        bgEl('color-row').hidden = bgNow.mode !== 'color';
        bgEl('blur-row').hidden = bgNow.mode !== 'blur';
        bgEl('color').value = bgNow.color;
        if (document.activeElement !== bgEl('blur')) bgEl('blur').value = String(bgNow.blur);
        const m = watermark();
        if (document.activeElement !== w('text')) w('text').value = m.text;
        w('name').textContent = m.image ? 'Logo loaded' : 'None';
        w('remove').hidden = !m.image;
        w('position').value = m.position;
        if (document.activeElement !== w('size')) w('size').value = String(m.size);
        w('size-value').textContent = `${m.size}%`;
        if (document.activeElement !== w('opacity')) w('opacity').value = String(m.opacity);
        w('opacity-value').textContent = `${Math.round(m.opacity * 100)}%`;
      }

      o('enabled').addEventListener('click', () => set({ enabled: !progress().enabled }));
      for (const b of positions) b.addEventListener('click', () => set({ position: b.dataset.position }));
      o('color').addEventListener('input', () => set({ color: o('color').value }, false));
      o('color').addEventListener('change', () => store.commit());
      o('size').addEventListener('input', () => set({ size: Number(o('size').value) }, false));
      o('size').addEventListener('change', () => store.commit());
      o('track').addEventListener('change', () => set({ track: o('track').checked }));

      w('text').addEventListener('input', () => setMark({ text: w('text').value }, false));
      w('text').addEventListener('change', () => store.commit());
      w('position').addEventListener('change', () => setMark({ position: w('position').value }));
      for (const key of ['size', 'opacity']) {
        w(key).addEventListener('input', () => setMark({ [key]: Number(w(key).value) }, false));
        w(key).addEventListener('change', () => store.commit());
      }
      w('pick').addEventListener('click', () => w('file').click());
      w('remove').addEventListener('click', () => setMark({ image: null }));
      w('file').addEventListener('change', async () => {
        const file = w('file').files[0];
        w('file').value = '';
        if (!file) return;
        w('note').hidden = true;
        try {
          const response = await fetch('/api/images', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file });
          const payload = await response.json().catch(() => ({}));
          if (!response.ok) throw new Error(payload.error || 'Could not load that image.');
          const img = imageFor(payload.imageId);
          await img.decode();
          setMark({ image: payload.imageId, ratio: img.naturalHeight / img.naturalWidth });
        } catch (error) {
          w('note').textContent = error.message;
          w('note').hidden = false;
        }
      });

      ctx.captions.addAssLayer(progressLayer);
      ctx.captions.addAssLayer(watermarkLayer);
      store.subscribe((next, prev) => {
        if (next.progress === prev.progress && next.watermark === prev.watermark && next.output === prev.output && next.background === prev.background) return;
        render();
        preview.redraw();
        ctx.captions.requestRender();
      });
      render();
    },
  });
}
