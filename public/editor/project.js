import { same } from './util.js';

const VERSION = 1;
const SAVE_DELAY = 500;
const CONTENT = ['range', 'aspect', 'output', 'zoom', 'center', 'keyframes', 'captions', 'texts', 'audio'];
const PREFS = ['quality', 'view', 'phoneUi'];
const KEYS = [...CONTENT, ...PREFS];

const storageKey = (videoId) => `project:${videoId}`;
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
  const audio = isObject(state.audio) ? state.audio : {};
  state.audio = {
    original: { ...defaults.audio.original, ...(isObject(audio.original) && audio.original) },
    tracks: listOf(audio.tracks, validTrack),
  };
  return state;
}

const validRange = (r, duration) =>
  Number.isFinite(r?.start) && Number.isFinite(r?.end) && r.start >= 0 && r.end > r.start && r.end <= duration + 0.5;

function readSaved(videoId) {
  try {
    const data = JSON.parse(localStorage.getItem(storageKey(videoId)));
    return data?.version === VERSION && data.state && typeof data.state === 'object' ? data : null;
  } catch {
    return null;
  }
}

// `urlRange` is the section the editor was opened with (null without start/end). A saved project
// remembers the section it was opened from: the same section again (reload, or Edit on the same
// peak) keeps the saved trim; a different section wins, since that is what the user just picked.
export function openProject({ videoId, defaults, urlRange, duration }) {
  const saved = readSaved(videoId);
  let openedFrom = urlRange;
  if (!saved) return { initial: defaults, restored: null, defaults, videoId, openedFrom };

  const state = sanitize(saved.state, defaults);
  let newRange = false;
  if (!validRange(state.range, duration)) {
    state.range = defaults.range;
  } else if (urlRange && !same(urlRange, saved.openedFrom)) {
    newRange = !same(urlRange, state.range);
    if (newRange && urlRange.start !== state.range.start) state.keyframes = null;
    state.range = urlRange;
  } else {
    openedFrom = saved.openedFrom ?? urlRange;
  }
  return { initial: state, restored: { newRange }, defaults, videoId, openedFrom };
}

export function mountProject(project, { store, stage, header, seek }) {
  const { videoId, defaults, openedFrom } = project;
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
        localStorage.removeItem(storageKey(videoId));
        show('none');
        return;
      }
      const data = { version: VERSION, savedAt: Date.now(), openedFrom, state: pick(state, KEYS) };
      localStorage.setItem(storageKey(videoId), JSON.stringify(data));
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
  if (project.restored.newRange) write();

  const toast = document.createElement('div');
  toast.className = 'ed-toast ed-toast--project';
  toast.setAttribute('role', 'status');
  toast.innerHTML = '<span></span><button type="button">Start over</button>';
  toast.firstElementChild.textContent = project.restored.newRange ? 'Project restored with the new section' : 'Project restored';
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
