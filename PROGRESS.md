# Shorts Studio — Progress

Turning the Most Replayed heatmap analyzer into a local "long YouTube video → ready-to-post short"
studio, in the spirit of Opus Clip / Wayin / Vmaker: full downloads, reframing to vertical and square
formats, timed animated captions, export. Local, single-user, free tools only — no paid APIs, no
accounts, nothing leaves the machine except the YouTube traffic itself (and one nip.io DNS lookup when
a phone opens the app by LAN IP).

**Legend:** ✅ done · 🔄 in progress · ⬜ not started · ❌ dropped (with reason)

---

## Machine

Intel i7 (12 threads), 14 GB RAM (~5 GB free in normal use), Intel UHD 630, no NVIDIA GPU, ~65 GB free
disk. Everything below is sized for CPU-only work.

## Decisions (assumed defaults — flag if wrong)

| Decision | Choice | Why |
|---|---|---|
| Frontend | Plain HTML + ES modules, **no build step**; the editor is its own page (`public/editor.*`) | Existing app is vanilla; keeps the diff reviewable. Svelte was recommended for the editor — switch if the editor outgrows this. |
| Media storage | Full source videos cached under `data/media/<videoId>/` (gitignored), pruned oldest-first past `MEDIA_CACHE_GB` (10) | The editor needs a local file for frame-accurate crop preview and export; long clips cut from it in ~1s. |
| Long jobs | In-process job map with progress polling (`/api/jobs/:id`) | Single user, local; no queue daemon needed. |
| Video encoder | `libx264 -preset veryfast` | `h264_qsv` fails here (`MFX session -9`) and VAAPI cannot open `/dev/dri` — likely a missing Intel media driver. x264 renders 10s of 1080×1920 in 1.9s, fast enough. |
| Captions source | YouTube captions (json3, word timings for auto captions) + **whisper.cpp** for videos without them | Free, offline. whisper.cpp needs no Python. |
| Lyrics over music | **Demucs** vocal separation before whisper — optional install | Big (PyTorch CPU); only worth it for songs. |
| Caption rendering | ASS subtitles, one file for preview and export: **JASSUB** (libass in WASM) in the browser, ffmpeg `subtitles` filter on export | Preview matches the export exactly; animations (karaoke, pop, fade) come from ASS tags. |
| Fonts | OFL fonts bundled in `public/fonts/`, passed to libass via `fontsdir` | Same glyphs in preview and export. |
| Auto reframe | MediaPipe Face Detector (tasks-vision, WASM) in the browser → crop keyframes → piecewise-linear `crop` x/y expressions in ffmpeg | Runs on CPU in the page; no server model. |
| Scene cuts | ffmpeg `scdet` | No PySceneDetect/Python needed. |
| AI moment picks | Ollama + small local model — optional install, feature hidden when Ollama is not running | Last priority; heatmap already covers most of it. |

---

## Phase 0 — Analysis — ✅ DONE 2026-09-23

- ✅ Target products reviewed (Opus Clip, Wayin, Vmaker shorts makers): download → find moments → reframe → captions → export
- ✅ Free/local tool per feature chosen (table above); hardware checked
- ✅ ffmpeg capabilities checked: libass, libx264, scdet, sendcmd present; QSV/VAAPI unusable

## Phase 1 — Downloads without limits — ✅ DONE 2026-09-23

- ✅ 3-minute cap removed (server `CLIP_MAX_SECONDS` and page `MAX_CLIP_SECONDS`)
- ✅ yt-dlp timeout scales with length (4s per second, min 4 min; 3h for a whole video)
- ✅ Whole-video download (`start`/`end` omitted) — **Download video** on the video card, **Whole video** in the dialog
- ✅ Quality picker 4K / 1440p / 1080p / 720p / 480p / 360p (`height`, best stream at or below it)
- ✅ MP3 for any range or the whole video
- ✅ Two-step download (prepare, then stream to disk once) — no in-memory blobs; moved onto jobs in Phase 2
- ✅ Verified: 3:40 clip at 360p, full video 720p (8s), full MP3 (7s), bad quality → 400, second fetch → 404

## Phase 2 — Fast long clips — ✅ DONE 2026-09-23

- ✅ Shared runners: `src/ytdlp.ts` (`runYtDlp` with progress, retries intermittent 403 up to 3×), `src/ffmpeg.ts` (`runFfmpeg` with `-progress`), `src/jobs.ts` (job map, 30-min expiry), `src/media.ts` (source/audio cache)
- ✅ Source cache: full video per quality in `data/media/<id>/<height>.mp4`, audio in `audio.m4a`, deduped in-flight, served at `/media/...`
- ✅ Clips over 60s, or any clip whose source is cached, are stream-copied from the cache; shorter uncached clips still use yt-dlp sections
- ✅ MP3 always cut from the cached audio track
- ✅ Cache pruned oldest-first past `MEDIA_CACHE_GB` (10), never the video in use
- ✅ Downloads are jobs: `GET /api/clip` → `{id}`, page polls `/api/jobs/:id` and shows "<stage> <n>%" on the button, then `/api/jobs/:id/file`
- ✅ Shared page modules: `public/heat.js` (heatmap curve), `public/time.js`, `public/jobs.js`; `app.js` is now an ES module; `/?v=<id>` reopens an analysis
- ✅ Verified: 3:40 clip at 360p **120s → 5.4s** (cold cache), 20s clip from cache 0.6s, uncached 20s clip at 720p via sections 14.6s, 30s MP3 3.8s cold / 0.6s cached; a transient 403 on the audio download reproduced and retried fine

## Parallel build (2026-09-23)

Phases 3–5 are built by three agents in parallel, each owning its own files:

| Owner | Files | Interface |
|---|---|---|
| Editor | `public/editor.{html,css,js}`, Edit button in `index.html`/`app.js` | imports the two modules below |
| Captions | `src/captionRoutes.ts`, `src/captions.ts`, `public/captions.{js,css}`, `public/fonts/`, `scripts/setup-captions.sh`, `.tools/` | `mountCaptions({panel, overlay, video, videoId, getRange, getOutput, isOutputView})` → `{sync, assForExport, getSegments}` |
| Moments | `src/momentRoutes.ts`, `src/scenes.ts`, `src/moments.ts`, `public/reframe.js`, `public/moments.{js,css}`, `public/models/`, `scripts/setup-{reframe,ai}.sh` | `autoReframe({src, start, end, crop, onProgress, signal})` → keyframes; `mountMoments({panel, videoId, duration, getTranscript, setRange})`; `GET /api/scenes` |

Server-side glue done up front so nobody edits the same file: `POST /api/export` (`src/export.ts`: cut + crop/keyframes + scale + ASS burn-in, x264), `GET /api/source`, empty mounted routers, `/vendor/jassub` and `/vendor/mediapipe` static routes, `jassub` + `@mediapipe/tasks-vision` installed.
Verified before handing off: 23s 9:16 export at 1080×1920 in 5.7s; keyframed (moving crop) export 720×1280; bad range → 400.

## Phase 3 — Editor — ✅ DONE 2026-09-23

