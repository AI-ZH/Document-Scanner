# Changelog

All notable changes to **Document Scanner** are documented here.

## v2.11.0 — 2026-12-27

Bug-fix release: auto orientation now recognises real lab-report / ruled-table pages, the
orientation toggle no longer claims "already upright" when it is unsure, and long multi-page jobs
(imports, batch operations, orientation re-detection) show a determinate progress card with page
count, fill bar, elapsed time and an estimated time left. Android `versionCode` 20.
Unit tests: 74 (was 73); E2E checks: 157 (was 148).

### Fixed
- **Auto orientation failed on real sideways report pages.** On a real lab report photographed
  sideways, the v2.10 detector scored confidence 0.494 at the 640 px analysis size used by the
  editor (below the 0.50 threshold), so "Auto orient" answered *"Orientation looks correct — no
  turn needed"* and left the page sideways. The axis decision relied on a row/column projection
  variance ratio, which drifts with resolution and breaks down when ruled table lines and
  vertical column alignment dominate. The detector (`web/js/cv/orient.js`) was rewritten:
  binarise → **strip ruled lines** (any connected run spanning ≥ 50% of the page width/height:
  table borders, underlines, frame lines) → decide the text-line axis from the **gutter
  structure** left after morphological closing along each candidate direction (open gaps between
  columns; ratio ≥ 1.8 with ≥ 12% gutter fraction) → rotate the clean ink to test each of the
  four views and compare the left/right edge asymmetry of body-text bands by residual IQR. The
  exported API (`detectOrientation` → `{turns, confidence, axis, ratio}`,
  `ORIENT_APPLY_CONFIDENCE`) is unchanged. Verified: synthetic + real sample matrix 24/24 at the
  720 px import path and 19/24 at 640 px (sideways pages all correct, including the user's
  report at both sizes; upside-down low-res pages conservatively return 0 instead of guessing),
  the real report page correct in all 4 orientations at full resolution (15–45 ms per page).
  New unit test covers a synthetic ruled report/table page (centred title, info rows, bordered
  table, footer) rotated 0°/90°/180°/270°.
- **Misleading "already upright" message.** When auto-orient detection is uncertain (low
  confidence) the editor chip used to toast *"Orientation looks correct — no turn needed"* even
  for a sideways page. It now leaves the switch off and says *"Could not determine the
  orientation — rotate manually"*. Batch **Re-detect page orientation** reports how many pages
  could not be judged instead of counting them as already upright.
- **Home background pill said "Loading…" during reprocess jobs.** The pill now only tracks
  multi-page document processing (the new progress card covers batch work everywhere).

### Added
- **Progress + remaining time for multi-page work.** A floating progress card (`#work-progress`)
  shows page count (`Processing page d/n`, `Batch processing d/n pages`, `Checking page
  orientation d/n`), a determinate fill bar with percentage, elapsed time, and an ETA computed
  from the observed per-page pace (switches to "almost done" under ~1 s). It is driven by:
  multi-page import / pending-page processing, every batch operation (reprocess phase, orientation
  detection phase and the corner re-detection loop of batch auto-crop on), and stays visible
  across page switches; concurrent runs (e.g. an older document still finishing in the
  background) share one card via session counting so it never gets stuck on screen.
- E2E additions (9 checks): progress card appears during an 8-page batch with page count, an
  elapsed/ETA line and a fill width; after ~3 s the page counter, percentage and ETA have
  advanced (6/8, 75%); it hides itself and the completion toast reports the total; importing
  3 pages shows per-page progress and hides the card when done. New screenshot
  `docs/screenshots/mobile-batch-progress.png`.

## v2.10.0 — 2026-12-27

Feature release: auto page-orientation detection with a switch, batch operations on selected pages
(selected N vs. all pages), and a select-mode filmstrip that scrolls by swipe and reorders by
long-press. Android `versionCode` 19.
Unit tests: 73 (was 68); E2E checks: 148 (was 124).

### Added
- **Auto page orientation** (`web/js/cv/orient.js`, pure JS, no OCR). During processing the
  rectified page is analysed at 720 px: integral-image adaptive binarisation → row/column
  projection variance ratio (≥1.45) picks the text-line axis → text lines are segmented
  (hairlines, blobs and full-width rules dropped) → left/right edge residuals of body lines are
  fitted and their IQR asymmetry compared. Confident sideways/upside-down pages are rotated upright
  on import (`page.autoOrient`, `page.autoTurns`, `page.orientationConfidence`). New per-page
  chip **Auto orient** (compass icon) turns the automatic turns off/on — turning it off undoes
  only the automatic turns and keeps manual rotations; turning it on re-detects the stored
  original. New **Settings → Auto-orientation** switch (on by default); when off, imports keep the
  orientation they were shot in. Verified on real samples × 4 rotations (20/20 correct, 8–25 ms per
  page); centred layouts and blank pages conservatively return 0 turns.
- **Batch operations for selected pages** — in Select mode the toolbar now has an explicit
  **All / Select none** button (independent of the counter) and a **Batch…** entry that opens a
  batch sheet with a **Selected N / All M pages** scope switch (defaults to the selection).
  Operations: rotate clockwise / counter-clockwise 90°, auto crop off/on, text crop off/on,
  re-detect orientation, auto-straighten off/on, border cleanup off/on, apply the current
  filter, apply the current paper size. Selection and filmstrip scroll position are preserved
  after a batch run; turning auto crop on for a full-frame page re-detects corners or keeps it
  in whole-page mode instead of skipping.
- **Select-mode filmstrip scroll & long-press reorder** — previously the filmstrip had
  `touch-action: none` in select mode and any touch move started a drag, so with many pages
  (e.g. 24) pages beyond the first screen could never be reached while selecting. Now
  `.thumbs-scroll.in-select { touch-action: pan-x }`: a horizontal swipe scrolls naturally, a tap
  toggles the page, and a ~420 ms long-press lifts the page for drag-sorting (with touchmove
  suppression and a click guard after the drag). A hint line under the toolbar explains
  "Tap to select · long-press to drag-sort · swipe to scroll".

### Fixed
- **Pages ≥ 6 could not be selected in multi-select mode** on phones (root cause above).
- **No way to batch-edit only some pages**: batch previously always applied to every page; the
  old "已选 N 页" button doubled as select-all/clear. Both issues are replaced by the new
  All/Select none toggle and the scoped batch sheet.
- **Batch "auto crop on" skipped full-frame pages** with the wrong "original cleaned" toast;
  it now re-detects corners or enables whole-page mode and only reports skipped pages whose
  original was actually removed.

### Tests
- `tests/orient.test.mjs` (5 new): all four rotations of left-aligned text pages detected
  correctly, upright returns 0, centred layouts and blank/micro rasters return 0, skewed pages
  stay upright. `tests/i18n.test.mjs` covers all new zh/en keys.
