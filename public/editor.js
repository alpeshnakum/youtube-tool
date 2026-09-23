import { drawMiniHeat } from './heat.js';
import { formatTime, parseTime } from './time.js';
import { runJob, saveJobFile } from './jobs.js';
import { autoReframe } from './reframe.js';
import { mountCaptions } from './captions.js';
import { mountMoments } from './moments.js';

const el = (id) => document.getElementById(id);

const video = el('video');
const stage = el('stage');
const box = el('box');
const picture = el('picture');
const overlay = el('caption-overlay');
const cropBox = el('crop');
const loading = el('loading');
const loadingText = el('loading-text');
const retryBtn = el('retry');
const playBtn = el('play');
const loopBtn = el('loop');
const nowText = el('now');
const rangeLenText = el('range-len');
const viewButtons = { output: el('view-output'), full: el('view-full') };
const track = el('track');
const heat = el('heat');
const handles = [el('h0'), el('h1')];
const startInput = el('start');
const endInput = el('end');
const lengthInput = el('length');
const snapBtn = el('snap');
const rangeNote = el('range-note');
const presetsEl = el('presets');
const sizeSelect = el('size');
const qualitySelect = el('quality');
const zoomInput = el('zoom');
const zoomValue = el('zoom-value');
const reframeBtn = el('reframe');
const reframeCancel = el('reframe-cancel');
const formatNote = el('format-note');
const summary = el('summary');
const exportBtn = el('export');
const exportNote = el('export-note');

const PRESETS = [
  { id: '9:16', hint: 'Shorts · Reels · TikTok', sizes: [[1080, 1920], [720, 1280]] },
  { id: '1:1', hint: 'Square', sizes: [[1080, 1080], [720, 720]] },
  { id: '4:5', hint: 'Instagram feed', sizes: [[1080, 1350], [864, 1080]] },
  { id: '16:9', hint: 'YouTube', sizes: [[1920, 1080], [1280, 720]] },
  { id: 'Original', hint: 'Source frame', sizes: null },
];

const params = new URLSearchParams(location.search);
const videoId = params.get('v') ?? '';

let meta = null;
let range = { start: 0, end: 0 };
let preset = PRESETS[0];
let output = { width: 1080, height: 1920 };
let source = { width: 1920, height: 1080 };
let zoom = 1;
let center = { x: 0.5, y: 0.5 };
let keyframes = null;
let view = 'output';
let loop = true;
let sourceToken = 0;
let reframing = null;
let dirty = true;
let captions = null;

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const even = (n) => Math.max(2, n - (n % 2));
const duration = () => meta?.durationSeconds || 0;

/* ---------- crop ---------- */

function presetSizes(p) {
  return p.sizes ?? [[even(source.width), even(source.height)]];
}

// Largest rect of the output aspect inside the frame, shrunk by the zoom, as frame fractions.
function baseCrop() {
  const aspect = output.width / output.height;
  const frame = source.width / source.height;
  let w = 1;
  let h = 1;
  if (aspect < frame) w = aspect / frame;
  else h = frame / aspect;
  w /= zoom;
  h /= zoom;
  return {
    x: clamp(center.x - w / 2, 0, 1 - w),
    y: clamp(center.y - h / 2, 0, 1 - h),
    w,
    h,
  };
}

function cropAt(seconds) {
  const crop = baseCrop();
  if (!keyframes?.length) return crop;
  const t = seconds - range.start;
  let i = keyframes.findIndex((k) => k.t > t);
  if (i === -1) i = keyframes.length;
  const a = keyframes[Math.max(0, i - 1)];
  const b = keyframes[Math.min(keyframes.length - 1, i)];
  const k = b.t > a.t ? clamp((t - a.t) / (b.t - a.t), 0, 1) : 0;
  return {
    ...crop,
    x: clamp(a.x + (b.x - a.x) * k, 0, 1 - crop.w),
    y: clamp(a.y + (b.y - a.y) * k, 0, 1 - crop.h),
  };
}

