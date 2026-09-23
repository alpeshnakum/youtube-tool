import { formatTime } from './time.js';

const MIN_CLIP = 15;

export function mountMoments({ panel, peaks, duration, getTranscript, setRange }) {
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
    <h3 class="moments__sub" hidden>Most replayed</h3>
    <ol class="moments__list moments__list--heat" hidden></ol>
  `;
  const suggestBtn = panel.querySelector('.moments__suggest');
  const suggestLabel = suggestBtn.querySelector('.btn__label');
  const hint = panel.querySelector('.moments__hint');
  const aiList = panel.querySelector('.moments__list--ai');
  const heatTitle = panel.querySelector('.moments__sub');
  const heatList = panel.querySelector('.moments__list--heat');
  let running = null;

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
          <span class="moment__score mono"></span>
        </span>
        <span class="moment__title"></span>
        <span class="moment__reason"></span>
      `;
      item.querySelector('.moment__range').textContent = `${formatTime(pick.start)}–${formatTime(pick.end)}`;
      item.querySelector('.moment__score').textContent = String(pick.score);
      item.querySelector('.moment__title').textContent = pick.title;
      item.querySelector('.moment__reason').textContent = pick.reason;
      item.querySelector('.moment__reason').hidden = !pick.reason;
      item.addEventListener('click', () => select(item, pick));
      li.append(item);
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

  showHeatmapPicks();
  loadStatus().catch(() => showHint('Could not check for Ollama. Run scripts/setup-ai.sh for AI picks.'));
}
