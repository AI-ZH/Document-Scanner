# Document Scanner

**Turn your phone into a fast, private document scanner.**
Capture pages with the camera (or import photos), let the app find the paper edges, straighten, clean and enhance them, combine multiple pages, and export a single **PDF — optionally a searchable double-layer PDF with an invisible OCR text layer** — or plain images. Everything runs **100% on your device**: no server, no upload, no account.

<p>
  <a href="https://ai-zh.github.io/Document-Scanner/"><b>▶ Try the Web App</b></a> ·
  <a href="https://github.com/AI-ZH/Document-Scanner/releases/latest"><b>⬇ Download Android APK</b></a>
</p>

| Home | Live scan | Editor | B&W page |
| --- | --- | --- | --- |
| ![Home](docs/screenshots/home.png) | ![Live scanner](docs/screenshots/scanner.png) | ![Editor](docs/screenshots/editor.png) | ![B&W](docs/screenshots/bw.png) |
| **Adjust corners** | **Export (OCR double-layer PDF)** | **Done** | **中文界面** |
| ![Crop editor](docs/screenshots/crop.png) | ![Export sheet](docs/screenshots/export.png) | ![Export done](docs/screenshots/export-done.png) | ![Chinese UI](docs/screenshots/editor-zh.png) |
| **Paper size (v2.5)** | **Paper · A4** | | |
| ![Paper size](docs/screenshots/paper-sheet.png) | ![A4 locked](docs/screenshots/paper-a4.png) | | |

<p align="center"><sub>English & 简体中文 UI are both built in — switch with one tap (中 | EN pill) or follow your system language.</sub></p>

---

## Features

