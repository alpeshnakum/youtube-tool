import { FaceDetector, FilesetResolver } from '/vendor/mediapipe/vision_bundle.mjs';

const STEP = 0.5;
// Fractions of the source frame. Moves smaller than DEAD_ZONE are ignored so the crop does not
// breathe with detection noise; jumps bigger than SNAP are a new shot and are not eased.
const DEAD_ZONE = 0.03;
const SNAP = 0.25;
const EASE = 0.55;
// The face sits a little above the middle of the crop.
const FACE_Y = 0.4;

let detector = null;

function loadDetector() {
  detector ??= (async () => {
    const fileset = await FilesetResolver.forVisionTasks('/vendor/mediapipe/wasm');
    return FaceDetector.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: '/models/blaze_face_short_range.tflite', delegate: 'CPU' },
      runningMode: 'IMAGE',
      minDetectionConfidence: 0.5,
    });
  })();
  detector.catch(() => {
    detector = null;
  });
  return detector;
}

export async function autoReframe({ src, start, end, crop, onProgress = () => {}, signal }) {
  const faces = await loadDetector();
  let video = await openVideo(src, signal);

  try {
    const duration = Math.max(0, Math.min(end, video.duration || end) - start);
    const count = Math.floor(duration / STEP) + 1;
    const targets = [];
    let previous = null;

    for (let i = 0; i < count; i++) {
      const t = Math.min(duration, i * STEP);
      let face = null;
      try {
        await seek(video, start + t, signal);
        face = pickFace(faces.detect(video).detections, video.videoWidth, video.videoHeight, previous);
      } catch (error) {
        if (signal?.aborted) throw error;
        // Some YouTube encodes have frames Chrome refuses to decode, which kills the element;
        // a fresh one can seek past them and the sample counts as "no face".
        closeVideo(video);
        video = await openVideo(src, signal);
      }
      if (face) previous = face;
      targets.push({ t, face });
      onProgress((i + 1) / count);
    }

    return smooth(targets, crop);
  } finally {
    closeVideo(video);
  }
}

async function openVideo(src, signal) {
  const video = document.createElement('video');
  video.muted = true;
  video.preload = 'auto';
  video.playsInline = true;
  video.src = src;
  try {
    await waitFor(video, 'loadeddata', signal);
  } catch (error) {
    closeVideo(video);
    throw error;
  }
  return video;
}

function closeVideo(video) {
  video.removeAttribute('src');
  video.load();
}

function seek(video, time, signal) {
  video.currentTime = time;
  return waitFor(video, 'seeked', signal);
}

// Size × confidence, with a strong preference for staying on the face picked last time so two
// similar faces do not make the crop ping-pong.
function pickFace(detections, width, height, previous) {
  let best = null;
  let bestScore = 0;
  for (const detection of detections) {
    const box = detection.boundingBox;
    if (!box) continue;
    const w = box.width / width;
    const h = box.height / height;
    const face = { x: box.originX / width + w / 2, y: box.originY / height + h / 2, w, h };
    let score = w * h * (detection.categories?.[0]?.score ?? 0.5);
    if (previous) score *= 1 + 2 * Math.exp(-((Math.hypot(face.x - previous.x, face.y - previous.y) / 0.1) ** 2));
    if (score > bestScore) {
      best = face;
      bestScore = score;
    }
  }
  return best;
}

function smooth(targets, crop) {
  const maxX = Math.max(0, 1 - crop.w);
  const maxY = Math.max(0, 1 - crop.h);
  const clamp = (v, max) => Math.min(max, Math.max(0, v));

  let heldX = maxX / 2;
  let heldY = maxY / 2;
  const raw = targets.map(({ t, face }) => {
    if (face) {
      heldX = clamp(face.x - crop.w / 2, maxX);
      heldY = clamp(face.y - crop.h * FACE_Y, maxY);
    }
    return { t, x: heldX, y: heldY };
  });

  // A one-sample median drops single-frame false detections before easing.
  const median = (a, b, c) => a + b + c - Math.min(a, b, c) - Math.max(a, b, c);
  const filtered = raw.map((p, i) => {
    const a = raw[Math.max(0, i - 1)];
    const c = raw[Math.min(raw.length - 1, i + 1)];
    return { t: p.t, x: median(a.x, p.x, c.x), y: median(a.y, p.y, c.y) };
  });

  const follow = (current, target) => {
    const distance = Math.abs(target - current);
    if (distance < DEAD_ZONE) return current;
    if (distance > SNAP) return target;
    return current + (target - current) * EASE;
  };

  const eased = [];
  for (const p of filtered) {
    const last = eased.at(-1);
    eased.push(last ? { t: p.t, x: follow(last.x, p.x), y: follow(last.y, p.y) } : { ...p });
  }

  const round = (v) => Math.round(v * 10000) / 10000;
  const same = (a, b) => Math.abs(a.x - b.x) < 1e-4 && Math.abs(a.y - b.y) < 1e-4;
  // Holds keep their end point too, so interpolation between keyframes does not turn a hold into a slow drift.
  return eased
    .filter((p, i) => i === 0 || i === eased.length - 1 || !same(p, eased[i - 1]) || !same(p, eased[i + 1]))
    .map((p) => ({ t: round(p.t), x: round(p.x), y: round(p.y) }));
}

function waitFor(video, event, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
      return;
    }
    const done = (error) => {
      video.removeEventListener(event, onEvent);
      video.removeEventListener('error', onError);
      signal?.removeEventListener('abort', onAbort);
      if (error) reject(error);
      else resolve();
    };
    const onEvent = () => done();
    const onError = () => done(new Error('The video could not be read for auto reframe.'));
    const onAbort = () => done(signal.reason ?? new DOMException('Aborted', 'AbortError'));
    video.addEventListener(event, onEvent);
    video.addEventListener('error', onError);
    signal?.addEventListener('abort', onAbort);
  });
}
