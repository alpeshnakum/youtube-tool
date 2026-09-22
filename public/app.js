const el = (id) => document.getElementById(id);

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
const statDuration = el('stat-duration');
const statViews = el('stat-views');
const statPeak = el('stat-peak');
const statSections = el('stat-sections');
const graphBlock = el('graph-block');
const peaksBlock = el('peaks-block');
const peaksEl = el('peaks');
const emptyEl = el('empty');
const axisEl = el('axis');
const canvas = el('chart');
const chartWrap = el('chart-wrap');
const tooltip = el('tooltip');
const ctx = canvas.getContext('2d');

let data = null;
let hover = -1;

/* ---------- formatting ---------- */

function formatTime(seconds) {
  const total = Math.max(0, Math.round(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

function formatViews(n) {
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}K`;
  return String(n);
}

/* ---------- heat ramp: dark violet -> magenta -> red -> amber ---------- */

const RAMP = [
  [0.0, [45, 26, 77]],
  [0.3, [125, 31, 114]],
  [0.58, [209, 48, 90]],
  [0.8, [247, 80, 60]],
  [1.0, [255, 176, 62]],
];

function ramp(t) {
  const v = Math.max(0, Math.min(1, t));
  for (let i = 0; i < RAMP.length - 1; i++) {
    const [s0, c0] = RAMP[i];
    const [s1, c1] = RAMP[i + 1];
    if (v <= s1) {
      const k = (v - s0) / (s1 - s0);
      return `rgb(${c0.map((c, j) => Math.round(c + (c1[j] - c) * k)).join(',')})`;
    }
  }
  return `rgb(${RAMP.at(-1)[1].join(',')})`;
}

/* ---------- chart ---------- */

const PAD_TOP = 14;
const PAD_BOTTOM = 2;

function layout(width, height) {
  const usable = height - PAD_TOP - PAD_BOTTOM;
  return data.heatmap.map((point, i) => {
    const mid = (point.startSeconds + point.endSeconds) / 2;
    let x = (mid / data.durationSeconds) * width;
    if (i === 0) x = 0;
    if (i === data.heatmap.length - 1) x = width;
    const t = Math.max(0, Math.min(1, point.intensity));
    return { x, y: height - PAD_BOTTOM - t * usable, intensity: t };
  });
}

function curve(points) {
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[i - 1] || points[i];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[i + 2] || p2;
    ctx.bezierCurveTo(
      p1.x + (p2.x - p0.x) / 6,
      p1.y + (p2.y - p0.y) / 6,
      p2.x - (p3.x - p1.x) / 6,
      p2.y - (p3.y - p1.y) / 6,
      p2.x,
      p2.y
    );
  }
}

function gradient(points, width) {
  const g = ctx.createLinearGradient(0, 0, width, 0);
  for (const point of points) {
    g.addColorStop(Math.max(0, Math.min(1, point.x / width)), ramp(point.intensity));
  }
  return g;
}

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
  curve(points);
  ctx.lineTo(w, h);
  ctx.closePath();
  ctx.fillStyle = gradient(points, w);
  ctx.fill();

  ctx.save();
  ctx.beginPath();
  ctx.moveTo(points[0].x, points[0].y);
  curve(points);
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
    ctx.font = '600 11px "JetBrains Mono", ui-monospace, monospace';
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
        <button type="button" class="peak__btn" data-act="open">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 4h6v6M20 4l-8.5 8.5"/><path d="M19 14v5a1 1 0 01-1 1H5a1 1 0 01-1-1V6a1 1 0 011-1h5"/></svg>
          <span>Open</span>
        </button>
        <button type="button" class="peak__btn peak__btn--dl" data-act="download">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v12M7 11l5 5 5-5M4 20h16"/></svg>
          <span>Download</span>
          <i class="peak__spin" aria-hidden="true"></i>
        </button>
      </span>
    `;

    const label = `${formatTime(peak.startSeconds)} to ${formatTime(peak.endSeconds)}`;
    const openBtn = row.querySelector('[data-act="open"]');
    const dlBtn = row.querySelector('[data-act="download"]');

    openBtn.setAttribute('aria-label', `Open ${label} on YouTube`);
    dlBtn.setAttribute('aria-label', `Download the clip from ${label}`);

    openBtn.addEventListener('click', () => openPreview(peak, i + 1));
    dlBtn.addEventListener('click', () => openTrimmer(peak, i + 1));

    li.appendChild(row);
    peaksEl.appendChild(li);
  });
}