- E2E section 14 (24 new checks): sideways import auto-rotates upright (rotation 3, portrait
  output), per-page chip off/on, settings switch on/off behaviour, 180° upright fix; partial-
  selection vs all-pages batch ops (text crop off, auto crop off/on, rotate CCW), scope default,
  selection preserved; 8-page filmstrip with real CDP touch events — `touch-action: pan-x`,
  swipe scrolls (scrollLeft 126 px) without selecting, tap selects page 8/8, long-press + drag
  reorders 8 → 7.

## v2.9.1 — 2026-12-23

Patch release: multi-select toolbar label fix + i18n regression guard. Android `versionCode` 18.
Unit tests: 68 (was 65); E2E checks: 124 (was 123).

### Fixed
- **"Move later" button in the multi-select toolbar showed the raw key `moveLater`.**
  `app.js` asked for `t('moveLater')` while the dictionary defined the key as `moveLate`;
  the lookup miss fell back to returning the key string itself. The button now uses the
  existing `moveLate` entry and reads **后移 / Later**.
- **Regression guard**: new `tests/i18n.test.mjs` statically scans every literal `t('key')`
  call across `web/js/**` (including ternary keys and `CAM_FILTER_KEYS`) and fails the build
  if any key is missing from `STRINGS` or lacks non-empty zh/en text; a dedicated test pins
  the `moveLate` label in both languages. The E2E suite now also asserts the rendered
  multi-select toolbar contains no raw i18n key names.

## v2.9.0 — 2026-12-23

Merged release combining the planned **v2.8.1** reliability/performance fixes with the
**v2.9.0** experience batch. Android `versionCode` 17. Unit tests: 65 (was 56); E2E checks: 123 (was 98).

### Fixed
- **Garbled OCR on small/low-DPI pages.** `blobToCanvas` decoded the raw page size (e.g.
  527×554 px, ~47 DPI) straight into Tesseract, producing broken recognition and corrupted
  double-layer PDFs. OCR now targets a larger temporary canvas (`ocrTargetSize`: long side
  raised to ≥1300 px Standard / ≥1600 px High, ≤4× upscale, `createImageBitmap` scaled decode) without
  enlarging the embedded page image. Because `recognize()` stores word boxes normalised by
  the OCR canvas size, PDF text-layer alignment is unchanged — verified on the 527 px page
  (`verify_pdf.py --align`: searchable "QUARTERLY / ARCHIVE", `center_hit` ≥ 0.6).
- **Leaving the editor aborted background processing.** Batch processing stopped as soon as
  `state.view !== 'editor'`, causing later exports to fail with "missing processed page".
  Background processing is now keyed by `docId` (shared promise across callers, a floating
  progress pill on any screen), per-page jobs are locked across queues, deleted pages or
  deleted documents can never be "resurrected" by a late write-back, and export waits for
  in-flight reprocessing and finishes pending pages first.
- **Native image drag broke desktop thumbnail reordering.** The `<img>` inside a filmstrip
  thumbnail started an HTML5 drag (`pointercancel`), cancelling custom drag-sort; images
  are now non-draggable (`draggable="false"` + `dragstart` guard).
- **Undoing a move-to-new-document left an empty document shell.** Empty target documents
  are deleted on undo, and empty/trashed documents are hidden from lists; home now shows
  the background-work indicator immediately after routing.

### Performance & storage
- **Fused two-scale sharpening** (`sharpenScan`): single RGB pass combining fine (3×3) and
  wide unsharp bands instead of three grey conversions and three full-image passes.
- **Shared scratch buffers**: `blur3Gray` reuses a module-level `Float32Array`; source
  full-size rasters capped at 1 and warped rasters at 2 in the LRU cache, with all pixel
  caches cleared on route change.
- **Lower peak memory**: preview bitmaps decoded directly via `decodeImageScaled` to
  ≤1600 px; manual crop editor canvas capped at 1800 px (coordinates still mapped back to
  full-resolution `srcW`/`srcH`).
- **Slim service-worker shell**: precache drops from 11.73 MB to ~0.55 MB (35 files, zero
  `vendor/` binaries). OCR engine/models live in a versioned `doc-scanner-ocr-*` cache that
  survives app-shell upgrades, cached runtime (`cache: 'default'`, no forced reloads on
  every install), plus **Settings → Download offline OCR components**.
- **IndexedDB unavailability banner**: if the store falls back to in-memory storage, a
  persistent top banner warns that data is not saved across sessions.
- **OCR worker pre-warming** on opening the export sheet or changing OCR language.

### Experience
- **Home search, rename & undoable delete**: instant search across titles and cached OCR
  body text (with match tags and empty state), pencil-button inline rename, and delete
  page / delete document without confirmation modals but with a 6.5 s **Undo** toast
  (trashed docs purged on next launch).
- **Multi-select, drag-sort & move between documents**: filmstrip drag reorder (mouse or
  touch in Select mode), select-all, move selected earlier/later, move pages to another or
  new document (undoable), Android Back exits select mode first, local selection updates
  avoid re-rendering the preview.
- **Batch actions**: apply rotation, current filter, or current paper size to all pages.
- **Low-DPI badge & optional standard-size boost**: pages < 120 DPI show a badge; opt-in
  upscales to a 200 DPI grid with explicit explanation that interpolation does not add
  detail. A separate paper-style output size keeps aspect if paper is unlocked.
- **Clean originals to reclaim space** (per document in Settings) with exact space stats;
  after cleaning, viewing/export/OCR/filter changes/rotation still work from the stored
  processed bitmap (no perspective/text-trim re-applied; only `deltaRot` since storage),
  and re-crop is politely blocked with a toast. Bounds are documented: re-crop and auto
  edge-detect need the original photo, and grayscale/B&W pages cannot regain colour.
- **Manual crop aspect presets** (`Free / A4 / 1:1`) via `.ratio-chip` (Centroid-preserving
  equi-ratio corner scaling, auto-detect/reset also keep the locked ratio).

## v2.8.0 — 2026-12-22

"Sharper edges, faster frames, crisper scans" release: edge detection on hard real photos,
a several-times faster detector, and higher-resolution / sharper output.

### Edge detection accuracy
- **Two-level paper threshold.** A pale tiled floor or light wall touching the sheet used to
  merge with the paper into one bright blob. The paper mask now also thresholds the bright
  class on its own (`otsuAbove`) and keeps the cleaner of the two candidates, so the sheet is
  separated from pale backgrounds instead of being swallowed by them.
- **Frame-completed quads.** When the sheet is cut by the viewfinder (a page running off the
  bottom of the photo), the missing sides used to be extrapolated from noise or dropped. The
  frame border now stands in for those sides (`frameCutLines` + `ransacQuad(..., cutLines)`);
  the extrapolated and frame-completed quads compete and the winner is picked by
  **confidence × agreement with the paper mask (IoU)**. This fixes the "wrong trapezoid"
  regression on cut pages while keeping true extrapolation for pages whose corner is out of
  frame (`makeHardScene` still accurate to < 10 px).