function clearKeyframes(reason) {
  if (reframing) {
    reframing.abort();
    showNote(formatNote, `Auto reframe cancelled: ${reason}.`);
    return;
  }
  if (!keyframes) return;
  keyframes = null;
  showNote(formatNote, `Auto reframe cleared: ${reason}.`);
}

function showNote(note, text) {
  note.textContent = text;
  note.hidden = !text;
}

/* ---------- stage ---------- */

function layoutStage() {
  const aspect = view === 'output' ? output.width / output.height : source.width / source.height;
  const rect = stage.getBoundingClientRect();
  let w = rect.width;
  let h = w / aspect;
  if (h > rect.height) {
    h = rect.height;
    w = h * aspect;
  }
  box.style.width = `${Math.floor(w)}px`;
  box.style.height = `${Math.floor(h)}px`;

  const dpr = window.devicePixelRatio || 1;
  picture.width = Math.max(1, Math.round(Math.floor(w) * dpr));
  picture.height = Math.max(1, Math.round(Math.floor(h) * dpr));
  dirty = true;
  captions?.sync();
}

function draw() {
  const c = picture.getContext('2d');
  c.fillStyle = '#000';
  c.fillRect(0, 0, picture.width, picture.height);
  const crop = cropAt(video.currentTime);

  if (view === 'output') {
    if (video.readyState >= 2) {
      c.drawImage(
        video,
        crop.x * video.videoWidth,
        crop.y * video.videoHeight,
        crop.w * video.videoWidth,
        crop.h * video.videoHeight,
        0,
        0,
        picture.width,
        picture.height
      );
    }
    return;
  }

  if (video.readyState >= 2) c.drawImage(video, 0, 0, picture.width, picture.height);
  cropBox.style.left = `${crop.x * 100}%`;
  cropBox.style.top = `${crop.y * 100}%`;
  cropBox.style.width = `${crop.w * 100}%`;
  cropBox.style.height = `${crop.h * 100}%`;
}

function tick() {
  if (!video.paused) {
    if (video.currentTime >= range.end || video.ended) {
      video.currentTime = range.start;
      if (!loop) video.pause();
    } else if (video.currentTime < range.start - 0.25) {
      video.currentTime = range.start;
    }
  }
  if (!video.paused || dirty) {
    draw();
    syncPlayhead();
    dirty = false;
  }
  requestAnimationFrame(tick);
}

function setView(next) {
  view = next;
  for (const [key, button] of Object.entries(viewButtons)) button.setAttribute('aria-pressed', String(key === view));
  cropBox.hidden = view !== 'full';
  overlay.hidden = view !== 'output';
  box.classList.toggle('is-full', view === 'full');
  layoutStage();
}

for (const [key, button] of Object.entries(viewButtons)) button.addEventListener('click', () => setView(key));

// Output view drags the picture under a fixed frame; full-frame view drags the frame itself.
box.addEventListener('pointerdown', (event) => {
  if (event.button !== 0) return;
  event.preventDefault();
  box.setPointerCapture(event.pointerId);
  const current = cropAt(video.currentTime);
  if (keyframes) center = { x: current.x + current.w / 2, y: current.y + current.h / 2 };
  clearKeyframes('the crop was moved by hand');
  const rect = box.getBoundingClientRect();
  const from = { x: event.clientX, y: event.clientY, center: { ...center } };
  const scale = view === 'output' ? { x: -current.w, y: -current.h } : { x: 1, y: 1 };
  box.classList.add('is-dragging');

  const move = (e) => {
    center = {
      x: from.center.x + ((e.clientX - from.x) / rect.width) * scale.x,
      y: from.center.y + ((e.clientY - from.y) / rect.height) * scale.y,
    };
    const crop = baseCrop();
    center = { x: crop.x + crop.w / 2, y: crop.y + crop.h / 2 };
    dirty = true;
  };
  const up = (e) => {
    box.releasePointerCapture(e.pointerId);
    box.classList.remove('is-dragging');
    box.removeEventListener('pointermove', move);
    box.removeEventListener('pointerup', up);
    box.removeEventListener('pointercancel', up);
    syncSummary();
  };
  box.addEventListener('pointermove', move);
  box.addEventListener('pointerup', up);
  box.addEventListener('pointercancel', up);
});

