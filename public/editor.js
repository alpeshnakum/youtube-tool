import { isAbort, runJob, saveJobFile } from './jobs.js';
import { mountCaptions } from './captions.js';
import { mountMoments } from './moments.js';
import { createStore } from './editor/store.js';
import { createPreview, baseCrop, splitCrops } from './editor/preview.js';
import { createTimeline } from './editor/timeline.js';
import { mountShell, registerExportHook, registerTool, runExportHooks } from './editor/shell.js';
import { registerFormat } from './editor/format.js';
import { mountPhone } from './editor/phone.js';
import { deleteProject, listProjects, openProject, mountProject, projectLabel } from './editor/project.js';
import { registerAudio } from './editor/audio.js';
import { registerText } from './editor/text.js';
import { EMPTY_META, exportFilename, exportSettings, registerPublish } from './editor/publish.js';
import { DEFAULT_PROGRESS, DEFAULT_WATERMARK, registerOverlays } from './editor/overlays.js';
import { clamp } from './editor/util.js';
import { mountShortcuts } from './editor/shortcuts.js';
import { createBatch } from './editor/batch.js';
import { DEFAULT_COLOR, registerColor } from './editor/color.js';
import { registerStickers } from './editor/stickers.js';
import { registerCuts } from './editor/cuts.js';
import { DEFAULT_BACKGROUND, mountBackground } from './editor/background.js';

const el = (id) => document.getElementById(id);

const video = el('video');
const overlay = el('caption-overlay');
const exportBtn = el('export');
const exportCancelBtn = el('export-cancel');
const undoBtn = el('undo');
const redoBtn = el('redo');

const params = new URLSearchParams(location.search);
const videoId = params.get('v') ?? '';

const CAPTIONS_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="2.5" /><path d="M10 10.5a2 2 0 1 0 0 3M17 10.5a2 2 0 1 0 0 3" /></svg>';
const MOMENTS_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l2.6 5.6 6 .7-4.5 4.1 1.2 6L12 16.4 6.7 19.4l1.2-6L3.4 9.3l6-.7z" /></svg>';

