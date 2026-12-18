# Changelog

All notable changes to **Document Scanner** are documented here.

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
