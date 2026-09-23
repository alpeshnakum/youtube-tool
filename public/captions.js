import { runJob } from './jobs.js';
import { parseTime } from './time.js';

// Same TTFs are loaded by JASSUB here and by libass on export (fontsdir=public/fonts), so the
// preview and the burned-in result pick identical glyphs.
const FONTS = [
  { name: 'Montserrat Black', label: 'Montserrat Black', bold: 0, scripts: ['latin'] },
  { name: 'Montserrat ExtraBold', label: 'Montserrat ExtraBold', bold: 0, scripts: ['latin'] },
  { name: 'Inter', label: 'Inter Bold', bold: 1, scripts: ['latin'] },
  { name: 'Poppins', label: 'Poppins Bold', bold: 1, scripts: ['latin', 'deva'] },
  { name: 'Poppins Black', label: 'Poppins Black', bold: 0, scripts: ['latin', 'deva'] },
  { name: 'Bebas Neue', label: 'Bebas Neue', bold: 0, scripts: ['latin'] },
  { name: 'Anton', label: 'Anton', bold: 0, scripts: ['latin'] },
  { name: 'Hind', label: 'Hind Bold (Hindi)', bold: 1, scripts: ['latin', 'deva'] },
  { name: 'Lateef', label: 'Lateef Bold (Urdu)', bold: 1, scripts: ['latin', 'arab'] },
];
// JASSUB has no per-character font fallback (only its default font) while ffmpeg falls back to
// system fonts, so words in these scripts switch font explicitly when the style font lacks them.
const SCRIPTS = [
  { id: 'deva', pattern: /[\u0900-\u097F]/, font: FONTS[7] },
  // Lateef's tall line metrics leave its letters small at a given size; 1.7× brings the letter
  // bodies level with Hind's and close to Inter's x-height.
  { id: 'arab', pattern: /[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]/, font: FONTS[8], scale: 1.7 },
  // YouTube captions mark lyrics with \u266A/\u266B, which only Inter has.
  { id: 'notes', pattern: /[\u266A\u266B]/, font: FONTS[2] },
];
const FONT_FILES = [
  'Montserrat-Black.ttf',
  'Montserrat-ExtraBold.ttf',
  'Inter-Bold.ttf',
  'Poppins-Bold.ttf',
  'Poppins-Black.ttf',
  'BebasNeue-Regular.ttf',
  'Anton-Regular.ttf',
  'Hind-Bold.ttf',
  'Lateef-Bold.ttf',
];

const LANGUAGES = [
  ['auto', 'Detect language'],
  ['en', 'English'],
  ['hi', 'Hindi'],
  ['ur', 'Urdu'],
  ['pa', 'Punjabi'],
  ['bn', 'Bengali'],
  ['ta', 'Tamil'],
  ['te', 'Telugu'],
  ['mr', 'Marathi'],
  ['es', 'Spanish'],
  ['pt', 'Portuguese'],
  ['fr', 'French'],
  ['de', 'German'],
  ['ar', 'Arabic'],
  ['ru', 'Russian'],
  ['ja', 'Japanese'],
  ['ko', 'Korean'],
];

const ANIMATIONS = [
  ['none', 'None'],
  ['fade', 'Fade'],
  ['pop', 'Pop'],
  ['karaoke', 'Karaoke highlight'],
  ['reveal', 'Word by word'],
];

const BASE_STYLE = {
  font: 'Inter',
  size: 4.5,
  color: '#ffffff',
  highlight: '#ffd43b',
  outline: '#000000',
  outlineWidth: 3,
  box: false,
  boxColor: '#000000',
  boxOpacity: 60,
  position: 'bottom',
  offset: 18,
  uppercase: false,
  maxWords: 7,
  animation: 'none',
};

const PRESETS = [
  { id: 'classic', label: 'Classic', style: {} },
  {
    id: 'bold-pop',
    label: 'Bold Pop',
    style: { font: 'Montserrat Black', size: 7, outlineWidth: 6, position: 'middle', offset: 12, uppercase: true, maxWords: 3, animation: 'pop' },
  },
  {
    id: 'karaoke',
    label: 'Karaoke',
    style: { font: 'Poppins Black', size: 5.5, outlineWidth: 5, maxWords: 4, animation: 'karaoke' },
  },
  {
    id: 'word',
    label: 'Word by word',
    style: { font: 'Anton', size: 8, highlight: '#4ade80', outlineWidth: 6, position: 'middle', offset: 10, uppercase: true, maxWords: 3, animation: 'reveal' },
  },
  {
    id: 'boxed',
    label: 'Boxed lyrics',
    style: { font: 'Poppins', size: 4.2, outlineWidth: 2, box: true, boxOpacity: 65, offset: 14, maxWords: 8, animation: 'fade' },
  },
];