/* ---------- preview popup ---------- */

const previewModal = el('preview');
const previewSub = el('preview-sub');
const previewVideo = el('preview-video');
const previewSpin = el('preview-spin');
const previewError = el('preview-error');
const previewYt = el('preview-yt');

let previewFocus = null;

function openPreview(peak, rank) {
  previewFocus = document.activeElement;

  const start = Math.floor(peak.startSeconds);
  const end = Math.ceil(peak.endSeconds);

  previewSub.textContent = `Section ${rank} · ${formatTime(peak.startSeconds)} – ${formatTime(peak.endSeconds)} · ${data.title}`;
  previewYt.href = `https://www.youtube.com/watch?v=${data.videoId}&t=${start}s`;

  previewError.hidden = true;
  previewSpin.hidden = false;
  previewModal.hidden = false;
  document.body.style.overflow = 'hidden';

  previewVideo.src = `/api/preview?v=${data.videoId}&start=${start}&end=${end}`;
  previewVideo.load();

  el('preview-close').focus();
}

previewVideo.addEventListener('playing', () => {
  previewSpin.hidden = true;
});

previewVideo.addEventListener('canplay', () => {
  previewSpin.hidden = true;
  previewVideo.play().catch(() => {});
});

previewVideo.addEventListener('error', () => {
  if (!previewVideo.getAttribute('src')) return;
  previewSpin.hidden = true;
  previewError.textContent = 'Could not prepare this clip. Use "Open on YouTube" instead.';
  previewError.hidden = false;
});

function closePreview() {
  previewVideo.pause();
  previewVideo.removeAttribute('src');
  previewVideo.load();
  previewModal.hidden = true;
  document.body.style.overflow = '';
  if (previewFocus && previewFocus.focus) previewFocus.focus();
}

el('preview-close').addEventListener('click', closePreview);
previewModal.querySelector('[data-close]').addEventListener('click', closePreview);

/* ---------- trim modal ---------- */

const MAX_CLIP_SECONDS = 180;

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
const playerFallback = el('player-fallback');
const heatCtx = trimHeat.getContext('2d');

let range = { start: 0, end: 0 };
let player = null;
let playTimer = null;
let lastFocus = null;

function parseTime(text) {
  const raw = String(text).trim();
  if (!raw) return NaN;
  const parts = raw.split(':').map((p) => Number(p));
  if (parts.some((n) => !Number.isFinite(n) || n < 0)) return NaN;
  return parts.reduce((total, n) => total * 60 + n, 0);
}

function loadYouTubeApi() {
  if (window.YT && window.YT.Player) return Promise.resolve();
  if (!loadYouTubeApi.pending) {
    loadYouTubeApi.pending = new Promise((resolve) => {
      window.onYouTubeIframeAPIReady = resolve;
      const script = document.createElement('script');
      script.src = 'https://www.youtube.com/iframe_api';
      document.head.appendChild(script);
    });
  }
  return loadYouTubeApi.pending;
}

