import { isAbort, runJob } from './jobs.js';
import { downloadText, subtitleFile } from './editor/subtitles.js';
import { clock } from './editor/timeline.js';
import { registerInspector } from './editor/shell.js';
import { mountCaptionsTrack } from './editor/captionsTrack.js';
import { mountCaptionInspector } from './editor/captionsInspector.js';
import { FONTS, SCRIPTS, fontByName, hex2, assColor, assText } from './editor/ass.js';
import { clamp, el, newId } from './editor/util.js';

const LANGUAGES = [
  ['auto', 'Detect language'],
  ['en', 'English'],
  ['hi', 'Hindi'],
  ['gu', 'Gujarati'],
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

// Targets the bundled fonts can draw (Latin, Devanagari, Gujarati, Urdu); the server holds the same list.
const TRANSLATE_TO = [
  ['en', 'English'],
  ['es', 'Spanish'],
  ['pt', 'Portuguese'],
  ['fr', 'French'],
  ['de', 'German'],
  ['it', 'Italian'],
  ['id', 'Indonesian'],
  ['tr', 'Turkish'],
  ['hi', 'Hindi'],
  ['gu', 'Gujarati'],
  ['ur', 'Urdu'],
];

const ANIMATIONS = [
  ['none', 'None'],
  ['fade', 'Fade'],
  ['pop', 'Pop'],
  ['karaoke', 'Karaoke highlight'],
  ['highlight', 'Active word'],
  ['grow', 'Active word grows'],
  ['bounce', 'Active word bounces'],
  ['outline', 'Active word outline'],
  ['reveal', 'Word by word'],
];
// Animations that change one word at a time, on its own timing.
const WORD_ANIMATIONS = ['reveal', 'highlight', 'grow', 'bounce', 'outline'];
const SCALING = ['grow', 'bounce'];

const BASE_STYLE = {
  font: 'Inter',
  size: 4.5,
  color: '#ffffff',
  highlight: '#ffd43b',
  outline: '#000000',
  outlineWidth: 3,
  shadow: 0,
  blur: 0,
  box: false,
  boxColor: '#000000',
  boxOpacity: 60,
  position: 'bottom',
  offset: 18,
  uppercase: false,
  maxWords: 7,
  animation: 'none',
  speakerColors: false,
};

const PRESETS = [
  { id: 'none', label: 'None', style: { outlineWidth: 0 } },
  { id: 'classic', label: 'Classic', style: {} },
  {
    id: 'bold-pop',
    label: 'Bold Pop',
    style: { font: 'Montserrat Black', size: 7, outlineWidth: 6, position: 'middle', offset: 12, uppercase: true, maxWords: 3, animation: 'pop' },
  },
  { id: 'karaoke', label: 'Karaoke', style: { font: 'Poppins Black', size: 5.5, outlineWidth: 5, maxWords: 4, animation: 'karaoke' } },
  {
    id: 'word',
    label: 'Word by word',
    style: { font: 'Anton', size: 8, highlight: '#4ade80', outlineWidth: 6, position: 'middle', offset: 10, uppercase: true, maxWords: 3, animation: 'reveal' },
  },
  {
    id: 'highlight',
    label: 'Yellow highlight',
    style: { font: 'Montserrat Black', size: 6, outlineWidth: 6, position: 'middle', offset: 12, uppercase: true, maxWords: 3, animation: 'highlight' },
  },
  { id: 'boxed', label: 'Boxed', style: { font: 'Poppins', size: 4.2, outlineWidth: 2, box: true, boxOpacity: 65, offset: 14, maxWords: 8, animation: 'fade' } },
  {
    id: 'neon',
    label: 'Neon',
    style: { font: 'Poppins Black', size: 5.5, outline: '#ff2bd6', outlineWidth: 4, blur: 5, maxWords: 4, animation: 'fade' },
  },
  { id: 'outline', label: 'Outline', style: { font: 'Anton', size: 7.5, outlineWidth: 9, position: 'middle', offset: 12, uppercase: true, maxWords: 3 } },
  { id: 'shadow', label: 'Shadow', style: { font: 'Montserrat ExtraBold', size: 5.2, outlineWidth: 0, shadow: 7, maxWords: 5 } },
  { id: 'minimal', label: 'Minimal', style: { size: 3.6, outlineWidth: 0, shadow: 2, offset: 10, maxWords: 8, animation: 'fade' } },
  {
    id: 'punch',
    label: 'Uppercase punch',
    style: { font: 'Bebas Neue', size: 10, outlineWidth: 5, position: 'middle', offset: 0, uppercase: true, maxWords: 2, animation: 'pop' },
  },
  {
    id: 'hype',
    label: 'Hype',
    style: { font: 'Anton', size: 8, color: '#ffd43b', outlineWidth: 7, position: 'middle', offset: 10, uppercase: true, maxWords: 2, animation: 'pop' },
  },
  { id: 'subtitle', label: 'Subtitle', style: { size: 3.8, outlineWidth: 0, box: true, boxOpacity: 55, offset: 8, maxWords: 10 } },
  {
    id: 'red-box',
    label: 'Red box',
    style: { font: 'Poppins Black', size: 5, box: true, boxColor: '#ff3b5c', boxOpacity: 100, position: 'middle', offset: 14, uppercase: true, maxWords: 3, animation: 'pop' },
  },
  { id: 'typewriter', label: 'Typewriter', style: { font: 'Poppins', size: 4.8, highlight: '#ffffff', outlineWidth: 4, maxWords: 6, animation: 'reveal' } },
  {
    id: 'ice',
    label: 'Ice glow',
    style: { font: 'Montserrat Black', size: 5.5, highlight: '#7dd3fc', outline: '#38bdf8', outlineWidth: 4, blur: 5, uppercase: true, maxWords: 3, animation: 'highlight' },
  },
  {
    id: 'grow',
    label: 'Grow',
    style: { font: 'Montserrat Black', size: 5.5, highlight: '#22c55e', outlineWidth: 7, position: 'middle', offset: 12, uppercase: true, maxWords: 3, animation: 'grow' },
  },
  {
    id: 'bounce',
    label: 'Bounce',
    style: { font: 'Poppins Black', size: 5.5, highlight: '#ffd43b', outlineWidth: 6, position: 'middle', offset: 12, uppercase: true, maxWords: 3, animation: 'bounce' },
  },
  {
    id: 'word-outline',
    label: 'Word outline',
    style: { font: 'Anton', size: 7.5, highlight: '#ff3b5c', outlineWidth: 6, position: 'middle', offset: 12, uppercase: true, maxWords: 3, animation: 'outline' },
  },
  {
    id: 'lime',
    label: 'Lime karaoke',
    style: { font: 'Montserrat Black', size: 6, highlight: '#a3e635', outlineWidth: 6, position: 'middle', offset: 12, uppercase: true, maxWords: 3, animation: 'karaoke' },
  },
];

const DEFAULT_OFFSET = { top: 12, middle: 0, bottom: 18 };
// Speaker 1 keeps the style's colour; the others get these.
const SPEAKER_COLORS = [null, '#7dd3fc', '#ffd43b', '#f472b6', '#a3e635', '#fb923c'];
const MIN_LENGTH = 0.2;

const resolveStyle = (style) => ({ ...BASE_STYLE, ...style });

function assTime(seconds) {
  const cs = Math.max(0, Math.round(seconds * 100));
  const h = Math.floor(cs / 360000);
  const m = Math.floor((cs % 360000) / 6000);
  const s = Math.floor((cs % 6000) / 100);
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs % 100).padStart(2, '0')}`;
}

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
      lines.push({ start: chunk[0].start, end: next ? next.start : segment.end, words: chunk, speaker: segment.speaker });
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

function captionStyle(name, style, { width, height }, segments, range) {
  const font = fontByName(style.font) ?? fontByName('Inter');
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
  const shadow = (style.shadow * unit).toFixed(1);
  const margin = Math.round(width * 0.08);

  const [align, y] = {
    top: [8, (height * style.offset) / 100],
    middle: [5, height / 2 + (height * style.offset) / 100],
    bottom: [2, height * (1 - style.offset / 100)],
  }[style.position];
  const place = `\\an${align}\\pos(${Math.round(width / 2)},${Math.round(y)})`;
  const shown = `\\1a&H00&\\3a&H${hex2(style.box ? boxAlpha : 0)}&\\4a&H80&`;
  const hidden = '\\1a&HFF&\\3a&HFF&\\4a&HFF&';
  const baseText = assColor(style.color);
  const hl = assColor(style.highlight);

  const events = [];
  for (const line of toLines(segments, style.maxWords)) {
    if (line.end <= range.start || line.start >= range.end) continue;
    const start = Math.max(line.start, range.start);
    const end = Math.min(line.end, range.end);
    const ms = (t) => Math.max(0, Math.round((t - start) * 1000));
    const words = line.words.map((w) => ({ ...w, text: scriptFont(assText(style.uppercase ? w.text.toLocaleUpperCase() : w.text), font, fontSize) }));

    // Colour by speaker: each voice gets its own text colour (the style's colour for the first).
    const text = style.speakerColors && line.speaker != null ? assColor(SPEAKER_COLORS[line.speaker % SPEAKER_COLORS.length] ?? style.color) : baseText;
    let tags = place + (text !== baseText && !karaoke ? `\\1c${text}` : '');
    let body;
    if (style.blur > 0) tags += `\\blur${(style.blur * unit).toFixed(1)}`;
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
    } else if (WORD_ANIMATIONS.includes(style.animation)) {
      // Each word is restyled while it is spoken: reveal hides words until then, highlight colours
      // it, grow scales it up, bounce pops it once, outline recolours and thickens its outline.
      const border = style.box ? outline : (style.outlineWidth * unit).toFixed(1);
      const thick = (Math.max(style.outlineWidth, 2) * 1.8 * unit).toFixed(1);
      const edge = assColor(style.outline);
      const pieces = words.map((w) => {
        const from = ms(w.start);
        const to = Math.max(from + 1, ms(w.end));
        const at = (t, span, tags) => `\\t(${t},${t + span},${tags})`;
        const tags = {
          reveal: `${hidden}\\1c${hl}${at(from, 1, shown)}${at(to, 1, `\\1c${text}`)}`,
          highlight: `\\1c${text}${at(from, 1, `\\1c${hl}`)}${at(to, 1, `\\1c${text}`)}`,
          grow: `\\1c${text}${at(from, 80, `\\1c${hl}\\fscx118\\fscy118`)}${at(to, 80, `\\1c${text}\\fscx100\\fscy100`)}`,
          bounce: `\\1c${text}${at(from, 90, `\\1c${hl}\\fscx118\\fscy118`)}${at(from + 90, 110, '\\fscx100\\fscy100')}${at(to, 1, `\\1c${text}`)}`,
          outline: `\\3c${edge}${at(from, 60, `\\3c${hl}\\bord${thick}`)}${at(to, 60, `\\3c${edge}\\bord${border}`)}`,
        }[style.animation];
        return `{${tags}}${w.text}`;
      });
      if (SCALING.includes(style.animation)) {
        // A growing word would make libass re-wrap the line while it plays, so these lines are
        // broken here, by an estimate of how many characters fit the width at the grown size.
        const fits = Math.max(6, Math.floor((width * 0.84) / (fontSize * 0.62 * 1.2)));
        let row = 0;
        body = pieces
          .map((piece, i) => {
            const chars = line.words[i].text.length;
            row += chars + (row ? 1 : 0);
            if (i === 0) return piece;
            if (row <= fits) return ` ${piece}`;
            row = chars;
            return `\\N${piece}`;
          })
          .join('');
        tags += '\\q2';
      } else {
        body = pieces.join(' ');
      }
    } else {
      body = words.map((w) => w.text).join(' ');
    }

    events.push(`Dialogue: 0,${assTime(start - range.start)},${assTime(end - range.start)},${name},,0,0,0,,{${tags}}${body}`);
  }

  return {
    style: `Style: ${name},${font.name},${fontSize},${primary},${secondary},${outlineColour},&H80000000&,${font.bold ? -1 : 0},0,0,0,100,100,0,0,${borderStyle},${outline},${shadow},2,${margin},${margin},0,1`,
    events,
  };
}

// One ASS for preview and export: a style per distinct caption style (per-caption overrides),
// then every registered layer (text overlays…) with its times converted the same way.
function buildAss(state, layers) {
  const { captions, range, output } = state;
  const groups = new Map();
  for (const segment of captions.segments) {
    const style = resolveStyle(segment.style ?? captions.style);
    const key = JSON.stringify(style);
    if (!groups.has(key)) groups.set(key, { style, segments: [] });
    groups.get(key).segments.push(segment);
  }
  const styles = [];
  const events = [];
  [...groups.values()].forEach((group, i) => {
    const built = captionStyle(i ? `Caption${i + 1}` : 'Caption', group.style, output, group.segments, range);
    styles.push(built.style);
    events.push(...built.events);
  });

  for (const getLayer of layers) {
    const layer = getLayer(state);
    if (!layer) continue;
    styles.push(...(layer.styles ?? []));
    for (const event of layer.events ?? []) {
      if (event.end <= range.start || event.start >= range.end) continue;
      const start = Math.max(event.start, range.start) - range.start;
      const end = Math.min(event.end, range.end) - range.start;
      events.push(`Dialogue: ${event.layer ?? 0},${assTime(start)},${assTime(end)},${event.style},,0,0,0,,${event.text}`);
    }
  }
  if (!events.length) return null;

  return [
    '[Script Info]',
    'ScriptType: v4.00+',
    `PlayResX: ${output.width}`,
    `PlayResY: ${output.height}`,
    'WrapStyle: 0',
    'ScaledBorderAndShadow: yes',
    'YCbCr Matrix: None',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    ...styles,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    ...events,
    '',
  ].join('\n');
}

// Trims overlaps so every caption can be dragged between its neighbours.
function normalise(segments) {
  const sorted = [...segments].sort((a, b) => a.start - b.start);
  sorted.forEach((segment, i) => {
    const next = sorted[i + 1];
    if (next && segment.end > next.start) segment.end = Math.max(segment.start + 0.05, next.start);
  });
  return sorted;
}

export function mountCaptions(panel, ctx) {
  const { store, video, overlayCanvas: overlay, videoId, duration, timeline } = ctx;
  const layers = [];
  let renderer = null;
  let rendererLoading = null;
  let ass = null;
  let assKey = '';
  let lastTime = -1;
  let activeId = null;
  let busy = false;
  let inspector = null;

  const caps = () => store.get().captions;
  const selectedId = () => (store.get().selection?.type === 'caption' ? store.get().selection.id : null);
  const isOutputView = () => !overlay.hidden;
  const setCaptions = (patch, opts) => store.set({ captions: { ...caps(), ...patch } }, opts);
  const setSegments = (segments, opts) => setCaptions({ segments }, opts);
  const updateSegment = (id, patch, opts) => setSegments(caps().segments.map((s) => (s.id === id ? { ...s, ...patch } : s)), opts);
  const select = (id) => store.set({ selection: { type: id ? 'caption' : null, id } }, { history: false });

  function selectAndSeek(id) {
    const segment = caps().segments.find((s) => s.id === id);
    if (!segment) return;
    select(id);
    ctx.seek(segment.start);
  }

  // Clamped between the neighbours; word timings stretch with the caption.
  function retime(id, start, end, opts) {
    const segments = caps().segments;
    const i = segments.findIndex((s) => s.id === id);
    if (i === -1) return;
    const segment = segments[i];
    const lo = segments[i - 1]?.end ?? 0;
    const hi = segments[i + 1]?.start ?? duration;
    const s = clamp(start, lo, Math.max(lo, hi - MIN_LENGTH));
    const e = clamp(end, s + MIN_LENGTH, Math.max(s + MIN_LENGTH, hi));
    const k = (e - s) / (segment.end - segment.start || 1);
    const words = segment.words?.map((w) => ({ ...w, start: s + (w.start - segment.start) * k, end: s + (w.end - segment.start) * k }));
    updateSegment(id, { start: s, end: e, ...(words && { words }) }, opts);
  }

  function remove(id) {
    setSegments(caps().segments.filter((s) => s.id !== id));
    if (selectedId() === id) select(null);
  }

  // Apply to all: one shared style and no overrides; otherwise only the selected caption changes.
  function applyStyle(style, opts) {
    const { applyToAll, segments } = caps();
    const id = selectedId();
    if (applyToAll || !id) setCaptions({ style, segments: segments.map(({ style: _, ...s }) => s) }, opts);
    else updateSegment(id, { style }, opts);
  }

  const status = el('p', { className: 'cap-note', hidden: true });
  const setStatus = (text) => {
    status.textContent = text;
    status.hidden = !text;
  };

  const youtubeBtn = el('button', { type: 'button', className: 'btn btn--sm btn--ghost cap-source', textContent: 'YouTube captions' });
  const language = el(
    'select',
    { className: 'cap-select', ariaLabel: 'Spoken language' },
    LANGUAGES.map(([value, label]) => el('option', { value, textContent: label }))
  );
  const transcribeBtn = el('button', { type: 'button', className: 'btn btn--sm btn--edit', textContent: 'Transcribe', disabled: true });
  const cancelBtn = el('button', { type: 'button', className: 'btn btn--sm btn--ghost', textContent: 'Cancel', hidden: true });
  const vocals = el('input', { type: 'checkbox' });
  const vocalsLabel = el('label', { className: 'cap-check', hidden: true }, [vocals, 'Song — isolate vocals first']);
  const setupHint = el('p', { className: 'cap-hint', hidden: true, textContent: 'Transcription needs whisper.cpp: run scripts/setup-captions.sh.' });
  const translateTo = el(
    'select',
    { className: 'cap-select', ariaLabel: 'Translate captions to' },
    TRANSLATE_TO.map(([value, label]) => el('option', { value, textContent: label }))
  );
  const translateBtn = el('button', { type: 'button', className: 'btn btn--sm btn--ghost', textContent: 'Translate' });
  const translateCancel = el('button', { type: 'button', className: 'btn btn--sm btn--ghost', textContent: 'Cancel', hidden: true });
  const speakersBtn = el('button', { type: 'button', className: 'btn btn--sm btn--ghost', textContent: 'Label speakers', hidden: true, title: 'Find who says each caption (runs locally)' });
  const translateRow = el('div', { className: 'cap-row', hidden: true, title: 'Machine translation by the local AI model: check it before posting.' }, [translateTo, translateBtn, translateCancel]);

  const count = el('span', { className: 'cap-count' });
  const addBtn = el('button', { type: 'button', className: 'cap-link', textContent: '+ Add', title: 'Add a caption at the playhead' });
  const styleBtn = el('button', { type: 'button', className: 'cap-link', textContent: 'Style', title: 'Open caption presets' });
  const srtBtn = el('button', { type: 'button', className: 'cap-link', textContent: 'SRT', title: 'Download the clip’s captions as SRT' });
  const vttBtn = el('button', { type: 'button', className: 'cap-link', textContent: 'VTT', title: 'Download the clip’s captions as WebVTT' });
  const list = el('ol', { className: 'cap-lines' });
  const empty = el('p', { className: 'cap-hint cap-empty', textContent: 'No captions yet. Load them from YouTube or transcribe the clip.' });
  const deleteAllBtn = el('button', { type: 'button', className: 'btn btn--sm btn--ghost', textContent: 'Delete all' });
  const regenerateBtn = el('button', { type: 'button', className: 'btn btn--sm btn--ghost', textContent: 'Regenerate' });

  panel.classList.add('cap-panel');
  panel.replaceChildren(
    el('h2', { className: 'ed-panel__title', textContent: 'Captions' }),
    el('div', { className: 'cap-sources' }, [
      youtubeBtn,
      el('div', { className: 'cap-row' }, [language, transcribeBtn, cancelBtn]),
      vocalsLabel,
      setupHint,
      translateRow,
      speakersBtn,
      status,
    ]),
    el('div', { className: 'cap-head' }, [count, addBtn, styleBtn, srtBtn, vttBtn]),
    empty,
    list,
    el('div', { className: 'cap-foot' }, [deleteAllBtn, regenerateBtn])
  );

  const rows = new Map();
  const ICONS = {
    split: '<path d="M12 3v18M5 8l-3 4 3 4M19 8l3 4-3 4" />',
    merge: '<path d="M4 12h16M8 7l-4 5 4 5M16 7l4 5-4 5" />',
    delete: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13" />',
  };
  const icon = (name) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`;

  function makeRow(id) {
    const time = el('button', { type: 'button', className: 'cap-line__time mono' });
    const speaker = el('span', { className: 'cap-line__speaker', hidden: true });
    const text = el('textarea', { className: 'cap-line__text', rows: 1, spellcheck: false });
    const action = (name, title, onclick) => el('button', { type: 'button', className: 'cap-act', title, ariaLabel: title, innerHTML: icon(name), onclick });
    const merge = action('merge', 'Merge with next', () => mergeNext(id));
    const item = el('li', { className: 'cap-line' }, [
      el('div', { className: 'cap-line__meta' }, [time, speaker]),
      text,
      el('div', { className: 'cap-line__acts' }, [action('split', 'Split at playhead', () => split(id)), merge, action('delete', 'Delete caption', () => remove(id))]),
    ]);
    text.addEventListener('input', () => updateSegment(id, { text: text.value.replace(/\s+/g, ' ').trim() }, { history: false }));
    text.addEventListener('change', () => store.commit());
    item.addEventListener('click', (event) => {
      if (event.target.closest('.cap-line__acts')) return;
      if (selectedId() !== id) selectAndSeek(id);
    });
    return { item, time, text, merge, speaker };
  }

  function inClip(segment, range) {
    return segment.end > range.start && segment.start < range.end;
  }

  function renderList() {
    const { captions, range } = store.get();
    const shown = captions.segments.filter((s) => inClip(s, range));
    const total = captions.segments.length;
    count.textContent = `${shown.length} line${shown.length === 1 ? '' : 's'} in clip${total > shown.length ? ` · ${total} total` : ''}`;
    empty.hidden = total > 0;
    deleteAllBtn.disabled = !total;
    styleBtn.disabled = !shown.length;
    srtBtn.disabled = vttBtn.disabled = !shown.length;

    const seen = new Set();
    shown.forEach((segment, i) => {
      seen.add(segment.id);
      let row = rows.get(segment.id);
      if (!row) {
        row = makeRow(segment.id);
        rows.set(segment.id, row);
      }
      row.time.textContent = clock(segment.start);
      row.speaker.hidden = segment.speaker == null;
      row.speaker.textContent = segment.speaker == null ? '' : `S${segment.speaker + 1}`;
      if (document.activeElement !== row.text) row.text.value = segment.text;
      row.merge.disabled = segment === captions.segments.at(-1);
      if (list.children[i] !== row.item) list.insertBefore(row.item, list.children[i] ?? null);
    });
    for (const [id, row] of rows) {
      if (seen.has(id)) continue;
      row.item.remove();
      rows.delete(id);
    }
    markRows();
  }

  function markRows() {
    const selected = selectedId();
    for (const [id, row] of rows) {
      row.item.classList.toggle('is-selected', id === selected);
      row.item.classList.toggle('is-active', id === activeId);
    }
  }

  // Keeps a row in view inside the list's own scroll area (not the page).
  function reveal(id) {
    const row = rows.get(id);
    if (!row || list.scrollHeight <= list.clientHeight) return;
    const top = row.item.offsetTop;
    if (top >= list.scrollTop && top + row.item.offsetHeight <= list.scrollTop + list.clientHeight) return;
    list.scrollTo({ top: top - list.clientHeight / 3, behavior: 'smooth' });
  }

  function split(id) {
    const segments = caps().segments;
    const i = segments.findIndex((s) => s.id === id);
    const segment = segments[i];
    const t = video.currentTime;
    if (!(t > segment.start + 0.05 && t < segment.end - 0.05)) {
      ctx.notify('Move the playhead inside that caption to split it.');
      return;
    }
    const words = wordsOf(segment);
    let cut = words.findIndex((w) => (w.start + w.end) / 2 >= t);
    if (cut <= 0) cut = Math.min(1, words.length - 1);
    if (cut <= 0) {
      ctx.notify('A one-word caption cannot be split.');
      return;
    }
    const make = (part, start, end, partId) => ({ ...segment, id: partId, start, end, text: part.map((w) => w.text).join(' '), words: part });
    setSegments(segments.toSpliced(i, 1, make(words.slice(0, cut), segment.start, t, id), make(words.slice(cut), t, segment.end, newId())));
  }

  function mergeNext(id) {
    const segments = caps().segments;
    const i = segments.findIndex((s) => s.id === id);
    const [a, b] = [segments[i], segments[i + 1]];
    if (!b) return;
    setSegments(
      segments.toSpliced(i, 2, { ...a, end: Math.max(a.end, b.end), text: `${a.text} ${b.text}`, words: [...wordsOf(a), ...wordsOf(b)] })
    );
  }

  addBtn.addEventListener('click', () => {
    const segments = caps().segments;
    const t = video.currentTime;
    if (segments.some((s) => t >= s.start && t < s.end)) {
      ctx.notify('The playhead is on a caption already. Move it to a gap to add one.');
      return;
    }
    const next = segments.find((s) => s.start > t);
    const end = Math.min(t + 2, next?.start ?? duration);
    if (end - t < MIN_LENGTH) {
      ctx.notify('Not enough room before the next caption.');
      return;
    }
    const id = newId();
    setSegments(normalise([...segments, { id, start: t, end, text: 'New caption' }]));
    select(id);
    rows.get(id)?.text.select();
  });

  styleBtn.addEventListener('click', () => {
    const { captions, range } = store.get();
    const id = selectedId() ?? activeId ?? captions.segments.find((s) => inClip(s, range))?.id;
    if (id) select(id);
  });

  for (const [button, format, type] of [[srtBtn, 'srt', 'application/x-subrip'], [vttBtn, 'vtt', 'text/vtt']]) {
    button.addEventListener('click', () => {
      const { captions, range } = store.get();
      const name = `${videoId}_${Math.floor(range.start)}-${Math.ceil(range.end)}s.${format}`;
      downloadText(subtitleFile(captions.segments, range, format), name, type);
    });
  }

  deleteAllBtn.addEventListener('click', () => {
    const n = caps().segments.length;
    setSegments([]);
    select(null);
    ctx.notify(`Deleted ${n} caption${n === 1 ? '' : 's'}. Undo with Ctrl+Z.`);
  });

  regenerateBtn.addEventListener('click', () => (caps().source === 'transcribe' ? transcribe() : fetchYoutube()));

  function load(result, label, source) {
    const segments = normalise(
      result.segments.map((s) => ({ id: newId(), start: s.start, end: s.end, text: s.text, ...(s.words?.length && { words: s.words }) }))
    );
    const replaced = caps().segments.length;
    setCaptions({ segments, source });
    select(null);
    const words = segments.reduce((n, s) => n + s.text.split(/\s+/).filter(Boolean).length, 0);
    setStatus(`${label}: ${segments.length} captions, ${words} words (${result.language}).${replaced ? ' Undo brings the old ones back.' : ''}`);
  }

  function setBusy(value) {
    busy = value;
    youtubeBtn.disabled = value;
    translateBtn.disabled = value;
    speakersBtn.disabled = value;
    transcribeBtn.disabled = value || transcribeBtn.dataset.unavailable === 'true';
    syncRegenerate();
  }

  function syncRegenerate() {
    const source = caps().source;
    regenerateBtn.disabled = busy || !source || (source === 'transcribe' && transcribeBtn.dataset.unavailable === 'true');
  }

  async function fetchYoutube() {
    if (busy) return;
    setBusy(true);
    setStatus('Fetching YouTube captions…');
    try {
      const response = await fetch(`/api/captions/youtube?v=${encodeURIComponent(videoId)}`);
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.error || 'Could not load captions.');
      load(payload, `YouTube ${payload.kind === 'auto' ? 'auto captions' : 'captions'}`, 'youtube');
    } catch (error) {
      setStatus(error.message);
    } finally {
      setBusy(false);
    }
  }

  async function transcribe() {
    if (busy) return;
    const { start, end } = store.get().range;
    const abort = new AbortController();
    const cancel = () => abort.abort();
    cancelBtn.addEventListener('click', cancel, { once: true });
    cancelBtn.hidden = false;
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
          signal: abort.signal,
        }
      );
      const response = await fetch(`/api/jobs/${job.id}/file`);
      if (!response.ok) throw new Error('The transcript expired. Transcribe again.');
      load(await response.json(), 'Transcribed', 'transcribe');
    } catch (error) {
      setStatus(isAbort(error) ? 'Transcription cancelled.' : error.message || 'Transcription failed.');
    } finally {
      cancelBtn.removeEventListener('click', cancel);
      cancelBtn.hidden = true;
      setBusy(false);
    }
  }

  // The clip's captions get new words in place: same times and styles; word timings are dropped
  // (they belonged to the old words) and re-estimated from word lengths.
  async function translate() {
    if (busy) return;
    const { range } = store.get();
    const targets = caps().segments.filter((s) => inClip(s, range));
    if (!targets.length) {
      setStatus('No captions in the clip to translate.');
      return;
    }
    const abort = new AbortController();
    const cancel = () => abort.abort();
    translateCancel.addEventListener('click', cancel, { once: true });
    translateCancel.hidden = false;
    setBusy(true);
    try {
      const job = await runJob('/api/captions/translate', ({ stage, progress }) => setStatus(`${stage} ${Math.round(progress * 100)}%`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ lines: targets.map((s) => s.text), target: translateTo.value }),
        signal: abort.signal,
      });
      const response = await fetch(`/api/jobs/${job.id}/file`);
      if (!response.ok) throw new Error('The translation expired. Translate again.');
      const lines = await response.json();
      const byId = new Map(targets.map((s, i) => [s.id, lines[i]]));
      setSegments(caps().segments.map(({ words, ...s }) => (byId.has(s.id) ? { ...s, text: byId.get(s.id).replace(/\s+/g, ' ').trim() } : { ...s, words })));
      setStatus(`Translated ${targets.length} captions to ${translateTo.selectedOptions[0].textContent} (machine translation; Undo brings the originals back).`);
    } catch (error) {
      setStatus(isAbort(error) ? 'Translation cancelled.' : error.message || 'Translation failed.');
    } finally {
      translateCancel.removeEventListener('click', cancel);
      translateCancel.hidden = true;
      setBusy(false);
    }
  }

  translateBtn.addEventListener('click', translate);

  // Each caption in the clip gets the voice that overlaps it most.
  async function labelSpeakers() {
    if (busy) return;
    const { range } = store.get();
    setBusy(true);
    try {
      const job = await runJob('/api/captions/speakers', ({ stage, progress }) => setStatus(`${stage} ${Math.round(progress * 100)}%`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ videoId, start: range.start, end: range.end }),
      });
      const response = await fetch(`/api/jobs/${job.id}/file`);
      if (!response.ok) throw new Error('The speaker labels expired. Try again.');
      const turns = await response.json();
      const overlap = (s, t) => Math.max(0, Math.min(s.end, t.end) - Math.max(s.start, t.start));
      let labelled = 0;
      setSegments(
        caps().segments.map((s) => {
          if (!inClip(s, range)) return s;
          const best = turns.reduce((top, t) => (overlap(s, t) > (top ? overlap(s, top) : 0) ? t : top), null);
          if (!best) return s;
          labelled++;
          return { ...s, speaker: best.speaker };
        })
      );
      const voices = new Set(turns.map((t) => t.speaker)).size;
      setStatus(`${voices} voice${voices === 1 ? '' : 's'} found; ${labelled} captions labelled. Turn on “Colour by speaker” in the caption style to show them.`);
    } catch (error) {
      setStatus(error.message || 'Speaker labelling failed.');
    } finally {
      setBusy(false);
    }
  }
  speakersBtn.addEventListener('click', labelSpeakers);
  fetch('/api/moments/status')
    .then((r) => r.json())
    .then((ai) => (translateRow.hidden = !ai.available))
    .catch(() => {});

  youtubeBtn.addEventListener('click', fetchYoutube);
  transcribeBtn.addEventListener('click', transcribe);

  fetch('/api/captions/status')
    .then((r) => r.json())
    .then((tools) => {
      transcribeBtn.dataset.unavailable = String(!tools.whisper);
      transcribeBtn.disabled = busy || !tools.whisper;
      setupHint.hidden = tools.whisper;
      vocalsLabel.hidden = !tools.demucs;
      speakersBtn.hidden = !tools.speakers;
      syncRegenerate();
    })
    .catch(() => {});

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Delete' && event.key !== 'Backspace') return;
    if (event.target.closest('input, textarea, select, [contenteditable="true"], .tl-block')) return;
    const id = selectedId();
    if (!id) return;
    event.preventDefault();
    remove(id);
  });

  const track = mountCaptionsTrack({
    store,
    timeline,
    duration,
    minLength: MIN_LENGTH,
    select: selectAndSeek,
    retime,
    remove,
    edit: () => inspector?.focusText(),
  });

  registerInspector({
    type: 'caption',
    mount(inspectorPanel) {
      inspector = mountCaptionInspector(inspectorPanel, {
        store,
        fonts: FONTS,
        presets: PRESETS,
        animations: ANIMATIONS,
        defaultOffset: DEFAULT_OFFSET,
        resolveStyle,
        applyStyle,
        updateSegment,
        retime,
        setCaptions,
        notify: ctx.notify,
      });
    },
  });

  // Created once: JASSUB takes the canvas over with transferControlToOffscreen.
  function ensureRenderer() {
    rendererLoading ??= (async () => {
      try {
        const { default: JASSUB } = await import('/vendor/jassub-esm/jassub.js');
        const instance = new JASSUB({
          canvas: overlay,
          subContent: ass ?? '',
          fonts: FONTS.map((f) => `/fonts/${f.file}`),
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

  // At most one rebuild per frame, first change right away and the last one of the frame after,
  // so drags and sliders update the preview live.
  let refreshFrame = 0;
  let refreshPending = false;
  function refresh() {
    if (refreshFrame) {
      refreshPending = true;
      return;
    }
    update();
    refreshFrame = requestAnimationFrame(() => {
      refreshFrame = 0;
      if (!refreshPending) return;
      refreshPending = false;
      refresh();
    });
  }

  function update() {
    ass = buildAss(store.get(), layers);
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
    if (!renderer || !isOutputView()) return;
    const { output, range } = store.get();
    lastTime = video.currentTime;
    renderer.manualRender({ mediaTime: video.currentTime - range.start, width: output.width, height: output.height, expectedDisplayTime: performance.now() }, repaint);
  }

  function syncActive() {
    const t = video.currentTime;
    const id = caps().segments.find((s) => t >= s.start && t < s.end)?.id ?? null;
    if (id === activeId) return;
    activeId = id;
    markRows();
    track.setActive(id);
    if (id && !video.paused && !list.matches(':hover') && !list.contains(document.activeElement)) reveal(id);
  }

  function loop() {
    if (video.currentTime !== lastTime) {
      render();
      syncActive();
    }
    requestAnimationFrame(loop);
  }

  store.subscribe((next, prev) => {
    if (next.captions !== prev.captions || next.range !== prev.range) {
      renderList();
      syncRegenerate();
      syncActive();
    }
    if (next.selection !== prev.selection) {
      const id = selectedId();
      if (id && !next.captions.segments.some((s) => s.id === id)) select(null);
      else {
        markRows();
        if (id) reveal(id);
      }
    }
    refresh();
  });

  renderList();
  syncRegenerate();
  refresh();
  requestAnimationFrame(loop);

  return {
    sync() {
      overlay.style.visibility = isOutputView() ? '' : 'hidden';
      update();
    },
    assForExport: () => buildAss(store.get(), layers),
    // The same ASS for another version of the state (a batch clip with its own range).
    assFor: (state) => buildAss(state, layers),
    getSegments: () => caps().segments.map(({ start, end, text }) => ({ start, end, text })),
    // Every word with its timing (estimated from word lengths where the captions have none).
    getWords: () => caps().segments.flatMap((s) => wordsOf(s)),
    addAssLayer(getLayer) {
      layers.push(getLayer);
      refresh();
    },
    requestRender: refresh,
    // The caption under the playhead, split there.
    splitAtPlayhead() {
      const t = video.currentTime;
      const segment = caps().segments.find((s) => s.start < t && s.end > t);
      if (segment) split(segment.id);
      else ctx.notify('No caption under the playhead to split.');
    },
  };
}
