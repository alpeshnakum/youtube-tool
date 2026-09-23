import { parseTime } from '../time.js';
import { runJob } from '../jobs.js';
import { autoReframe, findTwoPeople, speakerReframe } from '../reframe.js';
import { baseCrop, splitCrops } from './preview.js';
import { clock } from './timeline.js';
import { registerTool, registerInspector } from './shell.js';

const PRESETS = [
  { id: '9:16', hint: 'Shorts · Reels · TikTok', sizes: [[1080, 1920], [720, 1280]] },
  { id: '1:1', hint: 'Square', sizes: [[1080, 1080], [720, 720]] },
  { id: '4:5', hint: 'Instagram feed', sizes: [[1080, 1350], [864, 1080]] },
  { id: '16:9', hint: 'YouTube', sizes: [[1920, 1080], [1280, 720]] },
  { id: 'Original', hint: 'Source frame', sizes: null },
];

const QUALITIES = [
  [2160, '4K'],
  [1440, '1440p'],
  [1080, '1080p'],
  [720, '720p'],
  [480, '480p'],
  [360, '360p'],
];

const even = (n) => Math.max(2, n - (n % 2));
const qualityLabel = (q) => QUALITIES.find(([value]) => value === q)?.[1] ?? `${q}p`;

function presetSizes(aspect, source) {
  const preset = PRESETS.find((p) => p.id === aspect) ?? PRESETS[0];
  return preset.sizes ?? [[even(source.width), even(source.height)]];
}

const ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="7" y="3" width="10" height="18" rx="2" /><path d="M3 8v8M21 8v8" /></svg>`;
const REFRAME_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="10" r="3.5" /><path d="M5 20c1.2-3.3 3.8-5 7-5s5.8 1.7 7 5M3 7V4h3M18 4h3v3M21 17v3h-3M6 20H3v-3" /></svg>`;