- ✅ `public/editor.{html,css,js}`, opened from the trim dialog's **Edit** button (green; mobile footer is Preview · MP3 · Edit, then Download clip)
- ✅ Source loading with progress, quality select (reloads, keeps time), "Try again" on failure
- ✅ Aspect presets 9:16 / 1:1 / 4:5 / 16:9 / Original with output sizes; zoom 1–3×; Center
- ✅ Output view (drag pans the picture) and Full-frame view (dimmed outside, draggable crop box, thirds guides)
- ✅ Timeline: mini heatmap, handles (drag + arrows), playhead, click to seek, Start/End/Length fields, play/pause (space), loop
- ✅ Snap to cuts, Auto reframe (progress, Cancel; manual changes or moving the start clear keyframes, with a note), captions and moments panels mounted
- ✅ Export in the header; sidebar summary (size, length, crop px, reframe, >2× upscale warning)
- ✅ Verified (headless Chrome, real input): presets, drags, handles, loop, snap moved start/end onto real cuts (72.99s / 96.39s), moments pick set the range, caption overlay aligned; 10s 9:16 export with keyframes → 1080×1920, 10.05s, h264+aac; layouts 1440×900, 1280×720, 390px
- ⬜ Real face auto reframe inside the editor (failed in the editor agent's headless run with a decode error — retest), captions burned in via the editor, sound, real touch

## Phase 4 — Captions — ✅ DONE 2026-09-23

- ✅ `scripts/setup-captions.sh [--with-demucs]` (no sudo): cmake 3.31.6 tarball, whisper.cpp CPU build, `ggml-small` model, Python 3.12 venv via `uv` with torch 2.5.1 CPU + demucs 4.0.1 — `.tools/` 1.5 GB, ~3 min
- ✅ `GET /api/captions/status`, `GET /api/captions/youtube` (json3; manual preferred, else auto with word timings; 404 when none), `POST /api/captions/transcribe` (job: audio → optional Demucs vocals → whisper.cpp word timestamps, 6 threads)
- ✅ Caption panel: YouTube captions / Transcribe (language, "isolate vocals" when Demucs is present), list editor (text, times, split at playhead, merge, delete, add, click to seek)
- ✅ Styles: Classic, Bold Pop, Karaoke, Word by word, Boxed lyrics; font, size, colours, outline, box, position/offset, uppercase, max words per line (re-chunks on word timings); animations none / fade / pop / karaoke / word reveal
- ✅ Fonts (OFL, 2.4 MB): Inter, Montserrat, Poppins, Bebas Neue, Anton + Hind (Hindi) and Lateef (Urdu); Hindi/Urdu words switch to those fonts so preview and export agree
- ✅ One ASS generator for preview (JASSUB, served by `captionRoutes.ts` at `/vendor/jassub-esm/` with bare imports rewritten) and export
- ✅ Export burns captions with the `ass` filter — `subtitles` used libass's simple shaper and broke Devanagari conjuncts and Urdu joining
- ✅ Verified: YouTube captions on a talk (229 lines), English/Hindi auto captions with word timings, a music video, 404 for a video without captions; whisper 30s English → 91 timed words in ~17s (whisper alone 2.7× real time); song with Demucs 52s for 30s, correct language; burned-in frames checked for Karaoke 1080×1920, Word by word 720×1280, Boxed; JASSUB preview in the editor incl. mixed English/Hindi/Urdu
- Note: auto language detection with `small` misjudged one English clip (picked Welsh) — pick the language when known
- ⬜ Burn-in from the editor UI, complex-script export after the `ass` switch, Pop/Fade in an export; fonts for other scripts (Bengali, Tamil, CJK…) not bundled

## Phase 5 — Moments and auto reframe — ✅ DONE 2026-09-23

- ✅ Scene cuts: `GET /api/scenes` — ffmpeg `scdet` (threshold 7, 160px wide) on the cached source, window ±10s, cuts merged within 0.25s, cached per window
- ✅ Auto reframe: `public/reframe.js` — MediaPipe face detector (`public/models/blaze_face_short_range.tflite`, 230 KB) on its own offscreen video, sample every 0.5s, dominant face with continuity, dead-zone + easing, ≤2 keyframes/s (0.5s sampling), abortable; frames Chrome can't decode count as "no face"
- ✅ AI picks: `GET /api/moments/status`, `POST /api/moments/ai` → Ollama chat (JSON), picks validated/clamped to 15–90s, overlaps dropped; heatmap peaks passed in as audience signal
- ✅ Moments panel: `public/moments.js` — AI "Suggest clips" (when Ollama is up) + heatmap quick picks; click → `setRange`
- ✅ Installs run: face model; Ollama 0.34.3 in `~/.local` (98 MB, no sudo); `qwen2.5:3b` (1.8 GB)
- ✅ Verified: scene cuts 0.3s for a 30s window, 1.7s whole video, 214 cuts, 30 cut pairs eyeballed; reframe 1.4–2.1s per 30s range, face inside crop in 49/50 sampled frames; AI picks 36–77s per request on CPU, 5 valid picks on a synthetic spoken transcript; mock-server edge cases; Ollama down → `available:false` + 503
- ⬜ Inside the real editor page (editor agent still running); export following reframe keyframes end to end
- Note: reframe needs a visible tab — Chrome won't decode video in a hidden one

## Review fixes (2026-09-23)

A read-only review agent audited everything; server-side findings fixed here, editor ones handed to the integration agent.

- ✅ **Critical:** reframed exports over ~48s failed (`Missing ')' or too many args`) — the keyframe `if()` chain nested one level per keyframe and ffmpeg caps nesting near 100. Now a balanced tree (depth log₂n), filter passed via `-filter_script:v` (no 128 KB argv limit), ≤5000 sorted keyframes, even output sizes required. Verified: 80s export with 150 keyframes → 720×1280, 80.04s, 11.7s
- ✅ Cache pruning is least-recently-*used*: cache hits and `/media` requests bump mtime (throttled 60s); videos used in the last 10 min are never pruned
- ✅ Shared in-flight downloads report progress to every waiter (editor opened while a clip downloads the same source)
- ✅ Timeouts kill the whole process group (yt-dlp's own ffmpeg child); whisper/Demucs got timeouts (≥10 min, 20× range length)
- ✅ Limits on heavy work: 2 full downloads, 1 export, 1 transcription at a time (extra requests queue, then 429); preview ranges capped at 10 min
- ✅ Server binds `127.0.0.1` by default; `HOST=0.0.0.0` for LAN/phone use
- ✅ All scratch files under `data/tmp`, wiped on start (was `/tmp`, leaked across dev restarts)
- ✅ A failed/aborted file download no longer discards the finished job
- ✅ Prototype-key lookup in `/vendor/jassub-cjs/:name` → 404 instead of 500
- ✅ Cleanup: `src/shared.ts` (HEIGHTS, `isVideoId`, `exists`, temp dirs, limiter) replaces copies in 6 files; `ClipError` re-export shim and duplicate `Clip` type removed; unused `errorStatus` removed; `scenes.ts` uses `runFfmpeg` (new `onStderr` option); `setup-captions.sh` uses brew cmake on macOS
- ✅ **Seek failures in Chrome** (found by the integration agent — the real cause of the editor's "Could not play the video file" and failed auto reframe): YouTube's H.264 MP4s list non-IDR I-frames as sync samples (`stss` 165 entries, only 53 IDR). Chrome restarts decoding at one after a seek, then a P-frame references a picture from before it → `PIPELINE_ERROR_DECODE`. 26/281 one-second seeks failed at 360p, 23/281 at 1080p; remuxing doesn't help.
  - `src/keyframes.ts` builds an IDR-only `stss` (NAL types read from the sample data via stsz/stsc/stco; leftover bytes become a `free` box so no offset moves).
  - First version rewrote cached sources in place → seeks 0/281 failures, but ffmpeg stream-copy cuts then started at the previous *IDR* (23s range → 26.6s).
  - Final: sources on disk stay original; `/media` is served by `serveMedia` (Range-aware) which splices the patched `stss` into the bytes on the way out; only `/api/preview` temp copies are patched in place. Verified: disk 165 / served 53 entries, 330 bytes differ, split-range request consistent, served file decodes with 0 errors, path traversal 404, 73–96 cut back to 23.12s in 0.6s
- ✅ Editor: running auto reframe is cancelled by any range/zoom/format/centre/drag change; `loadedmetadata` guarded by load token
- ✅ `moments.js` takes the editor's peaks instead of re-fetching `/api/heatmap` (a second YouTube scrape per editor load)
- Kept: server preview playhead can run up to one keyframe early (stream-copy start) — fallback path only

## Phase 6 — Setup, docs and end-to-end — ✅ DONE 2026-09-23

- ✅ `setup.sh [--with-demucs] [--with-ai]` runs `scripts/setup-captions.sh`, `scripts/setup-reframe.sh`, and `scripts/setup-ai.sh` with the flag
- ✅ README: editor, captions, moments, media cache, job-based downloads, setup flags, `HOST`, layout
- ✅ End to end (integration agent, headless Chrome with real input):
  - Face reframe in the editor at 360p and 1080p: exported crop matches keyframes within 0.003 of frame width at 10 sample times; crop really follows faces (a face at x=0.106 a centred crop would have cut). Cost: ~3.4s per 30s at 360p, ~18s at 1080p
  - Captions burned in from the editor: Karaoke (4 times) and Word by word (3 times) match the preview in placement, font and colour; Hindi shaped correctly, Urdu joined RTL; ♪ now falls back to Inter (Anton lacks it)
  - Home → section Download → trim → **Edit** (73–96) → export 1080×1920, 23.06s, h264+aac; trim Preview plays; clip, MP3, whole video (3.5s from cache), 720p section clip all download
  - Editor audio unmuted, export audio −11.4 dB mean
  - "Loading video…" only happens in background tabs (Chrome defers media); loads within 3s of the tab showing — no change needed
- ✅ Re-scan against the on-the-fly `/media` patch (fresh downloads): 0/281 one-second seeks fail at 360p and 1080p (disk still has 164/165 entries); auto reframe in the editor 4.1s per 30s range incl. the 210–240s stretch that used to fail; trim Preview via embed plays, forced `/api/preview` fallback plays 23.10s unmuted and seeks 0/40 failures over 200–240s (fallback takes ~20s to start when the 480p source isn't cached)
- ⬜ Real touch input on a phone

## Phase 7 — Quick fixes + moment finding without a heatmap — ✅ DONE 2026-09-23

Three agents in parallel:

| Owner | Files | Work |
|---|---|---|
| Quick fixes | `public/reframe.js`, reframe call in `public/editor.js`, `public/captions.js` | Face detection always on the 360p source (1080p reframe ~18s → target ~4s per 30s); Urdu (Lateef) runs scaled to match Hindi/Latin size in preview and export |
| Signals | `src/signals.ts` | `collectSignals(videoId, {duration, transcript})` → comment timestamps (weighted by likes), caption reaction tags (laughter/applause/music), loudness peaks from cached audio, chapters |
| Finder | `src/finder.ts`, `src/momentRoutes.ts`, `src/moments.ts`, `public/moments.*`, home page additions | `POST /api/moments/find` job: transcript (YouTube captions, optional whisper) + signals + scene cuts + heatmap peaks → candidate windows → optional batched Ollama rating → ranked Funny / Useful / Quotable / Hook picks with reasons; editor panel + **Find best moments** on the home page (esp. videos without a heatmap) |

- ✅ Quick fixes verified: reframe with the editor at 1080p 19.4s → 3.9s per 30s (detection on 360p via `/api/source`, falls back to the current source; `runJob` now passes the abort signal to polling so Cancel stops the prep job). Urdu runs scaled ×1.7 (measured: Lateef letter bodies 23–27px vs Hind 42px at the same size → 39–46px), same ASS for preview and export, checked in JASSUB and a burned-in frame
  - Caveat: 360p vs 1080p keyframes agree within 0.01 mostly, but weak (0.5–0.6 confidence) detections differ between resolutions and can move the crop for a stretch; two-line Urdu captions have ~1.26× line spacing
- ✅ Signals verified (`src/signals.ts`; counts/timings only, no text printed):
  - Comment fetch (500 top-level, `comment_sort=top`) is the slowest step: 4–34s; the real total count comes from `--print-to-file pre_process:%(comment_count)s`
  - Timestamp mentions: comedy 12 min → 66 (41 "funny"), TED 20 min → 32, podcast 62 min → 56, music video → 8, 5k-view no-heatmap video → 0
  - Reaction tags only in manual captions (TED: 35 laughter, 3 applause); auto captions carry none
  - Loudness (ebur128 momentary, z ≥ 1.5 and ≥ 3 LU over the ±30s median): 0.7s per 10 min of cached audio, 3.7s per hour; flat on compressed music
  - Signals agree across sources (comedy loudness peaks at 336/388s next to comment mentions at 334/388s; TED peak 206s next to applause 204s)
  - Comments disabled / fetch failure → empty comments, loudness still returned; results cached per video (repeat 0–3 ms)
  - Cancel stops waiting but lets a running comment/loudness fetch finish into the cache — deliberate, the next run reuses it instead of paying 15–30s again
- ✅ Finder (`src/finder.ts`, `POST /api/moments/find` job → JSON `{picks:[{start,end,category,score,title,reason,signals}], transcriptSource, commentCount, usedAi}`; `GET /api/moments/captions` tells the UI whether to offer whisper):
  - Per-second evidence from transcript, comment timestamps + labels, laughter/applause tags, loudness peaks, heatmap, chapter starts → 20/30/45/60s candidates scored per category (half general interest, half category-specific)
  - Top 10 non-overlapping candidates rated by Ollama in **one** streamed request (0–10 per category + title + reason; 60% of the final score); edges snapped to sentence start/end, a scene cut just before the first word, and a trailing laugh/applause kept
  - Timings (CPU under load): 20-min comedy 10–11s without AI / 83–98s with; 16-min TEDx (7.8k comments) 19–21s / 87–114s; 62s upload without captions via whisper 79s
  - Quality (read, not quoted): comedy "funny" picks are setup → punchline → laugh; talk "useful" picks are the core explanations; titles distinct. Weak: 3B model's reasons are generic; without AI, useful/quotable lean on chapters and speech; music video no-AI picks skew "Useful"
  - UI: home page **Find best moments** in the no-heatmap card (with "Transcribe if no captions (~N min)") and in the peaks header; cards → **Download** (trim dialog with the range) / **Edit** (editor); editor Moments panel with category chips; 390px layout fine, no console errors
  - Not tested: long no-caption video through whisper, real phones; job not cancellable server-side

## Phase 8 — TikTok-style editor 🔄 (branch `feat/tiktok-editor`, 2026-09-23)

Layout and flow modelled on TikTok Studio's editor (tool rails, side panels, centre preview with phone mode, multi-track timeline); own visual style, no TikTok branding. Not built: licensed music library (own files / YouTube audio instead), templates panel, canvas zoom tools, cloud save, full phone editing, multi-segment jump cuts (next phase).

### Contracts (every agent builds against these)

**Editor store** — `public/editor/store.js` (Shell agent):
- `createStore(initial)` → `{ get(), set(patch | (state) => patch, { history = true }), subscribe(fn) → unsubscribe, undo(), redo(), canUndo(), canRedo() }`. `set` with `history:false` for transient changes (playhead, drags in progress); commit history on drag end.
- State shape (JSON-serialisable, saved per video in localStorage by the Project agent):
  `{ videoId, quality, range:{start,end} (absolute s), aspect, output:{width,height}, zoom, center:{x,y}, keyframes|null, captions:{segments:[{id,start,end,text,words?}], style:{...}, applyToAll:true}, texts:[{id,start,end,text,x,y (0..1 of output),preset,style:{...}}], audio:{original:{volumeDb,muted}, tracks:[{id,assetId,name,start (s rel. to range.start),trimStart,duration,volumeDb,fadeIn,fadeOut}]}, selection:{type:'caption'|'text'|'audio'|'video'|null,id}, view:'basic'|'phone', phoneUi:'tiktok'|'reels'|'shorts' }`
- Time: `store.get().range` absolute; caption `start/end` absolute; text and audio track `start` relative to range.start.

**Shell API** — `public/editor/shell.js` exports `registerTool({ id, icon, label, mount(panelEl, ctx) })` (left rail tools) and `registerInspector({ type, mount(panelEl, ctx) })` (right panel for a selection type). `ctx = { store, video (hidden playing <video>, absolute currentTime), seek(t), play(), pause(), overlayCanvas (caption/text preview layer over the output picture), stage (preview element), timeline }`.
**Timeline API** — `ctx.timeline.addTrack({ id, label, order, height, render(trackEl, viewport) , onSelect })` where `viewport = { start, end (visible absolute seconds), pxPerSecond, toX(t), toTime(x) }`; helpers `timeline.blocks(trackEl, items, { getStart, getEnd, label, selectedId, onMove(id,start,end), onSelect(id), minDuration })` render draggable/resizable blocks (drag body = move, drag edges = trim, snaps to playhead/other edges within 6px).

**Backend** (Media agent, `src/editorRoutes.ts`, `src/filmstrip.ts`, `src/audio.ts`, audio part of `src/export.ts`):
- `GET /api/filmstrip?v=&height=&start=&end=&count=` → JPEG sprite (count frames side by side, 160px tall each, evenly spaced over [start,end]); cached on disk.
- `GET /api/waveform?v=<videoId>` (original audio) or `?asset=<assetId>` → `{ duration, peaksPerSecond, peaks:number[] 0..1 }`, cached.
- Audio assets: `POST /api/audio/upload` (raw body, `Content-Type` audio/* or video/*, `X-Filename` header, ≤200 MB) → `{ assetId, name, duration }`; `POST /api/audio/youtube {url|videoId}` → job → result JSON `{ assetId, name, duration }`; `GET /api/audio/assets` list; files under `data/media/assets/`.
- `POST /api/export` gains `audio?: { original:{volumeDb, muted}, tracks:[{assetId,start,trimStart,duration,volumeDb,fadeIn,fadeOut}] }` (start relative to clip start) → ffmpeg mix (`adelay`/`atrim`/`volume`/`afade`/`amix normalize=0`), original audio volume/mute applied; no audio change when omitted. Text overlays arrive merged into `ass`.

### Wave 1 — backend ✅ (Media agent)
- ✅ `GET /api/filmstrip` (`src/filmstrip.ts`): JPEG sprite, frames at slice centres, smallest cached quality (else joins the 360p download), disk-cached + immutable cache header. 40 frames of a 280s 360p video 0.8–1.2s cold, 30s window 0.3s, cached 4ms
- ✅ `GET /api/waveform?v=|asset=`: 50 peaks/s normalised; 281s video 0.25s cold / 9ms cached; checked against a synthetic silence/tone file
- ✅ Audio assets (`src/audio.ts`, `data/media/assets/`, excluded from pruning): raw-body upload (`X-Filename` URI-encoded; 415 wrong type, 413 >200 MB incl. chunked, 400 non-media), YouTube import job (`yt-<id>`, reused), list / stream (Range) / delete
- ✅ Export `audio` mix: silent bed of clip length + per-track `atrim/afade/volume/adelay` → `amix normalize=0`, original volume/mute; `-filter_complex_script`. No `audio` → md5-identical to before. Verified levels/fades with ebur128 (muted + one track with offset/fades; original −12 dB exactly 12 dB down + two tracks); 120s clip with 241 keyframes + captions + mix fine
- Notes: `src/ffmpeg.ts` gained `probeDuration`; mono uploads end up 3 dB lower after the stereo AAC upmix (left as is)

### Wave 1 — editor shell ✅ (Shell agent)
- ✅ Modules: `public/editor.js` (entry, wiring, keyboard, export), `public/editor/store.js`, `shell.js` (rails/panels/inspectors/export hooks), `preview.js`, `timeline.js`, `format.js`
- ✅ Store: `createStore` → `{get, set(patch|fn,{history}), commit, subscribe(fn(state,prev)), undo, redo, canUndo, canRedo}`; top-level merge; drags = one undo step; undo never touches selection/view/phoneUi/quality
- ✅ Shell: `registerTool({id, icon, label, order, mount})` (captions 10, text 20, audio 30, moments 40, format 50), `registerInspector({type, mount})`, `registerExportHook(fn(body, state))`; ctx adds `phoneFrame, notify, setRange, getSource, cropAt, videoId, duration, meta`
- ✅ Timeline: whole video, clip highlighted, fits to clip ±15% on load/Fit; zoom up to 160 px/s (slider, ±, Ctrl+wheel), wheel scrolls, edge auto-scroll; visible-only drawing; filmstrip in fixed chunks per zoom level; `addTrack` / `blocks` helper (move, trim, snap, one undo step, delete)
- ✅ Verified in headless Chrome: no page scroll at 1440×900 / 1280×720, no sideways scroll at 390px; presets + undo/redo; handles; ruler seek; filmstrip; captions on overlay; moments pick; auto reframe 4s; quality switch; 9:16 export via UI → 1080×1920, 10.05s, h264+aac with keyframes
- Placeholder Text/Audio tools removed by the coordinator before wave 2

### Wave 2 contract addition — ASS layers
Captions own the only subtitle renderer (JASSUB on `overlayCanvas`) and the export ASS. `public/captions.js` exposes (on the object returned by `mountCaptions`) `addAssLayer(getLayer)` where `getLayer(state) → { styles: string[] /* full "Style:" lines */, events: [{ start, end /* absolute s */, style, text /* ASS dialogue text incl. overrides */, layer?: number }] }`. Captions merge every layer into both the live preview ASS and `assForExport()` (PlayRes = output size; times converted exactly like captions), and re-render when `requestRender()` (also on the returned object) is called or the store changes. The captions object is available to other tools as `ctx.captions` (set by editor.js).

### Wave 2 — phone mode + project ✅ (Phone agent)
- ✅ `public/editor/phone.js/.css`: Basic/Phone popover (mode cards, App select TikTok / Reels / Shorts, Apply opacity), generic-shape app overlays (no logos) scaled in container units, `pointer-events:none`; non-9:16 outputs letterboxed inside the 9:16 screen; **Safe zone** toggle in both modes (approximate fractions: TikTok .08/.14/.25/.06, Reels .14/.14/.35/.06, Shorts .10/.15/.28/.05 top/right/bottom/left); overlay settings in `localStorage editor:phone`
- ✅ `public/editor/project.js`: autosave per video (`project:<id>`, v1, debounced, flushed on pagehide/hidden), restored into the store's initial state before the source loads (no double source load, no extra undo step)
  - URL range vs saved: compared against the section the project was **opened from** — same section (reload) keeps your trim; a different section from the home page takes the URL range but keeps format/crop/captions/texts/audio (keyframes dropped if start moved); no URL range → saved range
  - Toast "Project restored · Start over" (Start over = one undoable reset; untouched editor saves nothing); header "Saving… / Saved / Not saved"
- ✅ Verified headless: 3 apps at 1440×900 / 1280×720 / 2×, popover incl. 390px, opacity, safe zones, crop drag in phone mode; save → reload restore (1:1, crop, start +2s, Reels), Start over + undo, new-section rule, caption edit persisted, storage throwing → editor still works
- ⬜ Found: after Undo the playhead can sit outside the restored range (general undo behaviour) — final pass

### Wave 2 — text tool ✅ (Text agent)
- ✅ `public/editor/text.js/.css`: Add text + 4 preset tabs (Trending / Basic / Outline / Background) × 6 tiles drawn in the real style; texts in the store; Text track (order 30, up to 3 rows for overlaps); preview selection frame with centre snapping, drag to move (only when selected — crop drag unaffected), double-click edit, Delete; inspector (text, font, size, B/I/uppercase, align, colour, outline, shadow, box + opacity, entrance none/fade/pop/rise, start/end, delete)
- ✅ Rendered through captions' `addAssLayer` (events on layer ≥10); own line wrapping with canvas `measureText` + `\q2` so preview, export and selection box break lines identically
- ✅ Verified: timeline move/trim + undo/redo, drag `\pos(540,576)→(700,1056)`, inspector edits, 9:16 export with 3 text layers + a caption → preview and export frames identical at 3 / 9 / 13.5s, nothing at 6s; 1440 / 1280 / 390px
- ⬜ Not verified: rise/fade in export, Hindi/Urdu text layers, text drag in phone mode, restoring a project with texts

### Wave 2 — captions ✅ (Captions agent)
- ✅ `public/captions.js` rewritten onto the store (`captions:{segments:[{id,start,end,text,words?,style?}], style, applyToAll, source?}`) — undoable, saved with the project; `mountCaptions(panel, ctx)` → `{sync, assForExport, getSegments, addAssLayer, requestRender}`, `ctx.captions` set in editor.js
- ✅ `public/editor/captionsTrack.js`: caption blocks (move / trim clamped to neighbours via `bounds` as a function — small addition to `timeline.blocks`), select + seek, Delete, double-click edit, dashed blocks for per-caption styles; list ↔ timeline ↔ preview in sync while playing
- ✅ Left panel: YouTube captions / Transcribe, in-clip list with inline edit, split/merge, **Delete all** and **Regenerate** (undo instead of confirm dialogs)
- ✅ `public/editor/captionsInspector.js`: Basic tab = visual grid of 17 presets + None (thumbnails drawn in the real style) with **Apply to all** (off → selected caption gets its own style); Advanced = fine controls; style system gained shadow, glow and an "Active word" highlight animation
- ✅ Verified: 90 YouTube lines, transcribe 12s (Spanish) with word timings, drag clamps, undo per drag, sync over 6 samples, split/merge/delete-all/regenerate + undo, per-caption style, test ASS layer in preview + export, 9:16 export 1080×1920 30.03s → frames match preview for Neon / Hype / Karaoke incl. highlight progress
- ⬜ Not verified: isolate-vocals transcribe, Hindi/Urdu in new presets, keyboard-only preset grid
- ⬜ Track order: the Audio agent's "Original" waveform track sits between Video and Captions — captions should sit right under the video (final pass)

### Wave 2 — audio ✅ (Audio agent)
- ✅ `public/editor/audio.js/.css`: panel with upload (picker + drag-drop, progress, cancel), From YouTube import, library (search, in-use tag, preview play, + add at playhead, in-panel delete confirm); "Original" track (order 15, waveform + mute) and "Audio" track (order 40, fade-shaped waveforms, move / trim both edges, up to 4 rows); inspector (volume −60..+12 dB, fades, reset, start / trim / length, delete; original volume + mute); every change one undo step
- ✅ Preview playback: WebAudio sources scheduled against the video clock, gain ramps for fades, latency compensation, resync on play/seek/loop/rate/stall/drift; original boost above 0 dB via a lazily created media-element gain
- ✅ Export hook adds `audio` only when changed; skips tracks past the clip end or with deleted assets
- ✅ Verified: uploads (mp3 picker, drag-drop, throttled wav progress), YouTube import; edits + undo/redo; scheduling 64.000 for a track at +4.0, seek + loop rescheduling; exports measured: tone −39.34 dB vs −39.35 expected, fades within 0.02 dB, offsets 0.0 ms, gains −0.13 / −10.07 vs 0 / −10, original −12 dB → 12.08 dB lower, no-change export has no `audio` key
- ⬜ Not verified: sync by ear (headless has a fake audio device), phone touch, client-side size/type errors, hour-long file preview (decodes whole file in memory)
- ⬜ `timeline.blocks` uses one bound for all drag types → a trim past the file start/end overshoots on screen until release (final pass)

### Final pass — review (read-only reviewer) + server fixes (coordinator)
Review: 17 findings (1 medium, rest low); no XSS, no path traversal, ASS text escaping sound, upload size limit enforced while streaming. Frontend findings handed to the integration agent; server ones fixed here:
- ✅ Original waveform decoded from whichever source quality is cached/in flight (`anySource`, moved from filmstrip.ts to media.ts) — no second YouTube audio download when the editor opens (it used both download slots and delayed auto reframe)
- ✅ Waveform cache written to `.tmp` + rename; a corrupt cache is treated as a miss (was a permanent 502)
- ✅ Waveform PCM streamed in chunks (was the whole file in memory + a synchronous loop — ~172 MB and a blocked event loop for 3 h of audio)
- ✅ Uploads decoded with `-format_whitelist` (media containers only) — an HLS playlist upload could make ffmpeg read other local files (matters with `HOST=0.0.0.0`)
- ✅ `data/media/assets` left out of the video-cache size total (a big audio library evicted every video older than 10 min on each prune)
- ✅ Verified: waveform 281.57s, 14,079 peaks, 0.28s cold, no leftover tmp; mp3 upload OK; `.m3u8` playlist pointing at `/etc/passwd` → 400; corrupt cache → 200 rebuilt

### Final pass — integration fixes + editor end to end ✅ (Integration agent)
- ✅ Track order top→bottom: heat/range strip, Text, Captions, Video, Original, Audio; clip frame + handles drawn on the Video row only
- ✅ Playhead clamped into the range after undo/redo/moment picks (110.95 → 96 after undoing a trim)
- ✅ `timeline.blocks` bounds per drag kind `(item, kind: move|start|end)`; audio trims stop exactly at the file edges during the drag (workaround removed)
- ✅ Text drag keeps the whole box on screen; timeline height `clamp(150px, max(25vh, 100vh - 620px), 280px)` → all six tracks fit at 1440×900
- ✅ Review items 1–13: rAF-throttled caption/text refresh (live while dragging); 8-sound cap in the UI; undo clears dangling selections; system `set` for Original output (no stray undo step); volume/fade reshape playing gains in place; Export waits for the audio library (retry once) and clamps trims to real file lengths; project `sanitize` deep-merges + drops malformed entries; Words/line rounded 1–20; library reload after a cancelled-but-processing upload; Delete key for audio; text attaches its ASS layer once; shared `public/editor/util.js` + `ass.js` (ids via `crypto.getRandomValues` — `randomUUID` needs https/localhost, phones use LAN http); unused ctx fields and section-banner comments removed; timeline tracks redraw only on their own state keys, filmstrip sprite LRU (48), unused decoded audio dropped
- ✅ Scenario A: home → peak (73–96) → Edit → 1080p editor → reframe (23 keyframes, 3.1s) → 90 YouTube captions + Karaoke → Trending text dragged → 20s tone −10 dB, fades 1 / 1.5s at +2s, original −12 dB → Phone/TikTok + safe zone → export 9s → 1080×1920, 23.02s; preview vs export SSIM 0.94–0.98; tone silent before 2.00s, fade 2–3s, −40.4 dB (−40.36 expected), fade-out 20.5–22s; original −12 dB confirmed by cancellation (−70 dB residual)
- ✅ Scenario B: reload restores format, keyframes, captions + style, text, audio, original level, Phone/TikTok; Undo disabled after load; Start over + undo/redo
- ✅ Layout: 1440×900 / 1280×720 no page scroll, 390px no sideways scroll
- Remaining: at 390px the "Project restored · Start over" toast wraps inside the phone top bar; Original-aspect output isn't re-fitted in older undo snapshots after a quality switch; sync by ear and real phones unverified
- Note: commit `9b0c06c` (pushed to `origin/feat/tiktok-editor`, 18:53) was not made by the coordinator — the agents were told not to commit

## Overnight job — Phase 9 (branch `feat/tiktok-editor`, 2026-09-23 → 24)

Unattended run: every item implemented, tested in the running app (headless Chrome via
puppeteer-core outside the repo, curl, real ffmpeg exports), one commit each, pushed. Anything that
cannot be made to work is listed with the reason instead of committed.

**Status:** ALL-ITEMS-DONE — all 6 bugs and 28 features committed and pushed in session 1 (session 2 was not needed; its timer was removed).

### Final pass
- ✅ Regression: every headless test re-run after the last feature (28 scripts, ~180 checks) — all pass; the only failures were test selectors that the later Publish/Overlays additions made ambiguous, fixed in the tests
- ✅ Layout: 1440×900, 1280×720, 390×844 — no sideways scroll or panel overflow with all 10 tools; empty Stickers/Cuts timeline rows now hidden so the video row stays in view on short screens
- ✅ Combined export: music track (ducked) + logo + timed sticker + colour background + a cut → 9.0 s video and audio, everything placed right
- ✅ `npm run build` clean; a read-only review of the whole diff raised two findings, both checked and not real (logo input numbering is right; the diarization timeout is generous)
- ✅ Follow-up fixes (2026-09-24, from use):
  - Export failed with "Numerical result out of range" on strong grades (bright + saturated + warm): `colorchannelmixer` only takes −2…2, so the matrix is scaled into range and the gain restored in `lutrgb`, clamped at white like the preview. Verified with every slider at max: export works, colours within ~4 of the preview
  - Transcribing a Hindi song with *Detect language* gave 0 captions: whisper judged English from the song's English opening line, and the item-4 reaction prompt made it hear only "(Music)". Now *Detect language* uses YouTube's recorded language (`declaredLanguage`, cached), else whisper's detection on 30 s from the middle of the clip; the reaction prompt is used only for English and a wordless result is redone without it. Verified: the song → Hindi, 366 words over 3:38; Ken Robinson (which the small model calls Welsh at 95 %) → English with its 8 laughter/applause tags; a TEDx talk → English
- Notes: open the app as `localhost` (a bare IP hops to nip.io, a different origin with separate saved projects); heavy optional models install through `setup.sh` (audio events, diarization, TTS ~450 MB total)

### Bugs
- ✅ 1. New section of the same video carried old captions/texts/music — projects are now stored per id (`project:<videoId>:<id>`, id in the URL as `p`); a section reopens the project it was opened from, a new section starts a fresh project that inherits only format, quality, view and caption style. Verified headless: A (text + 1:1) → B empty with 1:1 → A text back, same id
- ✅ 2. Google Fonts removed from `index.html`/`editor.html`: Inter and JetBrains Mono (OFL variable fonts, `@fontsource-variable/*`) served from `/vendor/fonts/…`. Verified headless: both pages request only localhost + YouTube hosts (+ the documented nip.io check), fonts load, no failed requests
- ✅ 3. Jobs are cancellable: `DELETE /api/jobs/:id`; `JobControl.signal` reaches `runFfmpeg`, `runYtDlp`, whisper/Demucs, Ollama and the limiter queue (a queued job leaves without taking a slot); shared source/audio downloads are ref-counted and stop only when every caller cancelled (callers without a signal keep them going; the `.part` stays for resume). Page side: `runJob` cancels on abort and on `pagehide`; Cancel export button, Cancel next to Transcribe, second click on a download / YouTube import cancels; export errors stay 15s. Verified: running + queued export cancelled (no ffmpeg left, next export fine), 4K source download (yt-dlp killed), 240s transcription (whisper killed), finder job; headless: Cancel export and leaving the page mid-export both stop ffmpeg
- ✅ 4. Export is disabled (with a tooltip) while auto reframe runs, since export reads the keyframes when it starts; re-enabled when reframe finishes or is cancelled. Verified headless: disabled during a 60s reframe, enabled after (27 keyframes), enabled after Cancel
- ✅ 5. `diskCached(kind, key, maxAge, make)` in `shared.ts` keeps small JSON results in `data/cache/<kind>/<key>.json` (write aside + rename, concurrent callers share one fetch, failures not stored): heatmap 6 h, comments 24 h, loudness forever (the audio never changes). Verified: heatmap 0.97 s → 0.00 s; signals for a 10-min talk 20.5 s cold → 7 ms in a fresh process
- ✅ 6. One limit, `MIN_CLIP`/`MAX_CLIP` = 15–90 s in `shared.ts`, used by AI suggestions and the finder (finder windows stay 20–60 s; only the edge snapping may now run to 90). Verified: finder on a 10-min talk with AI → 6 picks, 18.8–42 s

### Tier 1
- ✅ 1. Export normalises to −14 LUFS / −1.5 dBTP with two-pass `loudnorm` (pass 1 measures the finished mix audio-only, pass 2 applies one linear gain, then `aresample=48000`); `normalize:false` in the request skips it; silence (muted, no music) is left alone. Every export now goes through `-filter_complex_script`. Verified: talk 20 s −26.5 → −14.4 LUFS (peak −1.4), original −12 dB + tone track −10 dB with fades → −14.0 LUFS (peak −1.8), muted → −70 (no error), 48 kHz stereo AAC
- ✅ 2. **SRT** / **VTT** buttons in the captions panel header download the clip's captions (times relative to the clip start, cut to the clip; `public/editor/subtitles.js`). Whisper transcripts are kept in `data/cache/transcripts/` (key: video, range, language, vocals) and YouTube captions in `data/cache/captions/` (24 h). Verified headless: 8 cues in a 30 s clip, 0–30 s, SRT comma / VTT dot millis, header fits; same 20 s transcription 13.9 s → 0.10 s, and 0.06 s after a server restart
- ✅ 3. **Publish** tool (`public/editor/publish.js`): *Write title & hashtags* → `POST /api/moments/meta {videoId,start,end,transcript?}` (the clip's captions, else the video's YouTube captions, plus the video title) → Ollama JSON `{title ≤60 chars, description ≤200, 3–6 hashtags}`, cleaned server-side; editable fields saved with the project (`meta`), Copy per field and Copy all (clipboard fallback for LAN http), Cancel. Verified headless: 35 s TEDx clip → sensible title/description/6 tags, edit survives reload; warm model 6 s per request (first one after model load ~100 s on CPU)
- ✅ 4. Whisper only emits non-speech tags when its context already has some, so it now runs with `--prompt "(Laughter) So, as I said... (Applause)"`; tags (also multi-token and `*laughs*`) go to `Transcript.reactions`, not the captions, and the finder merges them into its lines for the laughter/applause signals and edge snapping. Verified: Ken Robinson 20–130 s → (Music) 20, (Applause) 22, (Laughter) 37/85/92/97/108/113 vs manual captions 37.3/85.9/92.1/108.9/112.7; 0 tags in the 36 caption lines; `collectSignals` turns them into laughter/applause signals; a Hindi interview transcribes identically with and without the prompt
- ✅ 5. SponsorBlock (`src/sponsorblock.ts`, sha256 4-char prefix API so the video id never leaves the machine, cached 24 h): the finder drops windows and picks with >2 s of sponsor / self-promo / interaction / intro / outro, and `poi_highlight` becomes a seed plus an interest feature (tag "viewer highlight", title/reason fallbacks). Network failure → no segments. Verified: `EC-guiNsZ4Y` highlight 143.2 s → top pick 89–152 s tagged *viewer highlight*; `dytUxaBbrRA` sponsor 1.2–11.9 s → none of 8 picks overlaps it
- ✅ 6. New **Overlays** tool (`public/editor/overlays.js`, rail order 25): progress bar on/off, top/bottom, colour, height 0.3–3 % of the frame, optional translucent track. One ASS vector shape growing with `\\t(\\fscx0→100)` from the left edge through `addAssLayer`, so preview and export match; saved with the project (`progress`) and inherited by new projects like the format. Verified headless: preview 10 % / 90 % of the width at 1 s / 9 s of a 10 s clip, export frames 0.100 / 0.900
- ✅ 7. Text tool: **Add hook** button and a **Hook** tab with 6 styles (7.5 % size, pop/rise); a hook always spans 0–3 s of the clip, sits at y = 0.2 (below the TikTok/Reels top bars) and takes the Publish title as its text when there is one. "Background" tab renamed "Box" so the five tabs fit. Verified headless: hook 0–3 s with the title while the playhead was at 10 s, 6 tiles, tabs fit, preview frame shows it under the top bar
- ✅ 8. `public/editor/shortcuts.js` owns the editor keyboard: Space/K, L (play, then 1.5×/2×), J (−5 s), ←/→ one frame, Shift+←/→ one second, Home/End, I/O set clip start/end at the playhead, S splits the caption under the playhead (`captions.splitAtPlayhead`), +/− zoom, 0 fit, Delete/Esc/undo/redo as before; `?` or the new keyboard button in the header opens a `<dialog>` sheet. Keys are ignored while typing and arrows stay with focused sliders/blocks. Verified headless: every key above, split + Ctrl+Z, typing "isolo" in a field triggers nothing
- ✅ 9. Three word animations — *Active word grows* (118 %, 80 ms), *bounces* (pops once), *outline* (spoken word gets a thick outline in the highlight colour) — and presets Grow / Bounce / Word outline. Scaling animations use `\\q2` with rows broken from a width estimate, because libass re-wraps a line while a word grows. Caption inspector: **Your presets** (save the current look under a name, apply, delete; `localStorage editor:captionPresets`, shared by every project). Verified headless: presets listed, previews for all three, saved preset re-applies Anton/outline after switching to Classic, export frame matches the preview, delete works
- ✅ 10. Publish panel → export settings (browser preference, `localStorage editor:export`, not undoable, shared by projects): Quality High (x264 medium, CRF 18) / Standard (veryfast, CRF 20) / Small (CRF 27, 128k audio), frame rate same / 30 / 60 (`fps` filter), loudness on/off. Exports are named `<Publish title or video title> <m.ss>-<m.ss> <w>x<h>.mp4` (server strips `\\/:*?"<>|` and control characters, ≤120 chars; the file on disk stays `export.mp4`). Verified headless: names with/without a title, 60 fps, loudness off −31.2 / on −14.2 LUFS, High 4.4 MB vs Small 1.6 MB for 10 s, settings survive undo + reload

### Tier 2
- ✅ 11. Music ducking: `GET /api/speech?v&start&end` turns the original audio's waveform into speech points (0.1 s steps, threshold 35 % of the clip's 95th-percentile level, 0.3 s hold between words, instant attack, 0.5 s release; only the corners are sent). Each audio track has `duckDb` (Off / −6 / −12 / −18 / −24, new tracks −12); the export applies `volume='<piecewise tree>':eval=frame` after `adelay`, the preview multiplies the same curve into its WebAudio gain ramps, so both duck alike; nothing ducks when the original is muted. Verified headless: new track −12, 1 kHz tone under a talk → narrow-band level −14.4 dB in pauses vs −25.9 dB under speech (11.5 dB)
- ✅ 12. Paste a channel (`@handle`, `/channel/`, `/c/`, `/user/`, optional `/videos|streams|shorts`) or playlist link on the home page → `POST /api/scan {url, limit}` job (`src/scan.ts`): yt-dlp `--flat-playlist` (latest 30, max 100) then every video's heatmap (4 at a time, disk-cached) → ranked by replay spike (top − median intensity, ignoring the first 3 markers where every video is replayed) with the top peaks; cards say "Replay spike 91% at 12:51" and open the analysis. A watch link that carries a playlist still analyzes the video. Verified: @veritasium 10 videos 4 s, a playlist 5 s; headless: 30 cards sorted by spike, card opens the analysis, watch+list URL analyzes, no errors
- ✅ 13. Batch export from the editor's Moments panel: tick any AI / found / replay-peak moments, optional *Auto reframe each clip* (MediaPipe on the 360p copy, in the page), **Export N clips as ZIP** (+ Cancel). Each clip reuses the current look — format, crop centre, caption style + loaded captions (`captions.assFor(state)`), texts, overlays, music (export hooks run per clip), export settings — with its own range and the pick's title as file name. `POST /api/batch {exports[≤20], name}` renders them in one job under the export limiter and packs a streamed stored ZIP (`src/zip.ts`, `zlib.crc32`, UTF-8 names, duplicate names numbered). JSON body limit raised to 20 MB. Verified headless: 2 heatmap picks + captions + progress bar + reframe → ZIP in 26 s, `unzip -t` OK, 2 × 1080×1920 (47.9 s, 28.8 s) with captions and bar burned in
- ✅ 14. **Color** tool (`public/editor/color.js`): presets Original / Vivid / Punch / Warm / Cool / Faded / Mono, sliders brightness, contrast, colour, warmth (double-click resets), `.cube` LUT upload (`POST /api/luts`, validated and normalised, stored in `data/media/assets/luts/`). One 3×3 matrix (brightness → CSS saturate matrix → warmth) + a contrast slope, computed in the page: preview draws through an sRGB SVG `feColorMatrix`/`feComponentTransfer` filter and a trilinear JS LUT pass; export gets the same numbers as `grade` → `colorchannelmixer`, `lutrgb`, `lut3d=interp=trilinear` before the captions. Saved with the project and inherited by new ones. Verified headless: mean RGB change neutral→Warm preview (+8.0, −0.6, −9.3) vs export (+6.3, −1.9, −11.3); sepia LUT preview (+13.2, +24.3, −10.4) vs export (+11.3, +22.4, −13.0)
- ✅ 15. Overlays → **Watermark**: handle text (ASS layer, Inter bold with a thin outline) and/or a logo image (`POST /api/images`, PNG/JPEG/WebP by magic bytes, ≤5 MB, `data/media/assets/images/`), corner or centre, size 5–50 % of the width, opacity; text stacks under (or above) the logo in the same corner. Logo: preview draws it on the graded picture (`preview.addDecoration`), export gets `logos:[{image,x,y,width,opacity}]` → `scale=w:-2,format=rgba,colorchannelmixer=aa` + `overlay` between the grade and the captions. Saved per project, inherited by new projects. Verified headless: text + logo top-right, export OK, preview vs export corner region mean diff 2.1/255
- ✅ 16. Publish → **Cover & thumbnail**: *Best frame* (`GET /api/bestframe`, ffmpeg `thumbnail` over 2 fps samples of the clip, seeks the playhead there), cover title (follows the Publish title until edited), **Cover PNG** (clip size) and **Thumbnail 1280×720** (16:9 crop around the same centre). Rendered by the export pipeline in `still` mode (`POST /api/export` with `still`: `-ss t`, one frame, PNG): crop at that time, colour grade, watermark/logo, the title as a big text layer; captions, texts and the progress bar left out. Verified headless: best frame 75 s of 60–90 s, cover 1080×1920 and thumbnail 1280×720 PNGs with the title and the Vivid grade
- ✅ 17. Captions panel → *Translate to* (English, Spanish, Portuguese, French, German, Italian, Indonesian, Turkish, Hindi, Urdu — the scripts the bundled fonts draw) → `POST /api/captions/translate` job: Ollama, 25 numbered lines per request, each answer carries its line number (the 3B model sometimes reorders), a dropped line keeps its original. The clip's captions get the new text in place (times and styles kept, word timings re-estimated), one undo step, Cancel; row hidden without Ollama. Argos/NLLB not needed. Quality: Spanish good; Hindi from the 3B model is rough — the status and tooltip say machine translation. Verified headless: 4 lines → Spanish, same count, undo restores; API returns lines in order for es/hi
- ✅ 18. Format → **Punch-in zoom** (110–130 %, hold 0.6–2.5 s): *On loud moments* (`GET /api/loud`: ebur128 momentary every 0.1 s over the clip, peaks ≥4 LU above its median, 4 s apart, about one per 8 s), *At playhead*, *Clear*; saved per project as `punches:[{t,d,s}]`. Preview shrinks the crop around its centre while a punch is on (works with reframe keyframes); export replaces `scale` with `zoompan` (`z` from `it`, same centre, `d=1`, output size, the source frame rate from `probeFps` or the chosen one). Covers take the zoom at their time. Verified headless: 3 punches on a 30 s talk, export 750 frames at 25 fps / 30.0 s audio, zoomed frame vs preview mean diff 6.7 (unzoomed 1.7, zoomed vs unzoomed 38.8)
- ✅ 19. Original audio inspector → **Clean up voice** switch (`audio.original.clean`) + *hear the cleaned clip* (`GET /api/clean-preview`, the clip's sound rendered with the chain; the live preview keeps playing the original). Export: `highpass=f=80,anlmdn=s=7:p=0.002:r=0.006` before the volume in the mix. Chosen by measurement on a talk with pink noise added: anlmdn −48 → −71 dB in pauses with speech level unchanged (−22.3 → −22.5 dB, correlation 0.99, 8 ms delay, ~10× real time) vs afftdn only −53 dB; no RNNoise model download needed. Verified headless: switch, cleaned preview served (audio/mp4), export OK
- ✅ 20. Stream recordings (`wasLive` from `isLiveContent`) without Most Replayed data: home page **Use live chat replay** → `POST /api/livechat` job (`src/livechat.ts`: yt-dlp `live_chat` subtitle, streamed line by line, messages shifted 6 s earlier for reaction delay, cached forever). The graph shows chat *bursts* — messages per 1/100 of the video above the median of the ±8 markers around, first/last 3 % dropped (hello/goodbye) — titled *Live chat activity*, with peaks. The finder falls back to the same data on its own and adds laughing (lol/😂/KEKW…) and cheering (pog/🔥/W…) chat bursts as comment-like reactions; tags say *chat spike*. Verified: 2 h stream `JIi4j5wxF1s`, 5,586 messages, 31 s incl. download, 5 peaks (top 08:22); headless page test; finder 106 s → 5 picks, two tagged chat spike
- ✅ 21. `scripts/setup-audio-events.sh` (run by `setup.sh`): uv venv with `ai-edge-litert` + numpy (~120 MB) and YAMNet (4 MB TFLite from MediaPipe's model bucket + class map) in `.tools/`. `scripts/audio_events.py` tags 16 kHz PCM from stdin (0.96 s windows, 0.48 s hop; laughter / applause / cheering / music groups). `collectSignals` runs it over the cached audio (≤3 h, cached forever): bursts ≥0.08 (quiet TED laugh ≈0.1, comedy club ≈0.5) become laughter/applause signals, used whenever the captions carry no such tags. Verified: Ken Robinson laughs heard at 39/86/109 s (manual tags 37/86/109), 12-min standup 41 laughs in 2.2 s, 20-min talk 3.7 s, repeat 3 ms; finder picks on the Hindi standup now tagged laughter + applause
- ✅ 22. **Stickers** tool (`public/editor/stickers.js`, rail order 22): 40 Noto Emoji PNGs (Apache 2.0, 256 px, `public/stickers/` + NOTICE) and image stickers (`/api/images` upload); a click adds one at the playhead for 2 s; own timeline track (up to 3 rows, move/trim, Delete); inspector with size (5–80 % of the width), position, start/end, delete. Preview draws them on the picture (dashed box when selected); export sends them as `logos` with `start/end` → `overlay … enable='between(t,a,b)'` (logo limit raised to 60, `sticker:<code>` resolves to the bundled PNG). Covers keep the stickers showing at their time. Verified headless: 😂 at 2–4 s, 30 %, x 0.7 → preview and export both show it at 3 s (yellow share 0.39 / 0.40) and not at 6 s
- ✅ 23. Editor header **Projects** menu: this video's projects (Publish title or clip times, saved time, current marked), click to open, Delete with a second click to confirm (deleting the open one starts a new project), **New project from this section** (`&new`, dropped from the URL once used so a reload reopens it). Home page video card: **Continue editing** chips (up to 6, newest first). Verified headless: two projects on one section, reload keeps the second, list shows both, delete, home chip opens the right `p`. Note: the home page moves from a bare IP to `<ip>.nip.io`, a different origin with its own storage, so open the app as `localhost` (phones use nip.io for both pages)

### Tier 3
- ✅ 24. **Cuts** tool (`public/editor/cuts.js`, rail order 12) + *Cuts* timeline track (drag to adjust, Delete brings one back): *Remove pauses* over 0.4 / 0.6 / 1 s (`GET /api/silences`: silencedetect with the floor 30 dB under the clip's peak, 0.12 s padding kept), *Remove “um” and “uh”* (filler words in the caption word timings), and **edit by text** — the clip's words as buttons: click cuts a word, click again keeps it, Shift-click cuts a run. Saved as `cuts:[{start,end}]` (clip time, merged). Preview steps over cut stretches while playing. Export lays everything out on the clip timeline, then trims the kept stretches from the finished picture *and* mix in pairs and joins them with one `concat` (video `select` drifts a frame per cut; `aselect` passes every frame in ffmpeg 8.0). Captions, texts, stickers and music are cut along with the picture. Verified: 38 cuts → video 17.44 s / audio 17.46 s (expected 17.46) in 4 s; headless: 3 pauses + 1 word = 4 cuts (2.92 s), preview never plays inside a cut, export 27.12 / 27.13 s vs 27.08 expected
- ✅ 25. Format → *Follow: whoever is talking* for Auto reframe (`speakerReframe`): faces from the face detector every 0.25 s, mouth movement from the MediaPipe **Face Landmarker** `jawOpen` blendshape (`public/models/face_landmarker.task`, 3.7 MB, fetched by `setup-reframe.sh`), faces tracked by position; the crop follows the face whose jaw moves most over 1.5 s, switching only after another face clearly out-talks it for 1 s. **Layout → Split · two people**: finds the pair of faces seen together most often (a cut to a wide shot of one person makes a second track that never co-occurs), stacks them top/bottom with each half centred on one person and zoomed so a face is about a third of its height; drag either half to adjust. Export: `split` → `split` + two crops scaled to half height + `vstack` in place of crop/scale (reframe keyframes and punch-ins don't apply in split). Covers follow the split. Verified headless on a podcast two-shot (Raj Shamani × Diljit, 360p): speaker reframe 6 keyframes in 6 s; split → host at x 0.25 on top, guest at 0.74 below; split export frame vs preview mean diff 5.0. Limit: a face the landmarker cannot read (mic in front of the mouth) counts as silent
- ✅ 26. `scripts/setup-diarization.sh` (run by `setup.sh`): sherpa-onnx in the shared LiteRT venv + pyannote 3.0 segmentation (5.8 MB) and 3D-Speaker CAM++ zh/en embedding (27 MB). `scripts/diarize.py` (16 kHz PCM on stdin → `{start,end,speaker}`), `src/diarize.ts` (`POST /api/captions/speakers` job, cached per range, cancellable). Captions panel **Label speakers** gives every caption in the clip the voice overlapping it most (S1/S2 tags in the list, one undo step); caption style **Colour by speaker** paints speaker 2+ in their own colours (light blue, yellow, pink…) in preview and export. Verified: 60 s podcast in 4.5 s (host 2–32 s, guest 31–46 s); headless: 2 voices, 24 captions (18 host / 6 guest), S1/S2 tags; export frame of a guest line has the guest colour (10.7k px)
- ✅ 27. `scripts/setup-tts.sh` (run by `setup.sh`): Piper (`piper-tts`, MIT) in the shared venv + 5 medium voices (English lessac/ryan, Hindi priyamvada/pratham, Spanish davefx; ~300 MB, `.tools/voices/`). `src/tts.ts`: `GET /api/voices`; `POST /api/tts` job → a *Voice · …* sound in the library; `POST /api/dub` job → every caption line of the clip spoken at its own time (sped up ≤1.5× to fit before the next line), mixed into one *Dub* sound the length of the clip, and with *Keep the music and effects* Demucs' `no_vocals` of the clip as a *Background* sound. Audio panel → **Voice** section (voice, text, *Read out* at the playhead, *Dub the captions*); dubbing mutes the original when the background came back, otherwise turns it to −24 dB. Works with translated captions (item 17) for dubbing into another language. No voice cloning (needs a GPU). Verified headless: voiceover track; 20 s dub + Demucs background in 23 s, original muted; export −14.1 LUFS and whisper hears the TTS reading the captions
- ✅ 28. Overlays → **Background**: Keep / Blur (strength) / Colour behind the person. MediaPipe **selfie segmenter** (`public/models/selfie_segmenter.tflite`, 250 KB, fetched here once): the preview runs it as an `ImageSegmenter` on the drawn picture and paints the person over a blurred copy or the colour; the export runs the same model on LiteRT (`scripts/segment.py`, masks smoothed over time) in a pre-pass over the clip as it will look (crop, zoom, split, grade) → lossless gray mask video → `alphamerge` over `boxblur` or `drawbox` fill, after the grade and under logos/captions. Covers work too. Verified: 10 s clip blur 6 s / colour 5 s to export; headless: preview 87 % vs export 85 % of the frame in the chosen colour