const DEFAULT_OFFSET = { top: 12, middle: 0, bottom: 18 };

const el = (tag, props = {}, children = []) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};

const clock = (seconds) => {
  const s = Math.max(0, seconds);
  const m = Math.floor(s / 60);
  return `${m}:${(s - m * 60).toFixed(2).padStart(5, '0')}`;
};

/* ---------- ASS ---------- */

const hex2 = (n) => Math.round(n).toString(16).padStart(2, '0').toUpperCase();

function assColor(hex, alpha = 0) {
  const [r, g, b] = [1, 3, 5].map((i) => hex.slice(i, i + 2).toUpperCase());
  return `&H${hex2(alpha)}${b}${g}${r}&`;
}

function assTime(seconds) {
  const cs = Math.max(0, Math.round(seconds * 100));
  const h = Math.floor(cs / 360000);
  const m = Math.floor((cs % 360000) / 6000);
  const s = Math.floor((cs % 6000) / 100);
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs % 100).padStart(2, '0')}`;
}

const assText = (text) => text.replace(/\\/g, '\u29F5').replace(/\{/g, '(').replace(/\}/g, ')');

function scriptFont(text, font, size) {
  const script = SCRIPTS.find((s) => !font.scripts.includes(s.id) && s.pattern.test(text));
  if (!script) return text;
  const scaled = Math.round(size * (script.scale ?? 1));
  return `{\\fn${script.font.name}\\b${script.font.bold}\\fs${scaled}}${text}{\\fn${font.name}\\b${font.bold}\\fs${size}}`;
}

// Word timings survive text edits only while the word count still matches; otherwise the
// segment's time is shared out by word length.
function wordsOf(segment) {
  const tokens = segment.text.split(/\s+/).filter(Boolean);
  if (segment.words?.length === tokens.length) return segment.words.map((w, i) => ({ ...w, text: tokens[i] }));
  const total = tokens.reduce((n, t) => n + t.length, 0) || 1;
  const span = segment.end - segment.start;
  let cursor = segment.start;
  return tokens.map((text) => {
    const start = cursor;
    cursor += (span * text.length) / total;
    return { start, end: cursor, text };
  });
}

function toLines(segments, maxWords) {
  const lines = [];
  for (const segment of segments) {
    const words = wordsOf(segment);
    for (let i = 0; i < words.length; i += maxWords) {
      const chunk = words.slice(i, i + maxWords);
      const next = words[i + maxWords];
      lines.push({ start: chunk[0].start, end: next ? next.start : segment.end, words: chunk });
    }
  }
  lines.sort((a, b) => a.start - b.start);
  lines.forEach((line, i) => {
    const next = lines[i + 1];
    if (next && line.end > next.start) line.end = next.start;
    line.end = Math.max(line.end, line.start + 0.05);
  });
  return lines;
}

function buildAss(segments, style, range, output) {
  const { width, height } = output;
  const font = FONTS.find((f) => f.name === style.font) ?? FONTS[2];
  const fontSize = Math.round((height * style.size) / 100);
  const unit = height / 1000;
  const boxAlpha = 255 * (1 - style.boxOpacity / 100);
  const karaoke = style.animation === 'karaoke';
  // Karaoke paints sung words in PrimaryColour and the rest in SecondaryColour.
  const primary = assColor(karaoke ? style.highlight : style.color);
  const secondary = assColor(karaoke ? style.color : style.highlight);
  const outlineColour = style.box ? assColor(style.boxColor, boxAlpha) : assColor(style.outline);
  const borderStyle = style.box ? 3 : 1;
  const outline = style.box ? Math.round(fontSize * 0.25) : (style.outlineWidth * unit).toFixed(1);
  const margin = Math.round(width * 0.08);

  const [align, y] = {
    top: [8, (height * style.offset) / 100],
    middle: [5, height / 2 + (height * style.offset) / 100],
    bottom: [2, height * (1 - style.offset / 100)],
  }[style.position];
  const place = `\\an${align}\\pos(${Math.round(width / 2)},${Math.round(y)})`;
  const shown = `\\1a&H00&\\3a&H${hex2(style.box ? boxAlpha : 0)}&`;
  const hidden = '\\1a&HFF&\\3a&HFF&';

  const events = [];
  for (const line of toLines(segments, style.maxWords)) {
    if (line.end <= range.start || line.start >= range.end) continue;
    const start = Math.max(line.start, range.start);
    const end = Math.min(line.end, range.end);
    const ms = (t) => Math.max(0, Math.round((t - start) * 1000));
    const words = line.words.map((w) => ({ ...w, text: scriptFont(assText(style.uppercase ? w.text.toLocaleUpperCase() : w.text), font, fontSize) }));

    let tags = place;
    let body;
    if (style.animation === 'fade') tags += '\\fad(120,120)';
    if (style.animation === 'pop') tags += '\\fscx60\\fscy60\\t(0,90,\\fscx108\\fscy108)\\t(90,170,\\fscx100\\fscy100)';

    if (karaoke) {
      let cursor = 0;
      body = words
        .map((w) => {
          const from = ms(w.start) / 10;
          const to = Math.max(from, ms(w.end) / 10);
          const gap = Math.round(from - cursor);
          cursor = Math.max(cursor, from) + Math.round(to - from);
          return `${gap > 0 ? `{\\k${gap}}` : ''}{\\k${Math.round(to - from)}}${w.text}`;
        })
        .join(' ');
    } else if (style.animation === 'reveal') {
      const text = assColor(style.color);
      const hl = assColor(style.highlight);
      body = words
        .map((w) => {
          const on = ms(w.start);
          const off = Math.max(on + 1, ms(w.end));
          return `{${hidden}\\1c${hl}\\t(${on},${on + 1},${shown})\\t(${off},${off + 1},\\1c${text})}${w.text}`;
        })
        .join(' ');
    } else {
      body = words.map((w) => w.text).join(' ');
    }

    events.push(`Dialogue: 0,${assTime(start - range.start)},${assTime(end - range.start)},Caption,,0,0,0,,{${tags}}${body}`);
  }
  if (!events.length) return null;

  return [
    '[Script Info]',
    'ScriptType: v4.00+',
    `PlayResX: ${width}`,
    `PlayResY: ${height}`,
    'WrapStyle: 0',
    'ScaledBorderAndShadow: yes',
    'YCbCr Matrix: None',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: Caption,${font.name},${fontSize},${primary},${secondary},${outlineColour},&H80000000&,${font.bold ? -1 : 0},0,0,0,100,100,0,0,${borderStyle},${outline},0,2,${margin},${margin},0,1`,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    ...events,
    '',
  ].join('\n');
}

