# YouTube Heatmap Analyzer + Shorts Studio

Paste a YouTube URL, get the video's **Most Replayed** heatmap rendered as an interactive graph plus
the top replayed time ranges — then turn any range into a vertical/square short in the editor:
reframe (by hand or following faces), timed animated captions, export. Everything runs locally with
free tools; progress and design decisions are tracked in `PROGRESS.md`.

Runs locally only — search and clip download shell out to `yt-dlp` and `ffmpeg`, and YouTube serves
them happily from a home connection. (Both are bot-checked hard from datacenter IPs, so a cloud host
would need cookies, proxies and a PO-token provider to do the same job.)

## Requirements

- Node 18+ (uses global `fetch`)
- `yt-dlp` and `ffmpeg` on `PATH` — needed for search and clip download; the heatmap works without
  them. Set `YTDLP_BIN` to point elsewhere.
- [Deno](https://deno.com) (recommended) — yt-dlp has to run YouTube's player JavaScript to get
  working stream URLs. Deno is its default runtime and runs that code sandboxed (no file, network or
  env access). Without any JS runtime yt-dlp falls back to clients whose URLs intermittently return
  `403 Forbidden`, which shows up as *"Could not prepare the preview"*. `src/clip.ts` enables Node as a
  fallback runtime, so clips still work without Deno, but Node runs that code unsandboxed.
- Installed by `./setup.sh` into `.tools/` (gitignored, no sudo): cmake, whisper.cpp + the
  multilingual `small` model (captions), and optionally Demucs (vocal isolation for songs).
- Optional: [Ollama](https://ollama.com) with a small model (`qwen2.5:3b`) for AI clip suggestions,
  installed to `~/.local` by `./setup.sh --with-ai`. Without it the editor only offers heatmap picks.

## Setup

```
./setup.sh [--with-demucs] [--with-ai]
```

Installs ffmpeg, yt-dlp (with the `yt-dlp-ejs` scripts), Deno and the npm packages, using brew,
apt, dnf, pacman or pipx/pip — whichever is available, then runs `scripts/setup-captions.sh`
(whisper.cpp, model, fonts), `scripts/setup-reframe.sh` (face model), `scripts/setup-audio-events.sh`
(YAMNet on LiteRT, ~120 MB, hears laughter and applause), `scripts/setup-diarization.sh` (sherpa-onnx
speaker diarization, ~35 MB of models), `scripts/setup-tts.sh` (Piper text to speech with five voices,
~300 MB) and, with the flags, Demucs
(~1 GB, PyTorch CPU) and `scripts/setup-ai.sh` (Ollama + ~2 GB model). Node 18+ must already be
installed.

## Run

```
npm run dev
```

Open http://localhost:3000, paste a video URL, click **Analyze**.

The server listens on `127.0.0.1` only, since every route can start heavy downloads and renders. To
use it from a phone on the same network, start it with `HOST=0.0.0.0 npm run dev`.

Production build: `npm run build && npm start`.

## Where the data comes from

The official YouTube Data API does not expose Most Replayed, so this uses YouTube's internal **InnerTube** endpoints (no API key, no browser automation):

- `POST https://www.youtube.com/youtubei/v1/next` — the heatmap lives at
  `frameworkUpdates.entityBatchUpdate.mutations[].payload.macroMarkersListEntity.markersList`
  where `markerType === "MARKER_TYPE_HEATMAP"`. Each marker is
  `{ startMillis, durationMillis, intensityScoreNormalized }` (100 markers covering the whole video,
  `intensityScoreNormalized` in `0..1`).
- `POST https://www.youtube.com/youtubei/v1/player` — used only for `videoDetails.title`,
  `videoDetails.author` and `videoDetails.lengthSeconds`.

Both are posted with a `WEB` client context. This was verified against the markers embedded in the
`ytInitialData` of the normal watch page HTML — identical values.

If YouTube changes this shape, only `src/youtube.ts` (fetching/parsing) and `src/heatmap.ts`
(peak detection) need to change.

## API

`GET /api/heatmap?url=<youtube url or video id>`

```jsonc
{
  "videoId": "kJQP7kiw5Fk",
  "title": "Luis Fonsi - Despacito ft. Daddy Yankee",
  "author": "LuisFonsiVEVO",
  "viewCount": 9126673067,
  "isLive": false,
  "thumbnails": ["https://i.ytimg.com/vi/kJQP7kiw5Fk/maxresdefault.jpg"],
  "durationSeconds": 282,
  "heatmap": [{ "startSeconds": 0, "endSeconds": 2.82, "intensity": 0.69 }],
  "peaks":   [{ "startSeconds": 73.3, "endSeconds": 96.9, "intensity": 1 }]
}
```

`heatmap` is empty when the video has no Most Replayed data (new videos, live streams); the UI then
shows *"No Most Replayed data is available for this video."* with a **Select a range** button that
opens the trim dialog (first 30s pre-selected), so clips and MP3s still work.

Accepted URL forms: `watch?v=`, `youtu.be/`, `/shorts/`, `/embed/`, `/live/`, `/v/`, or a bare 11-character ID.

## Search

The input takes a URL/video id *or* a search phrase.

- `GET /api/suggest?q=` proxies YouTube's autocomplete
  (`suggestqueries.google.com/complete/search?client=firefox&ds=yt`), top 10, cached 30 min. Plain
  HTTP, no yt-dlp.
- `GET /api/search?q=` runs `yt-dlp --flat-playlist ytsearch12:<q>` and returns
  `{ videoId, title, channel, durationSeconds, viewCount }`, cached 5 min, max
  `SEARCH_CONCURRENCY` (3) at a time.

Typing a phrase shows the suggestion dropdown (180ms debounce, in-flight request aborted, `↑`/`↓` +
`Enter`, matched text emphasised); picking one runs the search and renders a YouTube-style grid.
Clicking a card analyses that video. Anything that looks like a URL or an 11-character id skips both
and goes straight to the heatmap.

## Section preview

`GET /api/preview?v=<id>&start=&end=` renders that range at 480p (H.264/AAC) and serves it with
`res.sendFile`, so the browser gets a normal seekable MP4 with `Accept-Ranges` and `206` responses.

**Preview** in the trim dialog seeks the embedded YouTube player to the range and stops at
its end, so it starts instantly. If YouTube refuses the embed (owner setting, some music on mobile)
the dialog falls back to this endpoint and plays the range in a plain `<video>` element. Rendering a
range takes a few seconds the first time; each rendered range is cached on disk (12 most recent,
removed on exit), so replaying one is instant.

On a phone (server started with `HOST=0.0.0.0`), open the app by LAN hostname, not IP: YouTube
rejects embeds from bare-IP pages (error 150). Opening `http://192.168.x.x:3000` redirects itself to
`http://192.168.x.x.nip.io:3000` when that host is reachable — nip.io is public DNS that resolves back
to the same IP, so this one lookup leaves the machine.

Note: YouTube no longer publishes any muxed format — every format is video-only or audio-only — so
audio and video have to be merged locally before a `<video>` element can play anything.

## Clip download

`GET /api/clip?v=<id>&start=<seconds>&end=<seconds>&height=<360…2160>` starts a job and answers
`{ id, status, stage, progress }`. The page polls `GET /api/jobs/<id>` (showing "<stage> <n>%" on the
button), then fetches `GET /api/jobs/<id>/file` once as a normal download, so the browser streams it
to disk instead of holding a full-length video in memory. Finished jobs expire after 30 minutes.

- Omit `start`/`end` for the whole video (no cutting at all).
- `height` picks the best stream at or below it (default 1080); above 1080p YouTube only has
  VP9/AV1, which is still muxed into MP4.
- `&format=mp3` gives audio only, converted to MP3 (VBR ~245 kbps), behind the **MP3** button.

There is no length cap. `CLIP_CONCURRENCY` (2) / `CLIP_QUEUE` (8) stop parallel jobs piling up, and
yt-dlp retries the intermittent `403` on fresh stream URLs up to three times.

### Media cache

Full downloads are kept in `data/media/<id>/` (`<height>.mp4`, `audio.m4a`; gitignored) and reused
by every later clip, MP3, editor session and export of that video. Oldest videos are pruned once the
cache passes `MEDIA_CACHE_GB` (10). How a clip is made:

| Case | Method | Measured |
|---|---|---|
| Source cached, any length | ffmpeg stream copy from the cache | 20s clip 0.6s |
| Not cached, over 60s | download whole video, then stream copy | 3:40 clip 5.4s (was 120s) |
| Not cached, 60s or less | yt-dlp `--download-sections` (only that window) | 20s at 720p 14.6s |
| MP3 | cached audio track → `libmp3lame` | 30s 3.8s cold, 0.6s cached |

Cuts are stream-copied, not re-encoded (~1.3s CPU per clip instead of ~41s). The trade is that a cut
can start at the nearest earlier keyframe; measured drift on a 23.0s request was 12ms.

Downloading YouTube content is against YouTube's Terms of Service.

## Shorts editor

**Edit** in the trim dialog opens `/editor.html?v=<id>&start=&end=`. The editor loads the whole video
from the media cache (`GET /api/source?v=&height=` job, then `/media/<id>/<height>.mp4`) and draws
it on a canvas:

- Aspect presets 9:16 (Shorts / Reels / TikTok), 1:1, 4:5 (Instagram feed), 16:9, Original, each
  with output sizes (1080×1920, 720×1280, …); zoom 1–3×.
- **Output** view shows the cropped result (drag to pan); **Full frame** shows the whole picture with
  a draggable crop box.
- Timeline with the heatmap curve, range handles, playhead, loop; **Snap to cuts** moves the range
  onto the nearest scene cuts.
- **Auto reframe** follows the dominant face (MediaPipe, in the page) and turns it into crop
  keyframes; any manual change clears them.
- **Export**: `POST /api/export` job — cut, crop (keyframes become piecewise-linear ffmpeg `crop`
  expressions), scale, captions burned in with the `ass` filter, `libx264 veryfast` + AAC. A 23s
  1080×1920 clip renders in ~6s on this CPU. (Intel Quick Sync/VAAPI failed to initialise here.)

## Captions

- `GET /api/captions/youtube?v=` — YouTube's own captions via yt-dlp json3 (manual preferred, else
  auto captions, which carry per-word timings); 404 when a video has none.
- `POST /api/captions/transcribe` — job: cached audio → optional Demucs vocal isolation → whisper.cpp
  (`small`, multilingual) with word timestamps. ~2.7× real time on 6 threads; pick the language when
  you know it (auto-detect with `small` can misjudge short clips).
- Caption list editor (text, times, split, merge, add, delete), style presets (Classic, Bold Pop,
  Karaoke, Word by word, Boxed lyrics), font / size / colours / outline / box / position / uppercase /
  words per line, animations (fade, pop, karaoke, word reveal).
- One ASS file drives both the live preview (JASSUB, libass in WASM) and the export (ffmpeg libass),
  with the OFL fonts in `public/fonts/` on both sides, so what you see is what you export. Hindi and
  Urdu words switch to Hind / Lateef automatically.

## Moments

- `GET /api/scenes?v=&height=&start=&end=` — hard cuts from ffmpeg `scdet` around the range (~0.3s
  for a 30s window).
- The Moments panel lists heatmap peaks as quick picks, and with Ollama running, **Suggest clips**
  sends the transcript plus the heatmap peaks to the local model (`POST /api/moments/ai`) for 15–90s
  picks with a title and reason (~40–80s per request on CPU).

## Studio tools

Everything runs on this machine; the heavier models are optional installs from `setup.sh`.

| Tool | What it does | How |
|---|---|---|
| Captions | YouTube captions or whisper, SRT/VTT download, translation (Ollama), speaker labels + colour by speaker, 20 presets incl. word grow/bounce/outline, your own saved presets | whisper.cpp, sherpa-onnx, ASS |
| Cuts | Remove pauses, "um/uh", or words clicked in the transcript | silencedetect; trim + concat on export |
| Text / Stickers / Overlays | Text layers and a 0–3 s hook, emoji and image stickers, progress bar, text/logo watermark, blurred or coloured background behind the person | ASS layers, ffmpeg overlay, MediaPipe selfie segmenter (page + LiteRT) |
| Audio | Music with ducking under speech, voice clean-up, Piper voiceover and caption dubbing | anlmdn, speech curve, Piper, Demucs |
| Moments | AI picks, best moments (comments, loudness, laughter/applause from the audio, SponsorBlock, live chat replay), batch export to ZIP | YAMNet, SponsorBlock API, yt-dlp |
| Format | Aspect, zoom, auto reframe following the main face or whoever talks, split layout for two people, punch-in zooms | MediaPipe face detector + landmarker, zoompan |
| Color | Presets, brightness/contrast/colour/warmth, `.cube` LUTs | SVG filter in the preview = colorchannelmixer/lutrgb/lut3d on export |
| Publish | Export quality/frame rate/loudness (−14 LUFS), title-based file names, cover PNG and 1280×720 thumbnail, AI title/description/hashtags | ffmpeg, Ollama |

Also: several projects per video (header **Projects**), keyboard shortcuts (`?`), cancel for every job,
channel/playlist scan ranked by replay peaks (paste the link on the home page).

## Peak detection

`findPeaks()` in `src/heatmap.ts`:

1. Threshold = `max(75th percentile, mean)` of all marker intensities.
2. Contiguous markers at or above the threshold are grouped into a region; a single sub-threshold
   marker is bridged so one dip does not split a peak.
3. Each region is scored by its highest marker intensity.
4. Regions sorted by score (ties broken by length), top 5 returned.

## UI

- Smooth area graph on `<canvas>`; the colour ramp runs deep violet → magenta → red → amber, so
  luminance rises with intensity and the curve stays readable without relying on hue alone.
- Top regions are shaded and numbered on the graph, matching the ranked list below it.
- Hover, touch-drag, or focus the graph and scrub with `←` / `→`. The graph is read-only.
- Each ranked section has **Download**, which opens a trim dialog: a dual-handle range over a mini
  version of the same heatmap curve, editable `mm:ss` start/end fields, quality, **Whole video**, the
  video embedded via the YouTube IFrame API, **Preview**, **MP3**, **Edit** (opens the editor) and
  **Download clip**. It opens pre-seeded with that section's range.
- **Download video** on the video card opens the same dialog with the whole video selected.
- Skeleton loading state, error card and empty state; responsive from 320px up; honours
  `prefers-reduced-motion`.

## Layout

```
public/
  index.html, app.js, style.css     analyzer + trim dialog
  editor.html, editor.js/.css       shorts editor
  captions.js/.css                  caption panel, ASS generator, JASSUB preview
  reframe.js                        MediaPipe face tracking → crop keyframes
  moments.js/.css                   heatmap / AI picks panel
  heat.js, time.js, jobs.js         shared page modules
  fonts/, models/                   OFL fonts, face detector model
src/
  server.ts          Express app, routes, static files
  youtube.ts         URL parsing, InnerTube requests, heatmap extraction
  heatmap.ts         peak detection
  search.ts          autocomplete + yt-dlp search
  jobs.ts            background jobs with progress
  media.ts           source/audio cache
  ytdlp.ts, ffmpeg.ts  process runners
  clip.ts            clip / MP3 / whole-video downloads
  preview.ts         480p range previews
  export.ts          editor export renderer
  captions.ts, whisper.ts, captionRoutes.ts   captions
  scenes.ts, moments.ts, momentRoutes.ts      scene cuts, AI picks
scripts/             setup-captions.sh, setup-reframe.sh, setup-audio-events.sh, setup-diarization.sh, setup-tts.sh, setup-ai.sh, audio_events.py, diarize.py
```
