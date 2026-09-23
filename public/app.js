import { PAD_BOTTOM, PAD_TOP, curve, drawMiniHeat, gradient, heatPoints, ramp } from './heat.js';
import { formatTime, parseTime } from './time.js';
import { isAbort, runJob, saveJobFile } from './jobs.js';
import { listProjects, projectLabel } from './editor/project.js';
import { CATEGORIES, mountFinder, sourceNote } from './moments.js';

const el = (id) => document.getElementById(id);

// YouTube refuses embeds (error 150) on pages served from a bare IP, e.g. a phone opening
// http://192.168.x.x:3000. <ip>.nip.io resolves to the same IP, so switch to it when it is reachable.
if (/^\d{1,3}(\.\d{1,3}){3}$/.test(location.hostname)) {
  const url = new URL(location.href);
  url.hostname = `${location.hostname}.nip.io`;
  const probe = new AbortController();
  setTimeout(() => probe.abort(), 2500);
  fetch(`${url.origin}/app.js`, { mode: 'no-cors', signal: probe.signal })
    .then(() => location.replace(url))
    .catch(() => {});
}

const form = el('form');
const urlInput = el('url');
const clearBtn = el('clear');
const submitBtn = el('submit');
const statusEl = el('status');
const skeleton = el('skeleton');
const errorEl = el('error');
const errorText = el('error-text');
const result = el('result');
const thumbLink = el('thumb-link');
const thumb = el('thumb');
const titleEl = el('title');
const channelEl = el('channel');
const watchLink = el('watch');
const downloadVideo = el('download-video');
const statDuration = el('stat-duration');
const statViews = el('stat-views');
const statPeak = el('stat-peak');
const statSections = el('stat-sections');
const graphBlock = el('graph-block');
const peaksBlock = el('peaks-block');
const peaksEl = el('peaks');
const emptyEl = el('empty');
const emptyTrim = el('empty-trim');
const emptyFind = el('empty-find');
const emptyChat = el('empty-chat');
const peaksFind = el('peaks-find');
const momentsBlock = el('moments-block');
const momentsSub = el('moments-sub');
const momentsFinder = el('moments-finder');
const momentsEl = el('moments');
const axisEl = el('axis');
const canvas = el('chart');
const chartWrap = el('chart-wrap');
const tooltip = el('tooltip');
const ctx = canvas.getContext('2d');

let data = null;
let hover = -1;

/* ---------- formatting ---------- */