/* ---------- panel ---------- */

export function mountCaptions(ctx) {
  const { panel, overlay, video, videoId } = ctx;
  let segments = [];
  let style = { ...BASE_STYLE };
  let presetId = 'classic';
  let renderer = null;
  let rendererLoading = null;
  let ass = null;
  let assKey = '';
  let lastTime = -1;
  let activeIndex = -1;
  let busy = false;

  const status = el('p', { className: 'cap-note', hidden: true });
  const setStatus = (text) => {
    status.textContent = text;
    status.hidden = !text;
  };

  const youtubeBtn = el('button', { type: 'button', className: 'btn btn--sm btn--ghost', textContent: 'YouTube captions' });
  const language = el(
    'select',
    { className: 'cap-select', ariaLabel: 'Spoken language' },
    LANGUAGES.map(([value, label]) => el('option', { value, textContent: label }))
  );
  const transcribeBtn = el('button', { type: 'button', className: 'btn btn--sm btn--edit', textContent: 'Transcribe', disabled: true });
  const vocals = el('input', { type: 'checkbox' });
  const vocalsLabel = el('label', { className: 'cap-check', hidden: true }, [vocals, 'Song — isolate vocals first']);
  const setupHint = el('p', { className: 'cap-hint', hidden: true, textContent: 'Transcription needs whisper.cpp: run scripts/setup-captions.sh.' });

  const presetRow = el(
    'div',
    { className: 'cap-presets' },
    PRESETS.map((p) =>
      el('button', { type: 'button', className: 'chip', textContent: p.label, onclick: () => applyPreset(p.id) })
    )
  );
  presetRow.children[0].setAttribute('aria-pressed', 'true');

  const controls = {};
  const control = (key, label, input) => {
    controls[key] = input;
    input.addEventListener('input', () => {
      const value = input.type === 'checkbox' ? input.checked : input.type === 'range' || input.type === 'number' ? Number(input.value) : input.value;
      if (key === 'maxWords' && !(value >= 1)) return;
      style[key] = value;
      if (key === 'position') {
        style.offset = DEFAULT_OFFSET[value];
        syncControls();
      }
      presetId = null;
      markPreset();
      refresh();
    });
    return el('label', { className: `cap-field${input.type === 'checkbox' ? ' cap-field--check' : ''}` }, [
      el('span', { textContent: label }),
      input,
    ]);
  };
  const range = (min, max, step) => el('input', { type: 'range', min, max, step });
  const color = () => el('input', { type: 'color' });
  const select = (options) =>
    el(
      'select',
      {},
      options.map(([value, label]) => el('option', { value, textContent: label }))
    );

  const styleGrid = el('div', { className: 'cap-grid' }, [
    control('font', 'Font', select(FONTS.map((f) => [f.name, f.label]))),
    control('animation', 'Animation', select(ANIMATIONS)),
    control('size', 'Size', range(2, 12, 0.1)),
    control('maxWords', 'Words / line', el('input', { type: 'number', min: 1, max: 20, step: 1 })),
    control('color', 'Text', color()),
    control('highlight', 'Highlight', color()),
    control('outline', 'Outline', color()),
    control('outlineWidth', 'Outline width', range(0, 12, 0.5)),
    control('box', 'Box', el('input', { type: 'checkbox' })),
    control('boxColor', 'Box colour', color()),
    control('boxOpacity', 'Box opacity', range(0, 100, 5)),
    control('uppercase', 'Uppercase', el('input', { type: 'checkbox' })),
    control('position', 'Position', select([['top', 'Top'], ['middle', 'Middle'], ['bottom', 'Bottom']])),
    control('offset', 'Offset', range(0, 45, 1)),
  ]);

  const count = el('span', { className: 'cap-count' });
  const addBtn = el('button', { type: 'button', className: 'btn btn--sm btn--ghost', textContent: 'Add at playhead' });
  const clearBtn = el('button', { type: 'button', className: 'btn btn--sm btn--ghost', textContent: 'Clear' });
  const list = el('ol', { className: 'cap-list' });
  const empty = el('p', { className: 'cap-hint', textContent: 'No captions yet. Load them from YouTube or transcribe the selected range.' });

  panel.replaceChildren(
    el('h2', { className: 'ed-panel__title', textContent: 'Captions' }),
    el('div', { className: 'cap-row' }, [youtubeBtn]),
    el('div', { className: 'cap-row' }, [language, transcribeBtn]),
    vocalsLabel,
    setupHint,
    status,
    el('details', { className: 'cap-style' }, [el('summary', { textContent: 'Style' }), presetRow, styleGrid]),
    el('div', { className: 'cap-row cap-row--list' }, [count, addBtn, clearBtn]),
    empty,
    list
  );

  function syncControls() {
    for (const [key, input] of Object.entries(controls)) {
      if (input.type === 'checkbox') input.checked = style[key];
      else input.value = style[key];
    }
    const middle = style.position === 'middle';
    controls.offset.min = middle ? -30 : 0;
    controls.offset.max = middle ? 30 : 45;
    controls.offset.value = style.offset;
    for (const key of ['boxColor', 'boxOpacity']) controls[key].disabled = !style.box;
    controls.outlineWidth.disabled = style.box;
  }

  function markPreset() {
    PRESETS.forEach((p, i) => presetRow.children[i].setAttribute('aria-pressed', String(p.id === presetId)));
  }

  function applyPreset(id) {
    presetId = id;
    style = { ...BASE_STYLE, ...PRESETS.find((p) => p.id === id).style };
    syncControls();
    markPreset();
    refresh();
  }

  /* ---------- list ---------- */

  function renderList() {
    count.textContent = `${segments.length} caption${segments.length === 1 ? '' : 's'}`;
    empty.hidden = segments.length > 0;
    clearBtn.disabled = !segments.length;
    activeIndex = -1;
    list.replaceChildren(...segments.map((segment, i) => row(segment, i)));
  }

  function timeInput(segment, key, label) {
    const input = el('input', { className: 'cap-time', value: clock(segment[key]), ariaLabel: label, inputMode: 'decimal' });
    input.addEventListener('change', () => {
      const value = parseTime(input.value);
      const ok = Number.isFinite(value) && (key === 'start' ? value < segment.end : value > segment.start);
      if (ok) {
        segment[key] = value;
        // Word timings outside the new bounds would render at the wrong moment.
        if (segment.words && (segment.words[0].start < segment.start || segment.words.at(-1).end > segment.end)) delete segment.words;
        segments.sort((a, b) => a.start - b.start);
        renderList();
        refresh();
      } else {
        input.value = clock(segment[key]);
      }
    });
    return input;
  }

  function row(segment, i) {
    const text = el('textarea', { className: 'cap-text', value: segment.text, rows: 2, ariaLabel: `Caption ${i + 1} text` });
    text.addEventListener('input', () => {
      segment.text = text.value.replace(/\s+/g, ' ').trim();
      refresh();
    });
    const action = (label, title, onclick, disabled = false) =>
      el('button', { type: 'button', className: 'cap-act', textContent: label, title, ariaLabel: title, onclick, disabled });

    const item = el('li', { className: 'cap-item' }, [
      el('div', { className: 'cap-item__times' }, [timeInput(segment, 'start', 'Start'), el('span', { textContent: '–' }), timeInput(segment, 'end', 'End')]),
      text,
      el('div', { className: 'cap-item__acts' }, [
        action('Split', 'Split at playhead', () => split(i)),
        action('Merge', 'Merge with next', () => merge(i), i === segments.length - 1),
        action('Delete', 'Delete caption', () => remove(i)),
      ]),
    ]);
    item.addEventListener('click', (event) => {
      if (event.target.closest('button, input, textarea')) return;
      video.currentTime = segment.start;
    });
    text.addEventListener('focus', () => {
      if (video.paused) video.currentTime = segment.start;
    });
    return item;
  }

  function split(i) {
    const segment = segments[i];
    const t = video.currentTime;
    if (!(t > segment.start + 0.05 && t < segment.end - 0.05)) {
      setStatus('Move the playhead inside that caption to split it.');
      return;
    }
    const words = wordsOf(segment);
    let cut = words.findIndex((w) => (w.start + w.end) / 2 >= t);
    if (cut <= 0) cut = Math.min(1, words.length - 1);
    if (cut <= 0) {
      setStatus('A one-word caption cannot be split.');
      return;
    }
    const make = (part, start, end) => ({ start, end, text: part.map((w) => w.text).join(' '), words: part });
    segments.splice(i, 1, make(words.slice(0, cut), segment.start, t), make(words.slice(cut), t, segment.end));
    setStatus('');
    renderList();
    refresh();
  }

  function merge(i) {
    const [a, b] = [segments[i], segments[i + 1]];
    segments.splice(i, 2, {
      start: a.start,
      end: Math.max(a.end, b.end),
      text: `${a.text} ${b.text}`,
      words: [...wordsOf(a), ...wordsOf(b)],
    });
    renderList();
    refresh();
  }

  function remove(i) {
    segments.splice(i, 1);
    renderList();
    refresh();
  }

  addBtn.addEventListener('click', () => {
    const t = video.currentTime;
    const next = segments.find((s) => s.start > t);
    segments.push({ start: t, end: Math.max(t + 0.3, Math.min(t + 2, next?.start ?? Infinity)), text: 'New caption' });
    segments.sort((a, b) => a.start - b.start);
    renderList();
    refresh();
    list.children[segments.findIndex((s) => s.start === t)]?.querySelector('textarea')?.select();
  });

  clearBtn.addEventListener('click', () => {
    if (!confirm('Remove all captions?')) return;
    segments = [];
    renderList();
    refresh();
  });

  function load(result, label) {
    segments = result.segments.map((s) => ({ ...s }));
    renderList();
    refresh();
    const words = segments.reduce((n, s) => n + s.text.split(/\s+/).filter(Boolean).length, 0);
    setStatus(`${label}: ${segments.length} captions, ${words} words (${result.language}).`);
  }

  function setBusy(value) {
    busy = value;
    youtubeBtn.disabled = value;
    transcribeBtn.disabled = value || transcribeBtn.dataset.unavailable === 'true';
  }

  const replaceOk = () => !segments.length || confirm('Replace the current captions?');

  youtubeBtn.addEventListener('click', async () => {
    if (busy || !replaceOk()) return;
    setBusy(true);
    setStatus('Fetching YouTube captions…');
    try {
      const response = await fetch(`/api/captions/youtube?v=${encodeURIComponent(videoId)}`);
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.error || 'Could not load captions.');
      load(payload, `YouTube ${payload.kind === 'auto' ? 'auto captions' : 'captions'}`);
    } catch (error) {
      setStatus(error.message);
    } finally {
      setBusy(false);
    }
  });

  transcribeBtn.addEventListener('click', async () => {
    if (busy || !replaceOk()) return;
    const { start, end } = ctx.getRange();
    setBusy(true);
    setStatus('Starting…');
    try {
      const job = await runJob(
        '/api/captions/transcribe',
        ({ stage, progress }) => setStatus(`${stage} ${Math.round(progress * 100)}%`),
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ videoId, start, end, language: language.value, separateVocals: !vocalsLabel.hidden && vocals.checked }),
        }
      );
      const response = await fetch(`/api/jobs/${job.id}/file`);
      if (!response.ok) throw new Error('The transcript expired. Transcribe again.');
      load(await response.json(), 'Transcribed');
    } catch (error) {
      setStatus(error.message || 'Transcription failed.');
    } finally {
      setBusy(false);
    }
  });

  fetch('/api/captions/status')
    .then((r) => r.json())
    .then((tools) => {
      transcribeBtn.dataset.unavailable = String(!tools.whisper);
      transcribeBtn.disabled = busy || !tools.whisper;
      setupHint.hidden = tools.whisper;
      vocalsLabel.hidden = !tools.demucs;
    })
    .catch(() => {});

  /* ---------- preview ---------- */

  // Created once: JASSUB takes the canvas over with transferControlToOffscreen.
  function ensureRenderer() {
    rendererLoading ??= (async () => {
      try {
        const { default: JASSUB } = await import('/vendor/jassub-esm/jassub.js');
        const instance = new JASSUB({
          canvas: overlay,
          subContent: ass ?? '',
          fonts: FONT_FILES.map((f) => `/fonts/${f}`),
          queryFonts: false,
        });
        await instance.ready;
        renderer = instance;
        assKey = '';
        refresh();
      } catch (error) {
        setStatus(`Caption preview is unavailable: ${error.message}`);
      }
    })();
  }

  let refreshTimer = 0;
  function refresh() {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(update, 60);
  }

  function update() {
    const range = ctx.getRange();
    const output = ctx.getOutput();
    ass = segments.length ? buildAss(segments, style, range, output) : null;
    if (!ass) {
      if (renderer && assKey !== '') {
        renderer.renderer.freeTrack();
        render(true);
      }
      assKey = '';
      return;
    }
    if (!renderer) {
      ensureRenderer();
      return;
    }
    if (ass !== assKey) {
      assKey = ass;
      renderer.renderer.setTrack(ass);
    }
    render(true);
  }

  function render(repaint = false) {
    if (!renderer || !ctx.isOutputView()) return;
    const { width, height } = ctx.getOutput();
    const t = video.currentTime - ctx.getRange().start;
    lastTime = video.currentTime;
    renderer.manualRender({ mediaTime: t, width, height, expectedDisplayTime: performance.now() }, repaint);
  }

  function highlightRow() {
    const t = video.currentTime;
    const index = segments.findIndex((s) => t >= s.start && t < s.end);
    if (index === activeIndex) return;
    list.children[activeIndex]?.classList.remove('is-active');
    list.children[index]?.classList.add('is-active');
    activeIndex = index;
  }

  function loop() {
    if (video.currentTime !== lastTime) {
      render();
      highlightRow();
    }
    requestAnimationFrame(loop);
  }

  syncControls();
  renderList();
  requestAnimationFrame(loop);

  return {
    sync() {
      overlay.style.visibility = ctx.isOutputView() ? '' : 'hidden';
      update();
    },
    assForExport() {
      return segments.length ? buildAss(segments, style, ctx.getRange(), ctx.getOutput()) : null;
    },
    getSegments() {
      return segments.map(({ start, end, text }) => ({ start, end, text }));
    },
  };
}