- **Frame-contact edge step.** `edgeStepScore` skips sampling points that fall outside the
  frame instead of counting them as misses (a border-touching side could never pass 0.42).
- Real-photo results on the benchmark set: A4 form on a tiled floor cut by the frame
  0.46 "outline" → 0.98 bright quad; 12 MP photo of the same scene "full frame" → 0.99 clipped
  quad (still and live); other fixtures unchanged.

### Response speed
- `extractContourLoops` rewritten on reusable typed arrays (no `Map` + per-vertex arrays),
  and the edge fallback is skipped when the paper-region quad is already confident — a 760 px
  detection frame drops from ~157 ms to ~44 ms, a 288 px live frame from ~17 ms to ~9 ms
  (benchmark machine, Node).
- Illumination normalisation replaced three divisions per pixel with a lookup table;
  `warpPerspective`, `rotateArbitrary` and `rotateInPlace` step their sampling coordinates
  incrementally per row and divide once per pixel.
- Live camera cadence: steady ~4 Hz, tracking ~7.5 Hz, auto-capture ~7 Hz, plus a duty-cycle
  guard (`interval ≥ 3.2 × measured frame cost`) so slow phones back off automatically
  instead of heating up.

### Scan clarity
- Two-scale sharpening (`sharpenScan`): fine 3×3 unsharp for stroke crispness + wider-radius
  unsharp for local contrast (auto / grayscale; colour gets a lighter version). No halos on
  table lines or coloured header bands.
- Stored page bitmaps up to **3000 px** on the long side (was 2600) — an A4 page that fills
  the frame is now ≈ 255 DPI instead of ≈ 220 DPI, keeping close-up captures at near-native
  detail.

### Tests
- Unit tests: 56 (new synthetic scene "sheet cut by the frame merged with a pale floor tile",
  verified at both 640 px still and 288 px live scale; plus the existing corner-extrapolation
  hard scene).
- E2E: 98 checks — all pass (screenshots refreshed).

## v2.7.0 — 2026-12-22

"Polish" release: inspect scans up close with preview zoom, remembered export options, and
a handful of real bug fixes.

### Added — zoom & pan the editor preview
- The processed page in the editor can now be inspected up close: **double-tap**
  (or double-click) zooms to **2.5×** around the tapped point, **two-finger pinch**
  zooms continuously between 1× and 6×, one finger (or the mouse) drags to pan while
  zoomed, and a **corner badge (`2.5× 复原 / Fit`)** snaps back to fit in one tap.
  Ctrl+wheel / trackpad pinch zooms around the cursor on desktop.
- Pan is clamped so the page never leaves the frame; pinch below 1× snaps back to fit;
  the zoom resets automatically whenever the bitmap is rebuilt (filter, rotate, paper,
  crop) so the preview never shows a stale transform.
- `.preview-wrap` gets `touch-action: none` so the gesture zooms the page instead of the
  browser viewport; text stays crisp because zoom is a CSS transform on the canvas.

### Added — export options are remembered
- OCR on/off, OCR language, page size (Fit / A4 / Letter), quality (Standard / High),
  image format (JPG / PNG), image scope (all / current page) and image quality are saved
  to local settings when a export starts and restored the next time the export sheet
  opens (also across sessions). A single-page document no longer overwrites the
  remembered multi-page scope.

### Fixed
- **Filmstrip thumbnails went stale.** Reprocessing (filter / rotate / paper / deskew)
  rewrites `page.thumb`, but the `<img>` in `.thumbs-scroll` was painted once at mount
  and never updated. `syncEditorControls()` now pushes the fresh thumbnail into the
  strip, so the strip matches the page after every edit.
- **PDF metadata said "Document Scanner 1.0".** Creator and Producer now carry the real
  app version (`Document Scanner 2.7.0`). The version lives in one place,
  `web/js/core/version.js`, imported by the UI and the exporter.
- **Quick preview pass cleared the OCR cache marker.** `processStoredPage({store:false})`
  resets `page.ocrLangs`; the quick 820 px pass now snapshots and restores it, so the
  cached OCR text survives until the full-resolution pass legitimately invalidates it.
- **Exporting during a reprocess could mix old and new page data.** The export now waits
  for the background reprocess queue to settle before preparing pages.

### Testing
- New E2E checks: filmstrip thumbnail equals `page.thumb` after switching to B&W;
  double-tap zooms to 2.5× and shows the badge; a drag pans the zoomed preview; the badge
  returns to 1×; two-finger pinch zooms beyond 1×; export options are saved after
  exporting and reflected when the sheet is reopened; changing to A4 + Standard and
  exporting again yields an A4 MediaBox and metadata that contains the real version.
- 55 unit tests, 97 E2E checks pass.

## v2.6.0 — 2026-12-21

"Clearer controls" release: an unmistakable language switch, a header that no longer clips, and scroll cues on the editor rails.

### Changed — language switch (home header)
- The lone globe icon-button is replaced by a **中 | EN pill**: both languages are always
  visible and the active one is filled in brand blue (`role="switch"`,
  `aria-checked`, `aria-label="Switch interface language (中文 / English)"`). The whole
  78×40 pill is one tap target; tapping flips the language and `<html lang>` follows
  (zh-CN / en). Previously only a bare outline globe hinted at "language" — and it did
  not even look like a button.
- **Header fits again.** Brand logo 44 → 42 px, tighter paddings, title uses
  `clamp(17px, 5vw, 19px)` with ellipsis, and the taglines were shortened
  (zh 「本地处理 · 离线 · 双层 PDF」, en "On-device · searchable PDF"). At 390 px and
  360 px wide both the title and the subtitle now render in full; before, the subtitle
  was cut mid-phrase next to the buttons.

### Added — scroll cues on the editor's horizontal rails
- The filter strip, the page-action chips (Auto crop / Paper / Text crop / Rotate / …)
  and the page filmstrip **fade their outer edge** (26 px mask gradient) while more
  content is off-screen, and fade on the left once scrolled past the start. Before, the
  chips that did not fit (e.g. "Rotate") were simply sliced off at the viewport edge
  with no hint the row scrolls.
- Edge state refreshes on scroll, after every editor re-render and whenever chip
  labels or locked states change width.

### Testing
- New E2E checks: the switch shows 中 and EN, the active half is the current language,
  `role`/`aria-label` are set, the tap target is ≥ 70×40, the subtitle is not clipped;
  after a tap 中 is highlighted and `<html lang>` = zh-CN; the action rail gets `fade-r`
  when chips are off-screen, flips to `fade-l` at the end and back.
- 55 unit tests, 84 E2E checks pass.

## v2.5.0 — 2026-12-21

