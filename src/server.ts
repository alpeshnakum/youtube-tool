import path from 'node:path';
import express from 'express';
import { extractVideoId, fetchHeatmap } from './youtube';
import { findPeaks } from './heatmap';
import { downloadClip } from './clip';
import { cancelJob, discardJob, getJob, publicJob, startJob } from './jobs';
import { ensureSource, serveMedia } from './media';
import { HEIGHTS, isVideoId, resetTempRoot } from './shared';
import { ClipError } from './ytdlp';
import { type ExportRequest, bestFrame, cleanPreview, renderBatch, renderExport, validateBatch, validateExport } from './export';
import { router as captionRoutes } from './captionRoutes';
import { router as momentRoutes } from './momentRoutes';
import { router as editorRoutes } from './editorRoutes';
import { fetchSuggestions, searchVideos } from './search';
import { getPreview } from './preview';
import { scanCollection, validateScan } from './scan';
import { chatActivity } from './livechat';
import { writeFile } from 'node:fs/promises';
import { makeTempDir } from './shared';

const app = express();
const PREVIEW_MAX_SECONDS = 600;

app.use(express.static(path.resolve(process.cwd(), 'public')));
app.use(express.json({ limit: '20mb' }));
app.use('/vendor/fonts/inter', express.static(path.resolve(process.cwd(), 'node_modules/@fontsource-variable/inter')));
app.use('/vendor/fonts/jetbrains-mono', express.static(path.resolve(process.cwd(), 'node_modules/@fontsource-variable/jetbrains-mono')));
app.use('/vendor/mediapipe', express.static(path.resolve(process.cwd(), 'node_modules/@mediapipe/tasks-vision')));

app.get('/api/heatmap', async (req, res) => {
  const videoId = extractVideoId(String(req.query.url ?? ''));
  if (!videoId) {
    res.status(400).json({ error: 'That does not look like a YouTube video URL.' });
    return;
  }

  try {
    const result = await fetchHeatmap(videoId);
    res.json({ ...result, peaks: findPeaks(result.heatmap, 5) });
  } catch (error) {
    res.status(502).json({ error: error instanceof Error ? error.message : 'Failed to reach YouTube.' });
  }
});

app.get('/api/suggest', async (req, res) => {
  res.json({ suggestions: await fetchSuggestions(String(req.query.q ?? '')) });
});

app.get('/api/search', async (req, res) => {
  const query = String(req.query.q ?? '').trim();
  if (!query) {
    res.status(400).json({ error: 'Type something to search for.' });
    return;
  }

  try {
    res.json({ query, results: await searchVideos(query, 12) });
  } catch (error) {
    res.status(502).json({ error: error instanceof Error ? error.message : 'Search failed.' });
  }
});

app.get('/api/preview', async (req, res) => {
  const videoId = req.query.v;
  const start = Number(req.query.start);
  const end = Number(req.query.end);

  // Only the fallback when YouTube refuses the embed; whole-video "previews" would copy the full
  // source into the preview cache.
  if (!isVideoId(videoId) || !Number.isFinite(start) || !Number.isFinite(end) || end <= start || end - start > PREVIEW_MAX_SECONDS) {
    res.status(400).json({ error: 'Invalid preview request.' });
    return;
  }

  try {
    // sendFile answers Range requests, so the browser gets a normal seekable video.
    res.sendFile(await getPreview(videoId, start, end));
  } catch (error) {
    const status = error instanceof ClipError ? error.status : 502;
    res.status(status).json({ error: error instanceof Error ? error.message : 'Preview failed.' });
  }
});

app.get('/api/clip', async (req, res) => {
  const videoId = req.query.v;
  if (!isVideoId(videoId)) {
    res.status(400).json({ error: 'Invalid video id.' });
    return;
  }

  const full = req.query.start === undefined && req.query.end === undefined;
  const start = Number(req.query.start);
  const end = Number(req.query.end);
  if (!full && (!Number.isFinite(start) || !Number.isFinite(end))) {
    res.status(400).json({ error: 'Invalid clip range.' });
    return;
  }

  const height = Number(req.query.height ?? 1080);
  if (!HEIGHTS.includes(height)) {
    res.status(400).json({ error: 'Invalid quality.' });
    return;
  }

  const range = full ? null : { startSeconds: start, endSeconds: end };
  const job = startJob((control) =>
    downloadClip(videoId, range, { maxHeight: height, audioOnly: req.query.format === 'mp3', control })
  );
  res.status(202).json(publicJob(job));
});

// Long work runs as a job the page polls; the finished file is then fetched once as a normal
// download, so the browser streams it to disk instead of holding it in memory.
app.get('/api/jobs/:id', (req, res) => {
  const job = getJob(req.params.id);
  if (!job) {
    res.status(404).json({ error: 'That job has expired. Start it again.' });
    return;
  }
  res.json(publicJob(job));
});

app.delete('/api/jobs/:id', (req, res) => {
  const job = getJob(req.params.id);
  if (!job) {
    res.status(404).json({ error: 'That job has expired.' });
    return;
  }
  cancelJob(job.id);
  res.json(publicJob(job));
});

