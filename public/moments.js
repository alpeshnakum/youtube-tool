import { runJob } from './jobs.js';
import { formatTime } from './time.js';

const MIN_CLIP = 15;

export const CATEGORIES = { funny: 'Funny', useful: 'Useful', quotable: 'Quotable', hook: 'Hook' };

// whisper.cpp (small) on a busy CPU runs near real time, plus the audio download.
export const transcribeMinutes = (duration) => Math.max(1, Math.ceil(duration / 60));

export async function captionInfo(videoId) {
  const response = await fetch(`/api/moments/captions?v=${encodeURIComponent(videoId)}`);
  return response.ok ? response.json() : { youtube: false, whisper: false };
}

export async function findBestMoments({ videoId, duration, categories, transcribe, onUpdate, signal }) {
  const job = await runJob('/api/moments/find', onUpdate, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ videoId, duration, categories, transcribe }),
    signal,
  });
  const response = await fetch(`/api/jobs/${job.id}/file`, { signal });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'Could not read the moments.');
  return data;
}

export function sourceNote(result) {
  const parts = [
    { youtube: 'YouTube captions', whisper: 'a whisper transcript', none: 'no captions' }[result.transcriptSource],
    `${result.commentCount.toLocaleString()} comments`,
    result.usedAi ? 'rated by the local AI' : 'ranked on signals only',
  ];
  return `From ${parts.join(', ')}.`;
}

// Category chips, the whisper option and the run button, shared by the editor panel and the home page.
export function mountFinder({ root, videoId, duration, onResult, onError }) {
  root.classList.add('finder');
  root.innerHTML = `
    <div class="finder__chips" role="group" aria-label="Moment types">
      ${Object.entries(CATEGORIES)
        .map(([key, label]) => `<button type="button" class="finder__chip" data-cat="${key}" aria-pressed="true">${label}</button>`)
        .join('')}
    </div>
    <label class="finder__opt" hidden><input type="checkbox" /> <span></span></label>
    <p class="finder__note" hidden></p>
    <button class="btn btn--sm btn--ghost finder__run" type="button">
      <span class="spinner" aria-hidden="true"></span>
      <span class="btn__label">Find best moments</span>
    </button>
  `;
  const chips = [...root.querySelectorAll('.finder__chip')];
  const option = root.querySelector('.finder__opt');
  const transcribe = option.querySelector('input');
  const note = root.querySelector('.finder__note');
  const runBtn = root.querySelector('.finder__run');
  const runLabel = runBtn.querySelector('.btn__label');
  let running = false;

  for (const chip of chips) {
    chip.addEventListener('click', () => {
      const on = chip.getAttribute('aria-pressed') !== 'true';
      if (!on && chips.filter((c) => c.getAttribute('aria-pressed') === 'true').length === 1) return;
      chip.setAttribute('aria-pressed', String(on));
    });
  }

  const showNote = (text) => {
    note.textContent = text;
    note.hidden = !text;
  };

  captionInfo(videoId)
    .then((info) => {
      if (info.youtube) return;
      if (info.whisper) {
        option.querySelector('span').textContent = `Transcribe if no captions (~${transcribeMinutes(duration)} min)`;
        option.hidden = false;
      } else {
        showNote('No captions on YouTube — picks use comments, audio and replays only.');
      }
    })
    .catch(() => {});

  async function run() {
    if (running) return;
    running = true;
    showNote('');
    runBtn.classList.add('is-busy');
    runLabel.textContent = 'Starting…';
    try {
      const result = await findBestMoments({
        videoId,
        duration,
        categories: chips.filter((c) => c.getAttribute('aria-pressed') === 'true').map((c) => c.dataset.cat),
        transcribe: !option.hidden && transcribe.checked,
        onUpdate: (job) => {
          runLabel.textContent = `${job.stage} ${Math.round((job.progress || 0) * 100)}%`;
        },
      });
      onResult(result);
    } catch (error) {
      onError(error);
    } finally {
      running = false;
      runBtn.classList.remove('is-busy');
      runLabel.textContent = 'Find again';
    }
  }

  runBtn.addEventListener('click', run);
  return { run };
}