"Paper-aware scans + copyable OCR" release: an A4 sheet comes out as an A4 sheet, and
the invisible OCR text layer sits exactly on the printed words.

### Added — paper size (智能识别纸张尺寸，可手动修改)
- **`PAPER_SIZES` / `paperSize()` / `matchPaper(aspect, tol)`** (`web/js/cv/geometry.js`):
  ISO A3/A4/A5/B5, Chinese 16K, US Letter and Legal. `matchPaper()` maps a rectified
  page aspect (normalised to ≤ 1) to the closest paper: A4 at ±4.5 %, Letter at ±2.5 %
  and Legal at ±3.5 % — tight enough that a 3:4 photo (0.75, only 2.9 % from Letter)
  and a 3:5 photo (0.6) stay un-snapped. Anything below 0.3 returns no match.
- **`paperOutputSize(paper, longPx, landscape)`** chooses the nearest round DPI
  (long side ÷ 11.69 in for A4) and rounds the page to the exact paper grid:
  A4 from a 3508 px long side → 2480×3508 (300 DPI), from 2341 px → 1654×2339 (200 DPI).
- **`quadOutputSize(quad, maxSide, imgW, imgH, paper)`** forwards the paper to the
  rectifier, so the warp itself lands on the paper grid instead of an arbitrary aspect;
  `fitToSize()` (centre-crop / pad, never stretch) and `rotateInPlace()` finish the job:
  deskew rotates about the centre while the raster keeps its paper dimensions, and the
  final page is fitted to the exact A4 canvas.
- **Pipeline**: `processPage(src, { …, paper })` — `'auto'` (default in the app) matches
  the detected quad against A4 / Letter / Legal and snaps to that paper when it is within
  tolerance; `'none'` keeps the previous behaviour; an explicit id (a4, a5, b5, k16, a3,
  letter, legal) forces that paper regardless of the photo. Under a paper lock the
  text-adaptive crop is skipped (a trimmed sheet is no longer a full sheet) and every
  filter — including Original — is emitted on the paper grid. `meta.paper` reports the
  paper that was applied.
- **Editor UI** — new chip **Paper · Auto detect / A4 / …** next to Text crop opens a
  *Paper size* sheet: **Auto detect / Original ratio / A4 / A5 / B5 / 16K / Letter /
  Legal / A3**. Picking a paper reprocesses the page on the spot, the size line in the
  header shows `A4 · 1654×2339 · 200 DPI`, and **Text crop** turns grey with a lock
  icon (tapping it explains why). The choice is stored per page (`page.paper`) and
  survives reloads / re-processing; snapping the sheet also follows rotation.
- **Size line appears immediately (fix)** — the header line (`A4 · 1654×2339 · 200 DPI`)
  is now inserted by `syncEditorControls()` as soon as the page has finished processing;
  before it was only rendered if the page happened to be ready when the editor mounted.

### Fixed — OCR text layer could not be selected or copied
- **Wrong baseline in `pdf-writer.js`.** Each OCR word was placed at
  `baseY = boxTop − boxH × 0.16`, where the variable actually held the *top* edge of the
  OCR box in PDF (bottom-up) coordinates. The whole invisible text layer was therefore
  drawn about one text line **above** the printed words — every engine could extract the
  text (so "the file has text"), but a long-press / drag selection snapped to blank
  paper or the previous line, which reads as "text cannot be copied".
  Words are now anchored at the box bottom: `baseY = offY + (1 − y1) × drawH + boxH × 0.2`.
- **Saner font sizes** — `fontSize` was `boxH × 1.02` … in practice ranging from 3.3 pt
  to 99 pt for one page of 9 pt text; it is now `min(boxH, 400)` with the horizontal
  scale clamped to 0.35–3, so the invisible glyphs match the print.
- **Reading order** — new `sortTextItems()` groups words into lines by vertical overlap,
  sorts lines top-to-bottom and words left-to-right, joins words with a space when the
  gap exceeds 0.45 of the overlap and lets wrapped lines rejoin at ≥ 0.5 overlap. Copied
  text now reads "QUARTERLY ARCHIVE REPORT …" instead of tesseract's block order.
- **Verification** — `tools/verify_pdf.py` gained `--align`: it renders each page with
  MuPDF and measures how many word boxes have their centre on ink (`center_hit`) and how
  much ink they cover (`ink_cov`). Before the fix the shipped `e2e-ocr.pdf` has
  center_hit 0.086 / 0.068 and ink_cov 0.231 / 0.484; after it 0.843 / 0.902 and
  0.381 / 0.945 (page 1 / page 2). E2E now exports with `--align` and asserts
  `center_hit ≥ 0.6`, `ok`, and that the title is extracted in order; 2 new unit tests
  (line grouping; a synthetic page whose words must land on the ink, center_hit ≥ 0.9).

### Measured
- Paper lock on the `photo_fullframe` A4 sample (1920×2600 capture, quad aspect 0.7385):
  Original ratio → 2022×2287 (0.884), A4 → 1827×2584 (0.7070, 221 DPI).
- E2E editor flow: a 0.96-aspect form is **not** snapped (auto); pinning A4 yields
  769×1087 at a round 93 DPI with the header `A4 · 769×1087 · 93 DPI` and a locked Text
  crop chip; Original ratio restores 984×950 with text crop back on; Auto restores again.
- OCR alignment: word-box centre hit rate 8.6 % / 6.8 % → 84.3 % / 90.2 %, ink coverage
  23.1 % / 48.4 % → 38.1 % / 94.5 %; 55 unit tests, 77 E2E checks pass.

## v2.4.0 — 2026-12-21

"Scanner-grade enhancement" release: pure white paper, black crisp ink, clean B&W.

### Changed — illumination flattening & tone
- **Per-channel morphological background estimation** in `normalizeIllumination()`:
  the photo is downscaled to ~480 px, each RGB channel is morphologically
  closed (dilate → erode, radius ≈ 1/30 of the long side) and lightly blurred
  to estimate the local paper colour, and every pixel is divided by its
  bilinearly sampled background gain (capped at 6×). Light fall-off, warm lamp
  casts and deep hand shadows are flattened in a single pass; colour stays.
  The old single-channel max-filter background (blocky, systematically too
  bright) is gone.
- **Paper-likeness gate**: the gain is blended by a smoothstep of the local
  background brightness (48–78). Dark furniture in an uncropped photo (desk,
  floor) stays dark instead of being amplified into noisy colour, while shaded
  paper (background luminance ≥ 80) still receives full gain.
- **New `scanTone()` black/white curve**: the dominant paper level (3-bin
  smoothed mode of the bright histogram) is mapped to pure white
  (`hi = mode × 0.90`), black point at the 0.4 % darkest percentile clamped
  below `0.55 × paper`, gamma 1.10. It replaces the global 0.8 % / 99.7 %
  contrast stretch that left the paper grey. Nearly flat pages fall back
  untouched.
