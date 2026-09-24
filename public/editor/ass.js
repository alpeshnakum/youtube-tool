// Same TTFs are loaded by JASSUB in the preview and by libass on export (fontsdir=public/fonts), so
// both pick identical glyphs.
// em: libass sizes a font so its Win ascent + descent equals \fs; unitsPerEm / (winAscent +
// winDescent) from each TTF turns an ASS size into the CSS px size canvas measures with.
// bold: the ASS Bold flag that selects the file's own face (the files are single weights).
export const FONTS = [
  { name: 'Montserrat Black', label: 'Montserrat Black', weight: 900, em: 0.6402, bold: 0, scripts: ['latin'], file: 'Montserrat-Black.ttf' },
  { name: 'Montserrat ExtraBold', label: 'Montserrat ExtraBold', weight: 800, em: 0.6402, bold: 0, scripts: ['latin'], file: 'Montserrat-ExtraBold.ttf' },
  { name: 'Inter', label: 'Inter Bold', weight: 700, em: 0.8265, bold: 1, scripts: ['latin'], file: 'Inter-Bold.ttf' },
  { name: 'Poppins', label: 'Poppins Bold', weight: 700, em: 0.5675, bold: 1, scripts: ['latin', 'deva'], file: 'Poppins-Bold.ttf' },
  { name: 'Poppins Black', label: 'Poppins Black', weight: 900, em: 0.5675, bold: 0, scripts: ['latin', 'deva'], file: 'Poppins-Black.ttf' },
  { name: 'Bebas Neue', label: 'Bebas Neue', weight: 400, em: 0.7692, bold: 0, scripts: ['latin'], file: 'BebasNeue-Regular.ttf' },
  { name: 'Anton', label: 'Anton', weight: 400, em: 0.5769, bold: 0, scripts: ['latin'], file: 'Anton-Regular.ttf' },
  { name: 'Hind', label: 'Hind Bold (Hindi)', weight: 700, em: 0.6246, bold: 1, scripts: ['latin', 'deva'], file: 'Hind-Bold.ttf' },
  { name: 'Hind Vadodara', label: 'Hind Vadodara Bold (Gujarati)', weight: 700, em: 0.6676, bold: 1, scripts: ['latin', 'gujr'], file: 'HindVadodara-Bold.ttf' },
  { name: 'Lateef', label: 'Lateef Bold (Urdu)', weight: 700, em: 0.4842, bold: 1, scripts: ['latin', 'arab'], file: 'Lateef-Bold.ttf' },
];

export const fontByName = (name) => FONTS.find((f) => f.name === name);

// JASSUB has no per-character font fallback (only its default font) while ffmpeg falls back to
// system fonts, so text in these scripts switches font explicitly when the style font lacks them.
export const SCRIPTS = [
  { id: 'deva', pattern: /[ऀ-ॿ]/, font: fontByName('Hind') },
  { id: 'gujr', pattern: /[\u0A80-\u0AFF]/, font: fontByName('Hind Vadodara') },
  // Lateef's tall line metrics leave its letters small at a given size; 1.7× brings the letter
  // bodies level with Hind's and close to Inter's x-height.
  { id: 'arab', pattern: /[؀-ۿݐ-ݿﭐ-﷿ﹰ-﻿]/, font: fontByName('Lateef'), scale: 1.7 },
  // YouTube captions mark lyrics with ♪/♫, which only Inter has.
  { id: 'notes', pattern: /[♪♫]/, font: fontByName('Inter') },
];

export const hex2 = (n) => Math.round(n).toString(16).padStart(2, '0').toUpperCase();

export function assColor(hex, alpha = 0) {
  const [r, g, b] = [1, 3, 5].map((i) => hex.slice(i, i + 2).toUpperCase());
  return `&H${hex2(alpha)}${b}${g}${r}&`;
}

export const assText = (text) => text.replace(/\\/g, '⧵').replace(/\{/g, '(').replace(/\}/g, ')');