export function mountMoments({ panel, videoId, peaks, duration, getTranscript, setRange, batch }) {
  panel.classList.add('moments');
  panel.innerHTML = `
    <div class="moments__head">
      <h2 class="ed-panel__title">Moments</h2>
      <button class="btn btn--sm btn--ghost moments__suggest" type="button" hidden>
        <span class="spinner" aria-hidden="true"></span>
        <span class="btn__label">Suggest clips</span>
      </button>
    </div>
    <p class="moments__hint" hidden></p>
    <ol class="moments__list moments__list--ai" hidden></ol>
    <h3 class="moments__sub">Best moments</h3>
    <div class="moments__finder"></div>
    <p class="moments__note" hidden></p>
    <ol class="moments__list moments__list--found" hidden></ol>
    <h3 class="moments__sub moments__sub--heat" hidden>Most replayed</h3>
    <ol class="moments__list moments__list--heat" hidden></ol>
    <div class="moments__batch" hidden>
      <h3 class="moments__sub">Batch export</h3>
      <p class="moments__hint">Tick moments to render them all with this clip’s look (format, captions style, texts, music) into one ZIP.</p>
      <label class="finder__opt"><input type="checkbox" data-b="reframe" /> <span>Auto reframe each clip</span></label>
      <div class="ed-row">
        <button class="btn btn--sm btn--primary" type="button" data-b="run" disabled>
          <span class="spinner" aria-hidden="true"></span>
          <span class="btn__label">Export 0 clips as ZIP</span>
        </button>
        <button class="btn btn--sm btn--ghost" type="button" data-b="cancel" hidden>Cancel</button>
      </div>
      <p class="moments__note" data-b="note" hidden></p>
    </div>
  `;
  const suggestBtn = panel.querySelector('.moments__suggest');
  const suggestLabel = suggestBtn.querySelector('.btn__label');
  const hint = panel.querySelector('.moments__hint');
  const aiList = panel.querySelector('.moments__list--ai');
  const heatTitle = panel.querySelector('.moments__sub--heat');
  const heatList = panel.querySelector('.moments__list--heat');
  const foundNote = panel.querySelector('.moments__note');
  const foundList = panel.querySelector('.moments__list--found');
  const batchBox = panel.querySelector('.moments__batch');
  const b = (name) => batchBox.querySelector(`[data-b="${name}"]`);
  const batchLabel = b('run').querySelector('.btn__label');
  const ticked = new Map();
  let running = null;
  let batching = null;

  const syncBatch = () => {
    batchBox.hidden = !batch;
    b('run').disabled = !ticked.size || Boolean(batching);
    if (!batching) batchLabel.textContent = `Export ${ticked.size} clip${ticked.size === 1 ? '' : 's'} as ZIP`;
  };
  const batchNote = (text) => {
    b('note').textContent = text;
    b('note').hidden = !text;
  };
  b('cancel').addEventListener('click', () => batching?.abort());
  b('run').addEventListener('click', async () => {
    batching = new AbortController();
    b('run').classList.add('is-busy');
    b('cancel').hidden = false;
    batchNote('');
    syncBatch();
    try {
      await batch([...ticked.values()].sort((x, y) => x.start - y.start), { reframe: b('reframe').checked }, batching.signal, (text) => (batchLabel.textContent = text));
      batchNote('ZIP saved.');
    } catch (error) {
      batchNote(error.name === 'AbortError' ? 'Batch export cancelled.' : error.message);
    } finally {
      batching = null;
      b('run').classList.remove('is-busy');
      b('cancel').hidden = true;
      syncBatch();
    }
  });

  const showHint = (text) => {
    hint.textContent = text;
    hint.hidden = !text;
  };

  const select = (item, pick) => {
    for (const active of panel.querySelectorAll('.moment.is-active')) active.classList.remove('is-active');
    item.classList.add('is-active');
    setRange(pick.start, pick.end);
  };

  const render = (list, picks) => {
    list.innerHTML = '';
    for (const pick of picks) {
      const li = document.createElement('li');
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'moment';
      item.innerHTML = `
        <span class="moment__top">
          <span class="moment__range mono"></span>
          <span class="moment__cat" hidden></span>
          <span class="moment__score mono"></span>
        </span>
        <span class="moment__title"></span>
        <span class="moment__reason"></span>
        <span class="moment__tags" hidden></span>
      `;
      item.querySelector('.moment__range').textContent = `${formatTime(pick.start)}–${formatTime(pick.end)}`;
      if (pick.category) {
        const cat = item.querySelector('.moment__cat');
        cat.textContent = CATEGORIES[pick.category];
        cat.dataset.cat = pick.category;
        cat.hidden = false;
      }
      if (pick.signals?.length) {
        const tags = item.querySelector('.moment__tags');
        for (const signal of pick.signals) {
          const tag = document.createElement('span');
          tag.className = 'moment__tag';
          tag.textContent = signal;
          tags.append(tag);
        }
        tags.hidden = false;
      }
      item.querySelector('.moment__score').textContent = String(pick.score);
      item.querySelector('.moment__title').textContent = pick.title;
      item.querySelector('.moment__reason').textContent = pick.reason;
      item.querySelector('.moment__reason').hidden = !pick.reason;
      item.addEventListener('click', () => select(item, pick));
      li.append(item);
      if (batch) {
        const key = `${pick.start}-${pick.end}`;
        const tick = document.createElement('input');
        tick.type = 'checkbox';
        tick.className = 'moment__tick';
        tick.setAttribute('aria-label', `Add ${pick.title} to the batch`);
        tick.checked = ticked.has(key);
        tick.addEventListener('change', () => {
          if (tick.checked) ticked.set(key, pick);
          else ticked.delete(key);
          syncBatch();
        });
        li.classList.add('has-tick');
        li.prepend(tick);
      }
      list.append(li);
    }
    list.hidden = picks.length === 0;
  };

  const showHeatmapPicks = () => {
    const best = peaks[0]?.intensity || 1;
    render(
      heatList,
      peaks.map((peak, i) => {
        // Heatmap peaks can be a few seconds wide; widen them around their middle into a usable clip.
        const middle = (peak.startSeconds + peak.endSeconds) / 2;
        const length = Math.max(MIN_CLIP, peak.endSeconds - peak.startSeconds);
        const start = Math.max(0, Math.min(middle - length / 2, duration - length));
        return {
          start,
          end: Math.min(duration, start + length),
          title: `Replay peak #${i + 1}`,
          reason: '',
          score: Math.round((peak.intensity / best) * 100),
        };
      })
    );
    heatTitle.hidden = heatList.hidden;
  };

  const loadStatus = async () => {
    const response = await fetch('/api/moments/status');
    const status = await response.json().catch(() => ({}));
    if (status.available) {
      suggestBtn.hidden = false;
      suggestBtn.title = `Picks moments from the captions with ${status.model} (runs locally, ~1 min)`;
    } else {
      showHint(`${status.reason || 'Ollama is not running.'} Run scripts/setup-ai.sh for AI picks.`);
    }
  };

  suggestBtn.addEventListener('click', async () => {
    if (running) {
      running.abort();
      return;
    }
    const transcript = (await getTranscript()) ?? [];
    if (transcript.length === 0) {
      showHint('Load or transcribe captions first — AI picks read the transcript.');
      return;
    }

    const controller = new AbortController();
    running = controller;
    showHint('');
    suggestBtn.classList.add('is-busy');
    const startedAt = Date.now();
    const tick = setInterval(() => {
      suggestLabel.textContent = `Cancel · ${Math.round((Date.now() - startedAt) / 1000)}s`;
    }, 1000);
    suggestLabel.textContent = 'Cancel · 0s';

    try {
      const response = await fetch('/api/moments/ai', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ duration, transcript, peaks, count: 5 }),
        signal: controller.signal,
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'AI picks failed.');
      render(aiList, data.picks);
      if (data.picks.length === 0) showHint('The model found no clear moments. Try again.');
    } catch (error) {
      if (!controller.signal.aborted) showHint(error.message);
    } finally {
      clearInterval(tick);
      running = null;
      suggestBtn.classList.remove('is-busy');
      suggestLabel.textContent = 'Suggest clips';
    }
  });

  mountFinder({
    root: panel.querySelector('.moments__finder'),
    videoId,
    duration,
    onResult(result) {
      render(foundList, result.picks);
      foundNote.textContent = result.picks.length ? sourceNote(result) : 'No clear moments found. Try more categories or transcribe the video.';
      foundNote.hidden = false;
    },
    onError(error) {
      foundNote.textContent = error.message;
      foundNote.hidden = false;
    },
  });

  showHeatmapPicks();
  syncBatch();
  loadStatus().catch(() => showHint('Could not check for Ollama. Run scripts/setup-ai.sh for AI picks.'));
}