- **Sharper strokes**: `unsharpMask` now runs after deskew in Auto (0.5, r3),
  Color (0.35, r3) and Grayscale (0.5, r3). B&W keeps Sauvola (k = 0.2) plus
  despeckle on top of the new normalisation.

### Fixed — border residue and text-adaptive crop
- `whitenBorderResidue()` runs **after** the illumination is flattened (only
  real dark residue next to the page edge is still dark then), and its strict
  flood is limited to the border band so a deep shadow no longer whitens a
  whole corner of the page.
- Text-adaptive crop switched its ink test to **morphological closing
  (black-hat)**: the paper edge against a dark desk is no longer mistaken for
  ink, so the content box still hugs the text block when auto crop is off.

### Measured
- Real archive-table photo (1440×1920): paper pixel brightness p25 237 → 253,
  share of pixels > 245: 51 % → 87 %, median saturation 0.024 → 0.008; page
  opens in 0.42 s and a filter switch takes ~0.28 s.
- Reconstructed shadowed table photo: paper p25 175 → 247, pure-white share
  19 % → 76 %.
- 3000×4000 synthetic phone capture of an A4 page (lamp vignette, deep hand
  shadow, blur 1.1 px, noise σ3): rectified to 2236×3160 (270 DPI) in ~1.0 s;
  Auto and B&W both keep every table rule and small glyph; B&W is 93 % pure
  white.
- Tests: 49 unit tests (2 new: paper whitened while a dark desk stays dark;
  dark desk around an uncropped sheet is not content), 63 E2E checks pass.

## v2.3.0 — 2026-12-21

"True-shape rectification" release: pages keep their real aspect ratio under perspective.

### Fixed — rectified text is no longer squashed horizontally
- **`quadOutputSize()` mis-measured the page under an oblique view.** It took
  the largest of each pair of opposite edges (`max(top, bottom) × max(left, right)`).
  In a handheld, keystoned photo the near edge is enlarged and the far edge is
  shrunk, so mixing them over-estimated the width/height ratio — a keystoned A4
  capture came out at 0.90 (851×943) instead of 0.707, leaving every glyph
  ~20 % narrower once the page was turned to read (the "字被压瘦" report).
- **New `quadAspect(quad, imgW, imgH, focal = 0.9)`** (`web/js/cv/geometry.js`)
  recovers the rectangle's true aspect from the unit-square → quad homography
  `H = [m1 m2 m3]` (Zhang & He, "Whiteboard scanning and image enhancement"):
  shift `H` to the principal point at the image centre, then the page's two
  orthogonal edge directions have 3D lengths `|M|² = |m'|² / f² + mz²` and the
  aspect is `|M1| / |M2|`. The focal length is assumed to be `0.9 × long side`
  (≈ 26 mm-equivalent phone main camera); corner noise of ±4.5 px moves the
  estimate by only ~1.2 %.
- **`quadOutputSize(quad, maxSide, imgW, imgH)`** now keeps the larger measured
  edge only as the resolution anchor and derives the other side from the
  rectified aspect. Quads without a known frame size (legacy calls, `tiny.jpg`)
  and degenerate quads fall back to the previous rule; a full-frame quad returns
  the photo's own dimensions.
- **Every warp path passes the photo size**: `warpAndRotate()`,
  `rectifiedRaster()` (editor + cached quick pass + thumbnails) and
  `processPage()`.
- **Measured**: the keystoned A4 capture that rectified to 851×943 (0.902) now
  comes out 679×943 (0.720 vs the true 0.707); a real desk-table photo
  (fronto-parallel) is unchanged (1191×734 vs 1190×731). Pinhole simulation
  (tilt 10–58°, roll ±30°, 1960 in-frame views): mean aspect error 36.1 %
  (p90 79 %) before → 2.4 % (p90 5.9 %, max 12 %) after.
- **Tests**: 3 new cases in `tests/cv.test.mjs` — projected paper recovered
  across tilt/roll for portrait and landscape sheets, the real keystoned quad,
  and full-frame / `maxSide` cap / legacy / degenerate fallbacks (47 total).

## v2.2.0 — 2026-12-21

"Smooth like a native document camera" release: live overlay tracking, capture latency.

### Changed — live overlay
- **The yellow box now glides with the paper instead of jumping.** Detections
  still arrive a few times per second, but the drawn quad is eased toward the
  latest measured quad by a `requestAnimationFrame` loop (τ ≈ 70 ms, 0.25 px
  paint quantisation). In a 3.2 s recording of a moving page the overlay
  repainted on 105 of 167 animation frames (~33 fps of visible motion) while
  only 10 detections ran; the loop stops itself as soon as the box has caught
  up (0 rAF work on a steady scene) and is cancelled when tracking is cleared.
- **Adaptive detection cadence.** ~6×/s (`DETECT_MS_TRACK = 165 ms`) while the
  quad is still moving, ~3×/s (`330 ms`) once the movement between detections
  is under 2 % of the frame diagonal, ~4×/s (`260 ms`) while searching, and
  ~5.5 Hz with auto-capture on. CV never runs at the fast cadence on an empty
  desk.
- **Clearer, lighter box.** Thinner coloured stroke (3.2 dp) with a soft dark
  under-stroke so the yellow line stays readable on white paper; smaller
  corner handles. Still a plain canvas stroke — no shadow blur, no full-screen
  fill.

### Changed — capture latency
- **No throwaway full decode on the shutter.** `camera.capture()` used to
  `createImageBitmap` the still only to learn its width/height for mapping the
  live quad. The dimensions (EXIF orientation applied) are now parsed straight
  from the JPEG / PNG / WebP header (`imageDimensions` in `core/util.js`):
  ~5 ms at 4× CPU throttle. The photo is decoded exactly once, in the processor.
  (Digital-zoom captures still decode — they crop from full-resolution pixels.)
- **12 MP stills are no longer re-encoded.** `normalizeSourceBlob` keeps an
  ordinary JPEG that is already within the storage cap byte-for-byte
  (`MAX_SOURCE_SIDE` 3400 → 4096, i.e. a 4000×3000 camera still fits) and
  draws only the 760 px detection preview from the decoded bitmap. The source
  cache keeps 2 rasters instead of 3 to offset the larger buffer.
  Measured with 4× CPU throttling: `createPageFromPhoto` on a 4000×3000 JPEG
  went from ~1.6–2.0 s to ~0.95 s.
- **The first thumbnail is already the cropped, enhanced page.**
  `previewThumb()` warps + enhances the page at ≤148 px from the preview raster
  that detection already produced (~50–100 ms at 4× throttle). The camera's
  filmstrip, the scanner's page counter and the editor's first frame now show
  the final crop immediately instead of the raw, uncropped desk photo.

### Tests
- `tests/util.test.mjs`: header dimension parsing — JPEG SOF, EXIF orientation
  5–8 (both byte orders), PNG IHDR, garbage/truncated input.
