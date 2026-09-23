import { Router } from 'express';
import { type Peak, type Segment, ollamaStatus, suggestMoments } from './moments';
import { findCuts } from './scenes';
import { HEIGHTS, isVideoId } from './shared';
import { ClipError } from './ytdlp';

export const router = Router();

router.get('/api/scenes', async (req, res) => {
  const videoId = req.query.v;
  const height = Number(req.query.height ?? 1080);
  const start = Number(req.query.start);
  const end = Number(req.query.end);
  if (!isVideoId(videoId) || !HEIGHTS.includes(height) || !Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start) {
    res.status(400).json({ error: 'Invalid scene request.' });
    return;
  }

  try {
    res.json({ cuts: await findCuts(videoId, height, start, end) });
  } catch (error) {
    const status = error instanceof ClipError ? error.status : 502;
    res.status(status).json({ error: error instanceof Error ? error.message : 'Scene detection failed.' });
  }
});

router.get('/api/moments/status', async (_req, res) => {
  res.json(await ollamaStatus());
});

router.post('/api/moments/ai', async (req, res) => {
  const { duration, transcript, peaks = [], count = 5 } = req.body ?? {};
  if (!Number.isFinite(duration) || duration <= 0 || !Array.isArray(transcript) || !Array.isArray(peaks)) {
    res.status(400).json({ error: 'Invalid moments request.' });
    return;
  }
  const segments: Segment[] = transcript.filter(
    (s: Segment) => s && Number.isFinite(s.start) && Number.isFinite(s.end) && typeof s.text === 'string' && s.text.trim()
  );
  if (segments.length === 0) {
    res.status(400).json({ error: 'Load or transcribe captions first.' });
    return;
  }
  const regions: Peak[] = peaks.filter(
    (p: Peak) => p && Number.isFinite(p.startSeconds) && Number.isFinite(p.endSeconds) && Number.isFinite(p.intensity)
  );

  const abort = new AbortController();
  res.on('close', () => abort.abort());
  try {
    const picks = await suggestMoments(duration, segments, regions, Math.max(1, Math.min(10, Math.round(Number(count) || 5))), abort.signal);
    res.json({ picks });
  } catch (error) {
    if (abort.signal.aborted) return;
    const status = error instanceof ClipError ? error.status : 502;
    res.status(status).json({ error: error instanceof Error ? error.message : 'AI picks failed.' });
  }
});