function formatViews(n) {
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}K`;
  return String(n);
}

/* ---------- chart ---------- */

const layout = (width, height) => heatPoints(data.heatmap, data.durationSeconds, width, height);

function xOf(seconds, width) {
  return (seconds / data.durationSeconds) * width;
}

function draw() {
  if (!data || data.heatmap.length === 0) return;

  const rect = canvas.getBoundingClientRect();
  if (rect.width < 2) return;

  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.round(rect.width * dpr);
  canvas.height = Math.round(rect.height * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  const w = rect.width;
  const h = rect.height;
  ctx.clearRect(0, 0, w, h);

  ctx.strokeStyle = 'rgba(255,255,255,0.05)';
  ctx.lineWidth = 1;
  for (let i = 1; i <= 3; i++) {
    const y = Math.round(h - PAD_BOTTOM - ((h - PAD_TOP - PAD_BOTTOM) * i) / 4) + 0.5;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
    ctx.stroke();
  }
  for (let i = 1; i < 4; i++) {
    const x = Math.round((w * i) / 4) + 0.5;
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, h);
    ctx.stroke();
  }

  const points = layout(w, h);

  for (const peak of data.peaks) {
    const x1 = xOf(peak.startSeconds, w);
    const x2 = xOf(peak.endSeconds, w);
    ctx.fillStyle = 'rgba(255,255,255,0.055)';
    ctx.fillRect(x1, 0, Math.max(2, x2 - x1), h);
  }

  ctx.beginPath();
  ctx.moveTo(0, h);
  ctx.lineTo(points[0].x, points[0].y);
  curve(ctx, points);
  ctx.lineTo(w, h);
  ctx.closePath();
  ctx.fillStyle = gradient(ctx, points, w);
  ctx.fill();

  ctx.save();
  ctx.beginPath();
  ctx.moveTo(points[0].x, points[0].y);
  curve(ctx, points);
  ctx.lineWidth = 2;
  ctx.lineJoin = 'round';
  ctx.strokeStyle = 'rgba(255,255,255,0.72)';
  ctx.shadowColor = 'rgba(255,140,90,0.55)';
  ctx.shadowBlur = 10;
  ctx.stroke();
  ctx.restore();

  data.peaks.forEach((peak, i) => {
    const mid = (peak.startSeconds + peak.endSeconds) / 2;
    const x = xOf(mid, w);
    const y = h - PAD_BOTTOM - peak.intensity * (h - PAD_TOP - PAD_BOTTOM);
    ctx.beginPath();
    ctx.arc(x, Math.max(11, y - 12), 9, 0, Math.PI * 2);
    ctx.fillStyle = '#fff';
    ctx.fill();
    ctx.fillStyle = '#131317';
    ctx.font = '600 11px "JetBrains Mono Variable", ui-monospace, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(i + 1), x, Math.max(11, y - 12));
  });

  if (hover >= 0 && hover < points.length) {
    const point = points[hover];
    ctx.beginPath();
    ctx.moveTo(Math.round(point.x) + 0.5, 0);
    ctx.lineTo(Math.round(point.x) + 0.5, h);
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(255,255,255,0.4)';
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(point.x, point.y, 5, 0, Math.PI * 2);
    ctx.fillStyle = '#fff';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = ramp(point.intensity);
    ctx.stroke();
  }
}

/* ---------- interaction ---------- */

function showTooltip(index) {
  const point = data.heatmap[index];
  const rect = canvas.getBoundingClientRect();
  const x = xOf((point.startSeconds + point.endSeconds) / 2, rect.width);

  tooltip.hidden = false;
  tooltip.innerHTML =
    `<span class="tooltip__time">${formatTime(point.startSeconds)}</span>` +
    `<span class="tooltip__score" style="color:${ramp(point.intensity)}">${Math.round(point.intensity * 100)}%</span>`;

  const half = tooltip.offsetWidth / 2 + 8;
  tooltip.style.left = `${Math.max(half, Math.min(rect.width - half, x))}px`;
}

function indexFromX(clientX) {
  const rect = canvas.getBoundingClientRect();
  const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  const time = ratio * data.durationSeconds;
  const index = data.heatmap.findIndex((p) => time >= p.startSeconds && time < p.endSeconds);
  return index === -1 ? (ratio < 0.5 ? 0 : data.heatmap.length - 1) : index;
}

function setHover(index) {
  if (!data || data.heatmap.length === 0) return;
  hover = Math.max(0, Math.min(data.heatmap.length - 1, index));
  showTooltip(hover);
  draw();
}

canvas.addEventListener('mousemove', (e) => setHover(indexFromX(e.clientX)));
canvas.addEventListener('mouseleave', () => {
  hover = -1;
  tooltip.hidden = true;
  draw();
});
canvas.addEventListener('touchstart', (e) => setHover(indexFromX(e.touches[0].clientX)), { passive: true });
canvas.addEventListener('touchmove', (e) => setHover(indexFromX(e.touches[0].clientX)), { passive: true });
canvas.addEventListener('keydown', (e) => {
  if (!data || data.heatmap.length === 0) return;
  if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
    e.preventDefault();
    setHover((hover === -1 ? 0 : hover) + (e.key === 'ArrowRight' ? 1 : -1));
  }
});
canvas.addEventListener('blur', () => {
  hover = -1;
  tooltip.hidden = true;
  draw();
});

new ResizeObserver(() => draw()).observe(chartWrap);

/* ---------- rendering ---------- */

function renderAxis() {
  const ticks = 5;
  axisEl.innerHTML = '';
  for (let i = 0; i < ticks; i++) {
    const span = document.createElement('span');
    span.textContent = formatTime((data.durationSeconds * i) / (ticks - 1));
    axisEl.appendChild(span);
  }
}

function renderPeaks() {
  peaksEl.innerHTML = '';
  const best = data.peaks[0]?.intensity || 1;

  data.peaks.forEach((peak, i) => {
    const li = document.createElement('li');
    const row = document.createElement('div');
    row.className = 'peak';
    row.innerHTML = `
      <span class="peak__rank">${i + 1}</span>
      <span class="peak__range">${formatTime(peak.startSeconds)} – ${formatTime(peak.endSeconds)}</span>
      <span class="peak__bar"><i style="width:${(peak.intensity / best) * 100}%"></i></span>
      <span class="peak__score">${Math.round(peak.intensity * 100)}%</span>
      <span class="peak__actions">
        <button type="button" class="peak__btn peak__btn--dl" data-act="download">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v12M7 11l5 5 5-5M4 20h16"/></svg>
          <span>Download</span>
          <i class="peak__spin" aria-hidden="true"></i>
        </button>
      </span>
    `;

    const label = `${formatTime(peak.startSeconds)} to ${formatTime(peak.endSeconds)}`;
    const dlBtn = row.querySelector('[data-act="download"]');

    dlBtn.setAttribute('aria-label', `Download the clip from ${label}`);

    dlBtn.addEventListener('click', () => openTrimmer(peak, i + 1));

    li.appendChild(row);
    peaksEl.appendChild(li);
  });
}

/* ---------- best moments ---------- */

let finder = null;

function resetMoments() {
  finder = null;
  momentsBlock.hidden = true;
  momentsFinder.innerHTML = '';
  momentsEl.innerHTML = '';
  momentsEl.hidden = true;
  momentsSub.textContent = 'Funny, useful, quotable and hook moments from comments, audio and captions';
}

function renderMoments(result) {
  momentsEl.innerHTML = '';
  momentsSub.textContent = result.picks.length
    ? sourceNote(result)
    : 'No clear moments found. Try more types, or transcribe the video.';

  result.picks.forEach((pick, i) => {
    const li = document.createElement('li');
    const row = document.createElement('div');
    row.className = 'peak';
    row.innerHTML = `
      <span class="peak__rank">${i + 1}</span>
      <span class="peak__range">${formatTime(pick.start)} – ${formatTime(pick.end)}</span>
      <span class="peak__info">
        <span class="cat-badge" data-cat="${pick.category}">${CATEGORIES[pick.category]}</span>
        <span class="peak__title"></span>
      </span>
      <span class="peak__score">${pick.score}</span>
      <span class="peak__actions">
        <button type="button" class="peak__btn peak__btn--edit" data-act="edit">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9M16.5 3.5a2.1 2.1 0 013 3L7 19l-4 1 1-4z"/></svg>
          <span>Edit</span>
        </button>
        <button type="button" class="peak__btn peak__btn--dl" data-act="download">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v12M7 11l5 5 5-5M4 20h16"/></svg>
          <span>Download</span>
        </button>
      </span>
    `;
    row.querySelector('.peak__title').textContent = pick.title;
    row.title = [pick.reason, pick.signals.join(' · ')].filter(Boolean).join('\n');

    const label = `${formatTime(pick.start)} to ${formatTime(pick.end)}`;
    const editBtn = row.querySelector('[data-act="edit"]');
    const dlBtn = row.querySelector('[data-act="download"]');
    editBtn.setAttribute('aria-label', `Edit the clip from ${label}`);
    dlBtn.setAttribute('aria-label', `Download the clip from ${label}`);
    editBtn.addEventListener('click', () => {
      const params = new URLSearchParams({ v: data.videoId, start: String(pick.start), end: String(pick.end) });
      location.href = `/editor.html?${params}`;
    });
    dlBtn.addEventListener('click', () => openTrimmer({ startSeconds: pick.start, endSeconds: pick.end }, i + 1));

    li.appendChild(row);
    momentsEl.appendChild(li);
  });
  momentsEl.hidden = result.picks.length === 0;
}

function findMoments() {
  momentsBlock.hidden = false;
  if (!finder) {
    const videoId = data.videoId;
    finder = mountFinder({
      root: momentsFinder,
      videoId,
      duration: data.durationSeconds,
      onResult: (result) => data?.videoId === videoId && renderMoments(result),
      onError: (error) => {
        if (data?.videoId === videoId) momentsSub.textContent = error.message;
      },
    });
  }
  momentsBlock.scrollIntoView({ behavior: 'smooth', block: 'start' });
  finder.run();
}

emptyFind.addEventListener('click', findMoments);

// Stream recordings: chat messages over time stand in for the replay graph.
emptyChat.addEventListener('click', async () => {
  if (emptyChat.classList.contains('is-busy')) return;
  const label = emptyChat.querySelector('span');
  const current = data;
  emptyChat.classList.add('is-busy');
  emptyChat.disabled = true;
  try {
    const job = await runJob('/api/livechat', (state) => (label.textContent = `${state.stage} ${Math.round(state.progress * 100)}%`), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ videoId: current.videoId, duration: current.durationSeconds }),
    });
    const response = await fetch(`/api/jobs/${job.id}/file`);
    const chat = await response.json();
    if (!response.ok) throw new Error(chat.error || 'Could not read the chat replay.');
    if (data !== current) return;
    Object.assign(data, { heatmap: chat.heatmap, peaks: chat.peaks, heatSource: 'chat', chatMessages: chat.messages });
    render();
  } catch (error) {
    label.textContent = error.message;
    setTimeout(() => (label.textContent = 'Use live chat replay'), 4000);
  } finally {
    emptyChat.classList.remove('is-busy');
    emptyChat.disabled = false;
  }
});
peaksFind.addEventListener('click', findMoments);

/* ---------- trim modal ---------- */

const modal = el('trim');
const trimSub = el('trim-sub');
const trimTrack = el('trim-track');
const trimHeat = el('trim-heat');
const trimSel = el('trim-sel');
const trimDimL = el('trim-dim-l');
const trimDimR = el('trim-dim-r');
const trimPlay = el('trim-play');
const handles = [el('trim-h0'), el('trim-h1')];
const trimStart = el('trim-start');
const trimEnd = el('trim-end');
const trimLen = el('trim-len');
const trimTotal = el('trim-total');
const trimNote = el('trim-note');
const trimDownload = el('trim-download');
const trimMp3 = el('trim-mp3');
const trimQuality = el('trim-quality');
const trimPreview = el('trim-preview');
const trimEdit = el('trim-edit');
const trimVideo = el('trim-video');
const trimSpin = el('trim-spin');
const playerHint = el('player-hint');

let range = { start: 0, end: 0 };
let previewStart = 0;
let lastFocus = null;
let player = null;
let embedReady = false;
let embedFailed = false;
let wantPreview = false;
let playTimer = null;
let tapCheck = null;

function drawTrimHeat() {
  if (data) drawMiniHeat(trimHeat, data.heatmap, data.durationSeconds);
}

function syncTrimUi({ skipInputs = false } = {}) {
  const total = data.durationSeconds || 1;
  const left = (range.start / total) * 100;
  const right = (range.end / total) * 100;

  trimSel.style.left = `${left}%`;
  trimSel.style.width = `${Math.max(0, right - left)}%`;
  trimDimL.style.left = '0%';
  trimDimL.style.width = `${left}%`;
  trimDimR.style.left = `${right}%`;
  trimDimR.style.width = `${Math.max(0, 100 - right)}%`;
  handles[0].style.left = `${left}%`;
  handles[1].style.left = `${right}%`;

  handles.forEach((handle, i) => {
    handle.setAttribute('aria-valuemin', '0');
    handle.setAttribute('aria-valuemax', String(Math.round(total)));
    handle.setAttribute('aria-valuenow', String(Math.round(i === 0 ? range.start : range.end)));
    handle.setAttribute('aria-valuetext', formatTime(i === 0 ? range.start : range.end));
  });

  if (!skipInputs) {
    trimStart.value = formatTime(range.start);
    trimEnd.value = formatTime(range.end);
  }

  const length = range.end - range.start;
  trimLen.textContent = formatTime(length);

  trimNote.hidden = true;
  trimDownload.disabled = length < 1;
  trimPreview.disabled = trimDownload.disabled;
  trimMp3.disabled = trimDownload.disabled;
  trimEdit.disabled = trimDownload.disabled;
}

function setRange(which, seconds) {
  const total = data.durationSeconds || 0;
  const value = Math.max(0, Math.min(total, seconds));
  if (which === 0) range.start = Math.min(value, range.end - 1);
  else range.end = Math.max(value, range.start + 1);
  syncTrimUi();
}

function timeFromPointer(clientX) {
  const rect = trimTrack.getBoundingClientRect();
  const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  return ratio * (data.durationSeconds || 0);
}

handles.forEach((handle, i) => {
  handle.addEventListener('pointerdown', (event) => {
    event.preventDefault();
    handle.setPointerCapture(event.pointerId);
    const move = (e) => setRange(i, timeFromPointer(e.clientX));
    const up = (e) => {
      handle.releasePointerCapture(e.pointerId);
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', up);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
  });

  handle.addEventListener('keydown', (event) => {
    const step = event.shiftKey ? 5 : 1;
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      const current = i === 0 ? range.start : range.end;
      setRange(i, current + (event.key === 'ArrowRight' ? step : -step));
    }
  });
});

trimTrack.addEventListener('pointerdown', (event) => {
  if (event.target !== trimTrack && event.target !== trimHeat) return;
  const time = timeFromPointer(event.clientX);
  setRange(Math.abs(time - range.start) <= Math.abs(time - range.end) ? 0 : 1, time);
});

for (const [input, which] of [[trimStart, 0], [trimEnd, 1]]) {
  input.addEventListener('change', () => {
    const seconds = parseTime(input.value);
    if (Number.isNaN(seconds)) {
      syncTrimUi();
      return;
    }
    setRange(which, seconds);
  });
}

function loadYouTubeApi() {
  if (window.YT && window.YT.Player) return Promise.resolve();
  if (!loadYouTubeApi.pending) {
    loadYouTubeApi.pending = new Promise((resolve, reject) => {
      window.onYouTubeIframeAPIReady = resolve;
      const script = document.createElement('script');
      script.src = 'https://www.youtube.com/iframe_api';
      script.onerror = reject;
      document.head.appendChild(script);
      setTimeout(reject, 8000);
    });
  }
  return loadYouTubeApi.pending;
}

function stopPreview() {
  clearInterval(playTimer);
  playTimer = null;
  clearTimeout(tapCheck);
  wantPreview = false;
  playerHint.hidden = true;
  trimPlay.hidden = true;
  if (embedReady) player.pauseVideo();
  trimVideo.pause();
}

function resetTrimVideo() {
  stopPreview();
  trimSpin.hidden = true;
  trimVideo.controls = false;
  trimVideo.removeAttribute('src');
  trimVideo.load();
}

function playEmbedPreview() {
  wantPreview = false;
  player.unMute();
  player.seekTo(range.start, true);
  player.playVideo();
  trimPlay.hidden = false;
  clearInterval(playTimer);
  playTimer = setInterval(() => {
    const now = player.getCurrentTime();
    trimPlay.style.left = `${(now / (data.durationSeconds || 1)) * 100}%`;
    if (now >= range.end) stopPreview();
  }, 100);

  // Mobile browsers block playback with sound started from outside the iframe. A tap on the
  // video itself is allowed (and unlocks later previews), so ask for one instead of muting.
  clearTimeout(tapCheck);
  tapCheck = setTimeout(() => {
    const state = player.getPlayerState();
    if (playTimer && state !== YT.PlayerState.PLAYING && state !== YT.PlayerState.BUFFERING) {
      playerHint.hidden = false;
    }
  }, 1500);
}

function playServerPreview() {
  wantPreview = false;
  previewStart = Math.floor(range.start);
  trimNote.hidden = true;
  trimSpin.hidden = false;
  trimVideo.src = `/api/preview?v=${data.videoId}&start=${previewStart}&end=${Math.ceil(range.end)}`;
  trimVideo.play().catch(() => {});
}

// Some videos refuse embedding (owner setting, or music licensing on mobile). The selection is
// then rendered server-side instead: slower to start, but it always plays.
function useServerPreview() {
  const resume = wantPreview || playTimer !== null;
  stopPreview();
  embedFailed = true;
  playerEl().hidden = true;
  trimVideo.hidden = false;
  if (resume) playServerPreview();
}

const playerEl = () => el('player');

trimPreview.addEventListener('click', () => {
  if (embedFailed) playServerPreview();
  else if (embedReady) playEmbedPreview();
  else wantPreview = true;
});

trimVideo.addEventListener('canplay', () => {
  trimSpin.hidden = true;
  trimVideo.controls = true;
});

trimVideo.addEventListener('playing', () => {
  trimPlay.hidden = false;
});

trimVideo.addEventListener('timeupdate', () => {
  const now = previewStart + trimVideo.currentTime;
  trimPlay.style.left = `${(now / (data.durationSeconds || 1)) * 100}%`;
});

trimVideo.addEventListener('ended', () => {
  trimPlay.hidden = true;
});

trimVideo.addEventListener('error', () => {
  if (!trimVideo.getAttribute('src')) return;
  trimSpin.hidden = true;
  trimPlay.hidden = true;
  trimNote.textContent = 'Could not prepare the preview. Try again, or download the clip.';
  trimNote.hidden = false;
});

async function loadEmbed() {
  embedReady = false;
  embedFailed = false;
  playerEl().hidden = false;
  trimVideo.hidden = true;

  try {
    await loadYouTubeApi();
  } catch {
    useServerPreview();
    return;
  }

  if (player) {
    if (!player.cueVideoById) return;
    player.cueVideoById({ videoId: data.videoId, startSeconds: range.start });
    embedReady = true;
    return;
  }

  player = new YT.Player('player', {
    videoId: data.videoId,
    playerVars: {
      playsinline: 1,
      rel: 0,
      iv_load_policy: 3,
      // YouTube's touch controls add oversized buttons, a share button and a suggestions row that
      // no parameter removes; the dialog's own range and Preview already cover what is needed.
      controls: matchMedia('(pointer: coarse)').matches ? 0 : 1,
      start: range.start,
      origin: location.origin,
    },
    events: {
      onReady: () => {
        embedReady = true;
        if (wantPreview) playEmbedPreview();
      },
      onStateChange: (event) => {
        if (event.data === YT.PlayerState.PLAYING) playerHint.hidden = true;
      },
      onError: useServerPreview,
    },
  });
}

let lockedScrollY = 0;

// overflow:hidden alone does not stop iOS Safari from scrolling the page behind a modal,
// so the body is pinned in place and the scroll position restored on unlock.
function lockScroll() {
  lockedScrollY = window.scrollY;
  const scrollbar = window.innerWidth - document.documentElement.clientWidth;
  Object.assign(document.body.style, {
    position: 'fixed',
    top: `-${lockedScrollY}px`,
    left: '0',
    right: '0',
    overflow: 'hidden',
    paddingRight: `${scrollbar}px`,
  });
}

function unlockScroll() {
  for (const prop of ['position', 'top', 'left', 'right', 'overflow', 'paddingRight']) {
    document.body.style[prop] = '';
  }
  window.scrollTo({ top: lockedScrollY, behavior: 'instant' });
}

function openTrimmer(peak, rank) {
  lastFocus = document.activeElement;
  range = { start: Math.floor(peak.startSeconds), end: Math.ceil(peak.endSeconds) };

  trimSub.textContent = rank ? `Section ${rank} of ${data.title}` : data.title;
  trimTotal.textContent = formatTime(data.durationSeconds);
  lockScroll();
  modal.hidden = false;

  syncTrimUi();
  requestAnimationFrame(drawTrimHeat);

  resetTrimVideo();
  trimVideo.poster = `https://i.ytimg.com/vi/${data.videoId}/hqdefault.jpg`;
  loadEmbed();

  handles[0].focus();
}