async function init() {
  const back = videoId ? `/?v=${encodeURIComponent(videoId)}` : '/';
  el('back').href = back;
  el('cancel').href = back;
  const previewRoot = el('preview');
  const loadingText = previewRoot.querySelector('.player__loading p');

  if (!/^[A-Za-z0-9_-]{11}$/.test(videoId)) {
    el('title').textContent = 'No video selected';
    loadingText.textContent = 'Open the editor from a clip on the home page.';
    return;
  }

  let meta;
  try {
    const response = await fetch(`/api/heatmap?url=${videoId}`);
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || 'Could not load the video.');
    meta = payload;
  } catch (error) {
    el('title').textContent = 'Could not load the video';
    loadingText.textContent = error.message;
    return;
  }

  const duration = meta.durationSeconds || 0;
  document.title = `Edit · ${meta.title}`;
  el('title').textContent = meta.title;
  el('subtitle').textContent = meta.author;

  const start = Number(params.get('start'));
  const end = Number(params.get('end'));
  const s = Number.isFinite(start) && params.has('start') ? clamp(start, 0, duration - 1) : 0;
  const e = Number.isFinite(end) && params.has('end') && end > s ? Math.min(end, duration) : Math.min(s + 30, duration);

  const project = openProject({
    videoId,
    duration,
    urlRange: params.has('start') ? { start: s, end: e } : null,
    projectId: /^[0-9a-f]{16}$/.test(params.get('p') ?? '') ? params.get('p') : null,
    fresh: params.has('new'),
    defaults: {
      videoId,
      quality: 1080,
      range: { start: s, end: e },
      aspect: '9:16',
      output: { width: 1080, height: 1920 },
      zoom: 1,
      center: { x: 0.5, y: 0.5 },
      keyframes: null,
      captions: { segments: [], style: {}, applyToAll: true },
      texts: [],
      meta: EMPTY_META,
      progress: DEFAULT_PROGRESS,
      color: DEFAULT_COLOR,
      punches: [],
      stickers: [],
      cuts: [],
      split: null,
      background: DEFAULT_BACKGROUND,
      watermark: DEFAULT_WATERMARK,
      audio: { original: { volumeDb: 0, muted: false }, tracks: [] },
      selection: { type: null, id: null },
      view: 'basic',
      phoneUi: 'tiktok',
    },
  });
  const store = createStore(project.initial);

  const preview = createPreview({ store, video, root: previewRoot });
  mountPhone({ store, preview, root: previewRoot });

  function setRange(from, to, { history = true } = {}) {
    const { range } = store.get();
    const s = clamp(from, 0, Math.max(0, duration - 1));
    const e = clamp(to, s + 1, duration);
    if (s === range.start && e === range.end) {
      if (history) store.commit();
      return;
    }
    const drop = s !== range.start ? preview.dropKeyframes('the clip start moved') : {};
    store.set({ range: { start: s, end: e }, ...drop }, { history });
  }

  const timeline = createTimeline({
    root: el('timeline'),
    store,
    video,
    player: preview,
    duration,
    heatmap: meta.heatmap ?? [],
    videoId,
    getSource: preview.getSource,
    setRange,
  });

  const ctx = {
    store,
    video,
    seek: preview.seek,
    overlayCanvas: overlay,
    timeline,
    notify: preview.notify,
    preview,
    videoId,
    videoTitle: meta.title,
    duration,
  };

  let captions = null;
  registerTool({
    id: 'captions',
    label: 'Captions',
    order: 10,
    icon: CAPTIONS_ICON,
    mount(panel) {
      captions = mountCaptions(panel, ctx);
      ctx.captions = captions;
    },
  });

  registerTool({
    id: 'moments',
    label: 'Moments',
    order: 40,
    icon: MOMENTS_ICON,
    mount(panel) {
      mountMoments({
        panel,
        videoId,
        peaks: meta.peaks ?? [],
        duration,
        getTranscript: () => captions?.getSegments() ?? [],
        setRange(from, to) {
          setRange(from, to);
          preview.seek(store.get().range.start);
        },
        batch: createBatch({ store, preview, getCaptions: () => captions, videoId, videoTitle: meta.title }),
      });
    },
  });

  const format = registerFormat({ store, preview, video, duration, setRange });
  registerAudio();
  registerText();
  registerPublish();
  registerOverlays({ preview });
  registerStickers({ preview });
  registerCuts();
  mountBackground({ store, preview });
  registerExportHook(registerColor({ preview }));

  mountShell({ layout: el('editor'), rail: el('rail'), panels: el('tools'), inspector: el('inspector'), ctx, initialTool: 'format' });

  const syncHistory = () => {
    undoBtn.disabled = !store.canUndo();
    redoBtn.disabled = !store.canRedo();
  };
  store.subscribe((next, prev) => {
    if (next.range !== prev.range || next.output !== prev.output) captions?.sync();
    syncHistory();
  });
  preview.onLayout(() => captions?.sync());
  preview.onFrame(() => timeline.syncPlayhead());

  undoBtn.addEventListener('click', () => store.undo());
  redoBtn.addEventListener('click', () => store.redo());

  mountShortcuts({
    store,
    preview,
    video,
    timeline,
    setRange(from, to) {
      setRange(from, to);
      preview.seek(video.currentTime);
    },
    getCaptions: () => captions,
    onHistory: syncHistory,
    button: el('shortcuts'),
  });

  let ready = false;
  let exporting = null;
  let reframing = false;
  const syncExport = () => {
    exportBtn.disabled = !ready || Boolean(exporting) || reframing;
    exportBtn.title = reframing ? 'Auto reframe is still running. Wait for it or cancel it first.' : '';
  };
  preview.onReady((value) => {
    ready = value;
    syncExport();
  });
  format.onReframing((value) => {
    reframing = value;
    syncExport();
  });

  exportCancelBtn.addEventListener('click', () => exporting?.abort());

  exportBtn.addEventListener('click', async () => {
    const label = exportBtn.querySelector('.btn__label');
    exporting = new AbortController();
    const { signal } = exporting;
    exportBtn.disabled = true;
    exportBtn.classList.add('is-busy');
    exportCancelBtn.hidden = false;
    const state = store.get();

    const body = {
      videoId,
      height: state.quality,
      start: state.range.start,
      end: state.range.end,
      crop: baseCrop(state, preview.getSource()),
      output: state.output,
      ...exportSettings(),
      filename: exportFilename(state, meta.title),
    };
    if (state.split) {
      const [top, bottom] = splitCrops(state, preview.getSource());
      body.split = { top, bottom };
    } else {
      if (state.keyframes) body.keyframes = state.keyframes;
      if (state.punches.length) body.punches = state.punches;
    }
    if (state.cuts.length) body.cuts = state.cuts;
    const ass = captions?.assForExport();
    if (ass) body.ass = ass;

    try {
      await runExportHooks(body, state);
      const job = await runJob(
        '/api/export',
        ({ stage: name, progress }) => {
          label.textContent = `${name} ${Math.round(progress * 100)}%`;
        },
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal }
      );
      saveJobFile(job);
      preview.notify(`Exported ${job.filename}.`);
    } catch (error) {
      if (isAbort(error)) preview.notify('Export cancelled.');
      else preview.notify(error.message || 'Export failed.', 15000);
    } finally {
      exporting = null;
      exportCancelBtn.hidden = true;
      syncExport();
      exportBtn.classList.remove('is-busy');
      label.textContent = 'Export';
    }
  });

  mountProject(project, { store, stage: preview.stage, header: document.querySelector('.ed-top'), seek: preview.seek });
  mountProjectMenu(project.id, store);
  preview.start();
  timeline.start();
  syncHistory();
}

