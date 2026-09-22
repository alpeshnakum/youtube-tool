# YouTube Heatmap Analyzer

Paste a YouTube URL, get the video's **Most Replayed** heatmap rendered as an interactive graph plus the top replayed time ranges.

Runs locally only — search and clip download shell out to `yt-dlp` and `ffmpeg`, and YouTube serves
them happily from a home connection. (Both are bot-checked hard from datacenter IPs, so a cloud host
would need cookies, proxies and a PO-token provider to do the same job.)

## Requirements

- Node 18+ (uses global `fetch`)
- `yt-dlp` and `ffmpeg` on `PATH` — needed for search and clip download; the heatmap works without
  them. Set `YTDLP_BIN` to point elsewhere.

## Run

```
npm install
npm run dev
```

Open http://localhost:3000, paste a video URL, click **Analyze**.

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
shows *"No Most Replayed data is available for this video."*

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

**Open** on a ranked section plays it in a popup using a plain `<video>` element — no YouTube embed.
Rendering a range takes ~19s the first time; each rendered range is cached on disk (12 most recent,
removed on exit), so replaying one is instant.

Note: YouTube no longer publishes any muxed format — every format is video-only or audio-only — so
audio and video have to be merged locally before a `<video>` element can play anything.

## Clip download

`GET /api/clip?v=<id>&start=<seconds>&end=<seconds>` streams back an MP4 of that range.

`src/clip.ts` shells out to `yt-dlp` (which uses `ffmpeg`), so both must be on `PATH`; set `YTDLP_BIN`
to point elsewhere. `--download-sections` makes ffmpeg range-request only the selected window — a 23s
clip of a 4:42 video transfers ~9 MB rather than the full 42.8 MB.

Server-load guards, all env-tunable:

| Setting | Default | Why |
|---|---|---|
| format cap | `height<=720` | a 4K source is never fetched at 4K |
| `CLIP_CONCURRENCY` | 2 | caps simultaneous yt-dlp processes |
| `CLIP_QUEUE` | 8 | excess requests get `429` instead of piling up |
| `CLIP_MAX_SECONDS` | 180 | bounds any single job |

Cuts are stream-copied, not re-encoded (~1.3s CPU per clip instead of ~41s). The trade is that a cut
can start at the nearest earlier keyframe; measured drift on a 23.0s request was 12ms.

Downloading YouTube content is against YouTube's Terms of Service.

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
- Each ranked section has **Open** (jumps to that timestamp on YouTube) and **Download**.
- Download opens a trim dialog: the video embedded via the YouTube IFrame API, a dual-handle range
  over a mini heatmap, editable `mm:ss` start/end fields, and a Preview that plays just the selection.
  It opens pre-seeded with that section's range; the clip that downloads is whatever you set.
- Skeleton loading state, error card and empty state; responsive from 320px up; honours
  `prefers-reduced-motion`.

## Layout

```
public/        index.html, style.css, app.js
src/
  server.ts    Express app + all routes + listener
  youtube.ts   URL parsing, InnerTube requests, heatmap extraction
  heatmap.ts   peak detection
  search.ts    autocomplete + yt-dlp search
  clip.ts      clip download
  ytdlp.ts     shared yt-dlp binary path
```