### 📷 Scan
- **Live camera scanner** — a native-style *document mode*: full-screen preview with a rule-of-thirds grid and a quad that hugs the paper edges (yellow while tracking → green once steady), quick presets **Original / Enhance / B&W**, torch toggle, and an optional **auto-capture** that fires once the page has been held still for a moment.
- **Zoom that adapts to the phone (v1.4)** — a zoom row (**0.5× / 1× / 2× / 3× / 5×**) and a draggable stepless slider sit above the shutter, plus fine two-finger pinch on the preview. A sub-1× range is offered whenever the camera HAL reports it (e.g. `zoom.min = 0.5`); if the HAL only exposes ≥1× but the phone has a separate ultra-wide rear lens, the scanner probes the other rear cameras once (comparing tiny frames to find the wider field of view) and adds a working **0.5×** stop that switches to that lens (the previous main zoom is restored when switching back). Otherwise a digital zoom takes over: the preview is scaled, edge detection runs on the zoomed centre crop, the live overlay follows it, and captures are cropped from the full-resolution still along the exact preview field of view so the saved page matches the yellow box rather than an upscaled frame.
- **Correct crop first (v2.1)** — the still-image detector sees the whole full-resolution photo, so a confident still quad (confidence ≥ 0.55) is the primary crop. The live box shown in the yellow/green frame refines the crop when the two agree, takes over when the still detector is weak or finds nothing, and never overrides a confident still quad it disagrees with — that swap was how a well-detected sheet (paper in front of a bright monitor) used to turn into an uncropped whole-desk photo. A quad that covers (almost) the whole frame is treated as *no crop* rather than a successful crop, slightly out-of-frame quads are repaired (clamped, or shrunk towards their centre), and anything uncertain keeps the one-tap manual-crop review prompt.
- **Dense forms and handwritten margins (v1.5.1)** — imported stills use closed contour-loop extraction to separate the paper outline from internal table grids, pale floor/wall regions, wood grain and cables. Detection runs at up to 720 px for photos while live preview keeps the lightweight path; curled or overlapping sheets can still be adjusted manually in the corner editor.
- **System-camera fallback for hidden lenses (v1.5)** — Android browsers/WebViews often hide manufacturer ultra-wide lenses (for example the Xiaomi 0.5× camera) and vendor Document modes from `getUserMedia`. The scanner therefore provides a persistent **System cam** shortcut: take the photo with the phone's own camera app, then return it to the same crop, enhancement, OCR and PDF pipeline. Lens enumeration also ranks labelled ultra-wide candidates and probes unlabelled rear devices when the web API does expose them.
- **Reliable edge detection (v1.2/v1.3/v2.8)** — pages are found on cluttered desks, wood grain and dark cables, even when the sheet runs past the frame edge: border-cut pixels are excluded from the RANSAC line fit and the true page edges are extrapolated cleanly instead of pinning corners onto the viewfinder frame.
- **Two-level paper threshold & frame-completed quads (v2.8)** — a pale tiled floor or light wall touching the sheet used to merge with it into one bright blob, so the crop came out wrong or not at all. The paper mask now re-thresholds the bright class (Otsu above the global threshold) and keeps the cleaner of the two candidates; when the sheet is cut by the viewfinder, a quad completed with the frame border competes with the extrapolated one and the winner is chosen by confidence × agreement with the paper mask (IoU). Real-photo checks: an A4 form on a tiled floor cut by the bottom edge went from "no usable edge / wrong trapezoid" to a tight bright quad at confidence 0.99; a table sheet on a wood desk from 0.46 "outline" to 0.98.
- **Smooth live tracking like a native document camera** — the yellow box is eased toward the latest measured quad by a requestAnimationFrame loop, so it glides with the paper at display refresh rate instead of jumping a few times per second. Detection runs faster (~7.5×/s) while the quad is still moving and relaxes to ~4×/s once the box is steady; a duty-cycle guard stretches the interval automatically whenever one frame costs long, so a slow phone never exceeds ~25 % CPU on detection and stays cool. The ease loop stops by itself when it has caught up, and turning **Auto crop** off stops the detection loop completely (zero CV work).
- **Snappy capture** — the still's dimensions are read from the JPEG/PNG/WebP header instead of a throwaway full decode; an ordinary JPEG within the storage cap is kept byte-for-byte (no re-encode); the thumbnail shown in the filmstrip and as the editor's first frame is already the cropped, enhanced page (rendered from the preview raster in a few ms) rather than the raw desk photo.
- **True page shape under perspective (v2.3)** — the rectified page's aspect ratio is now recovered from the square-to-quad homography (Zhang & He, "Whiteboard scanning and image enhancement", with the focal length assumed to be 0.9 × the photo's long side) instead of taking the largest of each pair of opposite edges. That old rule mixed the near, enlarged edge with the far, shrunken one under an oblique handheld view, so a keystoned A4 sheet came out at 0.90 instead of 0.707 and the text looked horizontally squished (≈20 % too narrow) once the page was turned to read. The same keystoned capture now rectifies to 0.72; the measured mean aspect error over simulated handheld views drops from 36 % to 2.4 %. The photo size is passed through every warp path (editor, quick pass, thumbnails, PDF export), and quads without a known frame size keep the old rule.
- **Auto crop switch** — turn edge-based cropping off to shoot the full frame; the choice is remembered and per-page (also toggleable in the editor).
- **Batch capture** — shoot page after page without leaving the camera; tap **Done (n)** to merge them into one document.
- **Camera → images** — every capture is also kept as a normal image page, so you can export scans as JPG/PNG (single file or ZIP) instead of PDF.
- **Import photos** — pick one or many images from the gallery; EXIF orientation is applied automatically.
- **Graceful fallback** — if camera access is denied the app offers the system camera (`capture`) or gallery picker instead.

