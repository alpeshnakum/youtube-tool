import { runJob } from '../jobs.js';
import { clamp } from './util.js';

// Largest rect of the output aspect inside the frame, shrunk by the zoom, as frame fractions.
export function baseCrop({ output, zoom, center }, source) {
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

// A punch-in shrinks the crop around its centre, the same picture ffmpeg's zoompan makes.
function punched(crop, punches, t) {
  const p = punches?.find((x) => t >= x.t && t < x.t + x.d);
  if (!p) return crop;
  return { x: crop.x + (crop.w * (1 - 1 / p.s)) / 2, y: crop.y + (crop.h * (1 - 1 / p.s)) / 2, w: crop.w / p.s, h: crop.h / p.s };
}

// Split layout: the top and bottom crops, each shaped like half of the output.
export function splitCrops(state, source) {
  const { split, output } = state;
  const half = { width: output.width, height: output.height / 2 };
  return [split.top, split.bottom].map((center) => baseCrop({ output: half, zoom: split.zoom, center }, source));
}

export function cropAt(state, source, seconds) {
  const crop = baseCrop(state, source);
  const { keyframes, punches } = state;
  const t = seconds - state.range.start;
  if (!keyframes?.length) return punched(crop, punches, t);
  let i = keyframes.findIndex((k) => k.t > t);
  if (i === -1) i = keyframes.length;
  const a = keyframes[Math.max(0, i - 1)];
  const b = keyframes[Math.min(keyframes.length - 1, i)];
  const k = b.t > a.t ? clamp((t - a.t) / (b.t - a.t), 0, 1) : 0;
  return punched(
    {
      ...crop,
      x: clamp(a.x + (b.x - a.x) * k, 0, 1 - crop.w),
      y: clamp(a.y + (b.y - a.y) * k, 0, 1 - crop.h),
    },
    punches,
    t
  );
}

export function createPreview({ store, video, root }) {
  const $ = (selector) => root.querySelector(selector);
  const stage = $('.ed-stage');
  const phoneFrame = $('.phone-frame');
  const box = $('.ed-box');
  const picture = $('.ed-picture');
  const overlay = $('.ed-overlay');
  const cropBox = $('.ed-crop');
  const loading = $('.player__loading');
  const loadingText = $('.player__loading p');
  const retryBtn = $('.player__loading button');
  const toast = $('.ed-toast');
  const frameBtn = $('[data-action="frame"]');
  const fullscreenBtn = $('[data-action="fullscreen"]');
  const viewButtons = [...root.querySelectorAll('[data-mode]')];

  let source = { width: 1920, height: 1080 };
  let frame = 'output';
  let dirty = true;
  let sourceToken = 0;
  let toastTimer = 0;
  // Colour grade of the output picture: a canvas filter while drawing, then an optional pass over
  // the pixels (LUTs).
  let grade = { filter: 'none', apply: null };
  // Drawn on the graded picture, under the captions (logos, stickers): fn(ctx, width, height, time).
  const decorations = new Set();
  // Person cut-out, after the grade and before the decorations: fn(ctx, width, height, time).
  let background = null;
  const frameHooks = new Set();
  const layoutHooks = new Set();
  const readyHooks = new Set();
  const sourceHooks = new Set();

  const state = () => store.get();
  const range = () => state().range;
  const setReady = (ready) => {
    for (const fn of readyHooks) fn(ready);
  };

  function notify(text, ms = 4500) {
    clearTimeout(toastTimer);
    toast.textContent = text;
    toast.hidden = !text;
    if (text) toastTimer = setTimeout(() => (toast.hidden = true), ms);
  }

  // Patch that drops auto-reframe keyframes; include it in the same set() as the change that
  // invalidates them so one undo brings both back.
  function dropKeyframes(reason) {
    if (!state().keyframes) return {};
    notify(`Auto reframe cleared: ${reason}.`);
    return { keyframes: null };
  }

  const fit = (ratio, maxW, maxH) => {
    let w = Math.max(1, maxW);
    let h = w / ratio;
    if (h > maxH) {
      h = Math.max(1, maxH);
      w = h * ratio;
    }
    return { w: Math.floor(w), h: Math.floor(h) };
  };

  function layout() {
    const { output, view } = state();
    const aspect = frame === 'output' ? output.width / output.height : source.width / source.height;
    // Phone mode puts the output inside a 9:16 app screen, letterboxed the way the apps show it.
    const phone = view === 'phone' && frame === 'output';
    phoneFrame.classList.toggle('is-phone', phone);
    const rect = stage.getBoundingClientRect();
    const stageStyle = getComputedStyle(stage);
    const frameStyle = getComputedStyle(phoneFrame);
    const px = (style, ...keys) => keys.reduce((sum, key) => sum + (parseFloat(style[key]) || 0), 0);
    const maxW = rect.width - px(stageStyle, 'paddingLeft', 'paddingRight') - px(frameStyle, 'paddingLeft', 'paddingRight', 'borderLeftWidth', 'borderRightWidth');
    const maxH = rect.height - px(stageStyle, 'paddingTop', 'paddingBottom') - px(frameStyle, 'paddingTop', 'paddingBottom', 'borderTopWidth', 'borderBottomWidth');
    const screen = phone ? fit(9 / 16, maxW, maxH) : null;
    phoneFrame.style.width = screen ? `${screen.w}px` : '';
    phoneFrame.style.height = screen ? `${screen.h}px` : '';
    const { w, h } = screen ? fit(aspect, screen.w, screen.h) : fit(aspect, maxW, maxH);
    box.style.width = `${w}px`;
    box.style.height = `${h}px`;

    const dpr = window.devicePixelRatio || 1;
    picture.width = Math.max(1, Math.round(w * dpr));
    picture.height = Math.max(1, Math.round(h * dpr));
    dirty = true;
    for (const fn of layoutHooks) fn();
  }

  function draw() {
    const c = picture.getContext('2d');
    c.fillStyle = '#000';
    c.fillRect(0, 0, picture.width, picture.height);
    const crop = cropAt(state(), source, video.currentTime);

    if (frame === 'output') {
      if (video.readyState >= 2) {
        c.filter = grade.filter;
        const parts = state().split
          ? splitCrops(state(), source).map((part, i) => [part, i * Math.round(picture.height / 2), i ? picture.height - Math.round(picture.height / 2) : Math.round(picture.height / 2)])
          : [[crop, 0, picture.height]];
        for (const [part, top, height] of parts) {
          c.drawImage(video, part.x * video.videoWidth, part.y * video.videoHeight, part.w * video.videoWidth, part.h * video.videoHeight, 0, top, picture.width, height);
        }
        c.filter = 'none';
        grade.apply?.(c, picture.width, picture.height);
        background?.(c, picture.width, picture.height, video.currentTime);
        for (const fn of decorations) fn(c, picture.width, picture.height, video.currentTime);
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
    const { start, end } = range();
    if (!video.paused) {
      // Jump cuts: playback steps over the removed stretches, like the export.
      const t = video.currentTime - start;
      const cut = state().cuts?.find((c) => t >= c.start && t < c.end - 0.02);
      if (cut) video.currentTime = start + cut.end;
      if (video.currentTime >= end || video.ended) {
        video.currentTime = start;
        if (!preview.loop) video.pause();
      } else if (video.currentTime < start - 0.25) {
        video.currentTime = start;
      }
    }
    if (!video.paused || dirty) {
      draw();
      dirty = false;
      for (const fn of frameHooks) fn(video.currentTime);
    }
    requestAnimationFrame(tick);
  }

  function setFrame(next) {
    frame = next;
    frameBtn.setAttribute('aria-pressed', String(frame === 'full'));
    cropBox.hidden = frame !== 'full';
    overlay.hidden = frame !== 'output';
    box.classList.toggle('is-full', frame === 'full');
    layout();
  }

  frameBtn.addEventListener('click', () => setFrame(frame === 'full' ? 'output' : 'full'));

  for (const button of viewButtons) {
    button.addEventListener('click', () => store.set({ view: button.dataset.mode }, { history: false }));
  }

  fullscreenBtn.addEventListener('click', () => {
    if (document.fullscreenElement) document.exitFullscreen();
    else root.requestFullscreen?.().catch(() => {});
  });
  document.addEventListener('fullscreenchange', () => {
    fullscreenBtn.setAttribute('aria-pressed', String(document.fullscreenElement === root));
  });

  // Split layout: dragging the top or bottom half moves that half's picture.
  function dragSplit(event) {
    const rect = box.getBoundingClientRect();
    const key = event.clientY - rect.top < rect.height / 2 ? 'top' : 'bottom';
    const [top, bottom] = splitCrops(state(), source);
    const part = key === 'top' ? top : bottom;
    const startCenter = state().split[key];
    const from = { x: event.clientX, y: event.clientY };
    let moved = false;
    const move = (e) => {
      moved = true;
      const center = {
        x: clamp(startCenter.x - ((e.clientX - from.x) / rect.width) * part.w, part.w / 2, 1 - part.w / 2),
        y: clamp(startCenter.y - ((e.clientY - from.y) / (rect.height / 2)) * part.h, part.h / 2, 1 - part.h / 2),
      };
      store.set({ split: { ...state().split, [key]: center } }, { history: false });
    };
    const up = (e) => {
      box.releasePointerCapture(e.pointerId);
      box.removeEventListener('pointermove', move);
      box.removeEventListener('pointerup', up);
      box.removeEventListener('pointercancel', up);
      if (moved) store.commit();
    };
    box.addEventListener('pointermove', move);
    box.addEventListener('pointerup', up);
    box.addEventListener('pointercancel', up);
  }

  // Output view drags the picture under a fixed frame; full-frame view drags the frame itself.
  box.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    box.setPointerCapture(event.pointerId);
    store.set({ selection: { type: 'video', id: null } }, { history: false });
    if (state().split && frame === 'output') {
      dragSplit(event);
      return;
    }
    const current = cropAt(state(), source, video.currentTime);
    const startCenter = state().keyframes ? { x: current.x + current.w / 2, y: current.y + current.h / 2 } : state().center;
    let drop = null;
    const rect = box.getBoundingClientRect();
    const from = { x: event.clientX, y: event.clientY };
    const scale = frame === 'output' ? { x: -current.w, y: -current.h } : { x: 1, y: 1 };
    let moved = false;
    box.classList.add('is-dragging');

    const move = (e) => {
      const wanted = {
        x: startCenter.x + ((e.clientX - from.x) / rect.width) * scale.x,
        y: startCenter.y + ((e.clientY - from.y) / rect.height) * scale.y,
      };
      const crop = baseCrop({ ...state(), center: wanted }, source);
      moved = true;
      drop ??= dropKeyframes('the crop was moved by hand');
      store.set({ ...drop, center: { x: crop.x + crop.w / 2, y: crop.y + crop.h / 2 } }, { history: false });
    };
    const up = (e) => {
      box.releasePointerCapture(e.pointerId);
      box.classList.remove('is-dragging');
      box.removeEventListener('pointermove', move);
      box.removeEventListener('pointerup', up);
      box.removeEventListener('pointercancel', up);
      if (moved) store.commit();
    };
    box.addEventListener('pointermove', move);
    box.addEventListener('pointerup', up);
    box.addEventListener('pointercancel', up);
  });

  new ResizeObserver(layout).observe(stage);

  store.subscribe((next, prev) => {
    if (next.output !== prev.output || next.aspect !== prev.aspect) layout();
    if (next.view !== prev.view) {
      for (const button of viewButtons) button.setAttribute('aria-pressed', String(button.dataset.mode === next.view));
      phoneFrame.dataset.view = next.view;
      stage.dataset.view = next.view;
      layout();
    }
    if (next.quality !== prev.quality) loadSource();
    // Undo/redo (or a moment pick) can move the clip away from the playhead.
    if (next.range !== prev.range && video.readyState >= 1) {
      const t = clamp(video.currentTime, next.range.start, next.range.end);
      if (t !== video.currentTime) video.currentTime = t;
    }
    dirty = true;
  });

  function seek(seconds) {
    if (!video.getAttribute('src')) return;
    const { start, end } = range();
    video.currentTime = clamp(seconds, start, end);
    dirty = true;
  }

  function play() {
    if (!video.getAttribute('src')) return;
    const { start, end } = range();
    if (video.currentTime < start || video.currentTime >= end - 0.05) video.currentTime = start;
    video.play().catch(() => {});
  }

  function pause() {
    video.pause();
  }

  video.addEventListener('pause', () => (dirty = true));
  video.addEventListener('seeked', () => (dirty = true));

  async function loadSource() {
    const token = ++sourceToken;
    const { videoId, quality } = state();
    const resume = video.getAttribute('src') ? video.currentTime : range().start;
    const wasPlaying = !video.paused;
    video.pause();
    setReady(false);
    loading.hidden = false;
    retryBtn.hidden = true;
    loadingText.textContent = 'Preparing the video…';

    try {
      await runJob(`/api/source?v=${videoId}&height=${quality}`, ({ stage: name, progress }) => {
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
    video.src = `/media/${videoId}/${quality}.mp4`;
    video.addEventListener(
      'loadedmetadata',
      () => {
        if (token !== sourceToken) return;
        source = { width: video.videoWidth, height: video.videoHeight };
        const { start, end } = range();
        video.currentTime = clamp(resume, start, end);
        for (const fn of sourceHooks) fn(source);
        layout();
        if (wasPlaying) video.play().catch(() => {});
      },
      { once: true }
    );
  }

  retryBtn.addEventListener('click', loadSource);

  video.addEventListener('loadeddata', () => {
    loading.hidden = true;
    dirty = true;
    setReady(true);
  });

  video.addEventListener('error', () => {
    if (!video.getAttribute('src')) return;
    loading.hidden = false;
    loadingText.textContent = 'Could not play the video file.';
    retryBtn.hidden = false;
  });

  const preview = {
    stage,
    phoneFrame,
    loop: true,
    seek,
    play,
    pause,
    togglePlay: () => (video.paused ? play() : pause()),
    notify,
    dropKeyframes,
    loadSource,
    getSource: () => ({ ...source }),
    setGrade(next) {
      grade = next;
      dirty = true;
    },
    setBackground(fn) {
      background = fn;
      dirty = true;
    },
    addDecoration(fn) {
      decorations.add(fn);
      dirty = true;
    },
    redraw: () => (dirty = true),
    isOutputView: () => frame === 'output',
    cropAt: (seconds) => cropAt(state(), source, seconds),
    onFrame: (fn) => frameHooks.add(fn),
    onLayout: (fn) => layoutHooks.add(fn),
    onReady: (fn) => readyHooks.add(fn),
    onSource: (fn) => sourceHooks.add(fn),
    start() {
      for (const button of viewButtons) button.setAttribute('aria-pressed', String(button.dataset.mode === state().view));
      phoneFrame.dataset.view = state().view;
      stage.dataset.view = state().view;
      setFrame('output');
      requestAnimationFrame(tick);
      loadSource();
    },
  };
  return preview;
}