- E2E: the overlay ease settles on the tracked quad and stops its rAF loop;
  a captured page shows a cropped thumbnail in the filmstrip straight away.
- 44 Node tests, E2E all checks passed.

## v2.1.0 — 2026-12-21

Crop-reliability and editor-responsiveness release.

### Fixed
- **A confident still detection can no longer be replaced by a drifted live
  box.** In v2.0.0 the live preview quad always won when it disagreed with the
  still detector. The live box comes from a 288 px video frame (≈approximate
  mapping into photo pixels, smoothed and lagging), and when it drifted into the
  bright background around the sheet — paper on a desk in front of a bright
  monitor — the capture was "cropped" along a frame-sized quad, i.e. saved as
  the whole photo, flagged suspect at capture and unflagged again by the
  processor. Now: a still quad at confidence ≥ 0.55 wins; the live box is used
  to refine when both agree, or to take over when the still detector is weak
  (yields only to a clearly more confident live box, and stays flagged) or
  missing.
- **A quad covering (almost) the whole frame is not a crop.** Candidate quads
  whose clamped area exceeds 94 % of the frame are rejected in the crop
  decision (`maxAreaRatio`), so a leaked/background Live quad reads as "no
  usable quad" → manual-crop prompt instead of a silent full-frame result.

### Changed
- **The editor opens instantly — no full-screen spinner.** `processPending`
  no longer shows a blocking "Processing page 1/1…" overlay. The page thumbnail
  is painted on the first frame (`drawPageThumb`), then a quick first pass
  (`processStoredPageQuick`: the stored original is decoded *already scaled*
  to ≈1100 px via `createImageBitmap` resize options, so the 30+ MB
  full-resolution buffer is never allocated just for the first preview) paints
  a 760 px render, and the full-resolution pass replaces it and persists. Only
  the slim `.preview-progress` bar is shown.
- The `.preview-busy` overlay and its i18n strings were removed.
- Measured in headless Chromium with 4× CPU throttling (390×844, DPR 2):
  an 8.7 MP photo now shows the thumbnail at 0 ms after the editor appears, a
  real processed preview at ~0.7 s, and the stored full-resolution page at
  ~3.9 s — previously everything was hidden behind the spinner for the whole
  ~4 s.

### Tests
- `tests/crop-decision.test.mjs`: +2 cases (whole-frame quad rejected; confident
  still beats a conflicting live box; weak still yields to a clearly stronger
  live box, flagged; faint live-only box flagged). 40 Node tests in total.
- `tests/e2e/run_e2e.py`: asserts the editor has no `.preview-busy` element at
  all and opens without a full-screen spinner after a camera capture.

## v2.0.0 — 2026-12-18

Reliability and responsiveness release. The crop path was rebuilt around a single
decision point, the editor no longer blocks on a spinner for every tap, and the
two oversized "Archival" filters were removed.

### Fixed
- **A page that was detected is now always cropped, or explicitly flagged.** The
  old flow had two independent veto points (capture fusion and the processing
  step) and a `src.det === null` branch that produced an uncropped full-frame
  page with `cropSuspect` still `false` — so the user saw a yellow box while the
  editor opened the whole desk photo with no warning. Cropping decisions now live
  in one module (`crop-decision.js`): a slightly out-of-frame quad is repaired
  (clamped, or shrunk towards its centre) instead of being thrown away, the live
  box the user framed always wins over a conflicting still detection, and a page
  without a usable quad is always marked for review.
- **Aspect-ratio mismatch no longer discards the framed box.** When the preview
  track and the still photo disagree in aspect (16:9 preview, 4:3 sensor, or the
  reverse), the live quad is mapped through a centre-crop model instead of being
  rejected by a hard 4 % gate.
- **Background bleeding into the page.** A pale floor/tile region that merges with
  the sheet produced a high-confidence paper-region quad running off the frame
  edge, which cropped away part of the table and kept a wedge of floor. A
  frame-clipped paper-region quad now defers to a closed contour outline that
  fits inside the frame, and still photos are detected on the preview grid
  itself (no resampling, which used to destroy the contour candidate).
- **B&W despeckle** no longer allocates a JS array per connected component — on a
  dense table page that allocation dominated the whole filter.

### Changed
- **No more "processing…" between taps.** Filter and toggle changes paint from
  memory instead of decoding, re-encoding, writing IndexedDB and re-decoding.
  The source pixels and the rectified bitmap are cached per page, the first pass
  renders a small preview immediately and the full-resolution render replaces it
  a moment later, and taps are queued (coalesced per page) instead of being
  dropped by a `busy` guard. Chip and meta states update optimistically; the
  full-screen spinner is replaced by a slim progress bar. The preview is a canvas
  so no image decode is needed to display a result.
- **Archival / Archival B&W filters removed** — they only differed by a fixed
  A4 · 300 DPI resample, which was neither obvious in the UI nor useful on a
  phone, and their 3508 px output made every filter change slow. Documents saved
  with an archival filter are migrated to **Auto** and re-processed on open.
- Removed the now-redundant `quad-guard.js` (superseded by the repair-based crop
  decision) and the archival badge in the editor meta row.
- Stored page bitmaps are capped at 2600 px on the long side (≈220 DPI for a
  full-frame A4 page), which keeps filter changes fast without hurting legibility.

### Tests
- New `tests/crop-decision.test.mjs`: repair-not-reject for out-of-frame quads,
  rejection of fully-outside or degenerate quads, still/live agreement and
  disagreement, single-source use, explicit "no usable quad" reporting.
- New pipeline test for the rectified input path (cached warp reuse).
- 38 Node tests pass; Playwright E2E passes (filter switch without a blocking
  overlay, export, OCR, camera flow).

## v1.5.1 — 2026-12-18

Still-photo crop fix for dense forms/tables, pale desks and large blank handwritten areas.

### Fixed
- **Closed contour-loop detector** — edge extraction now reconstructs individual marching-squares loops instead of treating a connected edge component's convex hull as the page. This separates the outer paper boundary from dense table grids, wood grain, cables and pale floor tiles that previously merged into the frame boundary and caused `full-frame` fallback.
- **Dense-table scoring** — contour quads are accepted only when they have sufficient edge coverage, inside/outside brightness separation, convex geometry and plausible area/aspect/angles; internal table cells are rejected by the same boundary-contrast checks.
- **No handwriting-induced bottom-edge drift** — contour-derived corners are no longer globally PCA-refit on forms where a weak lower paper edge is surrounded by handwritten strokes; Douglas–Peucker contour vertices preserve curled and irregular borders better.
- **Higher-resolution still detection** — imported/captured photos now run the fallback detector at up to 720 px instead of 480 px, where a weak lower edge could disappear. Live camera frames keep the lighter detector path to avoid extra heat and battery use.