function closeTrimmer() {
  resetTrimVideo();
  modal.hidden = true;
  unlockScroll();
  if (lastFocus && lastFocus.focus) lastFocus.focus({ preventScroll: true });
}

el('trim-close').addEventListener('click', closeTrimmer);
downloadVideo.addEventListener('click', () =>
  openTrimmer({ startSeconds: 0, endSeconds: data.durationSeconds })
);
el('trim-all').addEventListener('click', () => {
  range = { start: 0, end: data.durationSeconds };
  syncTrimUi();
});
emptyTrim.addEventListener('click', () =>
  openTrimmer({ startSeconds: 0, endSeconds: Math.min(30, data.durationSeconds) })
);
modal.querySelector('[data-close]').addEventListener('click', closeTrimmer);
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !modal.hidden) closeTrimmer();
});

trimDownload.addEventListener('click', () => {
  stopPreview();
  downloadClip({ startSeconds: range.start, endSeconds: range.end }, trimDownload, 'mp4');
});

trimEdit.addEventListener('click', () => {
  stopPreview();
  const params = new URLSearchParams({ v: data.videoId, start: String(range.start), end: String(range.end) });
  location.href = `/editor.html?${params}`;
});

trimMp3.addEventListener('click', () => {
  stopPreview();
  downloadClip({ startSeconds: range.start, endSeconds: range.end }, trimMp3, 'mp3');
});