export function registerFormat({ store, preview, video, duration, setRange }) {
  const videoId = store.get().videoId;
  let reframing = null;
  let followSpeaker = false;
  let ready = false;
  let progressText = '';
  const reframeUis = new Set();
  const notes = new Set();

  const state = () => store.get();
  const source = () => preview.getSource();

  function showNote(text) {
    for (const note of notes) {
      note.textContent = text;
      note.hidden = !text;
    }
  }

  function syncReframeUi() {
    for (const fn of reframeUis) fn();
  }

  // Export reads the keyframes when it starts, so it waits for a running reframe.
  const reframeHooks = new Set();
  reframeUis.add(() => {
    for (const fn of reframeHooks) fn(Boolean(reframing));
  });

  // Face positions are fractions of the frame, so detection runs on the 360p copy: seeking and
  // decoding 1080p costs ~4× as much for the same keyframes.
  async function detectionSource(signal) {
    const current = video.getAttribute('src');
    if (state().quality === 360) return current;
    try {
      await runJob(
        `/api/source?v=${videoId}&height=360`,
        ({ stage: name, progress }) => {
          progressText = `${name} ${Math.round(progress * 100)}%`;
          syncReframeUi();
        },
        { signal }
      );
      return `/media/${videoId}/360.mp4`;
    } catch (error) {
      if (signal.aborted) throw error;
      return current;
    }
  }

  async function runReframe() {
    if (reframing || !ready) return;
    const controller = new AbortController();
    reframing = controller;
    progressText = 'Reframing 0%';
    syncReframeUi();
    showNote('');
    const { range } = state();
    const crop = baseCrop(state(), source());

    try {
      const reframe = followSpeaker ? speakerReframe : autoReframe;
      const result = await reframe({
        src: await detectionSource(controller.signal),
        start: range.start,
        end: range.end,
        crop: { w: crop.w, h: crop.h },
        onProgress: (fraction) => {
          progressText = `Reframing ${Math.round(fraction * 100)}%`;
          syncReframeUi();
        },
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      const keyframes = result.length ? result : null;
      store.set({ keyframes });
      showNote(
        keyframes
          ? `Auto reframe on: the crop follows ${keyframes.length} keyframes. Moving or zooming the crop clears it.`
          : 'Auto reframe found nothing to follow; the crop stays fixed.'
      );
    } catch (error) {
      if (!controller.signal.aborted) showNote(error.message || 'Auto reframe failed.');
    } finally {
      if (reframing === controller) reframing = null;
      syncReframeUi();
    }
  }

  function cancelReframe(reason) {
    if (!reframing) return;
    reframing.abort();
    reframing = null;
    const text = reason ? `Auto reframe cancelled: ${reason}.` : 'Auto reframe cancelled.';
    showNote(text);
    preview.notify(text);
    syncReframeUi();
  }

  store.subscribe((next, prev) => {
    if (!reframing) return;
    const changed = (key) => JSON.stringify(next[key]) !== JSON.stringify(prev[key]);
    const reason =
      next.range.start !== prev.range.start
        ? 'the clip start moved'
        : next.range.end !== prev.range.end
          ? 'the clip end moved'
          : changed('aspect') || changed('output')
            ? 'the format changed'
            : changed('zoom')
              ? 'the zoom changed'
              : changed('center')
                ? 'the crop moved'
                : changed('quality')
                  ? 'the quality changed'
                  : null;
    if (reason) cancelReframe(reason);
  });

  preview.onReady((value) => {
    ready = value;
    syncReframeUi();
  });

  preview.onSource((src) => {
    const { aspect, output } = state();
    if (aspect !== 'Original') return;
    const [width, height] = presetSizes(aspect, src)[0];
    if (width !== output.width || height !== output.height) store.set({ output: { width, height } }, { history: false, system: true });
  });

  registerTool({
    id: 'format',
    label: 'Format',
    order: 50,
    icon: ICON,
    mount(panel) {
      panel.innerHTML = `
        <h2 class="ed-panel__title">Format</h2>
        <div class="ed-presets" role="group" aria-label="Aspect ratio"></div>
        <div class="ed-fields ed-fields--row">
          <label class="field"><span>Size</span><select data-f="size"></select></label>
          <label class="field"><span>Quality</span><select data-f="quality"></select></label>
        </div>
        <label class="ed-zoom">
          <span>Zoom</span>
          <input data-f="zoom" type="range" min="1" max="3" step="0.01" value="1" />
          <output data-f="zoom-value" class="mono">1.00×</output>
        </label>
        <div class="ed-row">
          <button data-f="center" class="btn btn--sm btn--ghost" type="button">Center</button>
          <button data-f="reframe" class="btn btn--sm btn--preview" type="button">
            ${REFRAME_ICON}
            <span class="btn__label">Auto reframe</span>
            <span class="spinner" aria-hidden="true"></span>
          </button>
          <button data-f="cancel" class="btn btn--sm btn--ghost" type="button" hidden>Cancel</button>
        </div>
        <label class="field ed-follow"><span>Follow</span><select data-f="follow"><option value="face">The main face</option><option value="speaker">Whoever is talking</option></select></label>
        <p data-f="note" class="ed-note" hidden></p>
        <h3 class="ed-sub">Layout</h3>
        <div class="ed-seg" role="group" aria-label="Layout">
          <button type="button" data-layout="single" aria-pressed="true">One shot</button>
          <button type="button" data-layout="split" aria-pressed="false">Split · two people</button>
        </div>
        <p data-f="split-note" class="ed-hint">Split stacks two people, one above the other; drag either half to adjust it.</p>
        <h3 class="ed-sub">Clip edges</h3>
        <button data-f="snap" class="field field--btn ed-snap" type="button">
          <span class="spinner" aria-hidden="true"></span>
          Snap to cuts
        </button>
        <p class="ed-hint">Moves the start and end onto the nearest scene cut within 3 seconds.</p>
        <p data-f="snap-note" class="ed-note" hidden></p>
        <h3 class="ed-sub">Punch-in zoom</h3>
        <div class="ed-fields ed-fields--row">
          <label class="field"><span>Zoom</span><select data-f="punch-scale"><option value="1.1">110%</option><option value="1.15">115%</option><option value="1.2" selected>120%</option><option value="1.3">130%</option></select></label>
          <label class="field"><span>Hold</span><select data-f="punch-hold"><option value="0.6">0.6 s</option><option value="1" selected>1 s</option><option value="1.5">1.5 s</option><option value="2.5">2.5 s</option></select></label>
        </div>
        <div class="ed-row">
          <button data-f="punch-auto" class="btn btn--sm btn--ghost" type="button"><span class="spinner" aria-hidden="true"></span><span class="btn__label">On loud moments</span></button>
          <button data-f="punch-add" class="btn btn--sm btn--ghost" type="button">At playhead</button>
          <button data-f="punch-clear" class="btn btn--sm btn--ghost" type="button">Clear</button>
        </div>
        <p data-f="punch-note" class="ed-hint"></p>`;

      const f = (name) => panel.querySelector(`[data-f="${name}"]`);
      const presetsEl = panel.querySelector('.ed-presets');
      const sizeSelect = f('size');
      const qualitySelect = f('quality');
      const zoomInput = f('zoom');
      const zoomValue = f('zoom-value');
      const reframeBtn = f('reframe');
      const reframeLabel = reframeBtn.querySelector('.btn__label');
      const cancelBtn = f('cancel');
      const snapBtn = f('snap');
      const snapNote = f('snap-note');
      notes.add(f('note'));

      qualitySelect.append(
        ...QUALITIES.map(([value, label]) => {
          const option = document.createElement('option');
          option.value = String(value);
          option.textContent = label;
          return option;
        })
      );

      const presetButtons = PRESETS.map((p) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'ed-preset';
        const frameShape = document.createElement('i');
        frameShape.className = 'ed-preset__shape';
        const [w, h] = p.sizes?.[0] ?? [16, 10];
        const k = 18 / Math.max(w, h);
        frameShape.style.width = `${Math.round(w * k)}px`;
        frameShape.style.height = `${Math.round(h * k)}px`;
        const name = document.createElement('strong');
        name.textContent = p.id;
        const hint = document.createElement('span');
        hint.textContent = p.hint;
        button.append(frameShape, name, hint);
        button.addEventListener('click', () => {
          const { aspect, output } = state();
          if (p.id === aspect) return;
          const sizes = presetSizes(p.id, source());
          const [width, height] = sizes.find(([sw, sh]) => sw === output.width && sh === output.height) ?? sizes[0];
          store.set({ aspect: p.id, output: { width, height }, ...preview.dropKeyframes('the format changed') });
        });
        presetsEl.append(button);
        return [p.id, button];
      });

      function render() {
        const { aspect, output, zoom, quality } = state();
        for (const [id, button] of presetButtons) button.setAttribute('aria-pressed', String(id === aspect));
        const sizes = presetSizes(aspect, source());
        const key = sizes.map(([w, h]) => `${w}x${h}`).join(',');
        if (sizeSelect.dataset.key !== key) {
          sizeSelect.dataset.key = key;
          sizeSelect.replaceChildren(
            ...sizes.map(([w, h]) => {
              const option = document.createElement('option');
              option.value = `${w}x${h}`;
              option.textContent = `${w}×${h}`;
              return option;
            })
          );
        }
        sizeSelect.value = `${output.width}x${output.height}`;
        qualitySelect.value = String(quality);
        if (document.activeElement !== zoomInput) zoomInput.value = String(zoom);
        zoomValue.textContent = `${zoom.toFixed(2)}×`;
      }

      sizeSelect.addEventListener('change', () => {
        const [width, height] = sizeSelect.value.split('x').map(Number);
        store.set({ output: { width, height } });
      });

      qualitySelect.addEventListener('change', () => store.set({ quality: Number(qualitySelect.value) }, { history: false }));

      let zoomGesture = null;
      zoomInput.addEventListener('input', () => {
        if (!zoomGesture) {
          const current = preview.cropAt(video.currentTime);
          const center = state().keyframes ? { x: current.x + current.w / 2, y: current.y + current.h / 2 } : state().center;
          zoomGesture = { center, drop: preview.dropKeyframes('the zoom changed') };
        }
        store.set({ ...zoomGesture.drop, center: zoomGesture.center, zoom: Number(zoomInput.value) }, { history: false });
      });
      zoomInput.addEventListener('change', () => {
        zoomGesture = null;
        store.commit();
      });

      f('center').addEventListener('click', () => {
        store.set({ center: { x: 0.5, y: 0.5 }, ...preview.dropKeyframes('the crop was centered') });
      });

      reframeBtn.addEventListener('click', runReframe);
      f('follow').addEventListener('change', () => (followSpeaker = f('follow').value === 'speaker'));

      // Split: finds the two people of the clip and centres each half on one of them.
      const layoutButtons = [...panel.querySelectorAll('[data-layout]')];
      const splitNote = f('split-note');
      async function useSplit() {
        const { range } = state();
        splitNote.textContent = 'Looking for two people…';
        try {
          const people = await findTwoPeople({ src: await detectionSource(new AbortController().signal), start: range.start, end: range.end });
          const half = { width: state().output.width, height: state().output.height / 2 };
          const base = baseCrop({ output: half, zoom: 1, center: { x: 0.5, y: 0.5 } }, source());
          const faceH = people ? (people[0].h + people[1].h) / 2 : 0.2;
          const zoom = Math.min(3, Math.max(1, base.h / (faceH * 3)));
          const at = (p) => ({ x: p.x, y: p.y + (base.h / zoom) * 0.1 });
          const [top, bottom] = people ? people.map(at) : [{ x: 0.3, y: 0.5 }, { x: 0.7, y: 0.5 }];
          store.set({ split: { top, bottom, zoom }, keyframes: null, punches: [] });
          splitNote.textContent = people ? 'Each half is centred on one person; drag either half to adjust it.' : 'Could not find two people; the halves show the left and right of the frame. Drag them into place.';
        } catch (error) {
          splitNote.textContent = error.message || 'Could not look for faces.';
        }
      }
      for (const button of layoutButtons) {
        button.addEventListener('click', () => {
          if (button.dataset.layout === 'split' && !state().split) useSplit();
          if (button.dataset.layout === 'single' && state().split) store.set({ split: null });
        });
      }
      const renderLayout = () => {
        for (const button of layoutButtons) button.setAttribute('aria-pressed', String(button.dataset.layout === (state().split ? 'split' : 'single')));
        reframeBtn.disabled = Boolean(reframing) || !ready || Boolean(state().split);
      };
      store.subscribe((next, prev) => next.split !== prev.split && renderLayout());
      renderLayout();
      cancelBtn.addEventListener('click', () => cancelReframe());

      reframeUis.add(() => {
        reframeBtn.disabled = Boolean(reframing) || !ready || Boolean(state().split);
        reframeBtn.classList.toggle('is-busy', Boolean(reframing));
        cancelBtn.hidden = !reframing;
        reframeLabel.textContent = reframing ? progressText : 'Auto reframe';
      });

      snapBtn.addEventListener('click', async () => {
        snapBtn.disabled = true;
        snapBtn.classList.add('is-busy');
        snapNote.hidden = true;
        const { range, quality } = state();
        const query = new URLSearchParams({
          v: videoId,
          height: String(quality),
          start: String(Math.max(0, range.start - 3)),
          end: String(Math.min(duration, range.end + 3)),
        });
        const say = (text) => {
          snapNote.textContent = text;
          snapNote.hidden = false;
        };

        try {
          const response = await fetch(`/api/scenes?${query}`);
          const payload = await response.json().catch(() => ({}));
          if (!response.ok) throw new Error(payload.error || 'Could not detect scene cuts.');
          const nearest = (t) =>
            payload.cuts
              .filter((c) => Math.abs(c - t) <= 3)
              .reduce((best, c) => (best === null || Math.abs(c - t) < Math.abs(best - t) ? c : best), null);
          const start = nearest(range.start);
          const end = nearest(range.end);
          if (start === null && end === null) {
            say('No scene cuts within 3 seconds of the start or end.');
            return;
          }
          setRange(start ?? range.start, end ?? range.end);
          preview.seek(state().range.start);
          const snapped = [start !== null && 'start', end !== null && 'end'].filter(Boolean).join(' and ');
          say(`Snapped the ${snapped} to a scene cut.`);
        } catch (error) {
          say(error.message || 'Could not detect scene cuts.');
        } finally {
          snapBtn.disabled = false;
          snapBtn.classList.remove('is-busy');
        }
      });

      const punchNote = f('punch-note');
      const punchSettings = () => ({ s: Number(f('punch-scale').value), d: Number(f('punch-hold').value) });
      const setPunches = (list) => store.set({ punches: list.sort((a, b) => a.t - b.t) });
      f('punch-add').addEventListener('click', () => {
        const { range, punches = [] } = state();
        const t = Math.max(0, Math.round((video.currentTime - range.start) * 100) / 100);
        const { s, d } = punchSettings();
        setPunches([...punches.filter((p) => t + d <= p.t || t >= p.t + p.d), { t, d: Math.min(d, range.end - range.start - t), s }]);
      });
      f('punch-clear').addEventListener('click', () => setPunches([]));
      f('punch-auto').addEventListener('click', async () => {
        const btn = f('punch-auto');
        const { range } = state();
        btn.disabled = true;
        btn.classList.add('is-busy');
        try {
          const response = await fetch(`/api/loud?v=${videoId}&start=${range.start}&end=${range.end}`);
          const peaks = await response.json().catch(() => []);
          if (!response.ok) throw new Error(peaks.error || 'Could not measure the loudness.');
          const { s, d } = punchSettings();
          const length = range.end - range.start;
          setPunches(peaks.slice(0, Math.max(1, Math.round(length / 8))).map((p) => ({ t: p.t, d: Math.min(d, length - p.t), s })));
          if (!peaks.length) punchNote.textContent = 'No moment stands out in loudness; add punch-ins at the playhead instead.';
        } catch (error) {
          punchNote.textContent = error.message;
        } finally {
          btn.disabled = false;
          btn.classList.remove('is-busy');
        }
      });
      const renderPunches = () => {
        const n = state().punches?.length ?? 0;
        punchNote.textContent = n ? `${n} punch-in${n === 1 ? '' : 's'} in this clip.` : 'Quick zooms that add energy on emphasis.';
        f('punch-clear').disabled = !n;
      };

      store.subscribe(render);
      store.subscribe((next, prev) => next.punches !== prev.punches && renderPunches());
      preview.onSource(render);
      render();
      renderPunches();
      syncReframeUi();
    },
  });

  registerInspector({
    type: 'video',
    mount(panel) {
      panel.innerHTML = `
        <h2 class="ed-panel__title">Video</h2>
        <div class="ed-fields">
          <label class="field"><span>Start</span><input data-i="start" type="text" inputmode="decimal" spellcheck="false" class="mono" /></label>
          <label class="field"><span>End</span><input data-i="end" type="text" inputmode="decimal" spellcheck="false" class="mono" /></label>
          <label class="field"><span>Length</span><input data-i="length" type="text" inputmode="decimal" spellcheck="false" class="mono" /></label>
        </div>
        <dl class="ed-summary" data-i="summary"></dl>
        <div class="ed-switch-row">
          <span>
            <strong>Auto reframe</strong>
            <small data-i="reframe-state"></small>
          </span>
          <button data-i="reframe" class="ed-switch" type="button" role="switch" aria-checked="false" aria-label="Auto reframe"></button>
        </div>
        <p data-i="note" class="ed-note" hidden></p>`;

      const i = (name) => panel.querySelector(`[data-i="${name}"]`);
      const inputs = { start: i('start'), end: i('end'), length: i('length') };
      const summary = i('summary');
      const reframeSwitch = i('reframe');
      const reframeState = i('reframe-state');
      notes.add(i('note'));

      for (const [key, input] of Object.entries(inputs)) {
        input.addEventListener('change', () => {
          const seconds = parseTime(input.value);
          const { start, end } = state().range;
          if (!Number.isNaN(seconds)) {
            if (key === 'start') setRange(Math.min(seconds, end - 1), end);
            else if (key === 'end') setRange(start, Math.max(seconds, start + 1));
            else setRange(start, start + Math.max(1, seconds));
          }
          render(true);
          preview.seek(state().range.start);
        });
      }

      reframeSwitch.addEventListener('click', () => {
        if (reframing) cancelReframe();
        else if (state().keyframes) {
          store.set({ keyframes: null });
          showNote('Auto reframe off: the crop stays fixed.');
        } else runReframe();
      });

      reframeUis.add(() => {
        const on = Boolean(state().keyframes) || Boolean(reframing);
        reframeSwitch.setAttribute('aria-checked', String(on));
        reframeSwitch.disabled = !ready && !reframing;
        reframeSwitch.classList.toggle('is-busy', Boolean(reframing));
        reframeState.textContent = reframing
          ? progressText
          : state().keyframes
            ? `Following ${state().keyframes.length} keyframes`
            : 'Off · fixed crop';
      });

      function render(force = false) {
        const s = state();
        const { range, output, aspect, quality } = s;
        const values = { start: range.start, end: range.end, length: range.end - range.start };
        for (const [key, input] of Object.entries(inputs)) {
          if (force === true || document.activeElement !== input) input.value = clock(values[key]);
        }
        const crop = baseCrop(s, source());
        const cropPx = { w: Math.round(crop.w * source().width), h: Math.round(crop.h * source().height) };
        const rows = [
          ['Output', `${output.width}×${output.height} · ${aspect}`],
          ['Source', `${qualityLabel(quality)} · ${source().width}×${source().height}`],
          ['Crop', `${cropPx.w}×${cropPx.h} px`],
          ['Zoom', `${s.zoom.toFixed(2)}×`],
        ];
        summary.replaceChildren(
          ...rows.flatMap(([term, value]) => {
            const dt = document.createElement('dt');
            dt.textContent = term;
            const dd = document.createElement('dd');
            dd.textContent = value;
            return [dt, dd];
          })
        );
        if (cropPx.h * 2 < output.height) {
          const warn = document.createElement('dd');
          warn.className = 'ed-summary__warn';
          warn.textContent = `Upscaled ${(output.height / cropPx.h).toFixed(1)}×: pick a higher quality or a smaller size for a sharper result.`;
          summary.append(warn);
        }
        syncReframeUi();
      }

      store.subscribe(() => render());
      preview.onSource(() => render());
      render();
    },
  });

  return { onReframing: (fn) => reframeHooks.add(fn) };
}
