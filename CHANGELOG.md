# Changelog

All notable changes to **Document Scanner** are documented here.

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
