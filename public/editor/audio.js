import { isAbort, runJob } from '../jobs.js';
import { parseTime } from '../time.js';
import { clock } from './timeline.js';
import { registerTool, registerInspector, registerExportHook } from './shell.js';
import { clamp, same, newId, placeCanvas } from './util.js';

const MAX_UPLOAD_BYTES = 200 * 1024 ** 2;
const MIN_DB = -60;
const MAX_DB = 12;
const MAX_FADE = 10;
const DRIFT = 0.08;
const DRIFT_FRAMES = 8;
const RETRY_MS = 5000;
const LANE_HEIGHT = 36;
const MAX_LANES = 4;
const MAX_TRACKS = 8;

const dbToGain = (db) => 10 ** (db / 20);
const formatDb = (db) => `${db > 0 ? '+' : ''}${db.toFixed(1)}`;
const svg = (path, fill = 'none') =>
  `<svg viewBox="0 0 24 24" fill="${fill}" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;

const ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18V5l11-2v13" /><circle cx="6" cy="18" r="3" /><circle cx="17" cy="16" r="3" /></svg>`;
const ICONS = {
  upload: svg('<path d="M12 16V4M7 9l5-5 5 5M4 20h16" />'),
  play: svg('<path d="M8 5.5v13l10.5-6.5z" />', 'currentColor'),
  stop: svg('<rect x="6.5" y="6.5" width="11" height="11" rx="1.5" />', 'currentColor'),
  add: svg('<path d="M12 5v14M5 12h14" />'),
  trash: svg('<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" />'),
  close: svg('<path d="M6 6l12 12M18 6L6 18" />'),
  reset: svg('<path d="M3 12a9 9 0 1 0 3-6.7L3 8" /><path d="M3 3v5h5" />'),
  speaker: svg('<path d="M11 5L6 9H3v6h3l5 4z" /><path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13" />'),
  muted: svg('<path d="M11 5L6 9H3v6h3l5 4z" /><path d="M16 9l6 6M22 9l-6 6" />'),
  note: svg('<path d="M9 18V5l11-2v13" /><circle cx="6" cy="18" r="3" /><circle cx="17" cy="16" r="3" />'),
  search: svg('<circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" />'),
};

const DEFAULT_ORIGINAL = { volumeDb: 0, muted: false, clean: false };

// How far a ducked track drops at clip time t: the server's speech points (0 quiet, 1 speech),
// linear between them like the export's volume expression.
function speechAt(speech, t) {
  if (!speech?.length) return 0;
  const i = speech.findIndex((p) => p.t > t);
  if (i === 0) return speech[0].s;
  if (i === -1) return speech.at(-1).s;
  const a = speech[i - 1];
  const b = speech[i];
  return a.s + ((b.s - a.s) * (t - a.t)) / (b.t - a.t);
}

// Gain at t seconds into a track of the given playable length: volume times both linear fades,
// the same shape as ffmpeg's default (triangular) afade in the export, times the ducking.
function gainAt(track, length, t, speech) {
  const fadeIn = Math.min(track.fadeIn, length);
  const fadeOut = Math.min(track.fadeOut, length);
  let gain = dbToGain(track.volumeDb);
  if (fadeIn > 0) gain *= clamp(t / fadeIn, 0, 1);
  if (fadeOut > 0) gain *= clamp((length - t) / fadeOut, 0, 1);
  if (track.duckDb < 0 && speech) gain *= 1 - speechAt(speech, track.start + t) * (1 - dbToGain(track.duckDb));
  return gain;
}

// Where the gain curve bends; overlapping fades multiply into a curve, so sample that stretch.
function breakpoints(track, length, speech) {
  const fadeIn = Math.min(track.fadeIn, length);
  const fadeOut = Math.min(track.fadeOut, length);
  const points = [0, fadeIn, length - fadeOut, length];
  if (fadeIn > length - fadeOut) {
    for (let i = 1; i < 16; i++) points.push(length - fadeOut + ((fadeIn - (length - fadeOut)) * i) / 16);
  }
  if (track.duckDb < 0 && speech) for (const p of speech) if (p.t > track.start && p.t < track.start + length) points.push(p.t - track.start);
  return [...new Set(points)].sort((a, b) => a - b);
}