window.addEventListener('resize', () => {
  if (!modal.hidden) drawTrimHeat();
});

const downloads = new WeakMap();

async function downloadClip(peak, button, format) {
  // A second click on a download in progress cancels it.
  if (downloads.has(button)) {
    downloads.get(button).abort();
    return;
  }

  const labelEl = button.querySelector('span');
  const original = labelEl.textContent;
  const abort = new AbortController();
  downloads.set(button, abort);
  button.classList.add('is-busy');
  button.title = 'Click again to cancel';
  labelEl.textContent = 'Preparing';

  const params = new URLSearchParams({ v: data.videoId, format, height: trimQuality.value });
  const whole = peak.startSeconds <= 0 && peak.endSeconds >= data.durationSeconds;
  if (!whole) {
    params.set('start', String(Math.floor(peak.startSeconds)));
    params.set('end', String(Math.ceil(peak.endSeconds)));
  }

  try {
    const job = await runJob(
      `/api/clip?${params}`,
      (state) => {
        labelEl.textContent = `${state.stage} ${Math.round(state.progress * 100)}%`;
      },
      { signal: abort.signal }
    );

    saveJobFile(job);

    labelEl.textContent = 'Saved';
    setTimeout(() => {
      labelEl.textContent = original;
    }, 2200);
  } catch (error) {
    if (isAbort(error)) {
      labelEl.textContent = original;
      return;
    }
    button.classList.add('is-error');
    labelEl.textContent = 'Failed';
    button.title = error.message;
    if (!modal.hidden) {
      trimNote.textContent = error.message;
      trimNote.hidden = false;
    } else {
      errorText.textContent = error.message;
      errorEl.hidden = false;
    }
    setTimeout(() => {
      button.classList.remove('is-error');
      labelEl.textContent = original;
    }, 2600);
  } finally {
    downloads.delete(button);
    button.classList.remove('is-busy');
    if (!button.classList.contains('is-error')) button.title = '';
  }
}