### 🖼️ Document processing
- **Automatic edge detection & perspective correction** (pure JavaScript CV: a bright low-chroma paper mask → two-level Otsu threshold → region components → outer-boundary tracing → RANSAC fit of the four page edges (with optional frame-border completion for cut sheets) → corner intersections → confidence × mask-IoU ranking → edge-support and inside/outside contrast verification; pages touching or running off the frame are allowed, while inner tables, shadows and plain frames are rejected; a gradient-edge fallback handles non-paper backgrounds). Detection code was also rewritten for speed — typed-array contour tracing, a single-pass threshold scan and skipping the edge fallback when the paper quad is already confident — cutting a 760 px frame from ~157 ms to ~44 ms and a live 288 px frame from ~17 ms to ~9 ms on the benchmark machine.
- **Text-adaptive crop (switchable)** — after warping, the blank paper margins around the text block are trimmed automatically (local-mean ink detection + row/column projection, long shadow/border lines ignored, conservative padding). Toggle **Text crop** on/off per page.
- **Manual corner fine-tuning** — drag the four corners with a magnifier loupe for pixel-level precision, or tap *Auto detect / Reset*.
- **Manual crop ratio presets & lighter canvas (v2.9)** — the manual crop editor decodes a preview canvas capped at 1800 px (keeping full-resolution source coordinates when applying, so memory and touch latency drop on 12 MP photos) and offers **Free / A4 / 1:1** ratio chips that lock the quad aspect ratio while dragging corners. Pages whose original was already cleaned to save space explain why re-cropping is unavailable instead of opening a broken crop view.
- **Auto-straighten (deskew)** — projection-profile deskew with 0.1° refinement; toggle it on/off per page.
- **Edge / black-border cleanup** — trims residual dark borders after warping and whitens anti-aliased edge fringes; toggle it on/off per page.
- **Opens instantly (v2.1)** — opening a freshly captured page never blocks behind a full-screen spinner: the page thumbnail is on screen on the first frame, a real 760 px preview (decoded already downscaled, no full-resolution pixel buffer allocated) paints about half a second later, and the full-resolution result replaces it and is saved. The only indicator is a slim progress bar at the top of the preview.
- **Scanner-grade enhancement (v2.4)** — illumination is flattened with a per-channel morphological background estimate (closing ≈ 1/30 of the long side, bilinear gain up to 6×) so lamp fall-off, warm casts and deep hand shadows vanish while colour is kept; a paper-likeness gate keeps a dark desk dark in uncropped photos. A black/white tone curve then maps the dominant paper level to pure white and ink to black, and a two-scale sharpen (**v2.8**: a fine 3×3 unsharp for stroke crispness plus a wider-radius unsharp for local contrast) makes the ink pop without halos. Measured on a real archive-table photo: paper brightness p25 237 → 253, pixels > 245 from 51 % to 87 %.
- **Paper size lock (v2.5)** — an A4 sheet comes out as an A4 sheet. **Paper · Auto detect** matches the rectified page aspect against A4 (±4.5 %), Letter (±2.5 %) and Legal (±3.5 %) and snaps a match to the exact paper grid at the nearest round DPI (A4 from a 3508 px long side → 2480×3508, 300 DPI); a 3:4 phone photo (0.75) is deliberately left un-snapped. Tap the chip to open the *Paper size* sheet and pick **Auto detect / Original ratio / A4 / A5 / B5 / 16K / Letter / Legal / A3** — the page is reprocessed on the spot, the header shows `A4 · 1654×2339 · 200 DPI`, and while a paper is locked the **Text crop** chip is locked too (trimming blank margins is what turned a full A4 sheet into 889×1527 before). The choice is per page and remembered.
- **5 page filters** — every one of them is a single tap away and renders in place, without a blocking progress overlay:
  | Filter | What it does |
  | --- | --- |
  | Original | Perspective fix only |
  | Auto | Shadow removal, paper whitening, contrast stretch — best all-rounder |
  | Color | Richer saturation for stamps, seals and colour charts |
  | Grayscale | Clean grayscale text, smaller files |
  | B&W | Sauvola adaptive binarization + despeckle |
