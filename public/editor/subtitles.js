// Sidecar caption files for uploading next to the video: times are relative to the clip start.
const stamp = (seconds, separator) => {
  const ms = Math.max(0, Math.round(seconds * 1000));
  const pad = (n, width = 2) => String(n).padStart(width, '0');
  return `${pad(Math.floor(ms / 3600000))}:${pad(Math.floor(ms / 60000) % 60)}:${pad(Math.floor(ms / 1000) % 60)}${separator}${pad(ms % 1000, 3)}`;
};

export function subtitleFile(segments, range, format) {
  const cues = segments
    .filter((s) => s.end > range.start && s.start < range.end && s.text.trim())
    .sort((a, b) => a.start - b.start)
    .map((s) => ({
      start: Math.max(s.start, range.start) - range.start,
      end: Math.min(s.end, range.end) - range.start,
      text: s.text.trim().replace(/\n{2,}/g, '\n'),
    }));
  if (format === 'vtt') {
    return `WEBVTT\n\n${cues.map((c) => `${stamp(c.start, '.')} --> ${stamp(c.end, '.')}\n${c.text}\n`).join('\n')}`;
  }
  return cues.map((c, i) => `${i + 1}\n${stamp(c.start, ',')} --> ${stamp(c.end, ',')}\n${c.text}\n`).join('\n');
}

export function downloadText(text, filename, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
