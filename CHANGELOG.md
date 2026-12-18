# Changelog

All notable changes to **Document Scanner** are documented here.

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