- **Rotate 90°**, **remove page**, **reorder/add pages** (continue scanning or import more) — single-page deletion is instant with a 6.5 s **Undo** toast rather than a modal confirmation.
- **Multi-select, filmstrip drag-sort, move between documents (v2.9, improved v2.10)** — enter **Select** to pick pages, **All / Select none**, move the selected block earlier/later, move pages to another document (or a new one, undoable), or delete them. Drag thumbnails on the filmstrip to reorder: mouse drag anytime; on touch, a horizontal swipe scrolls the filmstrip (so far pages stay reachable), a tap selects, and a ~420 ms long-press lifts a page for drag-sorting (v2.10). A hint line shows the gestures.
- **Batch on selected pages or the whole document (v2.10)** — *Batch…* (both in Select mode and the normal toolbar) opens a sheet with a **Selected N / All M pages** scope switch, offering rotate CW / CCW 90°, auto crop off/on, text crop off/on, re-detect orientation, auto-straighten off/on, border cleanup off/on, apply the current filter and apply the current paper size; selection and scroll position survive the batch. Multi-page imports and batch runs show a floating progress card with page count, fill bar, elapsed time and an estimated time left (v2.11). Low-DPI pages below 120 DPI get an amber badge with an optional standard-size upscale (~200 DPI) that is honest about interpolation adding print-friendliness rather than detail; background processing continues after leaving the editor and export waits for in-flight jobs.
- **Auto page orientation (v2.10, detector rewritten in v2.11)** — a pure-JS detector (`web/js/cv/orient.js`: binarisation → strip ruled table/frame lines → text-line axis from column gutters → body text-line left/right edge asymmetry) rotates sideways (90°) and upside-down (180°) pages upright on import, including real lab-report / ruled-table pages; centred layouts and blank pages conservatively stay put, and an unsure result says so instead of claiming the page is upright. Toggle the per-page **Auto orient** chip to undo or re-apply the automatic turns (manual rotations are kept), or switch it off globally in **Settings → Auto-orientation**. Pages below 120 DPI get an amber badge; tapping it offers an optional standard-size upscale (~200 DPI) with clear notice that interpolation makes pages print-friendly rather than adding detail. Background page processing continues after leaving the editor (shown by a floating pill) and re-uses an in-flight task on export so exports never fail with missing pages. If the original images were cleaned, changing filters or rotating still works from the processed page.

### 📄 Export
- **PDF** — one multi-page PDF from any number of pages. Page size *Fit to image*, *A4* or *Letter*; quality *Standard* / *High*; custom file name.
- **Searchable double-layer PDF (OCR)** — tesseract.js (WASM) runs locally and writes an **invisible text layer** above each page image, so the PDF looks identical to the scan but is searchable, selectable and copyable in any PDF reader. Every word is anchored at the bottom of its OCR box with the box's own height as font size, and the text stream is emitted in reading order (lines top-to-bottom, words left-to-right), so a drag selection lands on the printed words and copied paragraphs come out in order (v2.5). OCR languages: **Chinese + English**, English, or 简体中文. OCR results are cached per page, so re-exporting is instant. **v2.9**: low-resolution pages (e.g. small receipt/form crops around 45–65 DPI) are decoded into a larger OCR canvas (`ocrTargetSize`, long side raised to a 1300 px Standard / 1600 px High floor, capped at 4×, never enlarging the embedded PDF image). Because word boxes are normalised to the OCR canvas, the invisible PDF text layer stays aligned with the printed words (verified on a 527×490 B&W page: 685 chars recognised, searchable QUARTERLY/ARCHIVE, `verify_pdf.py --align` center-hit 0.934; on a tiny 112×125 crop, 4× upscaling raised output from 21 garbled chars to 145 chars — interpolation gives the engine more samples to work on but cannot invent detail absent from the source). Opening the export sheet also pre-warms the OCR worker in the background, and recognised text is stored on each page for home search.
- **Images** — export pages as JPG or PNG, all pages as a ZIP or just the current page. Chosen options are remembered for the next export (v2.7), and PDF metadata carries the real app version.
- **Save / Share** — in the browser the file downloads (or uses the Web Share API); in the Android app it is written to **Downloads** via MediaStore or opened in the system share sheet.