new ResizeObserver(layoutStage).observe(stage);

/* ---------- format ---------- */

function renderPresets() {
  presetsEl.replaceChildren(
    ...PRESETS.map((p) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'ed-preset';
      button.setAttribute('aria-pressed', String(p === preset));
      const name = document.createElement('strong');
      name.textContent = p.id;
      const hint = document.createElement('span');
      hint.textContent = p.hint;
      button.append(name, hint);
      button.addEventListener('click', () => setPreset(p));
      return button;
    })
  );
}

function renderSizes() {
  const sizes = presetSizes(preset);
  sizeSelect.replaceChildren(
    ...sizes.map(([w, h]) => {
      const option = document.createElement('option');
      option.value = `${w}x${h}`;
      option.textContent = `${w}×${h}`;
      return option;
    })
  );
  const current = sizes.find(([w, h]) => w === output.width && h === output.height) ?? sizes[0];
  sizeSelect.value = `${current[0]}x${current[1]}`;
  output = { width: current[0], height: current[1] };
}

function setPreset(p) {
  if (p !== preset) clearKeyframes('the format changed');
  preset = p;
  renderPresets();
  renderSizes();
  formatChanged();
}

function formatChanged() {
  layoutStage();
  syncSummary();
}

sizeSelect.addEventListener('change', () => {
  const [w, h] = sizeSelect.value.split('x').map(Number);
  output = { width: w, height: h };
  formatChanged();
});

zoomInput.addEventListener('input', () => {
  const current = cropAt(video.currentTime);
  if (keyframes) center = { x: current.x + current.w / 2, y: current.y + current.h / 2 };
  clearKeyframes('the zoom changed');
  zoom = Number(zoomInput.value);
  zoomValue.textContent = `${zoom.toFixed(2)}×`;
  dirty = true;
  syncSummary();
});

el('center').addEventListener('click', () => {
  clearKeyframes('the crop was centered');
  center = { x: 0.5, y: 0.5 };
  dirty = true;
  syncSummary();
});

qualitySelect.addEventListener('change', loadSource);
retryBtn.addEventListener('click', loadSource);

/* ---------- auto reframe ---------- */

reframeBtn.addEventListener('click', async () => {
  const controller = new AbortController();
  reframing = controller;
  const label = reframeBtn.querySelector('.btn__label');
  reframeBtn.disabled = true;
  reframeBtn.classList.add('is-busy');
  reframeCancel.hidden = false;
  label.textContent = 'Reframing 0%';
  showNote(formatNote, '');
  const crop = baseCrop();

  try {
    const result = await autoReframe({
      src: await detectionSource(label, controller.signal),
      start: range.start,
      end: range.end,
      crop: { w: crop.w, h: crop.h },
      onProgress: (fraction) => {
        label.textContent = `Reframing ${Math.round(fraction * 100)}%`;
      },
      signal: controller.signal,
    });
    if (controller.signal.aborted) return;
    keyframes = result.length ? result : null;
    showNote(
      formatNote,
      keyframes
        ? `Auto reframe on: the crop follows ${keyframes.length} keyframes. Moving or zooming the crop clears it.`
        : 'Auto reframe found nothing to follow; the crop stays fixed.'
    );
    dirty = true;
    syncSummary();
  } catch (error) {
    if (!controller.signal.aborted) showNote(formatNote, error.message || 'Auto reframe failed.');
  } finally {
    if (reframing === controller) reframing = null;
    reframeBtn.disabled = false;
    reframeBtn.classList.remove('is-busy');
    reframeCancel.hidden = true;
    label.textContent = 'Auto reframe';
  }
});

