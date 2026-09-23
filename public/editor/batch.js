import { runJob, saveJobFile } from '../jobs.js';
import { autoReframe } from '../reframe.js';
import { baseCrop } from './preview.js';
import { exportFilename, exportSettings } from './publish.js';
import { runExportHooks } from './shell.js';

// Renders several picks with the editor's current look: every clip gets the same format, crop
// centre, caption style, texts and music, its own range and title. Captions come from the loaded
// captions, which cover the whole video when they came from YouTube.
export function createBatch({ store, preview, getCaptions, videoId, videoTitle }) {
  return async function batch(picks, { reframe }, signal, onUpdate) {
    const state = store.get();
    const source = preview.getSource();
    const exports = [];
    for (const [i, pick] of picks.entries()) {
      signal.throwIfAborted();
      const clip = { ...state, range: { start: pick.start, end: pick.end }, keyframes: null, meta: { ...state.meta, title: pick.title } };
      if (reframe) {
        onUpdate(`Reframing ${i + 1}/${picks.length}`);
        await runJob(`/api/source?v=${videoId}&height=360`, () => {}, { signal });
        const crop = baseCrop(clip, source);
        const keyframes = await autoReframe({ src: `/media/${videoId}/360.mp4`, start: pick.start, end: pick.end, crop: { w: crop.w, h: crop.h }, signal });
        clip.keyframes = keyframes.length ? keyframes : null;
      }
      const body = {
        videoId,
        height: clip.quality,
        start: pick.start,
        end: pick.end,
        crop: baseCrop(clip, source),
        output: clip.output,
        ...exportSettings(),
        filename: exportFilename(clip, videoTitle),
      };
      if (clip.keyframes) body.keyframes = clip.keyframes;
      const ass = getCaptions()?.assFor(clip);
      if (ass) body.ass = ass;
      await runExportHooks(body, clip);
      exports.push(body);
    }
    const job = await runJob(
      '/api/batch',
      ({ stage, progress }) => onUpdate(`${stage} ${Math.round(progress * 100)}%`),
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ exports, name: `${videoTitle} clips` }), signal }
    );
    saveJobFile(job);
  };
}
