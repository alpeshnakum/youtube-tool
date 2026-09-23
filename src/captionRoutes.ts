import { readFile } from 'node:fs/promises';
import path from 'node:path';
import express, { Router } from 'express';
import { youtubeCaptions } from './captions';
import { publicJob, startJob } from './jobs';
import { toolStatus, transcribe, validateTranscribe } from './whisper';
import { TRANSLATE_TO, translateLines } from './moments';
import { makeTempDir } from './shared';
import { diarizationReady, speakerTurns } from './diarize';
import { writeFile } from 'node:fs/promises';
import { isVideoId } from './shared';
import { ClipError } from './ytdlp';

export const router = Router();

const fail = (res: express.Response, error: unknown) => {
  const status = error instanceof ClipError ? error.status : 502;
  res.status(status).json({ error: error instanceof Error ? error.message : 'Captions failed.' });
};

router.get('/api/captions/status', async (_req, res) => {
  res.json({ ...(await toolStatus()), speakers: await diarizationReady() });
});

router.post('/api/captions/speakers', (req, res) => {
  const { videoId, start, end } = req.body ?? {};
  if (!isVideoId(videoId) || !(Number(start) >= 0) || !(Number(end) > Number(start)) || end - start > 3 * 60 * 60) {
    res.status(400).json({ error: 'Invalid request.' });
    return;
  }
  const job = startJob(async (control) => {
    control.stage('Telling voices apart');
    const turns = await speakerTurns(videoId, Number(start), Number(end), control.signal);
    const tempDir = await makeTempDir('speakers');
    const file = path.join(tempDir, 'speakers.json');
    await writeFile(file, JSON.stringify(turns));
    return { file, filename: 'speakers.json', tempDir };
  });
  res.status(202).json(publicJob(job));
});

router.get('/api/captions/youtube', async (req, res) => {
  const videoId = req.query.v;
  if (!isVideoId(videoId)) {
    res.status(400).json({ error: 'Invalid video id.' });
    return;
  }
  try {
    res.json(await youtubeCaptions(videoId));
  } catch (error) {
    fail(res, error);
  }
});

router.post('/api/captions/transcribe', (req, res) => {
  try {
    const request = validateTranscribe(req.body ?? {});
    res.status(202).json(publicJob(startJob((control) => transcribe(request, control))));
  } catch (error) {
    fail(res, error);
  }
});

router.post('/api/captions/translate', (req, res) => {
  const { lines, target } = req.body ?? {};
  if (!Array.isArray(lines) || !lines.length || lines.length > 2000 || !lines.every((l) => typeof l === 'string' && l.length <= 500) || !Object.hasOwn(TRANSLATE_TO, target)) {
    res.status(400).json({ error: 'Invalid translation request.' });
    return;
  }
  const job = startJob(async (control) => {
    control.stage('Translating');
    const translated = await translateLines(lines, target, control.progress, control.signal);
    const tempDir = await makeTempDir('translate');
    const file = path.join(tempDir, 'lines.json');
    await writeFile(file, JSON.stringify(translated));
    return { file, filename: 'lines.json', tempDir };
  });
  res.status(202).json(publicJob(job));
});

// JASSUB ships as ES modules with bare imports, in the page and in its worker (where no import
// map applies), so they are rewritten to these static package paths.
const NODE_MODULES = path.resolve(process.cwd(), 'node_modules');
const JASSUB_DIST = path.join(NODE_MODULES, 'jassub/dist');
const JASSUB_DEPS: Record<string, string> = {
  'rvfc-polyfill': 'rvfc-polyfill/index.js',
  abslink: 'abslink/src/abslink.js',
  'abslink/w3c': 'abslink/adapters/w3c.js',
  'lfa-ponyfill': 'lfa-ponyfill/index.js',
};
// The one CommonJS dependency, used by JASSUB's debug overlay.
const CJS_DEPS: Record<string, string> = { throughput: 'throughput/index.js' };
const BARE_IMPORT = /((?:from|import)\s*)(['"])([^'".][^'"]*)\2/g;

router.get(/^\/vendor\/jassub-esm\/(.+\.js)$/, async (req, res, next) => {
  const file = path.join(JASSUB_DIST, path.normalize((req.params as Record<string, string>)[0]));
  if (!file.startsWith(JASSUB_DIST + path.sep)) return next();
  const source = await readFile(file, 'utf8').catch(() => null);
  if (source === null) return next();
  res.type('text/javascript').send(
    source.replace(BARE_IMPORT, (match, keyword: string, quote: string, name: string) => {
      if (JASSUB_DEPS[name]) return `${keyword}${quote}/vendor/jassub-deps/${JASSUB_DEPS[name]}${quote}`;
      if (CJS_DEPS[name]) return `${keyword}${quote}/vendor/jassub-cjs/${name}.js${quote}`;
      return match;
    })
  );
});
router.get('/vendor/jassub-cjs/:name.js', async (req, res, next) => {
  if (!Object.hasOwn(CJS_DEPS, req.params.name)) return next();
  const file = CJS_DEPS[req.params.name];
  const source = await readFile(path.join(NODE_MODULES, file), 'utf8');
  res.type('text/javascript').send(`const module = { exports: {} };\n${source}\nexport default module.exports;\n`);
});
router.use('/vendor/jassub-esm', express.static(JASSUB_DIST));
for (const name of new Set(Object.values(JASSUB_DEPS).map((p) => p.split('/')[0]))) {
  router.use(`/vendor/jassub-deps/${name}`, express.static(path.join(NODE_MODULES, name)));
}