// Face positions are fractions of the frame, so detection runs on the 360p copy: seeking and
// decoding 1080p costs ~4× as much for the same keyframes.
async function detectionSource(label, signal) {
  const current = video.getAttribute('src');
  if (qualitySelect.value === '360') return current;
  try {
    await runJob(
      `/api/source?v=${videoId}&height=360`,
      ({ stage: name, progress }) => {
        label.textContent = `${name} ${Math.round(progress * 100)}%`;
      },
      { signal }
    );
    return `/media/${videoId}/360.mp4`;
  } catch (error) {
    if (signal.aborted) throw error;
    return current;
  }
}

reframeCancel.addEventListener('click', () => {
  reframing?.abort();
  showNote(formatNote, 'Auto reframe cancelled.');
});

/* ---------- timeline ---------- */

function syncTimeline({ skipInputs = false } = {}) {
  const total = duration() || 1;
  const left = (range.start / total) * 100;
  const right = (range.end / total) * 100;
  el('sel').style.left = `${left}%`;
  el('sel').style.width = `${right - left}%`;
  el('dim-l').style.left = '0%';
  el('dim-l').style.width = `${left}%`;
  el('dim-r').style.left = `${right}%`;
  el('dim-r').style.width = `${100 - right}%`;
  handles[0].style.left = `${left}%`;
  handles[1].style.left = `${right}%`;

  handles.forEach((handle, i) => {
    const value = i === 0 ? range.start : range.end;
    handle.setAttribute('aria-valuemin', '0');
    handle.setAttribute('aria-valuemax', String(Math.round(total)));
    handle.setAttribute('aria-valuenow', String(Math.round(value)));
    handle.setAttribute('aria-valuetext', formatTime(value));
  });

  if (!skipInputs) {
    startInput.value = formatTime(range.start);
    endInput.value = formatTime(range.end);
    lengthInput.value = formatTime(range.end - range.start);
  }
  rangeLenText.textContent = formatTime(range.end - range.start);
  syncPlayhead();
}

function syncPlayhead() {
  const now = video.currentTime;
  el('playhead').style.left = `${(now / (duration() || 1)) * 100}%`;
  nowText.textContent = formatTime(Math.max(0, now - range.start));
}

function applyRange(start, end) {
  const total = duration();
  const s = clamp(start, 0, Math.max(0, total - 1));
  const e = clamp(end, s + 1, total);
  if (s === range.start && e === range.end) return false;
  if (s !== range.start) clearKeyframes('the clip start moved');
  else if (reframing) clearKeyframes('the clip end moved');
  range = { start: s, end: e };
  syncTimeline();
  captions?.sync();
  syncSummary();
  return true;
}

function moveEdge(which, seconds) {
  if (which === 0) applyRange(Math.min(seconds, range.end - 1), range.end);
  else applyRange(range.start, Math.max(seconds, range.start + 1));
  seek(which === 0 ? range.start : range.end - 0.05);
}

function seek(seconds) {
  if (!video.getAttribute('src')) return;
  video.currentTime = clamp(seconds, range.start, range.end);
  dirty = true;
}

function timeFromPointer(clientX) {
  const rect = track.getBoundingClientRect();
  return clamp((clientX - rect.left) / rect.width, 0, 1) * duration();
}

handles.forEach((handle, i) => {
  handle.addEventListener('pointerdown', (event) => {
    event.preventDefault();
    event.stopPropagation();
    handle.focus();
    video.pause();
    handle.setPointerCapture(event.pointerId);
    const move = (e) => moveEdge(i, timeFromPointer(e.clientX));
    const up = (e) => {
      handle.releasePointerCapture(e.pointerId);
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', up);
      handle.removeEventListener('pointercancel', up);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
    handle.addEventListener('pointercancel', up);
  });

  handle.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const step = (event.shiftKey ? 5 : 1) * (event.key === 'ArrowRight' ? 1 : -1);
    moveEdge(i, (i === 0 ? range.start : range.end) + step);
  });
});