### 🎨 Experience
- Mobile-first UI with large touch targets, safe-area insets, bottom sheets, light **and** dark theme, and full **English / 简体中文** localisation — the home header carries a **中 | EN** pill switch (v2.6) that always shows both languages with the active one filled; the header title and subtitle fit without clipping from 360 px wide.
- **Scroll cues on the editor rails (v2.6)** — the filter strip, the page-action chips and the filmstrip fade their outer edge while more chips are off-screen, so a chip cut by the viewport reads as "scroll for more".
- **Zoom & pan the scan (v2.7)** — double-tap the editor preview to zoom to 2.5× at the tapped point, pinch between 1× and 6× for anything in between, drag to pan while zoomed and tap the `2.5× Fit` badge (or double-tap again) to snap back. Text stays crisp because the zoom is a CSS transform on the canvas; the zoom resets automatically when the page is reprocessed.
- **Export options are remembered (v2.7)** — OCR toggle & language, page size, quality, image format, scope and image quality are restored the next time the export sheet opens, across sessions.
- **PWA**: installable to the home screen on Android/iOS/desktop, with a content-hashed service-worker app-shell precache. **v2.9**: the precached shell is just the app code/styles/icons (~0.55 MB across 35 files) — the ~11.7 MB OCR models/engine live in a separate long-lived `doc-scanner-ocr-*` cache (shared across app upgrades) and are fetched lazily on first OCR or immediately via **Settings → Download offline OCR components**. After a version's first online OCR run or an explicit offline download, OCR works offline; on Android the APK always bundles OCR offline. **Auto-updates**: the app checks for a new service worker on load, on returning to the foreground and when the network comes back; a new version either reloads silently on the home screen or shows a one-tap *"New version ready — tap to refresh"* banner.
- **Android app**: the same web app bundled in a tiny WebView shell — **no INTERNET permission is requested**, so the "nothing leaves your phone" promise is enforced by the OS.
- Documents, page originals, processed pages and OCR caches are stored in **IndexedDB** on-device; nothing is synced anywhere.
- **Home organisation & storage hygiene (v2.9)** — instant home search matches both document titles and recognised OCR text (with a "Matched text" tag), pencil icons rename inline, deleting a document is undoable (and never drops its pages without the undo window), and **Settings → Document storage** shows each document's space usage and lets you clean original photos (`clean originals`) to reclaim space while keeping processed pages for viewing, export, OCR, filter changes and rotation. Switching routes clears the full-resolution CV rasters from memory, sharpening runs a single fused RGB pass, and if IndexedDB is unavailable the app shows a persistent banner warning that documents are held in memory only for this session.

---

## How it works

```
camera frame / imported photo
        │
        ▼
 detectQuad ── strategy 1: bright low-chroma paper mask → two-level Otsu threshold
        │                 (split pale tile / floor from the sheet) → open → outer boundary
        │                 (frame-cut pixels excluded) → RANSAC four-edge fit → corners →
        │                 frame-completed quad when the sheet is cut by the viewfinder →
        │                 confidence × mask-agreement ranking → step/contrast checks
        │      strategy 2: Sobel edges → Otsu → dilate → components → convex hull → 4 corners →
        │                 sub-pixel refinement   (fallback when strategy 1 is not confident)
        ▼
 warpPerspective (inverse homography, sub-pixel bilinear sampling)
        │
        ├─ rotate 90° (if needed)      ├─ trimBlackBorders + whitenBorderResidue
        ├─ illumination normalisation  ├─ Sauvola binarization + despeckle
        ├─ trimToContent (optional)    ← text-adaptive crop of blank margins
        ├─ estimateSkew + rotate       ├─ unsharp mask
        │
        ▼
 JPEG (colour/gray) or PNG (bilevel)  ──►  IndexedDB
        │
        ▼
 Export:  PdfBuilder  ──►  PDF with page image XObject + invisible text layer
                          (Helvetica/WinAnsi for ASCII, STSong-Light CID + ToUnicode CMap for CJK)
         ZipWriter   ──►  .zip of images (STORE, UTF-8 names)
```