// Header menu: this video's other projects, a new one for the same section, delete (asks twice).
function mountProjectMenu(currentId, store) {
  const button = el('projects');
  const pop = el('projects-pop');
  const open = (url) => (location.href = url);

  function render() {
    const list = listProjects(videoId);
    pop.replaceChildren();
    for (const p of list) {
      const row = document.createElement('div');
      row.className = 'pj-item';
      row.setAttribute('aria-current', String(p.id === currentId));
      const go = document.createElement('button');
      go.type = 'button';
      go.className = 'pj-open';
      go.innerHTML = '<strong></strong><small></small>';
      go.querySelector('strong').textContent = projectLabel(p);
      go.querySelector('small').textContent = `${p.id === currentId ? 'Open now · ' : ''}saved ${new Date(p.savedAt).toLocaleString()}`;
      go.addEventListener('click', () => p.id !== currentId && open(`/editor.html?v=${videoId}&p=${p.id}`));
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'pj-del';
      del.textContent = 'Delete';
      del.addEventListener('click', () => {
        if (del.dataset.armed !== 'true') {
          del.dataset.armed = 'true';
          del.textContent = 'Sure?';
          return;
        }
        deleteProject(videoId, p.id);
        if (p.id === currentId) open(`/editor.html?v=${videoId}&new`);
        else render();
      });
      row.append(go, del);
      pop.append(row);
    }
    if (!list.length) {
      const empty = document.createElement('p');
      empty.className = 'ed-hint';
      empty.textContent = 'This clip is saved as soon as you change something.';
      pop.append(empty);
    }
    const fresh = document.createElement('button');
    fresh.type = 'button';
    fresh.className = 'btn btn--sm btn--ghost';
    fresh.textContent = 'New project from this section';
    fresh.addEventListener('click', () => {
      const { start, end } = store.get().range;
      open(`/editor.html?v=${videoId}&start=${start}&end=${end}&new`);
    });
    pop.append(fresh);
  }

  button.addEventListener('click', () => {
    pop.hidden = !pop.hidden;
    button.setAttribute('aria-expanded', String(!pop.hidden));
    if (!pop.hidden) render();
  });
  document.addEventListener('pointerdown', (event) => {
    if (!pop.hidden && !event.target.closest('#projects, #projects-pop')) {
      pop.hidden = true;
      button.setAttribute('aria-expanded', 'false');
    }
  });
}

init();
