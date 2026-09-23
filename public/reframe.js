import { FaceDetector, FaceLandmarker, FilesetResolver } from '/vendor/mediapipe/vision_bundle.mjs';

const STEP = 0.5;
// Fractions of the source frame. Moves smaller than DEAD_ZONE are ignored so the crop does not
// breathe with detection noise; jumps bigger than SNAP are a new shot and are not eased.
const DEAD_ZONE = 0.03;
const SNAP = 0.25;
const EASE = 0.55;
// The face sits a little above the middle of the crop.
const FACE_Y = 0.4;

let detector = null;
let landmarker = null;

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

function loadLandmarker() {
  landmarker ??= (async () => {
    const fileset = await FilesetResolver.forVisionTasks('/vendor/mediapipe/wasm');
    return FaceLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: '/models/face_landmarker.task', delegate: 'CPU' },
      runningMode: 'IMAGE',
      numFaces: 4,
      outputFaceBlendshapes: true,
      minFaceDetectionConfidence: 0.5,
    });
  })();
  landmarker.catch(() => {
    landmarker = null;
  });
  return landmarker;
}

// Faces every `step` seconds with how open each mouth is (the landmarker's jawOpen blendshape),
// followed across samples: a face continues the track whose last position is nearest (within
// 0.15 of the frame). Positions come from the face detector, which also finds faces the
// landmarker misses (a microphone in front of the mouth); those count as not talking.
async function faceTracks({ src, start, end, step, onProgress, signal, mouths = true }) {
  const [finder, model] = await Promise.all([loadDetector(), mouths ? loadLandmarker() : null]);
  let video = await openVideo(src, signal);
  const tracks = [];
  try {
    const duration = Math.max(0, Math.min(end, video.duration || end) - start);
    const count = Math.floor(duration / step) + 1;
    for (let i = 0; i < count; i++) {
      const t = Math.min(duration, i * step);
      let faces = [];
      try {
        await seek(video, start + t, signal);
        const width = video.videoWidth;
        const height = video.videoHeight;
        const jaws = [];
        if (model) {
          const result = model.detect(video);
          result.faceLandmarks.forEach((points, f) => {
            const nose = points[1];
            const jaw = result.faceBlendshapes[f]?.categories.find((c) => c.categoryName === 'jawOpen')?.score ?? 0;
            jaws.push({ x: nose.x, y: nose.y, jaw });
          });
        }
        faces = finder.detect(video).detections.flatMap((d) => {
          const box = d.boundingBox;
          if (!box) return [];
          const w = box.width / width;
          const h = box.height / height;
          const face = { x: box.originX / width + w / 2, y: box.originY / height + h / 2, w, h };
          const mouth = jaws.find((j) => Math.abs(j.x - face.x) < w / 2 && Math.abs(j.y - face.y) < h / 2);
          return [{ ...face, jaw: mouth?.jaw ?? null }];
        });
      } catch (error) {
        if (signal?.aborted) throw error;
        closeVideo(video);
        video = await openVideo(src, signal);
      }
      const free = new Set(tracks.filter((tr) => tr.last.t < t));
      for (const face of faces.sort((a, b) => b.w * b.h - a.w * a.h)) {
        let best = null;
        for (const tr of free) {
          const d = Math.hypot(tr.last.x - face.x, tr.last.y - face.y);
          if (d < 0.15 && (!best || d < best.d)) best = { tr, d };
        }
        const sample = { t, ...face };
        if (best) {
          best.tr.samples.push(sample);
          best.tr.last = sample;
          free.delete(best.tr);
        } else {
          tracks.push({ samples: [sample], last: sample });
        }
      }
      onProgress((i + 1) / count);
    }
    return { tracks, count, step };
  } finally {
    closeVideo(video);
  }
}

// Mouth movement of a track around time t: how much jawOpen changes between neighbouring samples
// in a 1.5 s window. Talking mouths open and close; a smile or an open mouth that stays still
// does not count.
function talking(track, t) {
  const near = track.samples.filter((s) => Math.abs(s.t - t) <= 0.75 && s.jaw !== null);
  let moved = 0;
  for (let i = 1; i < near.length; i++) moved += Math.abs(near[i].jaw - near[i - 1].jaw);
  return near.length > 1 ? moved / (near.length - 1) : 0;
}

// Like autoReframe, but the crop follows whoever is talking. The talker changes only when another
// face moves its mouth clearly more for a full second, so the crop does not flick between people
// on every pause.
export async function speakerReframe({ src, start, end, crop, onProgress = () => {}, signal }) {
  const { tracks, count, step } = await faceTracks({ src, start, end, step: 0.25, onProgress, signal });
  const targets = [];
  let current = null;
  let challenger = null;
  let since = 0;
  for (let i = 0; i < count; i++) {
    const t = i * step;
    const here = tracks.filter((tr) => tr.samples.some((s) => Math.abs(s.t - t) < step / 2));
    const scored = here.map((tr) => ({ tr, score: talking(tr, t) })).sort((a, b) => b.score - a.score);
    const top = scored[0];
    if (!current || !here.includes(current)) {
      current = top?.tr ?? null;
      challenger = null;
    } else if (top && top.tr !== current && top.score > 0.04 && top.score > talking(current, t) * 1.5) {
      if (challenger !== top.tr) {
        challenger = top.tr;
        since = t;
      } else if (t - since >= 1) {
        current = top.tr;
        challenger = null;
      }
    } else {
      challenger = null;
    }
    const face = current?.samples.find((s) => Math.abs(s.t - t) < step / 2) ?? null;
    targets.push({ t, face });
  }
  // Keyframes every 0.25 s would be dense; the 0.5 s grid of the plain reframe is plenty.
  return smooth(targets.filter((_, i) => i % 2 === 0), crop);
}

// The two people of a two-shot: of the longer-lived face tracks, the pair seen in the same frames
// most often (a cut to a wide shot of one of them makes another track of the same person, never
// seen together with the first), left one first, each at its median position and size.
export async function findTwoPeople({ src, start, end, onProgress = () => {}, signal }) {
  const { tracks } = await faceTracks({ src, start, end, step: 0.5, onProgress, signal, mouths: false });
  const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
  const long = tracks.filter((tr) => tr.samples.length >= 3).sort((a, b) => b.samples.length - a.samples.length).slice(0, 6);
  let best = null;
  for (let i = 0; i < long.length; i++) {
    const times = new Set(long[i].samples.map((s) => s.t));
    for (let j = i + 1; j < long.length; j++) {
      const together = long[j].samples.filter((s) => times.has(s.t)).length;
      if (together >= 3 && (!best || together > best.together)) best = { pair: [long[i], long[j]], together };
    }
  }
  if (!best) return null;
  return best.pair
    .map((tr) => ({ x: median(tr.samples.map((s) => s.x)), y: median(tr.samples.map((s) => s.y)), h: median(tr.samples.map((s) => s.h)) }))
    .sort((a, b) => a.x - b.x);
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