### Tests
- Added a regression scene matching the real court-statistics photo: pale floor leak, wood background, dense upper table and sparse handwriting in the blank lower half.
- 37 Node tests pass; Playwright E2E passes.

## v1.5.0 — 2026-12-18

A safety-first crop release for real multi-lens Android phones, especially devices such as the Xiaomi 14 Ultra where the browser/WebView does not expose the system camera's 0.5× lens.

### Added
- **Conservative quad guard** — live and still-detected corners are validated for convexity, visible area, side degeneration, implausible angles and extrapolation outside the photo. An unsafe auto crop is no longer warped into a skewed image containing desk/shadow wedges; the app keeps the full captured frame and marks the page for review.
- **One-tap crop review** — uncertain pages show an amber “Review crop edges” banner in the editor and pulse the **Adjust** button. Existing saved pages with geometrically invalid auto corners are flagged when the editor opens, without overwriting manually adjusted corners.
- **System-camera capture shortcut** — a compact **System cam** action is always available beside the camera toggles (and remains in the permission fallback). It opens the phone's own camera through the file/capture intent, so lenses and modes hidden from the web camera API (including manufacturer 0.5× / document modes where supported by the camera app) can be used before returning to the scanner's crop, enhancement and export pipeline.
- **Lens candidate ranking** — ultra-wide-labelled devices are probed first, labelled front cameras are excluded with Chinese/English label patterns, unlabelled WebView devices are still tested by field of view, and up to five candidates are considered.

### Changed
- Live hints older than 1.5 s are not used for capture; the previous 2.5 s window could apply a stale quad after the paper moved.
- While edge tracking is briefly lost, the last box turns amber and the status explicitly says edges are unstable/retrying instead of showing “looking for edges” together with an apparently confident yellow quad.
- Capture metadata now includes quad age, stability and confidence for debugging and fusion decisions.

### Platform limitation
- Chrome/PWA and Android WebView can only use cameras and zoom ratios exposed by the web platform. On many Xiaomi/HyperOS devices the physical ultra-wide camera and the system Document mode are not exposed to `getUserMedia`; the in-app web preview therefore cannot reproduce the native camera's 0.5× stop or vendor document-detection quality. The system-camera shortcut is the supported workaround in this release; a native CameraX bridge remains a larger future APK-only direction.

### Tests
- New `quad-guard.test.mjs` coverage for normal, far-outside, degenerate, collinear, edge-touching and marginal quads plus deviation math.
- New `camera-devices.test.mjs` coverage for front/wide labels and unlabelled WebView enumeration.
- 36 Node tests pass; Playwright E2E passes and now verifies the safe full-frame fallback + review banner for an over-zoomed synthetic capture.

## v1.4.0 — 2026-12-18

Stepless zoom and zoomed-capture alignment fixes.

### Added
- **Continuous zoom slider** — under the quick stops (0.5× / 1× / 2× / 3× / 5×) there is now a draggable slider for arbitrary values (e.g. 1.4×, 2.7×), with a live value label and filled progress track. Two-finger pinch is finer (0.02 steps instead of 0.1) and no longer rebuilds the zoom row while gesturing, so the slider thumb is never replaced mid-drag.
- Pinch works from the separate ultra-wide lens too: spreading fingers past the switch threshold returns to the main camera at the matching zoom.

### Fixed
- **Zoomed captures could shift the crop box on real phones** — when the still photo aspect differs from the preview stream (typically a 4:3 photo vs a 16:9 preview), digital zoom previously cropped the centre of the *whole photo*, while the live quad came from the centre crop of the *preview*; the vertical centre offset made the saved crop drift. The capture rectangle is now the preview's zoomed field of view mapped into still coordinates, and the live quad is transformed into exactly that output image.
- **Edge detection while digitally zoomed** now analyses the same centre-cropped field the user sees (mapped back to full-frame coordinates), instead of the wider unzoomed frame where the paper occupies fewer pixels and desk edges can interfere.
- Switching to the ultra-wide lens and back no longer resets the main zoom: the previous main-camera ratio is restored, hardware zoom is re-applied to the new track, and slider/pinch values requested during the asynchronous lens switch are queued instead of dropped.
- The one-time ultra-wide probe no longer interrupts the stream after the user has manually zoomed, and its early-exit paths no longer reset zoom / tracking state.
- Hardware zoom constraints from rapid slider/pinch movement are coalesced (trailing flush), and the final value is awaited before `takePhoto()`, so the captured still matches the requested ratio.
- Full-resolution stills are decoded with explicit EXIF orientation handling (with a fallback for older browsers), matching the stored-photo pipeline.

### Tests
- New `sliderRange` unit coverage (digital / native sub-1× HAL / separate ultra-wide lens); 26 Node tests total.
- E2E extended with a stepless slider drag (2.7×, no matching stop, value label) alongside the existing chip and 2× capture assertions; full suite green.

## v1.3.0 — 2026-12-18

0.5× ultra-wide zoom, and captures that crop exactly what the yellow box framed.

### Added
- **0.5× zoom stop** — the zoom row is now **0.5× / 1× / 2× / 3× / 5×**:
  - when the camera's `zoom` capability range starts below 1× (e.g. `min = 0.5`, common on phones whose HAL exposes the ultra-wide lens through zoom ratio), the sub-1× stop is shown and driven natively through `applyConstraints` (a non-standard minimum such as 0.6× also gets its own rounded stop);
  - when the HAL only exposes ≥ 1× but the phone has a separate ultra-wide rear camera, the scanner probes the other rear cameras once at startup (comparing 40×30 luma frames to find the camera with a wider field of view) and adds a **0.5×** stop that switches to that lens; if no wider lens is found nothing is shown and nothing changes;
  - `setZoom` / pinch / capture all understand the ultra-wide lens (native view at 0.5×, torch state reset, tracking restarted).

### Fixed
- **Capture now crops along the live quad shown on screen** — previously the still-image detector silently overrode the preview quad whenever its confidence passed 0.25, which on close-up photos of a large sheet produced a square, skewed page full of desk. The live quad is now mapped into the captured photo through a field-of-view-aware "contain" transform (handles 4:3 stills vs 16:9 previews, digital-zoom centre crops and ultra-wide lens switches) and wins when the two disagree; the still detector is only used as a refinement when it agrees within ~4.5% of the diagonal, or when no live quad exists.
- **Detector no longer pins corners to the viewfinder frame** — boundary pixels on the frame border (where the page was cut off) are excluded from the RANSAC line fit, and extrapolated corners (paper running off-screen) are kept instead of being clamped onto the frame edge. A sheet that fills the frame is now warped along its real edges.
- Still-image detection rejects wild corner extrapolations (> 15% outside the frame) before using them as page corners.

### Tests
- New `tests/zoom.test.mjs`: stop planning for `zoom.min = 0.5`, non-standard sub-1× minima, clipped hardware ranges and the ultra-wide-lens stop (25 Node tests total).
- Hard-scene CV test now expects the true extrapolated corner outside the frame; E2E re-run end to end (captures carry the live-crop corners, zoom stops, OCR double-layer PDF, ZIP).