function drawTrimHeat() {
  const rect = trimHeat.getBoundingClientRect();
  if (rect.width < 2 || !data) return;

  const dpr = window.devicePixelRatio || 1;
  trimHeat.width = Math.round(rect.width * dpr);
  trimHeat.height = Math.round(rect.height * dpr);
  heatCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  heatCtx.clearRect(0, 0, rect.width, rect.height);

  if (data.heatmap.length === 0) {
    heatCtx.fillStyle = '#17171d';
    heatCtx.fillRect(0, 0, rect.width, rect.height);
    return;
  }

  const step = rect.width / data.heatmap.length;
  data.heatmap.forEach((point, i) => {
    const t = Math.max(0, Math.min(1, point.intensity));
    heatCtx.fillStyle = ramp(t);
    const h = 6 + t * (rect.height - 8);
    heatCtx.fillRect(i * step, rect.height - h, Math.ceil(step) + 1, h);
  });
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

  const tooLong = length > MAX_CLIP_SECONDS;
  trimNote.hidden = !tooLong;
  if (tooLong) {
    trimNote.textContent = `Clips are limited to ${MAX_CLIP_SECONDS / 60} minutes. Shorten the selection to download.`;
  }
  trimDownload.disabled = tooLong || length < 1;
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

function stopPreview() {
  clearInterval(playTimer);
  playTimer = null;
  trimPlay.hidden = true;
  if (player && player.pauseVideo) player.pauseVideo();
}

el('trim-preview').addEventListener('click', () => {
  if (!player || !player.seekTo) return;
  player.seekTo(range.start, true);
  player.playVideo();
  clearInterval(playTimer);
  trimPlay.hidden = false;
  playTimer = setInterval(() => {
    if (!player.getCurrentTime) return;
    const now = player.getCurrentTime();
    trimPlay.style.left = `${(now / (data.durationSeconds || 1)) * 100}%`;
    if (now >= range.end) stopPreview();
  }, 100);
});

async function openTrimmer(peak, rank) {
  lastFocus = document.activeElement;
  range = { start: Math.floor(peak.startSeconds), end: Math.ceil(peak.endSeconds) };

  trimSub.textContent = `Section ${rank} of ${data.title}`;
  trimTotal.textContent = formatTime(data.durationSeconds);
  modal.hidden = false;
  document.body.style.overflow = 'hidden';

  syncTrimUi();
  requestAnimationFrame(drawTrimHeat);

  handles[0].focus();

  try {
    await loadYouTubeApi();
    if (player && player.loadVideoById) {
      player.cueVideoById({ videoId: data.videoId, startSeconds: range.start });
    } else {
      player = new window.YT.Player('player', {
        videoId: data.videoId,
        playerVars: { rel: 0, modestbranding: 1, start: Math.floor(range.start) },
        events: {
          onError: () => {
            playerFallback.hidden = false;
          },
        },
      });
    }
  } catch {
    playerFallback.hidden = false;
  }
}

function closeTrimmer() {
  stopPreview();
  modal.hidden = true;
  document.body.style.overflow = '';
  if (lastFocus && lastFocus.focus) lastFocus.focus();
}

el('trim-close').addEventListener('click', closeTrimmer);
modal.querySelector('[data-close]').addEventListener('click', closeTrimmer);
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return;
  if (!modal.hidden) closeTrimmer();
  else if (!previewModal.hidden) closePreview();
});

trimDownload.addEventListener('click', () => {
  stopPreview();
  downloadClip({ startSeconds: range.start, endSeconds: range.end }, trimDownload);
});

window.addEventListener('resize', () => {
  if (!modal.hidden) drawTrimHeat();
});

async function downloadClip(peak, button) {
  if (button.classList.contains('is-busy')) return;

  const labelEl = button.querySelector('span');
  const original = labelEl.textContent;
  button.classList.add('is-busy');
  button.disabled = true;
  labelEl.textContent = 'Preparing';

  const url =
    `/api/clip?v=${data.videoId}` +
    `&start=${Math.floor(peak.startSeconds)}&end=${Math.ceil(peak.endSeconds)}`;

  try {
    const response = await fetch(url);

    if (!response.ok) {
      const payload = await response.json().catch(() => ({}));
      throw new Error(payload.error || 'Clip download failed.');
    }

    const blob = await response.blob();
    const name =
      (response.headers.get('content-disposition') || '').match(/filename="(.+?)"/)?.[1] ||
      `${data.videoId}.mp4`;

    const href = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = href;
    link.download = name;
    link.click();
    URL.revokeObjectURL(href);

    labelEl.textContent = 'Saved';
    setTimeout(() => {
      labelEl.textContent = original;
    }, 2200);
  } catch (error) {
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
    button.classList.remove('is-busy');
    button.disabled = false;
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
  graphBlock.hidden = !hasHeatmap;
  peaksBlock.hidden = !hasHeatmap;
  emptyEl.hidden = hasHeatmap;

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

/* ---------- suggestions + search ---------- */

const suggestBox = el('suggestions');
const resultsSection = el('results');
const resultsSub = el('results-sub');
const resultsGrid = el('results-grid');
const searchSkeleton = el('search-skeleton');

let suggestions = [];
let activeSuggestion = -1;
let suggestTimer = null;
let suggestAbort = null;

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

function renderResults(query, list) {
  resultsSub.textContent = `${list.length} video${list.length === 1 ? '' : 's'} for "${query}"`;
  resultsGrid.innerHTML = '';

  for (const item of list) {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'vcard';

    const meta = [item.channel, item.viewCount ? `${formatViews(item.viewCount)} views` : '']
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
    renderResults(query, payload.results);
  } catch (error) {
    errorText.textContent = error.message;
    errorEl.hidden = false;
  } finally {
    searchSkeleton.hidden = true;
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
  if (looksLikeVideo(value)) analyze(value);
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