function loadThumb() {
  const candidates = [
    ...(data.thumbnails || []),
    `https://i.ytimg.com/vi/${data.videoId}/hqdefault.jpg`,
    `https://i.ytimg.com/vi/${data.videoId}/mqdefault.jpg`,
  ];
  let i = 0;

  // A missing thumbnail still decodes: YouTube answers 404 with a 120x90 grey placeholder.
  const next = () => {
    i++;
    if (i < candidates.length) {
      thumb.src = candidates[i];
    } else {
      thumb.onload = null;
      thumb.onerror = null;
      thumb.hidden = true;
      thumbLink.classList.add('is-empty');
    }
  };

  thumb.onerror = next;
  thumb.onload = () => {
    if (thumb.naturalWidth <= 120) next();
  };

  thumb.hidden = false;
  thumbLink.classList.remove('is-empty');
  thumb.src = candidates[0];
}

function render() {
  const watchUrl = `https://www.youtube.com/watch?v=${data.videoId}`;

  loadThumb();
  thumb.alt = `Thumbnail of ${data.title}`;
  thumbLink.href = watchUrl;
  watchLink.href = watchUrl;
  titleEl.textContent = data.title;
  channelEl.textContent = data.author;

  statDuration.textContent = data.isLive ? 'LIVE' : formatTime(data.durationSeconds);
  statViews.textContent = data.viewCount ? formatViews(data.viewCount) : '—';

  const hasHeatmap = data.heatmap.length > 0;
  const chat = data.heatSource === 'chat';
  el('graph-title').textContent = chat ? 'Live chat activity' : 'Most Replayed';
  el('graph-sub').textContent = chat ? `${data.chatMessages.toLocaleString()} chat messages across the stream (no replay data yet)` : 'Replay intensity across the full video';
  el('peaks-title').textContent = chat ? 'Busiest chat moments' : 'Highest replayed sections';
  emptyChat.hidden = hasHeatmap || !data.wasLive || !data.durationSeconds;
  graphBlock.hidden = !hasHeatmap;
  peaksBlock.hidden = !hasHeatmap;
  emptyEl.hidden = hasHeatmap;
  emptyTrim.hidden = data.isLive || !data.durationSeconds;
  downloadVideo.hidden = emptyTrim.hidden;
  emptyFind.hidden = emptyTrim.hidden;
  peaksFind.hidden = emptyTrim.hidden;
  resetMoments();
  renderProjects();

  if (hasHeatmap) {
    const top = data.heatmap.reduce((a, b) => (b.intensity > a.intensity ? b : a));
    statPeak.textContent = formatTime(top.startSeconds);
    statSections.textContent = String(data.peaks.length);

    canvas.setAttribute(
      'aria-label',
      `Most replayed graph for ${data.title}. Peak at ${formatTime(top.startSeconds)}. ` +
        `${data.peaks.length} high-intensity sections, listed below.`
    );

    renderAxis();
    renderPeaks();
    hover = -1;
    tooltip.hidden = true;
    requestAnimationFrame(draw);
  } else {
    statPeak.textContent = '—';
    statSections.textContent = '0';
  }

  result.hidden = false;
}

