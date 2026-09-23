import { registerTool } from './shell.js';
import { clamp, el } from './util.js';

const ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="6" cy="6" r="3" /><circle cx="6" cy="18" r="3" /><path d="M20 4L8.1 15.9M14.5 14.5L20 20M8.1 8.1L12 12" /></svg>';
// Hesitation sounds as captions write them; whisper leaves most out, YouTube's auto captions keep some.
const FILLER = /^(u+h+m*|u+m+|e+r+m+|a+h+|h+m+|mm+|uhh+|erm)[,.!?…]*$/i;

// Sorted, overlapping or touching cuts joined; cuts are clip-relative seconds.
export function mergeCuts(cuts, length) {
  const merged = [];
  for (const c of [...cuts].sort((a, b) => a.start - b.start)) {
    const cut = { start: clamp(c.start, 0, length), end: clamp(c.end, 0, length) };
    const last = merged.at(-1);
    if (last && cut.start <= last.end + 0.01) last.end = Math.max(last.end, cut.end);
    else if (cut.end - cut.start >= 0.05) merged.push(cut);
  }
  return merged;
}

export const removedSeconds = (cuts) => (cuts ?? []).reduce((sum, c) => sum + c.end - c.start, 0);

export function registerCuts() {
  registerTool({
    id: 'cuts',
    label: 'Cuts',
    order: 12,
    icon: ICON,
    mount(panel, ctx) {
      const { store, timeline, videoId } = ctx;
      const state = () => store.get();
      const length = () => state().range.end - state().range.start;
      const setCuts = (cuts, history = true) => store.set({ cuts: mergeCuts(cuts, length()) }, { history });
      const addCuts = (more) => setCuts([...(state().cuts ?? []), ...more]);

      const pause = el('select', { className: 'tx-select', ariaLabel: 'Shortest pause to remove' }, [
        ['0.4', 'Pauses over 0.4 s'],
        ['0.6', 'Pauses over 0.6 s'],
        ['1', 'Pauses over 1 s'],
      ].map(([value, textContent]) => el('option', { value, textContent, selected: value === '0.6' })));
      const pauseBtn = el('button', { type: 'button', className: 'btn btn--sm btn--ghost' }, [el('span', { className: 'spinner', ariaHidden: 'true' }), el('span', { className: 'btn__label', textContent: 'Remove pauses' })]);
      const fillerBtn = el('button', { type: 'button', className: 'btn btn--sm btn--ghost', textContent: 'Remove “um” and “uh”' });
      const clearBtn = el('button', { type: 'button', className: 'btn btn--sm btn--ghost', textContent: 'Clear cuts' });
      const summary = el('p', { className: 'ed-hint cu-summary' });
      const note = el('p', { className: 'ed-note', hidden: true });
      const words = el('div', { className: 'cu-words', ariaLabel: 'Transcript: click words to cut them' });
      const say = (text) => {
        note.textContent = text;
        note.hidden = !text;
      };

      panel.replaceChildren(
        el('h2', { className: 'ed-panel__title', textContent: 'Cuts' }),
        el('div', { className: 'tx-row' }, [pause, pauseBtn]),
        el('div', { className: 'ed-row' }, [fillerBtn, clearBtn]),
        summary,
        note,
        el('h3', { className: 'ed-sub', textContent: 'Edit by text' }),
        el('p', { className: 'ed-hint', textContent: 'Click a word to cut it (click again to keep it); Shift-click cuts everything from the last word you clicked.' }),
        words
      );

      pauseBtn.addEventListener('click', async () => {
        const { range } = state();
        pauseBtn.disabled = true;
        pauseBtn.classList.add('is-busy');
        say('');
        try {
          const response = await fetch(`/api/silences?v=${videoId}&start=${range.start}&end=${range.end}&min=${pause.value}`);
          const found = await response.json().catch(() => ({}));
          if (!response.ok) throw new Error(found.error || 'Could not find the pauses.');
          if (!found.length) say('No pauses that long in this clip.');
          else addCuts(found);
        } catch (error) {
          say(error.message);
        } finally {
          pauseBtn.disabled = false;
          pauseBtn.classList.remove('is-busy');
        }
      });

      const clipWords = () => {
        const { range } = state();
        return (ctx.captions?.getWords() ?? [])
          .filter((w) => w.end > range.start && w.start < range.end)
          .map((w) => ({ ...w, start: w.start - range.start, end: w.end - range.start }));
      };

      fillerBtn.addEventListener('click', () => {
        const fillers = clipWords().filter((w) => FILLER.test(w.text));
        if (!fillers.length) say(ctx.captions?.getWords().length ? 'No “um” or “uh” in this clip’s captions.' : 'Load or transcribe captions first.');
        else {
          say('');
          addCuts(fillers);
        }
      });
      clearBtn.addEventListener('click', () => setCuts([]));

      let anchor = null;
      const isCut = (w) => (state().cuts ?? []).some((c) => (w.start + w.end) / 2 >= c.start && (w.start + w.end) / 2 < c.end);
      function renderWords() {
        const list = clipWords();
        words.replaceChildren(
          ...(list.length
            ? list.map((w, i) => {
                const span = el('button', { type: 'button', className: `cu-word${isCut(w) ? ' is-cut' : ''}`, textContent: w.text });
                span.addEventListener('click', (event) => {
                  if (event.shiftKey && anchor !== null) {
                    const [a, b] = [Math.min(anchor, i), Math.max(anchor, i)];
                    addCuts([{ start: list[a].start, end: list[b].end }]);
                  } else if (isCut(w)) {
                    // Keep this word: cut only the parts of any cut around it.
                    setCuts((state().cuts ?? []).flatMap((c) => (c.start < w.end && c.end > w.start ? [{ start: c.start, end: w.start }, { start: w.end, end: c.end }] : [c])));
                  } else {
                    addCuts([{ start: w.start, end: w.end }]);
                  }
                  anchor = i;
                });
                return span;
              })
            : [el('p', { className: 'ed-hint', textContent: 'Load or transcribe captions to edit the clip by its words.' })])
        );
      }

      function render() {
        const cuts = state().cuts ?? [];
        const removed = removedSeconds(cuts);
        summary.textContent = cuts.length ? `${cuts.length} cut${cuts.length === 1 ? '' : 's'} · ${removed.toFixed(1)} s removed · ${(length() - removed).toFixed(1)} s left` : 'No cuts yet.';
        clearBtn.disabled = !cuts.length;
        renderWords();
      }

      const track = timeline.addTrack({
        id: 'cuts',
        label: 'Cuts',
        order: 11,
        height: 26,
        keys: ['cuts', 'range', 'selection'],
        render(lane) {
          const { cuts = [], range } = state();
          const items = cuts.map((c, i) => ({ ...c, id: String(i) }));
          track.row.hidden = !cuts.length;
          timeline.blocks(lane, items, {
            getStart: (c) => c.start,
            getEnd: (c) => c.end,
            label: () => '✂',
            className: () => 'cu-block',
            selectedId: null,
            offset: range.start,
            bounds: { min: 0, max: range.end - range.start },
            minDuration: 0.05,
            onSelect: () => {},
            onDelete: (id) => setCuts(cuts.filter((_, i) => String(i) !== id)),
            onMove: (id, start, end, { done }) => setCuts(cuts.map((c, i) => (String(i) === id ? { start, end } : c)), done),
          });
        },
      });
      track.row.title = 'Removed stretches: drag to adjust, select and press Delete to bring one back';

      store.subscribe((next, prev) => {
        if (next.cuts !== prev.cuts || next.range !== prev.range || next.captions !== prev.captions) render();
      });
      render();
    },
  });
}
