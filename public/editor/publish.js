import { registerTool } from './shell.js';
import { el } from './util.js';

const ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12v7a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-7" /><path d="M12 3v12M7 8l5-5 5 5" /></svg>';

export const EMPTY_META = { title: '', description: '', hashtags: '' };
const DEFAULT_EXPORT = { quality: 'standard', fps: null, normalize: true };
// How exports are encoded is a preference of this browser, not part of any one project.
const EXPORT_KEY = 'editor:export';

export function exportSettings() {
  try {
    return { ...DEFAULT_EXPORT, ...JSON.parse(localStorage.getItem(EXPORT_KEY)) };
  } catch {
    return { ...DEFAULT_EXPORT };
  }
}

function saveExportSettings(settings) {
  try {
    localStorage.setItem(EXPORT_KEY, JSON.stringify(settings));
  } catch {}
}

const QUALITIES = [
  ['high', 'High · best for uploading'],
  ['standard', 'Standard'],
  ['small', 'Small file · chats and previews'],
];
const RATES = [
  ['', 'Same as the video'],
  ['30', '30 fps'],
  ['60', '60 fps'],
];

const stamp = (seconds) => {
  const s = Math.round(seconds);
  return `${Math.floor(s / 60)}.${String(s % 60).padStart(2, '0')}`;
};

// "<title> 1.13-1.36 1080x1920.mp4": the Publish title when there is one, else the video's.
export function exportFilename(state, videoTitle) {
  // The server keeps names to characters every file system accepts; shown the same way here.
  const title = (state.meta?.title || videoTitle || state.videoId).replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim();
  return `${title} ${stamp(state.range.start)}-${stamp(state.range.end)} ${state.output.width}x${state.output.height}.mp4`;
}

// navigator.clipboard needs a secure context; phones reach the app over plain http on the LAN.
async function copy(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = el('textarea', { value: text });
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.append(area);
    area.select();
    const ok = document.execCommand('copy');
    area.remove();
    return ok;
  }
}

export const uploadText = ({ title, description, hashtags }) => [title, description, hashtags].map((s) => s.trim()).filter(Boolean).join('\n\n');