// Clips already started in the editor for this video, newest first.
function renderProjects() {
  const box = el('video-projects');
  for (const link of box.querySelectorAll('a')) link.remove();
  const projects = listProjects(data.videoId).slice(0, 6);
  for (const p of projects) {
    const link = document.createElement('a');
    link.className = 'chip';
    link.href = `/editor.html?v=${encodeURIComponent(data.videoId)}&p=${p.id}`;
    link.textContent = projectLabel(p);
    box.append(link);
  }
  box.hidden = projects.length === 0;
}

/* ---------- suggestions + search ---------- */

const suggestBox = el('suggestions');
const resultsSection = el('results');
const resultsSub = el('results-sub');
const resultsTitle = resultsSection.querySelector('.card__title');
const resultsGrid = el('results-grid');
const searchSkeleton = el('search-skeleton');

let suggestions = [];
let activeSuggestion = -1;
let suggestTimer = null;
let suggestAbort = null;

// Channel pages and playlists are ranked by their videos' replay peaks instead of analyzed.
function isCollection(text) {
  const value = text.trim();
  return (
    /youtube\.com\/(@[^/?#]+|channel\/|c\/|user\/)/i.test(value) ||
    (/youtube\.com\/(playlist|watch)\?/i.test(value) && /[?&]list=/.test(value) && !/[?&]v=/.test(value))
  );
}

function looksLikeVideo(text) {
  const value = text.trim();
  return /^[A-Za-z0-9_-]{11}$/.test(value) || /youtu\.be|youtube\.com|youtube-nocookie\.com/i.test(value);
}

function escapeHtml(text) {
  return text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

function highlight(suggestion, query) {
  const q = query.trim().toLowerCase();
  const at = suggestion.toLowerCase().indexOf(q);
  if (!q || at === -1) return escapeHtml(suggestion);
  return (
    (at > 0 ? `<b>${escapeHtml(suggestion.slice(0, at))}</b>` : '') +
    `<span>${escapeHtml(suggestion.slice(at, at + q.length))}</span>` +
    `<b>${escapeHtml(suggestion.slice(at + q.length))}</b>`
  );
}

function hideSuggestions() {
  suggestBox.hidden = true;
  suggestBox.innerHTML = '';
  suggestions = [];
  activeSuggestion = -1;
}

function markActive() {
  for (const [i, item] of [...suggestBox.children].entries()) {
    item.classList.toggle('active', i === activeSuggestion);
    item.setAttribute('aria-selected', String(i === activeSuggestion));
  }
}

function renderSuggestions(list, query) {
  suggestions = list;
  activeSuggestion = -1;

  if (list.length === 0) {
    hideSuggestions();
    return;
  }

  suggestBox.innerHTML = '';
  list.forEach((text, i) => {
    const item = document.createElement('button');
    item.type = 'button';
    item.className = 'suggest__item';
    item.setAttribute('role', 'option');
    item.innerHTML =
      `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.2-3.2"/></svg>` +
      `<span class="suggest__text">${highlight(text, query)}</span>`;
    item.addEventListener('mouseenter', () => {
      activeSuggestion = i;
      markActive();
    });
    // mousedown, not click: the input's blur would tear the list down first.
    item.addEventListener('mousedown', (event) => {
      event.preventDefault();
      urlInput.value = text;
      hideSuggestions();
      runSearch(text);
    });
    suggestBox.appendChild(item);
  });

  suggestBox.hidden = false;
}

function requestSuggestions(query) {
  clearTimeout(suggestTimer);
  if (!query || looksLikeVideo(query)) {
    hideSuggestions();
    return;
  }

  suggestTimer = setTimeout(async () => {
    suggestAbort?.abort();
    suggestAbort = new AbortController();

    try {
      const response = await fetch(`/api/suggest?q=${encodeURIComponent(query)}`, {
        signal: suggestAbort.signal,
      });
      const payload = await response.json();
      const current = urlInput.value.trim();
      if (current && !looksLikeVideo(current)) renderSuggestions(payload.suggestions || [], current);
      else hideSuggestions();
    } catch (error) {
      if (error.name !== 'AbortError') hideSuggestions();
    }
  }, 180);
}

function renderResults(subtitle, list, title = 'Search results') {
  resultsTitle.textContent = title;
  resultsSub.textContent = subtitle;
  resultsGrid.innerHTML = '';

  for (const item of list) {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'vcard';

    // Scanned videos say how sharply one part is replayed and where.
    const peak = item.peaks?.[0];
    const replay = item.hasHeatmap === undefined ? '' : item.hasHeatmap ? `Replay spike ${Math.round(item.spike * 100)}%${peak ? ` at ${formatTime(peak.startSeconds)}` : ''}` : 'No replay data yet';
    const meta = [replay, item.channel, item.viewCount ? `${formatViews(item.viewCount)} views` : '']
      .filter(Boolean)
      .join(' · ');

    card.innerHTML = `
      <span class="vcard__thumb">
        <img src="https://i.ytimg.com/vi/${item.videoId}/mqdefault.jpg" alt="" loading="lazy" decoding="async" width="320" height="180" />
        ${item.durationSeconds ? `<span class="vcard__dur">${formatTime(item.durationSeconds)}</span>` : ''}
      </span>
      <span class="vcard__title">${escapeHtml(item.title)}</span>
      <span class="vcard__meta">${escapeHtml(meta)}</span>
    `;
    card.addEventListener('click', () => analyze(`https://www.youtube.com/watch?v=${item.videoId}`));
    resultsGrid.appendChild(card);
  }

  resultsSection.hidden = false;
}

async function runSearch(query) {
  hideSuggestions();
  submitBtn.disabled = true;
  submitBtn.classList.add('is-loading');
  searchSkeleton.hidden = false;
  resultsSection.hidden = true;
  result.hidden = true;
  errorEl.hidden = true;

  try {
    const response = await fetch(`/api/search?q=${encodeURIComponent(query)}`);
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || 'Search failed.');

    if (!payload.results.length) {
      errorText.textContent = `No results for "${query}". Try different keywords.`;
      errorEl.hidden = false;
      return;
    }
    renderResults(`${payload.results.length} video${payload.results.length === 1 ? '' : 's'} for "${query}"`, payload.results);
  } catch (error) {
    errorText.textContent = error.message;
    errorEl.hidden = false;
  } finally {
    searchSkeleton.hidden = true;
    submitBtn.disabled = false;
    submitBtn.classList.remove('is-loading');
  }
}

async function runScan(url) {
  hideSuggestions();
  submitBtn.disabled = true;
  submitBtn.classList.add('is-loading');
  searchSkeleton.hidden = false;
  const skeletonTitle = searchSkeleton.querySelector('.card__title');
  const skeletonSub = searchSkeleton.querySelector('.card__sub');
  skeletonTitle.textContent = 'Scanning…';
  resultsSection.hidden = true;
  result.hidden = true;
  errorEl.hidden = true;

  try {
    const job = await runJob(
      '/api/scan',
      ({ stage, progress }) => (skeletonSub.textContent = `${stage} ${Math.round(progress * 100)}%`),
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url, limit: 30 }) }
    );
    const response = await fetch(`/api/jobs/${job.id}/file`);
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || 'Scan failed.');
    const withData = payload.videos.filter((v) => v.hasHeatmap).length;
    renderResults(
      `${payload.videos.length} latest videos, sharpest replay peak first${withData < payload.videos.length ? ` · ${payload.videos.length - withData} without replay data yet` : ''}`,
      payload.videos,
      payload.title || 'Channel scan'
    );
  } catch (error) {
    errorText.textContent = error.message;
    errorEl.hidden = false;
  } finally {
    searchSkeleton.hidden = true;
    skeletonTitle.textContent = 'Searching…';
    skeletonSub.textContent = 'Asking YouTube';
    submitBtn.disabled = false;
    submitBtn.classList.remove('is-loading');
  }
}

