import { registerTool } from './shell.js';
import { assColor } from './ass.js';

const ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2.5" /><path d="M3 16h9" stroke-width="3" /></svg>';

export const DEFAULT_PROGRESS = { enabled: false, position: 'bottom', color: '#ff3b5c', size: 1, track: true };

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

export function registerOverlays() {
  registerTool({
    id: 'overlays',
    label: 'Overlays',
    order: 25,
    icon: ICON,
    mount(panel, ctx) {
      const { store } = ctx;
      const progress = () => ({ ...DEFAULT_PROGRESS, ...store.get().progress });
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
        </div>`;
      const o = (name) => panel.querySelector(`[data-o="${name}"]`);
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
      }

      o('enabled').addEventListener('click', () => set({ enabled: !progress().enabled }));
      for (const b of positions) b.addEventListener('click', () => set({ position: b.dataset.position }));
      o('color').addEventListener('input', () => set({ color: o('color').value }, false));
      o('color').addEventListener('change', () => store.commit());
      o('size').addEventListener('input', () => set({ size: Number(o('size').value) }, false));
      o('size').addEventListener('change', () => store.commit());
      o('track').addEventListener('change', () => set({ track: o('track').checked }));

      ctx.captions.addAssLayer(progressLayer);
      store.subscribe((next, prev) => {
        if (next.progress === prev.progress) return;
        render();
        ctx.captions.requestRender();
      });
      render();
    },
  });
}