- **No OpenCV.js, no pdf-lib, no build step** — the computer-vision pipeline (`web/js/cv/`), PDF writer (`web/js/export/pdf-writer.js`) and ZIP writer are original, dependency-free ES modules that also run under Node for unit tests.
- **OCR** uses vendored [tesseract.js](https://github.com/naptha/tesseract.js) 5.1.1 + `tessdata_fast` models, loaded lazily from `web/vendor/` (in the Android APK this is fully offline from day one; in the browser PWA models are fetched on first OCR into the dedicated OCR cache, or pre-downloaded in Settings, and work offline afterwards).
- **Double-layer PDF**: each page is an image XObject drawn full-bleed; OCR words are placed with a text matrix scaled to their bounding boxes, rendered in text render mode `3` (invisible) with horizontal scaling so selection highlights align with the printed text. A self-contained `ToUnicode` CMap maps the Identity-H glyph IDs of the built-in `STSong-Light` CID font back to UTF-16, which makes both PyMuPDF and pypdf extract the original Chinese/English text.

### Output quality in practice
Every filter shares the same geometric stage — perspective correction, black-border removal, illumination flattening (removes phone shadows and colour cast), deskew, percentile contrast stretch — and differs only in tone finishing: colour keeps saturation for stamps and seals, grayscale and B&W add unsharp masking and (for B&W) Sauvola binarisation with speckle removal. Pages are stored at up to 3000 px on the long side (**v2.8**, was 2600), i.e. roughly 255 DPI for an A4 page that fills the frame, which keeps close-up phone captures at near-native detail and is comfortably above what a phone screen or a normal print needs. Bilevel pages are embedded in the PDF as Flate-compressed 8-bit grayscale for maximum text fidelity and small files.

---

## Install / Use

### 1. Web app (PWA)
Open **https://ai-zh.github.io/Document-Scanner/** in Chrome / Edge / Safari.
- **Install to home screen**: Chrome/Edge → menu → *Install app* (or the in-app *Install app* card); iOS Safari → Share → *Add to Home Screen*.
- Camera access requires HTTPS — GitHub Pages and `localhost` qualify. For local development run `npm run serve` and open `http://localhost:8080`.

### 2. Android app (APK)
Download the latest `DocumentScanner-v*.apk` from [Releases](https://github.com/AI-ZH/Document-Scanner/releases) and install it (allow "install unknown apps" for your browser/file manager).
- Requirements: Android 10+ (API 29).
- The APK (~11 MB) bundles the entire web app, OCR engine and language data; **no INTERNET permission**.
- Source: [`android/`](android/) — a minimal Java Activity + WebView that serves `assets/www` from `https://appassets.androidplatform.net` via `shouldInterceptRequest`, forwards camera permission to `getUserMedia`, handles file picking / system capture, exposes a chunked save/share bridge, and routes the hardware Back button to the web app.

### 3. Build from source
```bash
git clone https://github.com/AI-ZH/Document-Scanner.git
cd Document-Scanner

# Web (zero build step — any static server works)
npm run serve                      # http://localhost:8080
npm run sw                         # regenerate web/sw.js after changing web/

# Android APK
cd android
gradle assembleDebug               # → app/build/outputs/apk/debug/app-debug.apk
# optional signed release build:
gradle assembleRelease -PDS_KEYSTORE=keystore/release.jks -PDS_KEY_ALIAS=documentscanner \
  -PDS_STORE_PASSWORD=*** -PDS_KEY_PASSWORD=***
```
Gradle copies `web/` into `android/app/src/main/assets/www` automatically before every build.

---

## Testing

74 Node unit tests and 157 Playwright E2E checks (all passing for v2.11.0).

```bash
npm test                           # 74 Node unit tests: CV pipeline, quad trust guard, paper matching/grid, camera-device ranking, zoom stops/slider, PDF writer + text alignment, ZIP
npm run e2e                        # Playwright E2E in headless Chromium (see below)
```
- **Unit tests** (`tests/cv.test.mjs`, `tests/crop-decision.test.mjs`, `tests/pdf.test.mjs`, `tests/organizer.test.mjs` (page reorder/move, search filtering, low-DPI target sizes, per-document storage cleaning, shared sharpening scratch), `tests/i18n.test.mjs` (every literal `t(key)` used in the UI exists in zh and en), and `tests/orient.test.mjs` (page-orientation detection across all four rotations, centred/blank/skewed guards), …) run the real pipeline on synthetic fixtures (`tests/fixtures/`, generated by `tools/make_samples.py`) and check corner accuracy, skew correction, crop-repair decisions, and PDF structure/ZIP CRCs.
- **PDF verification** — `tools/verify_pdf.py` opens exported PDFs with two independent parsers (PyMuPDF + pypdf) and asserts page count, image layer and that Chinese + English search terms are found with coordinates. With `--align` it also renders every page and checks that the invisible OCR word boxes sit on the ink (`center_hit` ≥ 0.6 per page, `ink_cov` reported), which is what makes a selection land on the printed text.
- **E2E** (`tests/e2e/run_e2e.py`) drives the real app in a 390×844 mobile viewport: imports photos → verifies auto-detection against ground truth and default text-adaptive crop → toggles **Text crop** and **Auto crop** off/on → pins the page to **A4** in the Paper size sheet (aspect 210:297, round DPI, Text crop locked) and back to Original ratio/Auto → switches to B&W (bilevel, filmstrip thumbnail refreshed) and checks it renders without a blocking overlay → double-taps the preview to 2.5×, drags to pan, pinches past 1× and resets with the badge → drags a corner with the loupe and applies → exports an OCR double-layer PDF (Chinese + English terms searched with PyMuPDF, text-layer alignment verified with `verify_pdf.py --align`, title extracted in reading order) → exports a ZIP of images → checks export options are remembered (reopened sheet shows them; a changed A4 + Standard choice yields an A4 PDF whose metadata carries the app version) → switches UI to Chinese → opens settings → scans through a fake camera video device (live quad, filter presets, zoom chips plus a stepless slider, digital zoom scaling the preview and cropping captures, unsafe zoomed quads falling back to a full frame with the manual-review banner, Auto crop off stopping the timer, auto-capture chip, shutter, Done, multi-page doc) → v2.10: auto-orient on sideways/upside-down imports and its chip/settings switches, partial-selection vs all-pages batch ops, and an 8-page filmstrip with real CDP touch events (swipe scrolls in Select mode, far-page tap selects, long-press + drag reorders); v2.11: batch progress card (count, fill bar, elapsed + ETA), self-hiding on completion, and per-page import progress. Screenshots in `docs/screenshots/` (including `mobile-select-scroll.png` and `mobile-batch-progress.png`) are produced by this run.

---

## Project structure

```
web/                        The PWA (deployed to GitHub Pages)
  index.html  manifest.webmanifest  sw.js (generated)
  css/app.css               Mobile-first styles, light/dark themes
  js/app.js                 Router + views (home, scanner, editor, crop, export sheet…)
  js/core/                  i18n (zh/en), IndexedDB store, browser↔pipeline glue, utils
  js/cv/                    Pure-JS CV: detect, geometry (warp/trim), deskew, enhance, content, pipeline
  js/ui/                    CameraScanner, CropEditor, icons, sheets/dialogs/toasts
  js/export/                PdfBuilder, ZipWriter, tesseract.js wrapper, exporter, save/share
  vendor/                   tesseract.js + core + tessdata_fast (eng, chi_sim) — offline OCR
  icons/                    App icons (generated by tools/make_icons.py)
android/                    WebView shell (Java), adaptive icons, Gradle build, APK output
tests/                      Node unit tests, fixtures, E2E script (tests/e2e/run_e2e.py)
tools/                      make_samples.py, make_icons.py, build-sw.mjs, fetch-vendor.mjs,
                            cv_harness.mjs, verify_pdf.py
docs/screenshots/           Screenshots used in this README
.github/workflows/          CI, Deploy PWA to Pages, Build Android APK
```

## Roadmap / ideas
- [ ] Batch OCR for very large documents with resumable progress
- [ ] Export to PDF/A-2b metadata profile
- [ ] Optional PIN-locked vault for sensitive scans
- [ ] iOS share-extension wrapper (Capacitor) reusing `web/`

## Credits & licenses
- [tesseract.js](https://github.com/naptha/tesseract.js) and [tesseract.js-core](https://github.com/naptha/tesseract.js-core) — Apache-2.0
- [tessdata_fast](https://github.com/tesseract-ocr/tessdata_fast) language models — Apache-2.0
- Built-in PDF CJK font reference: `STSong-Light` (standard Adobe CID font, not embedded)
- Document Scanner code — [MIT](LICENSE) © 2026 AI-ZH (ZiHao Wu)