urlInput.addEventListener('keydown', (event) => {
  if (suggestBox.hidden) return;

  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    const step = event.key === 'ArrowDown' ? 1 : -1;
    activeSuggestion = (activeSuggestion + step + suggestions.length) % suggestions.length;
    markActive();
  } else if (event.key === 'Enter' && activeSuggestion >= 0) {
    event.preventDefault();
    const picked = suggestions[activeSuggestion];
    urlInput.value = picked;
    hideSuggestions();
    runSearch(picked);
  } else if (event.key === 'Escape') {
    hideSuggestions();
  }
});

urlInput.addEventListener('blur', () => setTimeout(hideSuggestions, 120));

/* ---------- form ---------- */

function setLoading(on) {
  submitBtn.disabled = on;
  submitBtn.classList.toggle('is-loading', on);
  submitBtn.querySelector('.btn__label').textContent = on ? 'Analyzing' : 'Analyze';
  skeleton.hidden = !on;
  if (on) {
    result.hidden = true;
    errorEl.hidden = true;
  }
}

function setStatus(message) {
  statusEl.textContent = message || '';
  statusEl.hidden = !message;
}

async function analyze(url) {
  urlInput.value = url;
  clearBtn.hidden = !url;
  setLoading(true);
  setStatus('');
  data = null;

  try {
    const response = await fetch(`/api/heatmap?url=${encodeURIComponent(url)}`);
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || 'Something went wrong.');
    data = payload;
    render();
    if (!resultsSection.hidden) result.scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (error) {
    errorText.textContent = error.message;
    errorEl.hidden = false;
  } finally {
    setLoading(false);
  }
}

form.addEventListener('submit', (event) => {
  event.preventDefault();
  const value = urlInput.value.trim();
  if (!value) {
    setStatus('Paste a link or type something to search for.');
    urlInput.focus();
    return;
  }
  hideSuggestions();
  if (isCollection(value)) runScan(value);
  else if (looksLikeVideo(value)) analyze(value);
  else runSearch(value);
});

urlInput.addEventListener('input', () => {
  clearBtn.hidden = !urlInput.value;
  setStatus('');
  requestSuggestions(urlInput.value.trim());
});

clearBtn.addEventListener('click', () => {
  urlInput.value = '';
  clearBtn.hidden = true;
  hideSuggestions();
  urlInput.focus();
});

for (const chip of document.querySelectorAll('.chip')) {
  chip.addEventListener('click', () => analyze(`https://www.youtube.com/watch?v=${chip.dataset.id}`));
}

// The editor links back here with ?v= so the analysis reopens where the user left it.
const linkedVideo = new URLSearchParams(location.search).get('v');
if (linkedVideo) analyze(`https://www.youtube.com/watch?v=${linkedVideo}`);
