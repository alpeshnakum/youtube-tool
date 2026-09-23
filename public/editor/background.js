import { FilesetResolver, ImageSegmenter } from '/vendor/mediapipe/vision_bundle.mjs';
import { registerExportHook } from './shell.js';

export const DEFAULT_BACKGROUND = { mode: 'none', color: '#101014', blur: 0.03 };

let segmenter = null;
function loadSegmenter() {
  segmenter ??= (async () => {
    const fileset = await FilesetResolver.forVisionTasks('/vendor/mediapipe/wasm');
    return ImageSegmenter.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: '/models/selfie_segmenter.tflite', delegate: 'CPU' },
      runningMode: 'VIDEO',
      outputConfidenceMasks: true,
      outputCategoryMask: false,
    });
  })();
  segmenter.catch(() => {
    segmenter = null;
  });
  return segmenter;
}

// The preview side of background removal: MediaPipe's selfie segmenter (the model the export
// runs on LiteRT) on the drawn picture, then the person over a blurred copy or a colour.
export function mountBackground({ store, preview }) {
  const fg = document.createElement('canvas');
  const mask = document.createElement('canvas');
  let model = null;
  let stamp = 0;

  function paint(c, width, height) {
    const { background = DEFAULT_BACKGROUND } = store.get();
    if (background.mode === 'none') return;
    if (!model) {
      loadSegmenter().then((m) => {
        model = m;
        preview.redraw();
      }, () => {});
      return;
    }
    // Segmentation timestamps must grow; the video clock jumps back on loops and seeks.
    stamp += 1;
    const result = model.segmentForVideo(c.canvas, stamp);
    const confidence = result.confidenceMasks?.[0];
    if (!confidence) return;
    const w = confidence.width;
    const h = confidence.height;
    const values = confidence.getAsFloat32Array();
    mask.width = w;
    mask.height = h;
    const image = new ImageData(w, h);
    for (let i = 0; i < values.length; i++) image.data[i * 4 + 3] = Math.round(values[i] * 255);
    mask.getContext('2d').putImageData(image, 0, 0);
    result.close();

    fg.width = width;
    fg.height = height;
    const f = fg.getContext('2d');
    f.drawImage(c.canvas, 0, 0);
    f.globalCompositeOperation = 'destination-in';
    f.filter = `blur(${Math.max(0.5, width / 400)}px)`;
    f.drawImage(mask, 0, 0, width, height);
    f.globalCompositeOperation = 'source-over';
    f.filter = 'none';

    if (background.mode === 'blur') {
      // ffmpeg's two-pass boxblur of radius r is close to a Gaussian with σ ≈ 0.8 r.
      c.filter = `blur(${width * background.blur * 0.8}px)`;
      c.drawImage(c.canvas, 0, 0);
      c.filter = 'none';
    } else {
      c.fillStyle = background.color;
      c.fillRect(0, 0, width, height);
    }
    c.drawImage(fg, 0, 0);
  }

  preview.setBackground(paint);
  store.subscribe((next, prev) => next.background !== prev.background && preview.redraw());
  registerExportHook((body, state) => {
    const background = { ...DEFAULT_BACKGROUND, ...state.background };
    if (background.mode !== 'none') body.background = { mode: background.mode, color: background.color, blur: background.blur };
  });
}