app.get('/api/jobs/:id/file', (req, res) => {
  const job = getJob(req.params.id);
  if (!job?.result) {
    res.status(404).json({ error: job ? 'That file is not ready yet.' : 'That download has expired. Prepare it again.' });
    return;
  }
  res.download(job.result.file, job.result.filename, (error) => {
    if (!error) discardJob(req.params.id);
  });
});

app.use('/media', (req, res, next) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') return next();
  serveMedia(req, res).catch(next);
});

// The editor plays and exports from a local copy of the whole video.
app.get('/api/source', (req, res) => {
  const videoId = req.query.v;
  const height = Number(req.query.height ?? 1080);
  if (!isVideoId(videoId) || !HEIGHTS.includes(height)) {
    res.status(400).json({ error: 'Invalid source request.' });
    return;
  }
  const job = startJob(async (control) => {
    control.stage('Downloading video');
    const file = await ensureSource(videoId, height, control.progress, control.signal);
    return { file, filename: `${videoId}_${height}p.mp4` };
  });
  res.status(202).json(publicJob(job));
});

app.get('/api/clean-preview', async (req, res) => {
  const { v } = req.query;
  const start = Number(req.query.start);
  const end = Number(req.query.end);
  if (!isVideoId(v) || !(start >= 0) || !(end > start) || end - start > 600) {
    res.status(400).json({ error: 'Invalid request.' });
    return;
  }
  try {
    res.type('audio/mp4').sendFile(await cleanPreview(v, start, end));
  } catch (error) {
    const status = error instanceof ClipError ? error.status : 502;
    res.status(status).json({ error: error instanceof Error ? error.message : 'Could not clean the audio.' });
  }
});

app.get('/api/bestframe', async (req, res) => {
  const { v } = req.query;
  const height = Number(req.query.height ?? 360);
  const start = Number(req.query.start);
  const end = Number(req.query.end);
  if (!isVideoId(v) || !HEIGHTS.includes(height) || !(start >= 0) || !(end > start) || end - start > 600) {
    res.status(400).json({ error: 'Invalid frame request.' });
    return;
  }
  try {
    res.json({ time: await bestFrame(v, height, start, end) });
  } catch (error) {
    const status = error instanceof ClipError ? error.status : 502;
    res.status(status).json({ error: error instanceof Error ? error.message : 'Could not pick a frame.' });
  }
});

// Stream recordings rarely get a Most Replayed graph; their chat replay stands in for it.
app.post('/api/livechat', (req, res) => {
  const { videoId, duration } = req.body ?? {};
  if (!isVideoId(videoId) || !(Number(duration) > 0)) {
    res.status(400).json({ error: 'Invalid request.' });
    return;
  }
  const job = startJob(async (control) => {
    control.stage('Reading the chat replay');
    const activity = await chatActivity(videoId, Number(duration));
    const dir = await makeTempDir('livechat-result');
    const file = path.join(dir, 'chat.json');
    await writeFile(file, JSON.stringify({ heatmap: activity.heatmap, peaks: activity.peaks, messages: activity.messages }));
    return { file, filename: 'chat.json', tempDir: dir };
  });
  res.status(202).json(publicJob(job));
});

app.post('/api/batch', (req, res) => {
  try {
    const batch = validateBatch(req.body ?? {});
    res.status(202).json(publicJob(startJob((control) => renderBatch(batch, control))));
  } catch (error) {
    const status = error instanceof ClipError ? error.status : 400;
    res.status(status).json({ error: error instanceof Error ? error.message : 'Invalid batch.' });
  }
});

// Ranks a channel's or playlist's videos by how sharply viewers replay one part: no downloads,
// only the heatmap of each video.
app.post('/api/scan', (req, res) => {
  try {
    const { url, limit } = validateScan(req.body ?? {});
    res.status(202).json(publicJob(startJob((control) => scanCollection(url, limit, control))));
  } catch (error) {
    const status = error instanceof ClipError ? error.status : 400;
    res.status(status).json({ error: error instanceof Error ? error.message : 'Invalid scan.' });
  }
});

app.use(captionRoutes);
app.use(momentRoutes);
app.use(editorRoutes);

app.post('/api/export', (req, res) => {
  let request: ExportRequest;
  try {
    request = validateExport(req.body ?? {});
  } catch (error) {
    const status = error instanceof ClipError ? error.status : 400;
    res.status(status).json({ error: error instanceof Error ? error.message : 'Invalid export.' });
    return;
  }
  const job = startJob((control) => renderExport(request, control));
  res.status(202).json(publicJob(job));
});

const port = Number(process.env.PORT ?? 3000);
// Localhost by default: every route can start heavy downloads and renders. HOST=0.0.0.0 opens it
// to phones and other devices on the LAN.
const host = process.env.HOST ?? '127.0.0.1';

resetTempRoot().then(() => {
  app.listen(port, host, () => {
    console.log(`YouTube Heatmap Analyzer running on http://${host === '0.0.0.0' ? 'localhost' : host}:${port}`);
  });
});