export function registerPublish() {
  registerTool({
    id: 'publish',
    label: 'Publish',
    order: 60,
    icon: ICON,
    mount(panel, ctx) {
      const { store, videoId } = ctx;
      const meta = () => store.get().meta ?? EMPTY_META;

      const writeBtn = el('button', { type: 'button', className: 'btn btn--sm btn--primary pb-write' }, [
        el('span', { className: 'btn__label', textContent: 'Write title & hashtags' }),
        el('span', { className: 'spinner', ariaHidden: 'true' }),
      ]);
      const cancelBtn = el('button', { type: 'button', className: 'btn btn--sm btn--ghost', textContent: 'Cancel', hidden: true });
      const note = el('p', { className: 'ed-note', hidden: true });
      const hint = el('p', { className: 'ed-hint', textContent: 'Written by the local AI from the clip’s captions. Edit freely, then copy it into the upload form.' });
      const title = el('input', { type: 'text', className: 'tx-input pb-input', maxLength: 100, spellcheck: true });
      const description = el('textarea', { className: 'tx-input', rows: 4, maxLength: 5000, spellcheck: true });
      const hashtags = el('input', { type: 'text', className: 'tx-input pb-input', spellcheck: false, placeholder: '#shorts #topic' });
      const fields = { title, description, hashtags };
      const copyBtns = Object.keys(fields).map((key) => {
        const button = el('button', { type: 'button', className: 'cap-link', textContent: 'Copy' });
        button.dataset.copy = key;
        return button;
      });
      const copyAll = el('button', { type: 'button', className: 'btn btn--sm btn--ghost pb-copy-all', textContent: 'Copy all' });
      const label = (text, button, field) => el('div', { className: 'pb-field' }, [el('div', { className: 'pb-label' }, [el('span', { textContent: text }), button]), field]);

      const select = (options) => el('select', { className: 'tx-select' }, options.map(([value, label]) => el('option', { value, textContent: label })));
      const qualitySelect = select(QUALITIES);
      const fpsSelect = select(RATES);
      const loudness = el('input', { type: 'checkbox' });
      const fileName = el('p', { className: 'ed-hint pb-file' });
      let current = exportSettings();
      const setSettings = (patch) => {
        current = { ...current, ...patch };
        saveExportSettings(current);
      };
      qualitySelect.addEventListener('change', () => setSettings({ quality: qualitySelect.value }));
      fpsSelect.addEventListener('change', () => setSettings({ fps: fpsSelect.value ? Number(fpsSelect.value) : null }));
      loudness.addEventListener('change', () => setSettings({ normalize: loudness.checked }));

      panel.replaceChildren(
        el('h2', { className: 'ed-panel__title', textContent: 'Publish' }),
        el('div', { className: 'tx-row' }, [el('span', { textContent: 'Quality' }), qualitySelect]),
        el('div', { className: 'tx-row' }, [el('span', { textContent: 'Frames' }), fpsSelect]),
        el('label', { className: 'tx-row pb-check' }, [loudness, 'Even out the volume (−14 LUFS, like the apps)']),
        fileName,
        el('h3', { className: 'ed-sub', textContent: 'Upload text' }),
        el('div', { className: 'ed-row pb-actions' }, [writeBtn, cancelBtn]),
        note,
        hint,
        label('Title', copyBtns[0], title),
        label('Description', copyBtns[1], description),
        label('Hashtags', copyBtns[2], hashtags),
        copyAll
      );

      function render() {
        const s = current;
        qualitySelect.value = s.quality;
        fpsSelect.value = s.fps ? String(s.fps) : '';
        loudness.checked = s.normalize;
        fileName.textContent = `Saves as “${exportFilename(store.get(), ctx.videoTitle)}”`;
        const m = meta();
        for (const [key, field] of Object.entries(fields)) if (document.activeElement !== field) field.value = m[key] ?? '';
        copyAll.disabled = !uploadText(m);
      }

      for (const [key, field] of Object.entries(fields)) {
        field.addEventListener('input', () => store.set({ meta: { ...meta(), [key]: field.value } }, { history: false }));
        field.addEventListener('change', () => store.commit());
      }

      const say = (text) => {
        note.textContent = text;
        note.hidden = !text;
      };

      panel.addEventListener('click', async (event) => {
        const key = event.target.closest('[data-copy]')?.dataset.copy;
        const text = key ? meta()[key] : event.target === copyAll ? uploadText(meta()) : null;
        if (text == null) return;
        ctx.notify((await copy(text)) ? 'Copied.' : 'Could not copy; select the text and copy it by hand.');
      });

      let running = null;
      cancelBtn.addEventListener('click', () => running?.abort());
      writeBtn.addEventListener('click', async () => {
        const { range } = store.get();
        const transcript = ctx.captions?.getSegments().filter((s) => s.end > range.start && s.start < range.end);
        running = new AbortController();
        writeBtn.disabled = true;
        writeBtn.classList.add('is-busy');
        cancelBtn.hidden = false;
        say('');
        try {
          const response = await fetch('/api/moments/meta', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ videoId, start: range.start, end: range.end, ...(transcript?.length ? { transcript } : {}) }),
            signal: running.signal,
          });
          const payload = await response.json().catch(() => ({}));
          if (!response.ok) throw new Error(payload.error || 'Could not write the text.');
          store.set({ meta: { title: payload.title, description: payload.description, hashtags: payload.hashtags.join(' ') } });
        } catch (error) {
          if (error.name !== 'AbortError') say(error.message);
        } finally {
          running = null;
          writeBtn.disabled = false;
          writeBtn.classList.remove('is-busy');
          cancelBtn.hidden = true;
          syncAi();
        }
      });

      let ai = false;
      function syncAi() {
        writeBtn.disabled = !ai || Boolean(running);
        if (!ai) say('Title and hashtag writing needs Ollama: run scripts/setup-ai.sh, then start `ollama serve`.');
      }
      fetch('/api/moments/status')
        .then((r) => r.json())
        .then((status) => {
          ai = status.available;
          syncAi();
        })
        .catch(syncAi);

      store.subscribe((next, prev) => ['meta', 'range', 'output'].some((key) => next[key] !== prev[key]) && render());
      render();
    },
  });
}
