import express, { Router } from 'express';
import { assetPath, isAssetId, assetWaveform, deleteAsset, importYoutubeAudio, listAssets, readAssetSync, speechCurve, uploadAsset, videoWaveform, loudMoments, silences } from './audio';
import { filmstrip } from './filmstrip';
import { lutExists, lutPath, saveLut } from './luts';
import { imageExists, imagePath, saveImage } from './images';
import { dub, listVoices, validateDub, voiceover } from './tts';
import { publicJob, startJob } from './jobs';
import { HEIGHTS, isVideoId } from './shared';
import { extractVideoId } from './youtube';
import { ClipError } from './ytdlp';

export const router = Router();

const fail = (res: express.Response, error: unknown) => {
  const status = error instanceof ClipError ? error.status : 502;
  res.status(status).json({ error: error instanceof Error ? error.message : 'Request failed.' });
};

const seconds = (value: unknown) => Math.round(Number(value) * 100) / 100;

router.get('/api/filmstrip', async (req, res) => {
  const { v, height } = req.query;
  const start = seconds(req.query.start ?? 0);
  const end = seconds(req.query.end);
  const count = Number(req.query.count ?? 40);
  if (
    !isVideoId(v) ||
    (height !== undefined && !HEIGHTS.includes(Number(height))) ||
    !(start >= 0) ||
    !(end > start) ||
    !Number.isInteger(count) ||
    count < 1 ||
    count > 120
  ) {
    res.status(400).json({ error: 'Invalid filmstrip request.' });
    return;
  }
  try {
    const file = await filmstrip({ videoId: v, height: height === undefined ? undefined : Number(height), start, end, count });
    res.sendFile(file, { headers: { 'Cache-Control': 'public, max-age=31536000, immutable' } });
  } catch (error) {
    fail(res, error);
  }
});

router.get('/api/waveform', async (req, res) => {
  const { v, asset } = req.query;
  try {
    if (isVideoId(v)) res.json(await videoWaveform(v));
    else if (isAssetId(asset)) res.json(await assetWaveform(asset));
    else res.status(400).json({ error: 'Pass a video id or an audio asset id.' });
  } catch (error) {
    fail(res, error);
  }
});

router.get('/api/voices', async (_req, res) => {
  res.json(await listVoices());
});

router.post('/api/tts', (req, res) => {
  const { text, voice } = req.body ?? {};
  if (typeof text !== 'string' || !text.trim() || text.length > 5000 || typeof voice !== 'string') {
    res.status(400).json({ error: 'Type something to read out.' });
    return;
  }
  res.status(202).json(publicJob(startJob((control) => voiceover({ text, voice }, control))));
});

router.post('/api/dub', (req, res) => {
  try {
    const request = validateDub(req.body ?? {});
    res.status(202).json(publicJob(startJob((control) => dub(request, control))));
  } catch (error) {
    fail(res, error);
  }
});

router.get('/api/silences', async (req, res) => {
  const { v } = req.query;
  const start = Number(req.query.start);
  const end = Number(req.query.end);
  const min = Number(req.query.min ?? 0.6);
  if (!isVideoId(v) || !(start >= 0) || !(end > start) || end - start > 600 || !(min >= 0.2 && min <= 5)) {
    res.status(400).json({ error: 'Invalid request.' });
    return;
  }
  try {
    res.json(await silences(v, start, end, min));
  } catch (error) {
    fail(res, error);
  }
});

router.get('/api/loud', async (req, res) => {
  const { v } = req.query;
  const start = Number(req.query.start);
  const end = Number(req.query.end);
  if (!isVideoId(v) || !(start >= 0) || !(end > start) || end - start > 600) {
    res.status(400).json({ error: 'Invalid request.' });
    return;
  }
  try {
    res.json(await loudMoments(v, start, end));
  } catch (error) {
    fail(res, error);
  }
});

router.get('/api/speech', async (req, res) => {
  const { v } = req.query;
  const start = Number(req.query.start);
  const end = Number(req.query.end);
  if (!isVideoId(v) || !(start >= 0) || !(end > start) || end - start > 3 * 60 * 60) {
    res.status(400).json({ error: 'Invalid speech request.' });
    return;
  }
  try {
    res.json(await speechCurve(v, start, end));
  } catch (error) {
    fail(res, error);
  }
});

router.post('/api/luts', express.text({ type: () => true, limit: '20mb' }), async (req, res) => {
  try {
    res.json(await saveLut(typeof req.body === 'string' ? req.body : ''));
  } catch (error) {
    fail(res, error);
  }
});

router.get('/api/luts/:id', (req, res) => {
  if (!lutExists(req.params.id)) {
    res.status(404).json({ error: 'That LUT was not found.' });
    return;
  }
  res.type('text/plain').sendFile(lutPath(req.params.id));
});

router.post('/api/images', express.raw({ type: () => true, limit: '6mb' }), async (req, res) => {
  try {
    res.json(await saveImage(Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0)));
  } catch (error) {
    fail(res, error);
  }
});

router.get('/api/images/:id', (req, res) => {
  if (!imageExists(req.params.id)) {
    res.status(404).json({ error: 'That image was not found.' });
    return;
  }
  res.sendFile(imagePath(req.params.id), { headers: { 'Cache-Control': 'public, max-age=31536000, immutable' } });
});

router.post('/api/audio/upload', async (req, res) => {
  try {
    res.json(await uploadAsset(req));
  } catch (error) {
    // Stop reading an oversized or rejected body; the socket closes once the error is sent.
    if (!req.complete) {
      res.set('Connection', 'close');
      res.on('finish', () => req.destroy());
    }
    fail(res, error);
  }
});

router.post('/api/audio/youtube', (req, res) => {
  const { url, videoId } = req.body ?? {};
  const id = typeof videoId === 'string' ? videoId : typeof url === 'string' ? extractVideoId(url) : null;
  if (!isVideoId(id)) {
    res.status(400).json({ error: 'Enter a YouTube link or video id.' });
    return;
  }
  res.status(202).json(publicJob(startJob((control) => importYoutubeAudio(id, control))));
});

router.get('/api/audio/assets', async (_req, res) => {
  res.json(await listAssets());
});

router.get('/api/audio/assets/:id', (req, res) => {
  const { id } = req.params;
  if (!readAssetSync(id)) {
    res.status(404).json({ error: 'That audio file was not found.' });
    return;
  }
  res.type('audio/mp4').sendFile(assetPath(id));
});

router.delete('/api/audio/assets/:id', async (req, res) => {
  const { id } = req.params;
  if (!readAssetSync(id)) {
    res.status(404).json({ error: 'That audio file was not found.' });
    return;
  }
  await deleteAsset(id);
  res.sendStatus(204);
});