## v1.2.0 — 2026-12-18

Edge detection that actually hugs the page, camera zoom on every phone, and PWA self-updates.

### Added
- **Zoom row in the scanner (1× / 2× / 3× / 5×) on every device** — uses native hardware zoom (`applyConstraints`) when the camera exposes it (stops snapped to 1–5× within range), otherwise falls back to digital zoom: the preview is scaled, the live edge overlay and detection hint are mapped into the zoomed viewport, two-finger pinch sets any 0.1× step, and captures are centre-cropped from the full-resolution still (`ImageCapture.takePhoto` when available) so a 2× capture is a true 640 px crop of a 1280 px photo, not an upscaled frame.
- **PWA update flow** — the app now calls `registration.update()` on load, when returning to the foreground and when the device comes back online. When a new service worker takes control, the home screen reloads silently; mid-task it shows a *"New version ready — tap to refresh"* banner instead of leaving users stuck on a cached old build.

### Changed
- **Edge detector v3 (rewritten first strategy)** — bright low-chroma paper mask (`gray − 1.4·chroma` to reject warm wood grain) → Otsu → morphological opening → connected components → **outer-boundary tracing** (excludes inner table lines/text holes) → **RANSAC four-edge line fit** with deterministic sampling and PCA refinement → corner intersections → verification by edge-step support along all four sides and inside/outside contrast. Corners may now sit outside the frame (up to 30%) so pages running off-screen or lying against a frame edge are still cropped tight. The gradient strategy runs only as a fallback when the bright strategy is not confident, which keeps the per-frame cost low.
- Detection frame 288 px at ~3 Hz (~4.5 Hz with auto-capture) — fewer pixels per frame than v1.1 while keeping tracking responsive.
- `versionName 1.2.0` (`versionCode 3`), service-worker cache refreshed.

### Tests
- New unit tests: synthetic hard scene (wood-grain desk, pale strip leak at the frame edge, page running off the bottom-left corner) detected with corners within a few pixels at both full and 240×320 sizes; 21/21 passing.
- E2E extended: app version check, zoom control visible with 1×/2×/3×/5× stops, digital zoom scales the preview, live quad stays tracked at 2×, capture at 2× produces a half-size centre crop, and the resulting page still carries detected corners and the selected filter.

## v1.1.0 — 2026-12-18

Camera & cropping overhaul — cooler on the phone, and it actually hugs the page.

### Added
- **Auto crop switch in the scanner** — when off, the live detection loop is stopped entirely (no CV work, much less heat) and captures keep the full frame; the state is remembered.
- **Per-page Auto crop / Text crop toggles in the editor** — edge-based cropping and text-adaptive margin trimming can be switched on/off independently, with instant reprocessing. Turning Auto crop on re-detects the page edges from the stored original if none were kept.
- **Text-adaptive crop (new CV module `content.js`)** — trims blank paper margins around the text block using local-mean ink detection and row/column run projections; long straight shadow/border lines are ignored, the trim is padded and capped so content is never cut. Enabled by default for non-archival filters; archival filters keep A4 · 300 DPI.
- **Live zoom stops** when the camera exposes zoom capabilities (e.g. 0.5× / 1× / 2× / 3×), plus torch and auto-capture chips.
- **Camera quick presets** Original / Enhance / B&W, persisted as the default filter.
- Live preview quad is passed as a crop hint to the captured still when the still detection does not find clean edges.

### Changed
- **Scanner UI rebuilt after the native document camera**: full-screen preview, rule-of-thirds grid, yellow→green tracking quad with plain stroke (no shadow blur, no full-screen dimming), bottom zoom / toggles / big shutter / thumbnail / Done.
- **Much lighter detection loop**: 320 px frame at ~4 Hz (~5 Hz with auto-capture), reusable frame canvas and scratch buffers, overlay repainted only when the quad moved; detection no longer runs while a capture is busy, and the view resumes correctly after returning from the background.
- **New edge detector**: shared scratch buffers, area downsampling, separable morphology, two strategies (gradient edges + bright-paper region) with frame-touching / inner-table / low-contrast rejection; typical frame 3–10 ms on desktop at 320 px.
- Photo import now detects edges in the same decode pass (no second 1400 px decode).
- Archival output is re-pinned to exactly 3508 px long side after straightening trims.
- Service-worker cache version bumped; Android `versionName 1.1.0` (`versionCode 2`).

### Tests
- 20 Node unit tests (new: content-box detection, shadow-band rejection, pipeline textCrop vs archival exemption).
- E2E extended for both editor switches, live quad, Auto crop off stopping the timer, filter presets and scanned-page filter.

## v1.0.0 — 2026-12-18

First public release.

### Added
- **Web app (PWA)**: mobile-first, installable, fully offline (service-worker precache), light/dark themes, English + 简体中文 UI.
- **Live camera scanner**: real-time document edge detection overlay with corner stabilisation, torch toggle, auto-capture, unlimited batch capture, live page thumbnails; graceful fallback to the system camera / gallery when camera access is unavailable.
- **Image → PDF / images**: import photos from the gallery, multi-page documents merged into a single PDF, or export pages as JPG/PNG (single file or ZIP).
- **Edge detection & perspective correction**: original pure-JS CV pipeline with sub-pixel edge refinement and full-frame fallback.
- **Manual corner editor** with magnifier loupe, auto-detect / reset, rotate.
- **Document filters**: Original, Auto (shadow removal & whitening), Color, Grayscale, B&W (Sauvola), **Archival** and **Archival B&W** (A4 · 300 DPI: deskew, black-border cleanup, denoise, sharpen, resample to 3508 px).
- **Per-page toggles** for auto-straighten (deskew) and edge/black-border cleanup.
- **Searchable double-layer OCR PDF**: invisible text layer from local tesseract.js OCR (Chinese + English, English, or 简体中文) with accurate coordinates; OCR cache per page.
- **Export options**: page size (Fit / A4 / Letter), quality (Standard / High), custom file name, Save (Downloads) and Share.
- **Local storage**: IndexedDB for documents, originals, processed pages and OCR caches; storage usage display and "delete all" in Settings.
- **Android app**: WebView shell with bundled assets, no INTERNET permission, camera permission forwarding, system file picker / camera capture, chunked save to Downloads (MediaStore) and share sheet, hardware Back handling, adaptive launcher icon. Signed release APK attached to the GitHub release.
- **Tests & tooling**: 17 Node unit tests, Playwright end-to-end test, PyMuPDF/pypdf PDF verification, synthetic fixtures generator, icon generator, service-worker manifest generator, vendor fetch script.
- **CI/CD**: GitHub Actions for unit tests, GitHub Pages deployment and APK builds.
