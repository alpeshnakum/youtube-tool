import { newId, same } from './util.js';

const VERSION = 1;
const SAVE_DELAY = 500;
const CONTENT = ['range', 'aspect', 'output', 'zoom', 'center', 'keyframes', 'captions', 'texts', 'audio', 'meta', 'progress', 'color', 'watermark', 'punches', 'stickers', 'cuts', 'split', 'background'];
const PREFS = ['quality', 'view', 'phoneUi'];
const KEYS = [...CONTENT, ...PREFS];

// One saved project per id; a video can have several (one per section it was opened from, or
// more when the user starts another).
const PREFIX = (videoId) => `project:${videoId}:`;
const storageKey = (videoId, id) => `${PREFIX(videoId)}${id}`;
// A new project takes the look of the video's last one, never its content.
const STYLE = ['aspect', 'output', 'quality', 'view', 'phoneUi', 'progress', 'color', 'watermark'];
const pick = (state, keys) => Object.fromEntries(keys.filter((key) => key in state).map((key) => [key, state[key]]));
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const finite = (item, keys) => keys.every((key) => Number.isFinite(item[key]));
const validSegment = (s) => isObject(s) && s.id != null && typeof s.text === 'string' && finite(s, ['start', 'end']);
const validText = (t) => isObject(t) && t.id != null && typeof t.text === 'string' && finite(t, ['start', 'end', 'x', 'y']);
const validTrack = (t) =>
  isObject(t) && t.id != null && typeof t.assetId === 'string' && finite(t, ['start', 'trimStart', 'duration', 'volumeDb', 'fadeIn', 'fadeOut']);
const listOf = (value, valid) => (Array.isArray(value) ? value.filter(valid) : []);

// A saved project comes from an older build or a hand-edited store; merge nested objects with the
// defaults and drop malformed entries so startup never trips over them.
function sanitize(saved, defaults) {
  const state = { ...defaults, ...pick(saved, KEYS) };
  const captions = isObject(state.captions) ? state.captions : {};
  state.captions = {
    ...defaults.captions,
    ...captions,
    style: isObject(captions.style) ? captions.style : defaults.captions.style,
    segments: listOf(captions.segments, validSegment),
  };
  state.texts = listOf(state.texts, validText);
  state.punches = listOf(state.punches, (p) => isObject(p) && finite(p, ['t', 'd', 's']));
  state.cuts = listOf(state.cuts, (c) => isObject(c) && finite(c, ['start', 'end']));
  const split = state.split;
  state.split = isObject(split) && isObject(split.top) && isObject(split.bottom) && finite(split.top, ['x', 'y']) && finite(split.bottom, ['x', 'y']) && Number.isFinite(split.zoom) ? split : null;
  state.stickers = listOf(state.stickers, (s) => isObject(s) && s.id != null && typeof s.image === 'string' && finite(s, ['start', 'end', 'x', 'y', 'size', 'ratio']));
  state.progress = { ...defaults.progress, ...(isObject(state.progress) && state.progress) };
  state.color = { ...defaults.color, ...(isObject(state.color) && state.color) };
  state.watermark = { ...defaults.watermark, ...(isObject(state.watermark) && state.watermark) };
  state.background = { ...defaults.background, ...(isObject(state.background) && state.background) };
  const meta = isObject(state.meta) ? state.meta : {};
  state.meta = Object.fromEntries(Object.entries(defaults.meta).map(([key, value]) => [key, typeof meta[key] === 'string' ? meta[key] : value]));
  const audio = isObject(state.audio) ? state.audio : {};
  state.audio = {
    original: { ...defaults.audio.original, ...(isObject(audio.original) && audio.original) },
    tracks: listOf(audio.tracks, validTrack),
  };
  return state;
}

const validRange = (r, duration) =>
  Number.isFinite(r?.start) && Number.isFinite(r?.end) && r.start >= 0 && r.end > r.start && r.end <= duration + 0.5;

function readSaved(key) {
  try {
    const data = JSON.parse(localStorage.getItem(key));
    return data?.version === VERSION && data.state && typeof data.state === 'object' ? data : null;
  } catch {
    return null;
  }
}

export function listProjects(videoId) {
  const projects = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key?.startsWith(PREFIX(videoId))) continue;
      const data = readSaved(key);
      if (data) projects.push({ id: key.slice(PREFIX(videoId).length), ...data });
    }
  } catch {}
  return projects.sort((a, b) => b.savedAt - a.savedAt);
}

