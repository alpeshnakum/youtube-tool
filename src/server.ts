import path from 'node:path';
import { rm } from 'node:fs/promises';
import express from 'express';
import { extractVideoId, fetchHeatmap } from './youtube';
import { findPeaks } from './heatmap';
import { ClipError, downloadClip } from './clip';
import { fetchSuggestions, searchVideos } from './search';
import { getPreview } from './preview';

const app = express();

app.use(express.static(path.resolve(process.cwd(), 'public')));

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
  const videoId = String(req.query.v ?? '');
  const start = Number(req.query.start);
  const end = Number(req.query.end);

  if (!/^[A-Za-z0-9_-]{11}$/.test(videoId) || !Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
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
  const videoId = String(req.query.v ?? '');
  if (!/^[A-Za-z0-9_-]{11}$/.test(videoId)) {
    res.status(400).json({ error: 'Invalid video id.' });
    return;
  }

  const start = Number(req.query.start);
  const end = Number(req.query.end);
  if (!Number.isFinite(start) || !Number.isFinite(end)) {
    res.status(400).json({ error: 'Invalid clip range.' });
    return;
  }

  try {
    const clip = await downloadClip(videoId, start, end);
    res.download(clip.file, clip.filename, () => {
      void rm(clip.dir, { recursive: true, force: true });
    });
  } catch (error) {
    const status = error instanceof ClipError ? error.status : 502;
    res.status(status).json({ error: error instanceof Error ? error.message : 'Clip download failed.' });
  }
});

const port = Number(process.env.PORT ?? 3000);

app.listen(port, () => {
  console.log(`YouTube Heatmap Analyzer running on http://localhost:${port}`);
});