track.addEventListener('pointerdown', (event) => {
  if (event.target.closest('.trim__handle')) return;
  track.setPointerCapture(event.pointerId);
  seek(timeFromPointer(event.clientX));
  const move = (e) => seek(timeFromPointer(e.clientX));
  const up = (e) => {
    track.releasePointerCapture(e.pointerId);
    track.removeEventListener('pointermove', move);
    track.removeEventListener('pointerup', up);
    track.removeEventListener('pointercancel', up);
  };
  track.addEventListener('pointermove', move);
  track.addEventListener('pointerup', up);
  track.addEventListener('pointercancel', up);
});

new ResizeObserver(() => meta && drawMiniHeat(heat, meta.heatmap, duration())).observe(track);

for (const [input, apply] of [
  [startInput, (s) => applyRange(Math.min(s, range.end - 1), range.end)],
  [endInput, (s) => applyRange(range.start, Math.max(s, range.start + 1))],
  [lengthInput, (s) => applyRange(range.start, range.start + Math.max(1, s))],
]) {
  input.addEventListener('change', () => {
    const seconds = parseTime(input.value);
    if (!Number.isNaN(seconds)) apply(seconds);
    syncTimeline();
    seek(range.start);
  });
}

snapBtn.addEventListener('click', async () => {
  snapBtn.disabled = true;
  snapBtn.classList.add('is-busy');
  showNote(rangeNote, '');
  const query = new URLSearchParams({
    v: videoId,
    height: qualitySelect.value,
    start: String(Math.max(0, range.start - 3)),
    end: String(Math.min(duration(), range.end + 3)),
  });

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
      showNote(rangeNote, 'No scene cuts within 3 seconds of the start or end.');
      return;
    }
    applyRange(start ?? range.start, end ?? range.end);
    seek(range.start);
    const snapped = [start !== null && 'start', end !== null && 'end'].filter(Boolean).join(' and ');
    showNote(rangeNote, `Snapped the ${snapped} to a scene cut.`);
  } catch (error) {
    showNote(rangeNote, error.message || 'Could not detect scene cuts.');
  } finally {
    snapBtn.disabled = false;
    snapBtn.classList.remove('is-busy');
  }
});

/* ---------- transport ---------- */

function togglePlay() {
  if (!video.getAttribute('src')) return;
  if (!video.paused) {
    video.pause();
    return;
  }
  if (video.currentTime < range.start || video.currentTime >= range.end - 0.05) video.currentTime = range.start;
  video.play().catch(() => {});
}

playBtn.addEventListener('click', togglePlay);
video.addEventListener('play', () => playBtn.classList.add('is-playing'));
video.addEventListener('pause', () => {
  playBtn.classList.remove('is-playing');
  dirty = true;
});
video.addEventListener('seeked', () => {
  dirty = true;
});

loopBtn.addEventListener('click', () => {
  loop = !loop;
  loopBtn.setAttribute('aria-pressed', String(loop));
});

document.addEventListener('keydown', (event) => {
  if (event.key !== ' ' || event.target.closest('input, textarea, select, button, [contenteditable="true"]')) return;
  event.preventDefault();
  togglePlay();
});

/* ---------- source ---------- */

async function loadSource() {
  const token = ++sourceToken;
  const height = qualitySelect.value;
  const resume = video.getAttribute('src') ? video.currentTime : range.start;
  const wasPlaying = !video.paused;
  video.pause();
  exportBtn.disabled = true;
  reframeBtn.disabled = true;
  loading.hidden = false;
  retryBtn.hidden = true;
  loadingText.textContent = 'Preparing the video…';

  try {
    await runJob(`/api/source?v=${videoId}&height=${height}`, ({ stage: name, progress }) => {
      if (token === sourceToken) loadingText.textContent = `${name}… ${Math.round(progress * 100)}%`;
    });
  } catch (error) {
    if (token === sourceToken) {
      loadingText.textContent = error.message;
      retryBtn.hidden = false;
    }
    return;
  }
  if (token !== sourceToken) return;

  loadingText.textContent = 'Loading video…';
  video.src = `/media/${videoId}/${height}.mp4`;
  video.addEventListener(
    'loadedmetadata',
    () => {
      if (token !== sourceToken) return;
      source = { width: video.videoWidth, height: video.videoHeight };
      video.currentTime = clamp(resume, range.start, range.end);
      if (preset.sizes === null) renderSizes();
      formatChanged();
      if (wasPlaying) video.play().catch(() => {});
    },
    { once: true }
  );
}