function createPlayback({ store, video, notify }) {
  let ctx = null;
  let originalGain = null;
  let voices = [];
  let anchor = null;
  let stalled = false;
  let frame = 0;
  let drifting = 0;
  const decoded = new Map();
  const pending = new Map();
  const failed = new Set();
  const decoder = new OfflineAudioContext(2, 1, 48000);

  const tracks = () => store.get().audio.tracks;
  const original = () => store.get().audio.original;
  const boosted = () => !original().muted && original().volumeDb > 0;
  // Speech points for the clip, fetched while any track ducks; null when nothing should duck.
  let speech = null;
  let speechKey = '';
  const ducking = () => !original().muted && tracks().some((t) => t.duckDb < 0) ? speech : null;

  function loadSpeech() {
    const { videoId, range } = store.get();
    const key = `${range.start}:${range.end}`;
    if (!tracks().some((t) => t.duckDb < 0) || key === speechKey) return;
    speechKey = key;
    fetch(`/api/speech?v=${videoId}&start=${range.start}&end=${range.end}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error())))
      .then((points) => {
        if (key !== speechKey) return;
        speech = points;
        if (anchor) regain();
      })
      .catch(() => (speechKey = ''));
  }

  function load(assetId) {
    if (decoded.has(assetId) || pending.has(assetId) || failed.has(assetId)) return;
    const job = fetch(`/api/audio/assets/${encodeURIComponent(assetId)}`)
      .then((response) => {
        if (!response.ok) throw new Error('missing');
        return response.arrayBuffer();
      })
      .then((data) => decoder.decodeAudioData(data))
      .then((buffer) => {
        decoded.set(assetId, buffer);
        if (!video.paused) schedule();
      })
      .catch((error) => {
        failed.add(assetId);
        const track = tracks().find((t) => t.assetId === assetId);
        if (track && error.message !== 'missing') notify(`Could not load “${track.name}” for the preview.`);
      })
      .finally(() => pending.delete(assetId));
    pending.set(assetId, job);
  }

  // Created from a play or input event: Chrome keeps a context made without a user gesture suspended.
  function context() {
    if (!ctx) {
      ctx = new AudioContext();
      ctx.addEventListener('statechange', () => !video.paused && schedule());
    }
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    return ctx;
  }

  // An element's volume stops at 1, so a boost routes the video through a gain node. That can't
  // be undone for the element, so it only happens once a boost is asked for.
  function routeOriginal() {
    if (originalGain) return;
    const c = context();
    originalGain = c.createGain();
    c.createMediaElementSource(video).connect(originalGain).connect(c.destination);
  }

  function applyOriginal() {
    const { volumeDb, muted } = original();
    const gain = muted ? 0 : dbToGain(volumeDb);
    if (boosted() && navigator.userActivation?.isActive) routeOriginal();
    if (originalGain) {
      video.muted = false;
      video.volume = 1;
      originalGain.gain.setTargetAtTime(gain, ctx.currentTime, 0.015);
    } else {
      video.muted = muted;
      video.volume = Math.min(1, gain);
    }
  }

  function stop() {
    for (const { source, gain } of voices) {
      try {
        source.stop();
      } catch {}
      source.disconnect();
      gain.disconnect();
    }
    voices = [];
    anchor = null;
  }

  function schedule() {
    stop();
    if (video.paused || stalled || !ctx || ctx.state !== 'running' || !tracks().length) return;
    const { range } = store.get();
    const rate = video.playbackRate;
    // What is scheduled at ctx.currentTime is heard a little later; start that far into the track
    // so it lines up with the picture instead of trailing it.
    const latency = (ctx.outputLatency || 0) + ctx.baseLatency;
    const now = video.currentTime - range.start + latency * rate;
    const base = ctx.currentTime;
    anchor = { video: video.currentTime, ctx: base, rate };
    drifting = 0;
    for (const track of tracks()) {
      const buffer = decoded.get(track.assetId);
      if (!buffer) continue;
      const length = Math.min(track.duration, buffer.duration - track.trimStart);
      const into = Math.max(0, now - track.start);
      if (length <= 0 || into >= length) continue;
      const when = base + Math.max(0, track.start - now) / rate;
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.playbackRate.value = rate;
      const gain = ctx.createGain();
      automate(gain.gain, track, length, into, when, rate);
      source.connect(gain).connect(ctx.destination);
      source.start(when, track.trimStart + into, length - into);
      voices.push({ source, gain, id: track.id, length, into, when });
    }
    if (!frame) frame = requestAnimationFrame(watch);
  }

  function automate(param, track, length, into, when, rate) {
    const words = ducking();
    param.setValueAtTime(gainAt(track, length, into, words), when);
    for (const point of breakpoints(track, length, words)) {
      if (point > into) param.linearRampToValueAtTime(gainAt(track, length, point, words), when + (point - into) / rate);
    }
  }

  // Volume and fades only reshape the gain curves of the running voices; restarting them would stutter.
  function regain() {
    const now = ctx.currentTime;
    for (const voice of voices) {
      const track = tracks().find((t) => t.id === voice.id);
      if (!track) continue;
      const at = Math.max(now, voice.when);
      voice.gain.gain.cancelScheduledValues(now);
      automate(voice.gain.gain, track, voice.length, voice.into + (at - voice.when) * anchor.rate, at, anchor.rate);
    }
  }

  // The video clock and the audio clock drift apart on stalls and dropped frames; restart the
  // tracks from the video's position when they disagree. Both clocks advance in uneven steps,
  // so only a gap that lasts several frames counts.
  function watch() {
    frame = 0;
    if (video.paused || !anchor) return;
    const expected = anchor.video + (ctx.currentTime - anchor.ctx) * anchor.rate;
    drifting = Math.abs(expected - video.currentTime) > DRIFT ? drifting + 1 : 0;
    if (drifting >= DRIFT_FRAMES) schedule();
    else frame = requestAnimationFrame(watch);
  }

  video.addEventListener('play', () => {
    if (tracks().length || boosted()) context();
    if (boosted()) routeOriginal();
    applyOriginal();
  });
  video.addEventListener('playing', () => {
    stalled = false;
    schedule();
  });
  video.addEventListener('seeked', () => !video.paused && schedule());
  video.addEventListener('ratechange', () => !video.paused && schedule());
  video.addEventListener('waiting', () => {
    stalled = true;
    stop();
  });
  for (const type of ['pause', 'seeking', 'emptied']) video.addEventListener(type, stop);

  const timing = (list) => JSON.stringify(list.map(({ id, assetId, start, trimStart, duration }) => [id, assetId, start, trimStart, duration]));

  store.subscribe((next, prev) => {
    if (next.audio !== prev.audio || next.range !== prev.range) loadSpeech();
    if (!same(next.audio.original, prev.audio.original)) {
      applyOriginal();
      if (anchor) regain();
    }
    if (timing(next.audio.tracks) !== timing(prev.audio.tracks) || next.range.start !== prev.range.start) {
      for (const track of next.audio.tracks) load(track.assetId);
      for (const assetId of decoded.keys()) if (!next.audio.tracks.some((t) => t.assetId === assetId)) decoded.delete(assetId);
      if (!video.paused) {
        if (next.audio.tracks.length) context();
        schedule();
      }
    } else if (anchor && !same(next.audio.tracks, prev.audio.tracks)) {
      regain();
    }
  });

  for (const track of tracks()) load(track.assetId);
  applyOriginal();
  loadSpeech();

  return {
    forget(assetId) {
      decoded.delete(assetId);
      failed.delete(assetId);
    },
  };
}

function createWaveforms(onLoad) {
  const cache = new Map();
  return (query) => {
    let entry = cache.get(query);
    if (entry && (entry.data || entry.loading || Date.now() - entry.failedAt < RETRY_MS)) return entry.data;
    entry = { data: null, loading: true, failedAt: 0 };
    cache.set(query, entry);
    fetch(`/api/waveform?${query}`)
      .then((response) => (response.ok ? response.json() : Promise.reject(new Error())))
      .then((data) => {
        entry.data = data;
        onLoad();
      })
      .catch(() => (entry.failedAt = Date.now()))
      .finally(() => (entry.loading = false));
    return null;
  };
}

// Mirrored peak bars for lane x in [x0, x1); sourceAt maps a lane x to seconds in the waveform.
function drawPeaks(c, wave, { vp, x0, x1, top, height, sourceAt, scaleAt = () => 1 }) {
  const { peaks, peaksPerSecond } = wave;
  const mid = top + height / 2;
  const from = Math.max(Math.floor(x0), Math.floor(vp.left));
  const to = Math.min(Math.ceil(x1), Math.ceil(vp.left + vp.visibleWidth));
  for (let x = from; x < to; x++) {
    const a = Math.floor(sourceAt(x) * peaksPerSecond);
    const b = Math.max(a + 1, Math.ceil(sourceAt(x + 1) * peaksPerSecond));
    let peak = 0;
    for (let i = Math.max(0, a); i < Math.min(peaks.length, b); i++) if (peaks[i] > peak) peak = peaks[i];
    const half = Math.max(0.5, peak * scaleAt(x) * (height / 2 - 1));
    c.fillRect(x - vp.left, mid - half, 1, half * 2);
  }
}

export function registerAudio() {
  let app = null;

  registerTool({
    id: 'audio',
    label: 'Audio',
    order: 30,
    icon: ICON,
    mount(panel, ctx) {
      app = mountAudio(panel, ctx);
    },
  });

  registerInspector({
    type: 'audio',
    mount(panel, ctx) {
      mountInspector(panel, ctx, app);
    },
  });

  registerExportHook(async (body, state) => {
    const { original, tracks } = state.audio;
    const length = state.range.end - state.range.start;
    if (tracks.length && !(await app.ensureLibrary())) throw new Error('Could not load the sound library. Try exporting again.');
    const playable = (t) => app.assetOf(t.assetId).duration - t.trimStart;
    const kept = tracks.filter((t) => t.start < length && !app.isMissing(t.assetId) && playable(t) > 0);
    const changed = original.muted !== DEFAULT_ORIGINAL.muted || original.volumeDb !== DEFAULT_ORIGINAL.volumeDb || original.clean || kept.length;
    if (!changed) return;
    body.audio = {
      original: { volumeDb: original.volumeDb, muted: original.muted, clean: Boolean(original.clean) },
      tracks: kept.map(({ assetId, start, trimStart, duration, volumeDb, fadeIn, fadeOut, duckDb = 0 }) => ({
        assetId,
        start,
        trimStart,
        duration: Math.min(duration, playable({ assetId, trimStart })),
        volumeDb,
        fadeIn,
        fadeOut,
        duckDb,
      })),
    };
  });
}

function mountAudio(panel, ctx) {
  const { store, video, timeline, notify, duration } = ctx;
  let library = null;
  let filter = '';
  let playingId = null;
  let confirmId = null;
  let dragOrigin = null;
  const uploads = [];
  let uploadQueue = Promise.resolve();

  const state = () => store.get();
  const assetOf = (id) => library?.find((a) => a.assetId === id) ?? null;
  const isMissing = (id) => library !== null && !assetOf(id);
  const playback = createPlayback({ store, video, notify });
  const waveform = createWaveforms(() => {
    originalTrack.refresh();
    audioTrack.refresh();
  });

  function setTracks(fn, history = true) {
    store.set((s) => ({ audio: { ...s.audio, tracks: fn(s.audio.tracks) } }), { history });
  }

  const updateTrack = (id, patch, history = true) => setTracks((tracks) => tracks.map((t) => (t.id === id ? { ...t, ...patch } : t)), history);

  function removeTrack(id) {
    const { selection } = state();
    setTracks((tracks) => tracks.filter((t) => t.id !== id));
    if (selection.type === 'audio' && selection.id === id) store.set({ selection: { type: null, id: null } }, { history: false });
  }

  function addTrack(asset, { at, ...extra } = {}) {
    if (state().audio.tracks.length >= MAX_TRACKS) {
      notify(`A clip can have up to ${MAX_TRACKS} sounds.`);
      return;
    }
    const { range } = state();
    const length = range.end - range.start;
    let start = at ?? clamp(video.currentTime - range.start, 0, length);
    if (start > length - 0.5) start = 0;
    const track = {
      id: newId(),
      assetId: asset.assetId,
      name: asset.name,
      start,
      trimStart: 0,
      duration: Math.min(asset.duration, length - start),
      volumeDb: 0,
      fadeIn: 0,
      fadeOut: 0,
      // Background music is the usual case: it steps back while someone talks.
      duckDb: -12,
      ...extra,
    };
    setTracks((tracks) => [...tracks, track]);
    store.set({ selection: { type: 'audio', id: track.id } }, { history: false });
    notify(`Added “${asset.name}” at ${clock(start)}.`);
  }

  panel.classList.add('au');
  panel.innerHTML = `
    <h2 class="ed-panel__title">Audio</h2>
    <div class="au-drop" data-a="drop">
      <span class="au-drop__icon">${ICONS.upload}</span>
      <p class="au-drop__text"><strong>Drop audio or video files</strong><span>Audio or video, up to 200 MB</span></p>
      <button class="btn btn--sm btn--audio" type="button" data-a="browse">Upload</button>
      <input type="file" accept="audio/*,video/*" multiple hidden data-a="file" />
    </div>
    <ul class="au-uploads" data-a="uploads"></ul>
    <h3 class="ed-sub">From YouTube</h3>
    <form class="au-yt" data-a="yt">
      <input class="au-input" type="text" inputmode="url" spellcheck="false" autocomplete="off" placeholder="Paste a YouTube link" aria-label="YouTube link" data-a="yt-url" />
      <button class="btn btn--sm btn--ghost" type="submit" data-a="yt-go"><span class="btn__label">Import</span><span class="spinner" aria-hidden="true"></span></button>
    </form>
    <p class="ed-note" data-a="yt-note" hidden></p>
    <h3 class="ed-sub au-lib-title">Library <span data-a="count"></span></h3>
    <label class="au-search">
      ${ICONS.search}
      <input type="search" placeholder="Search sounds" aria-label="Search sounds" data-a="search" />
    </label>
    <ul class="au-list" data-a="list" aria-label="Sounds"></ul>
    <p class="ed-hint au-empty" data-a="empty" hidden></p>
    <div data-a="voice-box" hidden>
      <h3 class="ed-sub">Voice</h3>
      <div class="tx-row"><span>Voice</span><select class="tx-select" data-a="voice" aria-label="Voice"></select></div>
      <textarea class="tx-input au-tts" data-a="tts-text" rows="3" maxlength="5000" placeholder="Type a voiceover to read out at the playhead"></textarea>
      <div class="ed-row">
        <button class="btn btn--sm btn--ghost" type="button" data-a="tts-go"><span class="btn__label">Read out</span><span class="spinner" aria-hidden="true"></span></button>
        <button class="btn btn--sm btn--ghost" type="button" data-a="dub-go" title="Every caption in the clip read by the voice at its own time"><span class="btn__label">Dub the captions</span><span class="spinner" aria-hidden="true"></span></button>
      </div>
      <label class="au-check" data-a="dub-bg-row" hidden><input type="checkbox" data-a="dub-bg" /> Keep the music and effects under the dub (Demucs, about as long as the clip)</label>
      <p class="ed-note" data-a="tts-note" hidden></p>
    </div>`;

  const a = (name) => panel.querySelector(`[data-a="${name}"]`);
  const drop = a('drop');
  const fileInput = a('file');
  const uploadsEl = a('uploads');
  const ytForm = a('yt');
  const ytInput = a('yt-url');
  const ytButton = a('yt-go');
  const ytLabel = ytButton.querySelector('.btn__label');
  const ytNote = a('yt-note');
  const countEl = a('count');
  const searchInput = a('search');
  const listEl = a('list');
  const emptyEl = a('empty');

  const previewPlayer = new Audio();
  previewPlayer.preload = 'none';
  previewPlayer.addEventListener('ended', () => {
    playingId = null;
    renderList();
  });

  function togglePreview(asset) {
    if (playingId === asset.assetId) {
      previewPlayer.pause();
      playingId = null;
    } else {
      video.pause();
      previewPlayer.src = `/api/audio/assets/${encodeURIComponent(asset.assetId)}`;
      previewPlayer.play().catch(() => {});
      playingId = asset.assetId;
    }
    renderList();
  }

  video.addEventListener('play', () => {
    if (!playingId) return;
    previewPlayer.pause();
    playingId = null;
    renderList();
  });

  function addToLibrary(asset) {
    library = [asset, ...(library ?? []).filter((x) => x.assetId !== asset.assetId)];
    renderList();
    audioTrack.refresh();
  }

  async function ensureLibrary() {
    if (library === null) await loadLibrary();
    return library !== null;
  }

  async function loadLibrary() {
    try {
      const response = await fetch('/api/audio/assets');
      if (!response.ok) throw new Error();
      library = await response.json();
    } catch {
      library = null;
      emptyEl.textContent = 'Could not load the library.';
    }
    renderList();
    audioTrack.refresh();
  }

  async function deleteAsset(asset) {
    confirmId = null;
    if (playingId === asset.assetId) {
      previewPlayer.pause();
      playingId = null;
    }
    const response = await fetch(`/api/audio/assets/${encodeURIComponent(asset.assetId)}`, { method: 'DELETE' }).catch(() => null);
    if (!response || (!response.ok && response.status !== 404)) {
      notify('Could not delete that sound.');
      renderList();
      return;
    }
    library = library.filter((x) => x.assetId !== asset.assetId);
    playback.forget(asset.assetId);
    if (state().audio.tracks.some((t) => t.assetId === asset.assetId)) {
      const { selection } = state();
      const removed = state().audio.tracks.find((t) => t.id === selection.id)?.assetId === asset.assetId;
      setTracks((tracks) => tracks.filter((t) => t.assetId !== asset.assetId));
      if (removed) store.set({ selection: { type: null, id: null } }, { history: false });
    }
    renderList();
  }

  function button(className, label, html, onClick) {
    const el = document.createElement('button');
    el.type = 'button';
    el.className = className;
    el.setAttribute('aria-label', label);
    el.title = label;
    el.innerHTML = html;
    el.addEventListener('click', onClick);
    return el;
  }

  function renderList() {
    const focused = listEl.contains(document.activeElement) ? document.activeElement.dataset.focus : null;
    const items = (library ?? []).filter((x) => x.name.toLowerCase().includes(filter));
    countEl.textContent = library?.length ? `· ${library.length}` : '';
    const used = new Map();
    for (const t of state().audio.tracks) used.set(t.assetId, (used.get(t.assetId) ?? 0) + 1);

    listEl.replaceChildren(
      ...items.map((asset) => {
        const li = document.createElement('li');
        li.className = 'au-item';
        const text = document.createElement('div');
        text.className = 'au-item__text';
        const name = document.createElement('strong');
        const meta = document.createElement('span');
        text.append(name, meta);

        if (confirmId === asset.assetId) {
          li.classList.add('is-confirm');
          name.textContent = `Delete “${asset.name}”?`;
          const count = used.get(asset.assetId);
          meta.textContent = count ? `Also removes ${count === 1 ? 'its clip' : `${count} clips`} from the timeline.` : 'This can’t be undone.';
          const yes = document.createElement('button');
          yes.type = 'button';
          yes.className = 'au-confirm au-confirm--danger';
          yes.textContent = 'Delete';
          yes.dataset.focus = `yes:${asset.assetId}`;
          yes.addEventListener('click', () => deleteAsset(asset));
          const no = document.createElement('button');
          no.type = 'button';
          no.className = 'au-confirm';
          no.textContent = 'Cancel';
          no.dataset.focus = `no:${asset.assetId}`;
          no.addEventListener('click', () => {
            confirmId = null;
            renderList();
            listEl.querySelector(`[data-focus="del:${CSS.escape(asset.assetId)}"]`)?.focus();
          });
          li.append(text, yes, no);
          return li;
        }

        const playing = playingId === asset.assetId;
        li.classList.toggle('is-playing', playing);
        name.textContent = asset.name;
        name.title = asset.name;
        meta.className = 'mono';
        meta.textContent = clock(asset.duration, false) + (used.has(asset.assetId) ? ' · in use' : '');
        const play = button('au-play', `${playing ? 'Stop' : 'Play'} ${asset.name}`, playing ? ICONS.stop : ICONS.play, () => togglePreview(asset));
        play.dataset.focus = `play:${asset.assetId}`;
        const add = button('au-icon au-icon--add', `Add ${asset.name} at the playhead`, ICONS.add, () => addTrack(asset));
        add.dataset.focus = `add:${asset.assetId}`;
        add.disabled = state().audio.tracks.length >= MAX_TRACKS;
        const del = button('au-icon', `Delete ${asset.name}`, ICONS.trash, () => {
          confirmId = asset.assetId;
          renderList();
          listEl.querySelector(`[data-focus="no:${CSS.escape(asset.assetId)}"]`)?.focus();
        });
        del.dataset.focus = `del:${asset.assetId}`;
        li.append(play, text, add, del);
        return li;
      })
    );

    if (focused && !listEl.contains(document.activeElement)) listEl.querySelector(`[data-focus="${CSS.escape(focused)}"]`)?.focus();
    const message =
      library === null ? emptyEl.textContent : !library.length ? 'No sounds yet. Upload a file or import one from YouTube.' : !items.length ? `No sounds match “${searchInput.value.trim()}”.` : '';
    emptyEl.textContent = message;
    emptyEl.hidden = !message;
  }

  searchInput.addEventListener('input', () => {
    filter = searchInput.value.trim().toLowerCase();
    renderList();
  });

  function renderUploads() {
    uploadsEl.replaceChildren(
      ...uploads.map((u) => {
        const li = document.createElement('li');
        li.className = `au-upload${u.error ? ' is-error' : ''}`;
        const name = document.createElement('strong');
        name.textContent = u.name;
        const status = document.createElement('span');
        status.className = 'au-upload__status';
        status.textContent = u.error ?? (u.processing ? 'Processing…' : u.xhr ? `${Math.round(u.progress * 100)}%` : 'Waiting…');
        const bar = document.createElement('i');
        bar.className = `au-upload__bar${u.processing ? ' is-busy' : ''}`;
        bar.style.setProperty('--p', String(u.processing ? 1 : u.progress));
        const close = button('au-icon au-upload__close', u.error ? 'Dismiss' : `Cancel uploading ${u.name}`, ICONS.close, () => {
          u.cancelled = true;
          u.xhr?.abort();
          uploads.splice(uploads.indexOf(u), 1);
          renderUploads();
          // The server may already have the file; show it rather than leave it hidden in the library.
          if (u.processing) loadLibrary();
        });
        li.append(name, status, close, bar);
        return li;
      })
    );
  }

  function send(u, file) {
    return new Promise((resolve) => {
      if (u.cancelled) return resolve();
      const xhr = new XMLHttpRequest();
      u.xhr = xhr;
      xhr.open('POST', '/api/audio/upload');
      // Some audio files come without a MIME type; the server probes the content either way.
      xhr.setRequestHeader('Content-Type', file.type || 'audio/octet-stream');
      xhr.setRequestHeader('X-Filename', encodeURIComponent(file.name));
      xhr.upload.addEventListener('progress', (event) => {
        if (!event.lengthComputable) return;
        u.progress = event.loaded / event.total;
        renderUploads();
      });
      xhr.upload.addEventListener('load', () => {
        u.processing = true;
        renderUploads();
      });
      xhr.addEventListener('load', () => {
        let payload = {};
        try {
          payload = JSON.parse(xhr.responseText);
        } catch {}
        if (xhr.status === 200 && payload.assetId) {
          uploads.splice(uploads.indexOf(u), 1);
          addToLibrary(payload);
          notify(`“${payload.name}” is in your library.`);
        } else {
          u.error = payload.error || 'Upload failed.';
          u.processing = false;
        }
        renderUploads();
        resolve();
      });
      xhr.addEventListener('error', () => {
        u.error = 'Upload failed. Is the server running?';
        u.processing = false;
        renderUploads();
        resolve();
      });
      xhr.addEventListener('abort', resolve);
      xhr.send(file);
    });
  }

  function uploadFiles(files) {
    for (const file of files) {
      const u = { name: file.name, progress: 0, processing: false, error: null, xhr: null, cancelled: false };
      if (file.size > MAX_UPLOAD_BYTES) u.error = 'Larger than 200 MB.';
      else if (file.type && !/^(audio|video)\//.test(file.type)) u.error = 'Not an audio or video file.';
      uploads.push(u);
      if (!u.error) uploadQueue = uploadQueue.then(() => send(u, file));
    }
    renderUploads();
  }

  a('browse').addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', () => {
    uploadFiles([...fileInput.files]);
    fileInput.value = '';
  });

  let dragDepth = 0;
  const hasFiles = (event) => event.dataTransfer?.types.includes('Files');
  panel.addEventListener('dragenter', (event) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    dragDepth++;
    drop.classList.add('is-over');
  });
  panel.addEventListener('dragover', (event) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
  });
  panel.addEventListener('dragleave', () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) drop.classList.remove('is-over');
  });
  panel.addEventListener('drop', (event) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    dragDepth = 0;
    drop.classList.remove('is-over');
    uploadFiles([...event.dataTransfer.files]);
  });

  let importing = null;
  ytForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    // Submitting again while an import runs cancels it.
    if (importing) {
      importing.abort();
      return;
    }
    const url = ytInput.value.trim();
    if (!url) {
      ytInput.focus();
      return;
    }
    importing = new AbortController();
    ytButton.title = 'Click again to cancel';
    ytButton.classList.add('is-busy');
    ytNote.hidden = true;
    try {
      const job = await runJob(
        '/api/audio/youtube',
        ({ stage, progress }) => {
          ytLabel.textContent = progress ? `${stage.replace(/ audio$/, '')} ${Math.round(progress * 100)}%` : stage.replace(/ audio$/, '');
        },
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url }), signal: importing.signal }
      );
      const response = await fetch(`/api/jobs/${job.id}/file`);
      const asset = await response.json();
      if (!response.ok || !asset.assetId) throw new Error(asset.error || 'Import failed.');
      addToLibrary(asset);
      ytInput.value = '';
      notify(`“${asset.name}” is in your library.`);
    } catch (error) {
      ytNote.textContent = isAbort(error) ? 'Import cancelled.' : error.message || 'Import failed.';
      ytNote.hidden = false;
    } finally {
      importing = null;
      ytButton.title = '';
      ytButton.classList.remove('is-busy');
      ytLabel.textContent = 'Import';
    }
  });

  // Voiceover and dubbing with the local Piper voices.
  const voiceBox = a('voice-box');
  const voiceSelect = a('voice');
  const ttsNote = a('tts-note');
  const sayTts = (text) => {
    ttsNote.textContent = text;
    ttsNote.hidden = !text;
  };
  fetch('/api/voices')
    .then((r) => r.json())
    .then((voices) => {
      voiceSelect.replaceChildren(...voices.map((v) => Object.assign(document.createElement('option'), { value: v.id, textContent: v.label })));
      voiceBox.hidden = !voices.length;
    })
    .catch(() => {});
  fetch('/api/captions/status')
    .then((r) => r.json())
    .then((tools) => (a('dub-bg-row').hidden = !tools.demucs))
    .catch(() => {});

  async function voiceJob(button, url, body, onAssets) {
    button.disabled = true;
    button.classList.add('is-busy');
    const label = button.querySelector('.btn__label');
    const idle = label.textContent;
    sayTts('');
    try {
      const job = await runJob(url, ({ stage, progress }) => (label.textContent = progress ? `${stage} ${Math.round(progress * 100)}%` : stage), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const response = await fetch(`/api/jobs/${job.id}/file`);
      const assets = await response.json();
      if (!response.ok) throw new Error(assets.error || 'Could not make the voice.');
      for (const asset of assets) addToLibrary(asset);
      onAssets(assets);
    } catch (error) {
      sayTts(error.message || 'Could not make the voice.');
    } finally {
      label.textContent = idle;
      button.disabled = false;
      button.classList.remove('is-busy');
    }
  }

  a('tts-go').addEventListener('click', () => {
    const text = a('tts-text').value.trim();
    if (!text) return sayTts('Type what the voice should say.');
    voiceJob(a('tts-go'), '/api/tts', { text, voice: voiceSelect.value }, ([asset]) => addTrack(asset, { duckDb: 0 }));
  });

  a('dub-go').addEventListener('click', () => {
    const { range, videoId } = state();
    const lines = (ctx.captions?.getSegments() ?? []).filter((s) => s.end > range.start && s.start < range.end);
    if (!lines.length) return sayTts('Load, transcribe or translate captions first; the dub reads them out.');
    voiceJob(a('dub-go'), '/api/dub', { videoId, start: range.start, end: range.end, voice: voiceSelect.value, lines, background: a('dub-bg').checked }, ([dubbed, background]) => {
      addTrack(dubbed, { at: 0, duckDb: 0 });
      if (background) addTrack(background, { at: 0, duckDb: 0 });
      // The original voice gives way: muted when its music came back separately, else far down.
      store.set((s) => ({ audio: { ...s.audio, original: background ? { ...s.audio.original, muted: true } : { ...s.audio.original, volumeDb: -24 } } }));
      notify(background ? 'Dub added; the original is muted and its music plays underneath.' : 'Dub added; the original sound is turned down to −24 dB.');
    });
  });

  const selectOriginal = () => store.set({ selection: { type: 'audio', id: 'original' } }, { history: false });

  const originalTrack = timeline.addTrack({
    id: 'original',
    label: 'Original',
    order: 15,
    height: 30,
    keys: ['audio', 'selection', 'videoId'],
    render: renderOriginal,
    onSelect: selectOriginal,
  });
  const originalCanvas = document.createElement('canvas');
  originalCanvas.className = 'tl-canvas';
  originalTrack.el.append(originalCanvas);
  const head = originalTrack.row.querySelector('.tl-head');
  head.textContent = '';
  const muteBtn = document.createElement('button');
  muteBtn.type = 'button';
  muteBtn.className = 'au-mute';
  muteBtn.addEventListener('click', () => {
    const { original } = state().audio;
    store.set((s) => ({ audio: { ...s.audio, original: { ...original, muted: !original.muted } } }));
  });
  const headLabel = document.createElement('span');
  headLabel.textContent = 'Original';
  head.append(headLabel, muteBtn);

  function renderOriginal(lane, vp) {
    const { audio, selection } = state();
    const { muted } = audio.original;
    lane.classList.toggle('is-selected', selection.type === 'audio' && selection.id === 'original');
    if (muteBtn.getAttribute('aria-pressed') !== String(muted)) {
      muteBtn.innerHTML = muted ? ICONS.muted : ICONS.speaker;
      muteBtn.setAttribute('aria-label', muted ? 'Unmute the original audio' : 'Mute the original audio');
      muteBtn.title = muteBtn.getAttribute('aria-label');
      muteBtn.setAttribute('aria-pressed', String(muted));
    }
    const c = placeCanvas(originalCanvas, vp, lane.clientHeight);
    const wave = waveform(`v=${encodeURIComponent(state().videoId)}`);
    if (!wave) return;
    c.fillStyle = muted ? 'rgba(155, 155, 170, 0.35)' : 'rgba(64, 214, 160, 0.75)';
    drawPeaks(c, wave, {
      vp,
      x0: vp.toX(0),
      x1: vp.toX(wave.duration),
      top: 3,
      height: lane.clientHeight - 6,
      sourceAt: (x) => (x - vp.toX(0)) / vp.pxPerSecond,
    });
  }

  const audioTrack = timeline.addTrack({ id: 'audio', label: 'Audio', order: 40, height: 44, keys: ['audio', 'selection', 'range'], render: renderTracks });
  const tracksCanvas = document.createElement('canvas');
  tracksCanvas.className = 'tl-canvas';
  const laneHint = document.createElement('span');
  laneHint.className = 'au-lane-hint';
  laneHint.textContent = 'Add sounds from the Audio panel';
  audioTrack.el.append(tracksCanvas, laneHint);

  function onMove(id, start, end, { done }) {
    const origin = (dragOrigin ??= state().audio.tracks.find((t) => t.id === id));
    if (!origin) return;
    let patch;
    if (Math.abs(end - start - origin.duration) < 1e-6) {
      patch = { start };
    } else if (Math.abs(end - (origin.start + origin.duration)) < 1e-6) {
      const trimStart = Math.max(0, origin.trimStart + start - origin.start);
      const from = origin.start + trimStart - origin.trimStart;
      patch = { start: from, trimStart, duration: end - from };
    } else {
      patch = { duration: end - start };
    }
    if (done) dragOrigin = null;
    updateTrack(id, patch, done);
  }

  // Overlapping sounds stack into lanes, in the order they were added so a lane doesn't jump
  // when another sound is dragged across it.
  function assignLanes(tracks) {
    const lanes = [];
    const laneOf = new Map();
    for (const t of tracks) {
      const overlaps = ([start, end]) => t.start < end && t.start + t.duration > start;
      let i = 0;
      while (i < MAX_LANES - 1 && lanes[i]?.some(overlaps)) i++;
      (lanes[i] ??= []).push([t.start, t.start + t.duration]);
      laneOf.set(t.id, i);
    }
    return { count: Math.max(1, lanes.length), laneOf };
  }

  function renderTracks(lane, vp) {
    const { audio, range, selection } = state();
    const offset = range.start;
    const { count, laneOf } = assignLanes(audio.tracks);
    audioTrack.row.style.height = `${8 + count * LANE_HEIGHT}px`;
    timeline.blocks(lane, audio.tracks, {
      getStart: (t) => t.start,
      getEnd: (t) => t.start + t.duration,
      label: (t) => (isMissing(t.assetId) ? `${t.name} · missing file` : t.name),
      className: (t) => `tl-block--audio au-lane-${laneOf.get(t.id)}${isMissing(t.assetId) ? ' is-missing' : ''}`,
      selectedId: selection.type === 'audio' ? selection.id : null,
      offset,
      bounds: (t, kind) => {
        const clip = { min: 0, max: duration - offset };
        if (kind === 'start') return { ...clip, min: Math.max(0, t.start - t.trimStart) };
        if (kind === 'end') return { ...clip, max: Math.min(clip.max, t.start + (assetOf(t.assetId)?.duration ?? Infinity) - t.trimStart) };
        return clip;
      },
      onSelect: (id) => store.set({ selection: { type: 'audio', id } }, { history: false }),
      onDelete: removeTrack,
      onMove,
    });
    laneHint.hidden = audio.tracks.length > 0;
    laneHint.style.left = `${vp.left + 12}px`;

    const c = placeCanvas(tracksCanvas, vp, lane.clientHeight);
    for (const track of audio.tracks) {
      const top = 5 + laneOf.get(track.id) * LANE_HEIGHT;
      const height = LANE_HEIGHT - 10;
      const wave = !isMissing(track.assetId) && waveform(`asset=${encodeURIComponent(track.assetId)}`);
      if (!wave) continue;
      const from = offset + track.start;
      const length = Math.min(track.duration, wave.duration - track.trimStart);
      const x0 = vp.toX(from);
      const x1 = vp.toX(from + length);
      const at = (x) => (x - x0) / vp.pxPerSecond;
      c.fillStyle = track.id === selection.id ? 'rgba(236, 214, 255, 0.95)' : 'rgba(214, 170, 255, 0.8)';
      drawPeaks(c, wave, {
        vp,
        x0,
        x1,
        top,
        height,
        sourceAt: (x) => track.trimStart + at(x),
        scaleAt: (x) => gainAt({ ...track, volumeDb: 0 }, length, at(x + 0.5)),
      });
    }
  }

  store.subscribe((next, prev) => {
    if (next.audio !== prev.audio || next.selection !== prev.selection) {
      originalTrack.refresh();
      audioTrack.refresh();
    }
    if (!same(next.audio.tracks, prev.audio.tracks)) renderList();
    const { selection } = next;
    if (selection.type === 'audio' && selection.id !== 'original' && !next.audio.tracks.some((t) => t.id === selection.id)) {
      store.set({ selection: { type: null, id: null } }, { history: false });
    }
  });

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Delete' && event.key !== 'Backspace') return;
    if (event.defaultPrevented || event.target.closest('input, textarea, select, [contenteditable="true"], .tl-block')) return;
    const { selection } = state();
    if (selection.type !== 'audio' || selection.id === 'original') return;
    event.preventDefault();
    removeTrack(selection.id);
  });

  loadLibrary();
  renderUploads();

  return { assetOf, isMissing, updateTrack, removeTrack, ensureLibrary };
}

function mountInspector(panel, { store }, app) {
  panel.innerHTML = `
    <h2 class="ed-panel__title">Audio</h2>
    <p class="au-name">${ICONS.note}<strong data-i="name"></strong></p>
    <div class="au-ctls" data-i="controls"></div>
    <div class="ed-fields" data-i="times">
      <label class="field"><span>Start</span><input data-i="start" type="text" inputmode="decimal" spellcheck="false" class="mono" /></label>
      <label class="field"><span>Trim start</span><input data-i="trim" type="text" inputmode="decimal" spellcheck="false" class="mono" /></label>
      <label class="field"><span>Length</span><input data-i="length" type="text" inputmode="decimal" spellcheck="false" class="mono" /></label>
    </div>
    <label class="tx-row au-duck" data-i="duck-row"><span>Duck</span>
      <select data-i="duck" class="tx-select" aria-label="Lower this sound while the video speaks">
        <option value="0">Off</option>
        <option value="-6">Under speech · −6 dB</option>
        <option value="-12">Under speech · −12 dB</option>
        <option value="-18">Under speech · −18 dB</option>
        <option value="-24">Under speech · −24 dB</option>
      </select>
    </label>
    <div class="ed-switch-row au-mute-row" data-i="mute-row">
      <span><strong>Mute</strong><small>Silence the video’s own sound in the preview and the export.</small></span>
      <button data-i="mute" class="ed-switch" type="button" role="switch" aria-checked="false" aria-label="Mute the original audio"></button>
    </div>
    <div class="ed-switch-row" data-i="clean-row">
      <span><strong>Clean up voice</strong><small>Cuts rumble, hiss and room noise in the export. The preview plays the original; <button data-i="hear" class="cap-link" type="button">hear the cleaned clip</button>.</small></span>
      <button data-i="clean" class="ed-switch" type="button" role="switch" aria-checked="false" aria-label="Clean up the voice"></button>
    </div>
    <button class="btn btn--sm btn--ghost au-delete" type="button" data-i="delete">${ICONS.trash}<span>Delete</span></button>`;

  const i = (name) => panel.querySelector(`[data-i="${name}"]`);
  const nameEl = i('name');
  const controlsEl = i('controls');
  const timesEl = i('times');
  const muteRow = i('mute-row');
  const muteSwitch = i('mute');
  const deleteBtn = i('delete');
  const cleanRow = i('clean-row');
  const cleanSwitch = i('clean');
  const hearBtn = i('hear');
  const duckRow = i('duck-row');
  const duckSelect = i('duck');
  const times = { start: i('start'), trim: i('trim'), length: i('length') };
  duckSelect.addEventListener('change', () => setTrack({ duckDb: Number(duckSelect.value) }, true));

  const state = () => store.get();
  const selectedId = () => state().selection.id;
  const isOriginal = () => selectedId() === 'original';
  const track = () => state().audio.tracks.find((t) => t.id === selectedId()) ?? null;
  const available = (t) => (app?.assetOf(t.assetId)?.duration ?? Infinity) - t.trimStart;

  function setOriginal(patch, history) {
    store.set((s) => ({ audio: { ...s.audio, original: { ...s.audio.original, ...patch } } }), { history });
  }

  function setTrack(patch, history) {
    const t = track();
    if (t) app.updateTrack(t.id, patch, history);
  }

  const controls = [
    {
      key: 'volume',
      label: 'Volume',
      unit: 'dB',
      min: MIN_DB,
      max: MAX_DB,
      step: 0.5,
      reset: 0,
      format: formatDb,
      get: () => (isOriginal() ? state().audio.original.volumeDb : track()?.volumeDb ?? 0),
      set: (v, history) => (isOriginal() ? setOriginal({ volumeDb: v }, history) : setTrack({ volumeDb: v }, history)),
    },
    {
      key: 'fadeIn',
      label: 'Fade in',
      unit: 's',
      min: 0,
      max: () => Math.min(MAX_FADE, track()?.duration ?? MAX_FADE),
      step: 0.1,
      reset: 0,
      format: (v) => v.toFixed(1),
      trackOnly: true,
      get: () => track()?.fadeIn ?? 0,
      set: (v, history) => setTrack({ fadeIn: Math.min(v, Math.max(0, track().duration - track().fadeOut)) }, history),
    },
    {
      key: 'fadeOut',
      label: 'Fade out',
      unit: 's',
      min: 0,
      max: () => Math.min(MAX_FADE, track()?.duration ?? MAX_FADE),
      step: 0.1,
      reset: 0,
      format: (v) => v.toFixed(1),
      trackOnly: true,
      get: () => track()?.fadeOut ?? 0,
      set: (v, history) => setTrack({ fadeOut: Math.min(v, Math.max(0, track().duration - track().fadeIn)) }, history),
    },
  ].map((spec) => {
    const root = document.createElement('div');
    root.className = 'au-ctl';
    root.innerHTML = `
      <div class="au-ctl__head">
        <span class="au-ctl__label"></span>
        <label class="au-num"><input class="mono" type="text" inputmode="decimal" spellcheck="false" /><span></span></label>
        <button class="au-reset" type="button">${ICONS.reset}</button>
      </div>
      <input class="au-range" type="range" />`;
    root.querySelector('.au-ctl__label').textContent = spec.label;
    root.querySelector('.au-num span').textContent = spec.unit;
    const field = root.querySelector('.au-num input');
    const range = root.querySelector('.au-range');
    const reset = root.querySelector('.au-reset');
    field.setAttribute('aria-label', `${spec.label} (${spec.unit})`);
    range.setAttribute('aria-label', spec.label);
    reset.setAttribute('aria-label', `Reset ${spec.label.toLowerCase()}`);
    reset.title = 'Reset';
    range.min = String(spec.min);
    range.step = String(spec.step);
    controlsEl.append(root);

    const max = () => (typeof spec.max === 'function' ? spec.max() : spec.max);
    range.addEventListener('input', () => spec.set(Number(range.value), false));
    range.addEventListener('change', () => store.commit());
    field.addEventListener('change', () => {
      const value = Number(field.value.replace(/[^\d.+-]/g, ''));
      if (field.value.trim() && Number.isFinite(value)) spec.set(clamp(value, spec.min, max()), true);
      render(true);
    });
    reset.addEventListener('click', () => spec.set(spec.reset, true));

    function render(force = false) {
      root.hidden = Boolean(spec.trackOnly && isOriginal());
      const value = spec.get();
      range.max = String(max());
      if (document.activeElement !== range) range.value = String(value);
      if (force || document.activeElement !== field) field.value = spec.format(value);
      reset.disabled = value === spec.reset;
    }
    return { render };
  });

  for (const [key, input] of Object.entries(times)) {
    input.addEventListener('change', () => {
      const t = track();
      const seconds = parseTime(input.value);
      if (t && !Number.isNaN(seconds)) {
        if (key === 'start') setTrack({ start: Math.max(0, seconds) }, true);
        else if (key === 'trim') {
          const limit = app?.assetOf(t.assetId)?.duration ?? Infinity;
          const trimStart = clamp(seconds, 0, Math.max(0, limit - 0.2));
          setTrack({ trimStart, duration: Math.min(t.duration, limit - trimStart) }, true);
        } else setTrack({ duration: clamp(seconds, 0.2, available(t)) }, true);
      }
      render(true);
    });
  }

  muteSwitch.addEventListener('click', () => setOriginal({ muted: !state().audio.original.muted }, true));
  cleanSwitch.addEventListener('click', () => setOriginal({ clean: !state().audio.original.clean }, true));

  // A/B: the server renders the clip's sound with the clean-up; clicking again stops it.
  let hearing = null;
  const stopHearing = () => {
    hearing?.pause();
    hearing = null;
    hearBtn.textContent = 'hear the cleaned clip';
  };
  hearBtn.addEventListener('click', () => {
    if (hearing) return stopHearing();
    const { videoId, range } = state();
    hearing = new Audio(`/api/clean-preview?v=${videoId}&start=${range.start}&end=${range.end}`);
    hearBtn.textContent = 'loading… (click to stop)';
    hearing.addEventListener('playing', () => hearing && (hearBtn.textContent = 'stop'));
    hearing.addEventListener('ended', stopHearing);
    hearing.addEventListener('error', stopHearing);
    hearing.play().catch(stopHearing);
  });
  deleteBtn.addEventListener('click', () => {
    const t = track();
    if (t) app.removeTrack(t.id);
  });

  function render(force = false) {
    const { selection, audio } = state();
    if (selection.type !== 'audio') return;
    const original = isOriginal();
    const t = track();
    nameEl.textContent = original ? 'Original audio' : t?.name ?? '';
    timesEl.hidden = original;
    deleteBtn.hidden = original;
    duckRow.hidden = original;
    if (t) duckSelect.value = String(t.duckDb ?? 0);
    muteRow.hidden = !original;
    cleanRow.hidden = !original;
    muteSwitch.setAttribute('aria-checked', String(audio.original.muted));
    cleanSwitch.setAttribute('aria-checked', String(Boolean(audio.original.clean)));
    for (const control of controls) control.render(force);
    if (t) {
      const values = { start: t.start, trim: t.trimStart, length: t.duration };
      for (const [key, input] of Object.entries(times)) {
        if (force || document.activeElement !== input) input.value = clock(values[key]);
      }
    }
  }

  store.subscribe((next, prev) => {
    if (next.audio !== prev.audio || next.selection !== prev.selection) render(next.selection !== prev.selection);
  });
  render(true);
}