// What a project is called in lists: its Publish title, else the clip's times.
export function projectLabel(project) {
  const t = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
  const { meta, range } = project.state;
  return meta?.title?.trim() || (range ? `Clip ${t(range.start)}–${t(range.end)}` : 'Untitled clip');
}

export function deleteProject(videoId, id) {
  try {
    localStorage.removeItem(storageKey(videoId, id));
  } catch {}
}

// `urlRange` is the section the editor was opened with (null without start/end). Each project
// remembers the section it was opened from: the same section again (reload, or Edit on the same
// peak) reopens that project; a different section starts a new one, so captions, texts and music
// placed for one part of the video never land on another.
export function openProject({ videoId, defaults, urlRange, duration, projectId, fresh = false }) {
  const projects = listProjects(videoId);
  const saved = fresh
    ? null
    : (projectId && projects.find((p) => p.id === projectId)) || (urlRange ? projects.find((p) => same(p.openedFrom, urlRange)) : projects[0]);

  if (!saved) {
    const last = projects[0] && sanitize(projects[0].state, defaults);
    const initial = last ? { ...defaults, ...pick(last, STYLE), captions: { ...defaults.captions, style: last.captions.style } } : defaults;
    // The inherited look is this project's starting point: untouched, it is not worth saving.
    return { id: projectId ?? newId(), initial, restored: null, defaults: initial, videoId, openedFrom: urlRange };
  }

  const state = sanitize(saved.state, defaults);
  if (!validRange(state.range, duration)) state.range = defaults.range;
  return { id: saved.id, initial: state, restored: {}, defaults, videoId, openedFrom: saved.openedFrom ?? urlRange };
}

export function mountProject(project, { store, stage, header, seek }) {
  const { videoId, defaults, openedFrom, id } = project;
  // The id goes into the URL so a reload reopens this project; "new" has done its job.
  const url = new URL(location.href);
  if (url.searchParams.get('p') !== id || url.searchParams.has('new')) {
    url.searchParams.set('p', id);
    url.searchParams.delete('new');
    history.replaceState(history.state, '', url);
  }
  const indicator = document.createElement('span');
  indicator.className = 'ed-save';
  indicator.setAttribute('role', 'status');
  header.querySelector('#cancel').before(indicator);

  function show(state) {
    indicator.dataset.state = state;
    indicator.hidden = state === 'none';
    indicator.textContent = { saving: 'Saving…', saved: 'Saved', error: 'Not saved', none: '' }[state];
    indicator.title = state === 'error' ? 'Browser storage is unavailable, changes are kept only until you leave.' : '';
  }

  let timer = 0;
  function write() {
    clearTimeout(timer);
    timer = 0;
    const state = store.get();
    try {
      if (same(pick(state, CONTENT), pick(defaults, CONTENT))) {
        localStorage.removeItem(storageKey(videoId, id));
        show('none');
        return;
      }
      const data = { version: VERSION, savedAt: Date.now(), openedFrom, state: pick(state, KEYS) };
      localStorage.setItem(storageKey(videoId, id), JSON.stringify(data));
      show('saved');
    } catch {
      show('error');
    }
  }

  store.subscribe((next, prev) => {
    if (KEYS.every((key) => next[key] === prev[key])) return;
    if (indicator.hidden && same(pick(next, CONTENT), pick(defaults, CONTENT))) return;
    show('saving');
    clearTimeout(timer);
    timer = setTimeout(write, SAVE_DELAY);
  });
  const flush = () => timer && write();
  window.addEventListener('pagehide', flush);
  document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && flush());

  show(project.restored ? 'saved' : 'none');
  if (!project.restored) return;

  const toast = document.createElement('div');
  toast.className = 'ed-toast ed-toast--project';
  toast.setAttribute('role', 'status');
  toast.innerHTML = '<span></span><button type="button">Start over</button>';
  toast.firstElementChild.textContent = 'Project restored';
  stage.append(toast);
  const hideTimer = setTimeout(() => (toast.hidden = true), 9000);

  toast.querySelector('button').addEventListener('click', () => {
    clearTimeout(hideTimer);
    toast.hidden = true;
    store.set(pick(defaults, CONTENT));
    seek(store.get().range.start);
    write();
  });
}
