import { drawMiniHeat } from '../heat.js';
import { clamp, placeCanvas } from './util.js';

const HEAD = 84;
const PAD = 14;
const RULER = 26;
const MAX_PPS = 160;
const SNAP_PX = 6;
const CHUNK_TILES = 8;
const RETRY_MS = 2500;
const MAX_SPRITES = 48;

const pad2 = (n) => String(n).padStart(2, '0');

export function clock(seconds, tenths = true) {
  const t = Math.max(0, seconds);
  const whole = Math.floor(t + (tenths ? 0 : 0.5));
  const h = Math.floor(whole / 3600);
  const m = Math.floor((whole % 3600) / 60);
  const s = whole % 60;
  const base = h ? `${h}:${pad2(m)}:${pad2(s)}` : `${pad2(m)}:${pad2(s)}`;
  return tenths ? `${base}.${Math.floor((t - whole) * 10)}` : base;
}

const icon = (path) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;

export function createTimeline({ root, store, video, player, duration, heatmap, videoId, getSource, setRange }) {
  root.classList.add('tl');
  root.innerHTML = `
    <div class="tl-bar">
      <button class="ed-icon" type="button" data-tl="play" aria-label="Play (Space)">
        <svg class="ed-play-icon" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5.2v13.6L19 12z" /></svg>
        <svg class="ed-pause-icon" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7 5h4v14H7zM13 5h4v14h-4z" /></svg>
      </button>
      <span class="mono tl-clock"><span data-tl="now">00:00.0</span> <span class="tl-clock__of">/ <span data-tl="len">00:00.0</span></span></span>
      <button class="ed-toggle" type="button" data-tl="loop" aria-pressed="true" title="Loop the clip">
        ${icon('<path d="M17 2l4 4-4 4" /><path d="M3 11V9a3 3 0 0 1 3-3h15M7 22l-4-4 4-4" /><path d="M21 13v2a3 3 0 0 1-3 3H3" />')}
        <span>Loop</span>
      </button>
      <div class="tl-zoom" role="group" aria-label="Timeline zoom">
        <button class="tl-zoom__btn" type="button" data-tl="out" aria-label="Zoom out">${icon('<path d="M5 12h14" />')}</button>
        <input type="range" min="0" max="1000" step="1" value="0" data-tl="zoom" aria-label="Timeline zoom" />
        <button class="tl-zoom__btn" type="button" data-tl="in" aria-label="Zoom in">${icon('<path d="M12 5v14M5 12h14" />')}</button>
        <button class="tl-fit" type="button" data-tl="fit" title="Fit the clip">
          ${icon('<path d="M4 9V5h4M20 9V5h-4M4 15v4h4M20 15v4h-4" />')}
          <span>Fit</span>
        </button>
      </div>
    </div>
    <div class="tl-scroll" data-tl="scroll">
      <div class="tl-content" data-tl="content">
        <div class="tl-row tl-row--ruler" style="height:${RULER}px">
          <div class="tl-head"></div>
          <div class="tl-lane" data-tl="ruler"><canvas class="tl-canvas"></canvas><div class="tl-knob" data-tl="knob"></div></div>
        </div>
        <div class="tl-rows" data-tl="rows"></div>
        <div class="tl-dim" data-tl="dim-l"></div>
        <div class="tl-dim" data-tl="dim-r"></div>
        <div class="tl-range" data-tl="range">
          <div class="tl-handle tl-handle--start" role="slider" tabindex="0" aria-label="Clip start"></div>
          <div class="tl-handle tl-handle--end" role="slider" tabindex="0" aria-label="Clip end"></div>
        </div>
        <div class="tl-snap" data-tl="snap" hidden></div>
        <div class="tl-playhead" data-tl="playhead"></div>
      </div>
    </div>`;

  const q = (name) => root.querySelector(`[data-tl="${name}"]`);
  const scroller = q('scroll');
  const content = q('content');
  const rowsEl = q('rows');
  const rulerLane = q('ruler');
  const rulerCanvas = rulerLane.querySelector('canvas');
  const knob = q('knob');
  const rangeEl = q('range');
  const handles = [...rangeEl.querySelectorAll('.tl-handle')];
  const dims = [q('dim-l'), q('dim-r')];
  const snapLine = q('snap');
  const playhead = q('playhead');
  const playBtn = q('play');
  const nowText = q('now');
  const lenText = q('len');
  const loopBtn = q('loop');
  const zoomInput = q('zoom');

  const tracks = [];
  let pps = 1;
  let frame = 0;
  let dragging = false;

  const laneWidth = () => PAD * 2 + duration * pps;
  const visibleWidth = () => Math.max(1, scroller.clientWidth - HEAD);
  const minPps = () => Math.max(0.01, (visibleWidth() - PAD * 2) / Math.max(1, duration));
  const toX = (t) => PAD + t * pps;
  const rawTime = (x) => (x - PAD) / pps;
  const toTime = (x) => clamp(rawTime(x), 0, duration);

  function viewport() {
    const x0 = scroller.scrollLeft;
    const x1 = x0 + visibleWidth();
    return { start: toTime(x0), end: toTime(x1), pxPerSecond: pps, toX, toTime, width: laneWidth(), left: x0, visibleWidth: x1 - x0 };
  }

  // Time under a pointer, from any lane (they share the same x origin).
  const timeAt = (clientX) => toTime(clientX - rulerLane.getBoundingClientRect().left);

  function makeRow({ id, label, height }) {
    const row = document.createElement('div');
    row.className = 'tl-row';
    row.dataset.track = id;
    row.style.height = `${height}px`;
    const head = document.createElement('div');
    head.className = 'tl-head';
    head.textContent = label;
    const lane = document.createElement('div');
    lane.className = 'tl-lane';
    row.append(head, lane);
    return { row, lane };
  }

  // keys: the state keys a track draws from; without them it redraws on every store change.
  function addTrack(track) {
    const entry = { order: 100, height: 36, dirty: true, seen: null, ...track, ...makeRow({ height: 36, ...track }) };
    tracks.push(entry);
    tracks.sort((a, b) => a.order - b.order);
    rowsEl.replaceChildren(...tracks.map((t) => t.row));
    entry.lane.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || event.target.closest('.tl-block')) return;
      scrub(event, entry.lane, (time) => {
        if (entry.onSelect) entry.onSelect(time);
        else store.set({ selection: { type: null, id: null } }, { history: false });
      });
    });
    schedule();
    return {
      el: entry.lane,
      row: entry.row,
      refresh() {
        entry.dirty = true;
        schedule();
      },
      remove() {
        tracks.splice(tracks.indexOf(entry), 1);
        entry.row.remove();
        schedule();
      },
    };
  }

  // Seeks to the pointer and keeps seeking while the button is held.
  function scrub(event, target, onDown) {
    event.preventDefault();
    target.setPointerCapture(event.pointerId);
    const time = timeAt(event.clientX);
    player.seek(time);
    onDown?.(time);
    const seekTo = (clientX) => player.seek(timeAt(clientX));
    const move = (e) => {
      autoScroll(e.clientX, seekTo);
      seekTo(e.clientX);
    };
    const up = () => {
      stopAutoScroll();
      target.removeEventListener('pointermove', move);
      target.removeEventListener('pointerup', up);
      target.removeEventListener('pointercancel', up);
    };
    target.addEventListener('pointermove', move);
    target.addEventListener('pointerup', up);
    target.addEventListener('pointercancel', up);
  }

  rulerLane.addEventListener('pointerdown', (event) => event.button === 0 && scrub(event, rulerLane));

  let autoScrollX = null;
  let autoScrollFrame = 0;
  let autoScrollMove = null;
  // onMove re-runs the drag at the same pointer x after each scroll step, so a held handle keeps up.
  function autoScroll(clientX, onMove) {
    autoScrollX = clientX;
    autoScrollMove = onMove;
    if (autoScrollFrame) return;
    const step = () => {
      const rect = scroller.getBoundingClientRect();
      const left = rect.left + HEAD;
      const speed = autoScrollX < left + 24 ? autoScrollX - (left + 24) : autoScrollX > rect.right - 24 ? autoScrollX - (rect.right - 24) : 0;
      const before = scroller.scrollLeft;
      if (speed) scroller.scrollLeft += clamp(speed, -30, 30) * 0.6;
      if (scroller.scrollLeft !== before) autoScrollMove?.(autoScrollX);
      autoScrollFrame = requestAnimationFrame(step);
    };
    autoScrollFrame = requestAnimationFrame(step);
  }
  function stopAutoScroll() {
    cancelAnimationFrame(autoScrollFrame);
    autoScrollFrame = 0;
  }

  const heatTrack = addTrack({ id: 'heat', label: 'Replays', order: 0, height: 34, keys: [], render: renderHeat, onSelect: () => {} });
  const heatCanvas = document.createElement('canvas');
  heatCanvas.className = 'tl-canvas';
  heatTrack.el.append(heatCanvas);

  const videoTrack = addTrack({
    id: 'video',
    label: 'Video',
    order: 10,
    height: 54,
    render: renderFilmstrip,
    onSelect: () => store.set({ selection: { type: 'video', id: null } }, { history: false }),
  });
  videoTrack.row.classList.add('tl-row--video');
  const stripCanvas = document.createElement('canvas');
  stripCanvas.className = 'tl-canvas';
  videoTrack.el.append(stripCanvas);

  // drawMiniHeat maps [0, duration] onto the canvas, so hand it only the visible window,
  // with the curve interpolated at both window edges.
  function renderHeat(lane, vp) {
    placeCanvas(heatCanvas, vp, lane.clientHeight);
    const a = vp.left / pps - PAD / pps;
    const b = a + vp.visibleWidth / pps;
    if (!heatmap.length) {
      drawMiniHeat(heatCanvas, [], 1);
      return;
    }
    const mids = heatmap.map((p) => ({ t: (p.startSeconds + p.endSeconds) / 2, v: p.intensity }));
    const at = (t) => {
      if (t <= mids[0].t) return mids[0].v;
      const i = mids.findIndex((m) => m.t >= t);
      if (i === -1) return mids.at(-1).v;
      const p = mids[i - 1];
      const n = mids[i];
      return p.v + ((n.v - p.v) * (t - p.t)) / (n.t - p.t);
    };
    const points = [{ t: a, v: at(a) }, ...mids.filter((m) => m.t > a && m.t < b), { t: b, v: at(b) }];
    drawMiniHeat(
      heatCanvas,
      points.map((p) => ({ startSeconds: p.t - a, endSeconds: p.t - a, intensity: p.v })),
      b - a
    );
  }

  const sprites = new Map();
  // Any cached quality gives the same 160px frames; the server only uses this when nothing is
  // cached yet, so keep the first one and let quality switches reuse the sprites.
  const stripHeight = store.get().quality;

  // Tiles come in fixed chunks per zoom level (tile length on a √2 ladder), so scrolling reuses
  // sprites and only a new zoom level fetches new ones.
  function renderFilmstrip(lane, vp) {
    const h = lane.clientHeight;
    const w = vp.visibleWidth;
    const c = placeCanvas(stripCanvas, vp, h);
    c.clearRect(0, 0, w, h);
    const source = getSource();
    const natural = h * (source.width / source.height);
    const level = Math.round(2 * Math.log2(natural / pps));
    const tileSec = 2 ** (level / 2);
    const tileW = tileSec * pps;
    const chunkSec = tileSec * CHUNK_TILES;
    const first = Math.max(0, Math.floor(vp.start / chunkSec));
    const last = Math.floor(Math.min(vp.end, duration - 0.001) / chunkSec);

    for (let k = first; k <= last; k++) {
      const start = k * chunkSec;
      const end = Math.min(duration, start + chunkSec);
      const count = Math.max(1, Math.ceil((end - start) / tileSec - 0.01));
      const key = `v=${videoId}&height=${stripHeight}&start=${start.toFixed(3)}&end=${end.toFixed(3)}&count=${count}`;
      const sprite = loadSprite(key);
      for (let i = 0; i < count; i++) {
        const x = toX(start + i * tileSec) - vp.left;
        const width = Math.min(tileW, toX(end) - vp.left - x);
        if (x + width < 0 || x > w) continue;
        if (sprite.img) {
          const fw = sprite.img.naturalWidth / count;
          const fh = sprite.img.naturalHeight;
          const scale = Math.max(width / fw, h / fh);
          const sw = width / scale;
          const sh = h / scale;
          c.drawImage(sprite.img, i * fw + (fw - sw) / 2, (fh - sh) / 2, sw, sh, x, 0, width, h);
        } else {
          c.fillStyle = i % 2 ? '#1c1c24' : '#202029';
          c.fillRect(x, 0, width, h);
        }
        c.fillStyle = 'rgba(0,0,0,0.45)';
        c.fillRect(x + width - 1, 0, 1, h);
      }
    }
  }

  function loadSprite(key) {
    let sprite = sprites.get(key);
    // Least recently drawn sprites go first once the cache is full.
    sprites.delete(key);
    if (sprite && (sprite.img || sprite.loading || Date.now() - sprite.failedAt < RETRY_MS)) {
      sprites.set(key, sprite);
      return sprite;
    }
    sprite = { img: null, loading: true, failedAt: 0 };
    sprites.set(key, sprite);
    if (sprites.size > MAX_SPRITES) sprites.delete(sprites.keys().next().value);
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => {
      sprite.img = img;
      sprite.loading = false;
      videoTrack.refresh();
    };
    img.onerror = () => {
      sprite.loading = false;
      sprite.failedAt = Date.now();
    };
    img.src = `/api/filmstrip?${key}`;
    return sprite;
  }

  const STEPS = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600];

  function renderRuler(vp) {
    const h = RULER;
    const w = vp.visibleWidth;
    const c = placeCanvas(rulerCanvas, vp, h);
    c.clearRect(0, 0, w, h);
    const step = STEPS.find((s) => s * pps >= 72) ?? 3600;
    const minor = step / (step * pps >= 140 ? 10 : 5);
    c.font = '500 10px "JetBrains Mono Variable", ui-monospace, monospace';
    c.textBaseline = 'top';
    c.fillStyle = 'rgba(255,255,255,0.22)';
    for (let t = Math.floor(vp.start / minor) * minor; t <= vp.end; t += minor) {
      const x = Math.round(toX(t) - vp.left) + 0.5;
      c.fillRect(x, h - 5, 1, 5);
    }
    c.fillStyle = '#8a8a99';
    for (let t = Math.floor(vp.start / step) * step; t <= vp.end + step; t += step) {
      const x = Math.round(toX(t) - vp.left);
      c.fillRect(x, h - 10, 1, 10);
      c.fillText(step < 1 ? clock(t) : clock(t, false), x + 4, 5);
    }
  }

  function renderRange() {
    const { start, end } = store.get().range;
    const rowsTop = RULER;
    rangeEl.style.left = `${HEAD + toX(start)}px`;
    rangeEl.style.width = `${(end - start) * pps}px`;
    rangeEl.style.top = `${videoTrack.row.offsetTop}px`;
    rangeEl.style.height = `${videoTrack.row.offsetHeight}px`;
    dims[0].style.left = `${HEAD + toX(0)}px`;
    dims[0].style.width = `${start * pps}px`;
    dims[1].style.left = `${HEAD + toX(end)}px`;
    dims[1].style.width = `${(duration - end) * pps}px`;
    for (const dim of dims) dim.style.top = `${rowsTop}px`;
    handles.forEach((handle, i) => {
      const value = i === 0 ? start : end;
      handle.setAttribute('aria-valuemin', '0');
      handle.setAttribute('aria-valuemax', String(Math.round(duration)));
      handle.setAttribute('aria-valuenow', String(Math.round(value)));
      handle.setAttribute('aria-valuetext', clock(value));
    });
    lenText.textContent = clock(end - start);
  }

  function syncPlayhead() {
    const t = video.currentTime;
    const x = toX(t);
    playhead.style.transform = `translateX(${HEAD + x}px)`;
    knob.style.transform = `translateX(${x}px)`;
    nowText.textContent = clock(t - store.get().range.start);
    if (!video.paused && !dragging) {
      const left = scroller.scrollLeft;
      const width = visibleWidth();
      if (x < left || x > left + width - 24) scroller.scrollLeft = x - width * 0.1;
    }
  }

  handles.forEach((handle, i) => {
    handle.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      handle.focus();
      player.pause();
      handle.setPointerCapture(event.pointerId);
      dragging = true;
      handle.classList.add('is-active');
      const drag = (clientX) => moveEdge(i, timeAt(clientX), false);
      const move = (e) => {
        autoScroll(e.clientX, drag);
        drag(e.clientX);
      };
      const up = () => {
        dragging = false;
        stopAutoScroll();
        handle.classList.remove('is-active');
        store.commit();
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
      const { start, end } = store.get().range;
      const step = (event.shiftKey ? 5 : event.altKey ? 0.1 : 1) * (event.key === 'ArrowRight' ? 1 : -1);
      dragging = true;
      moveEdge(i, (i === 0 ? start : end) + step, true);
      dragging = false;
    });
  });

  function moveEdge(which, seconds, history) {
    const { start, end } = store.get().range;
    if (which === 0) setRange(Math.min(seconds, end - 1), end, { history });
    else setRange(start, Math.max(seconds, start + 1), { history });
    const range = store.get().range;
    player.seek(which === 0 ? range.start : range.end - 0.05);
  }

  function setPps(next, anchorTime, anchorOffset) {
    pps = clamp(next, minPps(), Math.max(minPps(), MAX_PPS));
    content.style.width = `${HEAD + laneWidth()}px`;
    scroller.scrollLeft = toX(anchorTime) - anchorOffset;
    const lo = Math.log(minPps());
    const hi = Math.log(Math.max(minPps() * 1.0001, MAX_PPS));
    zoomInput.value = String(Math.round(((Math.log(pps) - lo) / (hi - lo)) * 1000));
    render();
  }

  // Zooms around the playhead when it is in view, else around the middle of the view.
  function zoomTo(next) {
    const vp = viewport();
    const t = video.currentTime;
    const anchor = t >= vp.start && t <= vp.end ? t : rawTime(scroller.scrollLeft + visibleWidth() / 2);
    setPps(next, anchor, toX(anchor) - scroller.scrollLeft);
  }

  function fit() {
    const { start, end } = store.get().range;
    const len = Math.max(1, end - start);
    const next = (visibleWidth() - PAD * 2) / (len * 1.3);
    pps = clamp(next, minPps(), Math.max(minPps(), MAX_PPS));
    setPps(pps, (start + end) / 2, visibleWidth() / 2);
  }

  zoomInput.addEventListener('input', () => {
    const lo = Math.log(minPps());
    const hi = Math.log(Math.max(minPps(), MAX_PPS));
    zoomTo(Math.exp(lo + ((hi - lo) * Number(zoomInput.value)) / 1000));
  });
  q('in').addEventListener('click', () => zoomTo(pps * 1.5));
  q('out').addEventListener('click', () => zoomTo(pps / 1.5));
  q('fit').addEventListener('click', fit);

  scroller.addEventListener(
    'wheel',
    (event) => {
      if (event.ctrlKey || event.metaKey) {
        event.preventDefault();
        const offset = event.clientX - scroller.getBoundingClientRect().left - HEAD;
        setPps(pps * Math.exp(-event.deltaY * 0.0025), rawTime(scroller.scrollLeft + offset), offset);
        return;
      }
      const verticalRoom = scroller.scrollHeight > scroller.clientHeight;
      if (!verticalRoom && !event.shiftKey && Math.abs(event.deltaY) > Math.abs(event.deltaX)) {
        event.preventDefault();
        scroller.scrollLeft += event.deltaY;
      }
    },
    { passive: false }
  );

  scroller.addEventListener('scroll', schedule, { passive: true });
  new ResizeObserver(() => setPps(pps, rawTime(scroller.scrollLeft), 0)).observe(scroller);

  playBtn.addEventListener('click', () => player.togglePlay());
  video.addEventListener('play', () => playBtn.classList.add('is-playing'));
  video.addEventListener('pause', () => playBtn.classList.remove('is-playing'));
  loopBtn.addEventListener('click', () => {
    player.loop = !player.loop;
    loopBtn.setAttribute('aria-pressed', String(player.loop));
  });

  function schedule() {
    if (frame) return;
    frame = requestAnimationFrame(render);
  }

  let drawnView = '';
  function render() {
    cancelAnimationFrame(frame);
    frame = 0;
    content.style.width = `${HEAD + laneWidth()}px`;
    const vp = viewport();
    renderRuler(vp);
    const view = `${vp.left}|${vp.visibleWidth}|${pps}`;
    const moved = view !== drawnView;
    drawnView = view;
    const state = store.get();
    for (const track of tracks) {
      const changed = !track.keys || !track.seen || track.keys.some((key) => state[key] !== track.seen[key]);
      if (!moved && !track.dirty && !changed) continue;
      track.dirty = false;
      track.seen = state;
      track.render?.(track.lane, vp);
    }
    // After the tracks: rows above the video can change height while they draw.
    renderRange();
    syncPlayhead();
  }

  function refreshAll() {
    for (const track of tracks) track.dirty = true;
    schedule();
  }

  // A range set from elsewhere (moments, fields, undo) that leaves the view brings it back into view.
  store.subscribe((next, prev) => {
    const vp = viewport();
    if (next.range !== prev.range && !dragging && (next.range.start < vp.start || next.range.end > vp.end)) fit();
    else schedule();
  });

  // Snap targets: playhead, clip edges and the edges of every other block on any track.
  function snapTargets(exceptEl) {
    const { start, end } = store.get().range;
    const targets = [video.currentTime, start, end];
    for (const track of tracks) {
      for (const el of track.lane.querySelectorAll('.tl-block')) {
        if (el === exceptEl || !el.__span) continue;
        targets.push(el.__span.start, el.__span.end);
      }
    }
    return targets;
  }

  function snap(times, targets) {
    let best = null;
    for (const t of times) {
      for (const target of targets) {
        const d = target - t;
        if (Math.abs(d) * pps <= SNAP_PX && (best === null || Math.abs(d) < Math.abs(best.d))) best = { d, at: target };
      }
    }
    return best;
  }

  function showSnap(at) {
    snapLine.hidden = at === null;
    if (at !== null) snapLine.style.transform = `translateX(${HEAD + toX(at)}px)`;
  }

  function blocks(lane, items, opts) {
    const { getStart, getEnd, label, selectedId, onMove, onSelect, onDelete, className, minDuration = 0.2, offset = 0 } = opts;
    // bounds: {min,max} for every block, or (item, kind) => {min,max} with kind 'move' | 'start' | 'end'
    // for per-block limits (e.g. neighbours, or a sound's file length when trimming).
    const boundsOf = (item, kind) => {
      const b = typeof opts.bounds === 'function' ? opts.bounds(item, kind) : opts.bounds;
      return { min: 0, max: duration, ...(b && { min: b.min + offset, max: b.max + offset }) };
    };
    const els = (lane.__blocks ??= new Map());
    const seen = new Set();

    for (const item of items) {
      const id = item.id;
      seen.add(id);
      let el = els.get(id);
      if (!el) {
        el = document.createElement('div');
        el.className = 'tl-block';
        el.tabIndex = 0;
        el.innerHTML = '<span class="tl-block__edge tl-block__edge--start"></span><span class="tl-block__label"></span><span class="tl-block__edge tl-block__edge--end"></span>';
        els.set(id, el);
        lane.append(el);
        attach(el);
      }
      el.__id = id;
      el.__opts = { onMove, onSelect, onDelete, minDuration, offset, bounds: (kind) => boundsOf(item, kind) };
      const span = el.__drag ?? { start: getStart(item) + offset, end: getEnd(item) + offset };
      el.__span = span;
      el.className = `tl-block${className ? ` ${className(item)}` : ''}${id === selectedId ? ' is-selected' : ''}${el.__drag ? ' is-dragging' : ''}`;
      el.querySelector('.tl-block__label').textContent = label ? label(item) : '';
      place(el, span);
    }
    for (const [id, el] of els) {
      if (seen.has(id) || el.__drag) continue;
      el.remove();
      els.delete(id);
    }
  }

  function place(el, span) {
    el.style.left = `${toX(span.start)}px`;
    el.style.width = `${Math.max(2, (span.end - span.start) * pps)}px`;
  }

  function attach(el) {
    el.addEventListener('keydown', (event) => {
      const { onDelete, onSelect } = el.__opts;
      if ((event.key === 'Delete' || event.key === 'Backspace') && onDelete) {
        event.preventDefault();
        onDelete(el.__id);
      } else if (event.key === 'Enter') {
        onSelect?.(el.__id);
      }
    });

    el.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      el.focus({ preventScroll: true });
      const { onMove, onSelect, minDuration, offset } = el.__opts;
      const mode = event.target.closest('.tl-block__edge--start') ? 'start' : event.target.closest('.tl-block__edge--end') ? 'end' : 'move';
      const bounds = el.__opts.bounds(mode);
      onSelect?.(el.__id);
      const origin = { ...el.__span };
      const fromTime = timeAt(event.clientX);
      const targets = snapTargets(el);
      let moved = false;
      el.setPointerCapture(event.pointerId);
      dragging = true;

      const drag = (clientX) => {
        const dt = timeAt(clientX) - fromTime;
        moved = true;
        let { start, end } = origin;
        let hit = null;
        if (mode === 'move') {
          const len = end - start;
          start = clamp(start + dt, bounds.min, bounds.max - len);
          hit = snap([start, start + len], targets);
          if (hit) start = clamp(start + hit.d, bounds.min, bounds.max - len);
          end = start + len;
        } else if (mode === 'start') {
          start = clamp(start + dt, bounds.min, end - minDuration);
          hit = snap([start], targets);
          if (hit) start = clamp(start + hit.d, bounds.min, end - minDuration);
        } else {
          end = clamp(end + dt, start + minDuration, bounds.max);
          hit = snap([end], targets);
          if (hit) end = clamp(end + hit.d, start + minDuration, bounds.max);
        }
        showSnap(hit ? hit.at : null);
        el.__drag = { start, end };
        el.__span = el.__drag;
        el.classList.add('is-dragging');
        place(el, el.__drag);
        onMove?.(el.__id, start - offset, end - offset, { done: false });
      };
      const move = (e) => {
        if (!moved && Math.abs(e.clientX - event.clientX) < 3) return;
        autoScroll(e.clientX, drag);
        drag(e.clientX);
      };
      const up = () => {
        dragging = false;
        stopAutoScroll();
        showSnap(null);
        el.removeEventListener('pointermove', move);
        el.removeEventListener('pointerup', up);
        el.removeEventListener('pointercancel', up);
        const span = el.__drag;
        el.__drag = null;
        el.classList.remove('is-dragging');
        if (moved && span) onMove?.(el.__id, span.start - offset, span.end - offset, { done: true });
        refreshAll();
      };
      el.addEventListener('pointermove', move);
      el.addEventListener('pointerup', up);
      el.addEventListener('pointercancel', up);
    });
  }

  return {
    addTrack,
    blocks,
    refresh: refreshAll,
    fit,
    zoomIn: () => zoomTo(pps * 1.5),
    zoomOut: () => zoomTo(pps / 1.5),
    syncPlayhead,
    start() {
      fit();
    },
  };
}