video.addEventListener('loadeddata', () => {
  loading.hidden = true;
  exportBtn.disabled = false;
  reframeBtn.disabled = Boolean(reframing);
  dirty = true;
});

video.addEventListener('error', () => {
  if (!video.getAttribute('src')) return;
  loading.hidden = false;
  loadingText.textContent = 'Could not play the video file.';
  retryBtn.hidden = false;
});

/* ---------- export ---------- */

function syncSummary() {
  const crop = baseCrop();
  const cropPx = { w: Math.round(crop.w * source.width), h: Math.round(crop.h * source.height) };
  const rows = [
    ['Output', `${output.width}×${output.height} · ${preset.id}`],
    ['Length', formatTime(range.end - range.start)],
    ['Source', `${qualitySelect.selectedOptions[0].textContent} · crop ${cropPx.w}×${cropPx.h}`],
    ['Reframe', keyframes ? `Auto · ${keyframes.length} keyframes` : 'Fixed crop'],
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
    warn.textContent = 'Upscaled: pick a higher quality or a smaller size for a sharper result.';
    summary.append(warn);
  }
}

exportBtn.addEventListener('click', async () => {
  const label = exportBtn.querySelector('.btn__label');
  exportBtn.disabled = true;
  exportBtn.classList.add('is-busy');
  showNote(exportNote, '');

  const crop = baseCrop();
  const body = {
    videoId,
    height: Number(qualitySelect.value),
    start: range.start,
    end: range.end,
    crop,
    output,
  };
  if (keyframes) body.keyframes = keyframes;
  const ass = captions?.assForExport();
  if (ass) body.ass = ass;

  try {
    const job = await runJob(
      '/api/export',
      ({ stage: name, progress }) => {
        label.textContent = `${name} ${Math.round(progress * 100)}%`;
      },
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
    );
    saveJobFile(job);
    showNote(exportNote, `Exported ${job.filename}.`);
  } catch (error) {
    showNote(exportNote, error.message || 'Export failed.');
    exportNote.scrollIntoView({ block: 'nearest' });
  } finally {
    exportBtn.disabled = false;
    exportBtn.classList.remove('is-busy');
    label.textContent = 'Export';
  }
});

/* ---------- start ---------- */

async function init() {
  el('back').href = videoId ? `/?v=${encodeURIComponent(videoId)}` : '/';
  if (!/^[A-Za-z0-9_-]{11}$/.test(videoId)) {
    el('title').textContent = 'No video selected';
    loadingText.textContent = 'Open the editor from a clip on the home page.';
    return;
  }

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

  document.title = `Edit · ${meta.title}`;
  el('title').textContent = meta.title;
  el('subtitle').textContent = meta.author;
  el('total').textContent = formatTime(duration());

  const start = Number(params.get('start'));
  const end = Number(params.get('end'));
  const s = Number.isFinite(start) && params.has('start') ? clamp(start, 0, duration() - 1) : 0;
  const e = Number.isFinite(end) && params.has('end') && end > s ? Math.min(end, duration()) : Math.min(s + 30, duration());
  range = { start: s, end: e };

  renderPresets();
  renderSizes();
  syncTimeline();
  syncSummary();
  drawMiniHeat(heat, meta.heatmap, duration());

  captions = mountCaptions({
    panel: el('captions-panel'),
    overlay,
    video,
    videoId,
    getRange: () => ({ ...range }),
    getOutput: () => ({ ...output }),
    isOutputView: () => view === 'output',
  });
  mountMoments({
    panel: el('moments-panel'),
    videoId,
    peaks: meta.peaks ?? [],
    duration: duration(),
    getTranscript: () => captions.getSegments(),
    setRange(start, end) {
      applyRange(start, end);
      seek(range.start);
    },
  });

  setView('output');
  requestAnimationFrame(tick);
  loadSource();
}

init();
