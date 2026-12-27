/**
 * Browser glue between stored blobs / canvases and the pure-JS CV pipeline.
 *
 * Two caches keep the editor responsive: decoded source canvases and rectified
 * (warped) rasters. Changing a filter or a toggle reuses both, so a tap costs a
 * filter pass and one encode instead of decode + getImageData + detect + warp.
 */
import { detectQuad } from '../cv/detect.js';
import { processPage, fullQuad, isBilevelFilter, dpiForRaster } from '../cv/pipeline.js';
import { warpPerspective, quadOutputSize, rotate90, orderCorners, clampQuad, quadAspect, matchPaper, paperSize, paperOutputSize } from '../cv/geometry.js';
import { resizeRaster } from '../cv/image.js';
import { sharpenScan } from '../cv/enhance.js';
import { store } from './store.js';
import { uid, decodeImage, decodeImageScaled, rasterToCanvas } from './util.js';
import { repairQuad } from './crop-decision.js';
import { detectOrientation } from '../cv/orient.js';

export const MAX_SOURCE_SIDE = 4096; // stored original resolution cap (fits a 12 MP 4000×3000 still untouched)
/** Long side used for the on-screen / stored page bitmap. */
export const PROC_MAX_SIDE = 3000;

/* ------------------------------------------------------------------ caches */

const SRC_CACHE = new Map();   // pageKey -> {key, raster}
const WARP_CACHE = new Map();  // pageKey -> {key, raster}
const SRC_CACHE_LIMIT = 1;   // full-resolution source RGBA is 30–48 MB; keep only one
const WARP_CACHE_LIMIT = 2;  // rectified working rasters are smaller and reused on filter taps

function pageKey(docId, pageId) { return `${docId}:${pageId}`; }

function touch(map, key, value, limit) {
  map.delete(key);
  map.set(key, value);
  while (map.size > limit) {
    const oldest = map.keys().next().value;
    const rec = map.get(oldest);
    if (rec && rec.raster) rec.raster.data = null;
    map.delete(oldest);
  }
}

/** Drop cached bitmaps for a page (call when it is deleted or replaced). */
export function clearPageCache(docId, pageId) {
  const key = pageKey(docId, pageId);
  for (const map of [SRC_CACHE, WARP_CACHE]) {
    const rec = map.get(key);
    if (rec && rec.raster) rec.raster.data = null;
    map.delete(key);
  }
}

/** Drop all cached source / rectified rasters (e.g. when leaving a document). */
export function clearAllCaches() {
  for (const map of [SRC_CACHE, WARP_CACHE]) {
    for (const rec of map.values()) if (rec && rec.raster) rec.raster.data = null;
    map.clear();
  }
}

/** Draw an ImageBitmap-like source into a canvas (optionally scaling to maxSide). */
export function drawToCanvas(source, sw, sh, maxSide = 0) {
  let w = sw, h = sh;
  if (maxSide && Math.max(w, h) > maxSide) {
    const k = maxSide / Math.max(w, h);
    w = Math.round(w * k); h = Math.round(h * k);
  }
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, 0, 0, w, h);
  return c;
}

export function canvasToRaster(canvas) {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
  return { width: img.width, height: img.height, data: img.data };
}

/**
 * Decode the stored original once and keep its pixel buffer for the session.
 * Reading an RGBA buffer back out of a canvas costs ~30 ms per 15 MP, which was
 * paid on every filter tap before this cache existed.
 */
async function sourceRaster(doc, page) {
  const key = pageKey(doc.id, page.id);
  const fromProc = !!page.origRemoved;
  const sig = fromProc
    ? `proc:${page.processedAt || 0}:${page.outW || 0}x${page.outH || 0}`
    : `orig:${page.srcW}x${page.srcH}`;
  const hit = SRC_CACHE.get(key);
  if (hit && hit.key === sig) { touch(SRC_CACHE, key, hit, SRC_CACHE_LIMIT); return { raster: hit.raster, fromProc }; }
  const orig = await store.getBlob(store.blobKey(doc.id, page.id, fromProc ? 'proc' : 'orig'));
  if (!orig) throw new Error(fromProc ? 'missing processed page' : 'missing original image');
  const bmp = await decodeImage(orig);
  const w = bmp.width || page.srcW, h = bmp.height || page.srcH;
  const canvas = drawToCanvas(bmp, w, h, 0);
  if (bmp.close) bmp.close();
  const raster = canvasToRaster(canvas);
  canvas.width = 0; canvas.height = 0;
  touch(SRC_CACHE, key, { key: sig, raster }, SRC_CACHE_LIMIT);
  return { raster, fromProc };
}

/**
 * Rectified page raster (perspective + rotation) at the stored page size.
 * Reused across filter/toggle changes; only corners/rotation invalidate it.
 */
/**
 * Resolve the page's paper preference into a paper id (or null).
 *   page.paper: 'auto' (default) | 'none' | a PAPER_SIZES id
 * 'auto' only matches when a real detected quad exists — a full-frame photo
 * keeps the camera's aspect ratio.
 * `quad` is in the coordinate space of an image of size imgW × imgH.
 */
export function resolvePaper(page, quad, imgW, imgH) {
  const pref = (page && page.paper) ?? 'auto';
  if (pref === 'none' || pref === '') return null;
  if (pref !== 'auto') return paperSize(pref) ? pref : null;
  if (!quad || quad.length !== 4 || !(imgW > 0) || !(imgH > 0)) return null;
  const q = clampQuad(orderCorners(quad), imgW, imgH);
  return matchPaper(quadAspect(q, imgW, imgH));
}

/** Perspective-correct + rotate `src` (already at the right resolution) for `page`. */
function warpAndRotate(src, page, quad, maxSide, paperId = null) {
  const q = quad && quad.length === 4
    ? clampQuad(orderCorners(quad), src.width, src.height)
    : fullQuad(src.width, src.height);
  const size = quadOutputSize(q, maxSide, src.width, src.height, paperId);
  let raster = warpPerspective(src, q, size.width, size.height);
  const rot = (((page.rotation || 0) % 4) + 4) % 4;
  if (rot) raster = rotate90(raster, rot);
  return { raster, q };
}

function rectifiedRaster(doc, page, src, quad, maxSide, paperId = null) {
  const key = pageKey(doc.id, page.id);
  const q = quad && quad.length === 4
    ? clampQuad(orderCorners(quad), page.srcW, page.srcH)
    : fullQuad(page.srcW, page.srcH);
  const size = quadOutputSize(q, maxSide, page.srcW, page.srcH, paperId);
  const sig = [
    page.srcW, page.srcH, size.width, size.height,
    page.rotation || 0, paperId || '',
    ...q.map((p) => `${Math.round(p.x)},${Math.round(p.y)}`),
  ].join('|');
  const hit = WARP_CACHE.get(key);
  if (hit && hit.key === sig) { touch(WARP_CACHE, key, hit, WARP_CACHE_LIMIT); return hit.raster; }
  const { raster } = warpAndRotate(src, page, q, maxSide, paperId);
  touch(WARP_CACHE, key, { key: sig, raster }, WARP_CACHE_LIMIT);
  return raster;
}

function cloneRaster(raster) {
  return { width: raster.width, height: raster.height, data: new Uint8ClampedArray(raster.data) };
}

/* ---------------------------------------------------------------- detection */

/**
 * Run edge detection on a small preview drawn from `canvas`.
 * Returns the quad in `canvas` pixel space (null when nothing usable was
 * found) plus the preview raster itself, so callers can build a cropped
 * thumbnail from it without a second decode.
 */
function detectOnCanvas(canvas, previewSide = 760) {
  const scale = Math.min(1, previewSide / Math.max(canvas.width, canvas.height));
  const pw = Math.max(8, Math.round(canvas.width * scale));
  const ph = Math.max(8, Math.round(canvas.height * scale));
  const pc = document.createElement('canvas');
  pc.width = pw; pc.height = ph;
  const pctx = pc.getContext('2d', { willReadFrequently: true });
  pctx.imageSmoothingEnabled = true;
  pctx.imageSmoothingQuality = 'high';
  pctx.drawImage(canvas, 0, 0, pw, ph);
  const raster = { width: pw, height: ph, data: pctx.getImageData(0, 0, pw, ph).data };
  pc.width = 0; pc.height = 0;
  // maxSide >= previewSide so the detector runs on the preview grid itself:
  // resampling a 570×760 preview down to 540×720 blurs the thin page border and
  // loses the closed-contour candidate entirely.
  const d = detectQuad(raster, { maxSide: Math.max(pw, ph) });
  let det = null;
  if (d && d.confidence > 0.25 && d.source !== 'full') {
    const fixed = repairQuad(d.quad, pw, ph);
    if (fixed) {
      const kx = canvas.width / pw, ky = canvas.height / ph;
      det = {
        quad: fixed.quad.map((p) => ({ x: Math.round(p.x * kx), y: Math.round(p.y * ky) })),
        confidence: d.confidence,
        source: d.source,
        repaired: fixed.repaired,
      };
    }
  }
  return { det, raster };
}

/**
 * Store a captured / imported photo as the page's original:
 * decode → cap resolution → re-encode as high-quality JPEG, and detect the
 * document edges on a preview while the decoded bitmap is already in memory
 * (so no second full decode is needed).
 * @returns {Promise<{blob:Blob, width:number, height:number, det:object|null}>}
 */
export async function normalizeSourceBlob(blob) {
  let bmp;
  try {
    bmp = await decodeImage(blob);
  } catch (e) {
    throw new Error('DECODE_FAILED');
  }
  const sw = bmp.width || bmp.naturalWidth, sh = bmp.height || bmp.naturalHeight;
  // A plain JPEG already within the stored-size cap is kept byte-for-byte: no
  // full-size canvas, no JPEG re-encode (that re-encode alone was ~0.4 s at
  // 4× CPU throttle on a 12 MP still). Only the small detection preview is
  // drawn, straight from the decoded bitmap. Everything else (PNG/WebP,
  // oversized, EXIF-rotated pixels) goes through the canvas as before.
  const keepOriginal = blob.type === 'image/jpeg' && Math.max(sw, sh) <= MAX_SOURCE_SIDE;
  let canvas, outBlob = blob, width, height;
  if (keepOriginal) {
    canvas = drawToCanvas(bmp, sw, sh, 760);
    width = sw; height = sh;
  } else {
    canvas = drawToCanvas(bmp, sw, sh, MAX_SOURCE_SIDE);
    width = canvas.width; height = canvas.height;
  }
  if (bmp.close) bmp.close();
  let det = null, preview = null;
  try {
    const r = detectOnCanvas(canvas);
    preview = r.raster;
    det = r.det;
  } catch (e) { det = null; }
  if (det && keepOriginal) {
    // detectOnCanvas works in `canvas` (the 760 px preview) coordinates.
    const kx = width / canvas.width, ky = height / canvas.height;
    if (kx !== 1 || ky !== 1) {
      det = { ...det, quad: det.quad.map((p) => ({ x: Math.round(p.x * kx), y: Math.round(p.y * ky) })) };
    }
  }
  const framePaper = det ? 0 : borderPaperRatio(canvas);
  if (!keepOriginal) {
    const out = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', 0.95));
    outBlob = out || blob;
  }
  canvas.width = 0; canvas.height = 0;
  return { blob: outBlob, width, height, det, framePaper, preview };
}

export function defaultFilterName() { return 'auto'; }

/**
 * How "paper-like" the outermost band of the photo is.
 *
 * Used only when edge detection finds nothing: if the frame is already almost
 * entirely bright, low-saturation paper, the photo is a page that was cropped
 * by another camera app and a "review the crop" prompt would be pure noise.
 */
function borderPaperRatio(canvas) {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const { width: w, height: h } = canvas;
  const band = Math.max(2, Math.round(Math.min(w, h) * 0.04));
  const strips = [
    [0, 0, w, band], [0, h - band, w, band],
    [0, 0, band, h], [w - band, 0, band, h],
  ];
  let paper = 0, total = 0;
  for (const [x, y, sw, sh] of strips) {
    if (sw <= 0 || sh <= 0) continue;
    const d = ctx.getImageData(x, y, sw, sh).data;
    const step = Math.max(1, Math.floor((sw * sh) / 4000));
    for (let i = 0; i < sw * sh; i += step) {
      const p = i * 4;
      const r = d[p], g = d[p + 1], b = d[p + 2];
      const l = 0.299 * r + 0.587 * g + 0.114 * b;
      const chroma = Math.max(r, g, b) - Math.min(r, g, b);
      total++;
      if (l > 150 && chroma < 42) paper++;
    }
  }
  return total ? paper / total : 0;
}

/** Create a new page record for a doc from a raw photo blob. */
export async function createPageFromPhoto(blob, {
  filter = 'auto', autoDeskew = true, trimBorder = true, autoCrop = true, textCrop = true, paper = 'auto',
  autoOrient = true,
} = {}) {
  const src = await normalizeSourceBlob(blob);
  const page = {
    id: uid('p'),
    srcW: src.width,
    srcH: src.height,
    corners: null,
    rotation: 0,
    filter,
    autoDeskew,
    trimBorder,
    autoCrop: autoCrop !== false,   // use detected corners to crop the page
    textCrop: textCrop !== false,   // trim blank margins around the text block
    paper,                          // 'auto' | 'none' | PAPER_SIZES id
    outW: 0, outH: 0, dpi: 0, skew: 0,
    bilevel: false,
    thumb: '',
    detected: false,
    detConfidence: 0,
    cropSuspect: false,
    cropSource: 'none',
    fullPageLikely: false,
    cornersManual: false,
    cropGuardReasons: [],
    ocrLangs: [],
    createdAt: Date.now(),
  };
  if (page.autoCrop) {
    if (src.det) {
      page.corners = src.det.quad;
      page.detected = true;
      page.detConfidence = src.det.confidence || 0;
      page.cropSource = 'still';
      page.cropSuspect = !!src.det.repaired;
    } else {
      // Auto crop was requested but nothing was found. If the frame is already
      // all paper (a photo cropped by another camera app) there is nothing to
      // fix; otherwise say so, loudly enough that the editor offers the manual
      // crop instead of showing a silent full page.
      page.fullPageLikely = (src.framePaper || 0) >= 0.85;
      page.cropSuspect = !page.fullPageLikely;
      if (!page.fullPageLikely) page.cropGuardReasons = ['no-usable-quad'];
      else page.cropGuardReasons = ['frame-is-paper'];
    }
  }
  // Automatic page orientation: detect sideways / upside-down pages on the
  // tiny preview and bake the quarter turns into `rotation` (tracked in
  // `autoTurns` so turning the switch off can restore the original view).
  page.autoOrient = autoOrient !== false;
  page.autoTurns = 0;
  const orientable = !!(src.preview && ((page.corners && page.corners.length === 4) || (page.autoCrop !== false && page.fullPageLikely)));
  if (page.autoOrient && orientable) {
    try {
      const ori = detectPageOrientation(page, src.preview);
      page.orientConfidence = Math.round((ori.confidence || 0) * 100) / 100;
      if (ori.turns) {
        page.rotation = ori.turns;
        page.autoTurns = ori.turns;
      }
    } catch (e) { page.orientConfidence = 0; }
  }
  page._sourceBlob = src.blob; // transient, persisted by the caller
  page._previewRaster = src.preview || null; // transient: tiny cropped thumbnail at capture time
  return page;
}

/** Rectified preview raster of `page` from a small preview raster (for orientation detection). */
function rectifiedPreview(preview, page, maxSide = 640) {
  const kx = preview.width / page.srcW, ky = preview.height / page.srcH;
  const q = page.autoCrop !== false && page.corners && page.corners.length === 4
    ? clampQuad(orderCorners(page.corners.map((p) => ({ x: p.x * kx, y: p.y * ky }))), preview.width, preview.height)
    : fullQuad(preview.width, preview.height);
  const size = quadOutputSize(q, maxSide, preview.width, preview.height, null);
  let r = warpPerspective(preview, q, size.width, size.height);
  const rot = (((page.rotation || 0) % 4) + 4) % 4;
  if (rot) r = rotate90(r, rot);
  return r;
}

/**
 * Detect how many clockwise quarter turns `page` needs to be upright,
 * relative to its *current* rotation. Uses the small preview raster when the
 * caller has one (capture path).
 */
export function detectPageOrientation(page, previewRaster) {
  if (!previewRaster || !(page.srcW > 0) || !(page.srcH > 0)) return { turns: 0, confidence: 0 };
  const r = rectifiedPreview(previewRaster, page, 640);
  try { return detectOrientation(r); } finally { r.data = null; }
}

/**
 * Re-run orientation detection for an already stored page (decodes a small
 * 760 px copy of the original). Returns null when the original was cleaned.
 */
export async function detectStoredPageOrientation(doc, page) {
  if (!page || page.origRemoved) return null;
  const orig = await store.getBlob(store.blobKey(doc.id, page.id, 'orig'));
  if (!orig) return null;
  const k = Math.min(1, 760 / Math.max(page.srcW, page.srcH));
  const dw = Math.max(32, Math.round(page.srcW * k)), dh = Math.max(32, Math.round(page.srcH * k));
  const bmp = await decodeImageScaled(orig, dw, dh);
  const bw = bmp.width || dw, bh = bmp.height || dh;
  const canvas = drawToCanvas(bmp, bw, bh, 0);
  if (bmp.close) bmp.close();
  const preview = canvasToRaster(canvas);
  canvas.width = 0; canvas.height = 0;
  const probe = {
    ...page,
    srcW: bw, srcH: bh,
    corners: page.corners && page.corners.length === 4
      ? page.corners.map((p) => ({ x: p.x * (bw / page.srcW), y: p.y * (bh / page.srcH) }))
      : page.corners,
  };
  const r = rectifiedPreview(preview, probe, 640);
  preview.data = null;
  try { return detectOrientation(r); } finally { r.data = null; }
}

/**
 * Detect corners for a page from its stored original blob.
 * Returns the quad in the page's original pixel coordinates (page.srcW × page.srcH).
 */
export async function detectPageCorners(page, origBlob) {
  const bmp = await decodeImage(origBlob);
  const fullW = page.srcW, fullH = page.srcH;
  const canvas = drawToCanvas(bmp, fullW, fullH, 760);
  if (bmp.close) bmp.close();
  const { det } = detectOnCanvas(canvas, 760);
  const cw = canvas.width, ch = canvas.height;
  canvas.width = 0; canvas.height = 0;
  if (det) {
    const kx = fullW / cw, ky = fullH / ch;
    det.quad = det.quad.map((p) => ({ x: Math.round(p.x * kx), y: Math.round(p.y * ky) }));
    det.marginal = false;
    return det;
  }
  // Nothing found: report the full frame so callers can tell "no edges".
  return {
    quad: fullQuad(fullW, fullH),
    confidence: 0,
    source: 'full',
  };
}

/** Encode a processed raster to the page's stored format (JPEG or PNG for bilevel). */
export async function rasterToBlob(raster, bilevel, quality = 0.92) {
  const canvas = rasterToCanvas(raster);
  const type = bilevel ? 'image/png' : 'image/jpeg';
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, type, quality));
  canvas.width = 0; canvas.height = 0;
  return blob || new Blob([], { type });
}

export function rasterToThumb(raster, maxSize = 148) {
  const k = Math.min(1, maxSize / Math.max(raster.width, raster.height));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(raster.width * k));
  c.height = Math.max(1, Math.round(raster.height * k));
  const ctx = c.getContext('2d');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  // draw via temporary canvas holding the full raster
  const full = rasterToCanvas(raster);
  ctx.drawImage(full, 0, 0, c.width, c.height);
  full.width = 0; full.height = 0;
  const url = c.toDataURL('image/jpeg', 0.72);
  c.width = 0; c.height = 0;
  return url;
}

/**
 * Thumbnail of the *cropped + enhanced* page, rendered from the small preview
 * raster that `normalizeSourceBlob` already produced. Runs at ≤148 px, so it
 * costs a few milliseconds — the editor and the camera's filmstrip can show
 * the final crop the instant a shot lands instead of the raw, uncropped photo.
 * `quad` is in the page's original pixel space (srcW × srcH).
 */
export async function previewThumb(raster, quad, page, srcW, srcH, maxSize = 148) {
  if (!raster || !(srcW > 0) || !(srcH > 0)) return '';
  const kx = raster.width / srcW, ky = raster.height / srcH;
  const q = quad && quad.length === 4
    ? quad.map((p) => ({ x: p.x * kx, y: p.y * ky }))
    : null;
  const paperId = resolvePaper(page, q, raster.width, raster.height);
  const { raster: warped } = warpAndRotate(raster, page, q, maxSize, paperId);
  const res = await processPage(warped, {
    quad: null,
    rectified: true,
    rotation: 0,
    filter: page.filter || 'auto',
    trimBorder: page.trimBorder !== false,
    autoDeskew: page.autoDeskew !== false,
    textCrop: page.textCrop !== false,
    paper: paperId || 'none',
  });
  const url = rasterToThumb(res.raster, maxSize);
  res.raster.data = null;
  warped.data = null;
  return url;
}

/**
 * Process a page end-to-end: load original → run pipeline → store proc blob,
 * thumbnail and updated metrics on the page object. Caller persists the doc.
 *
 * A stored quad that was accepted at capture time is *repaired* rather than
 * re-rejected here, so the page never silently loses the crop the user framed.
 * @param {object} doc
 * @param {object} page
 * @param {{onStage?:(stage:string)=>void, quality?:number, maxSide?:number}} [opts]
 */
export async function processStoredPage(doc, page, opts = {}) {
  const { raster: src, fromProc } = await sourceRaster(doc, page);

  let quad = !fromProc && page.autoCrop !== false && page.corners && page.corners.length === 4
    ? page.corners
    : null;
  if (quad) {
    const fixed = repairQuad(quad, page.srcW, page.srcH);
    if (fixed) {
      quad = fixed.quad;
      page.cropSuspect = !!fixed.repaired;
    } else {
      quad = null;
      page.cropSuspect = true;
      page.cropGuardReasons = ['unrepairable-quad'];
    }
  } else if (!fromProc && page.autoCrop !== false) {
    // No crop available at all. A page that is already just paper (cropped by
    // another camera app) needs no prompt; anything else gets flagged so the
    // editor offers a one-tap fix.
    page.cropSuspect = !page.fullPageLikely;
    if (!page.cropGuardReasons || !page.cropGuardReasons.length) {
      page.cropGuardReasons = [page.fullPageLikely ? 'frame-is-paper' : 'no-usable-quad'];
    }
  }

  const maxSide = opts.maxSide ?? PROC_MAX_SIDE;
  let paperId = null;
  let res;
  if (fromProc) {
    // Original was cleaned to save space: re-filter the stored processed page
    // (already cropped/straightened) instead of re-warping a missing original.
    paperId = page.paper && page.paper !== 'auto' && page.paper !== 'none' && paperSize(page.paper) ? page.paper : null;
    const deltaRot = (((page.rotation || 0) - (page.procRotation || 0)) % 4 + 4) % 4;
    let work = deltaRot ? rotate90(src, deltaRot) : src;
    const wLong = Math.max(work.width, work.height);
    if (wLong > maxSide) {
      const k = maxSide / wLong;
      work = resizeRaster(work, Math.round(work.width * k), Math.round(work.height * k));
    }
    const raster = cloneRaster(work);
    res = await processPage(raster, {
      quad: null, rectified: true, rotation: 0,
      filter: page.filter || 'auto',
      trimBorder: false,
      autoDeskew: false,
      textCrop: false,
      paper: paperId || 'none',
    }, (stage) => { if (opts.onStage) opts.onStage(stage); });
    page.cropped = !!page.corners;
  } else {
    paperId = resolvePaper(page, quad, page.srcW, page.srcH);
    const base = rectifiedRaster(doc, page, src, quad, maxSide, paperId);
    const raster = cloneRaster(base);
    res = await processPage(raster, {
      quad: null,               // already rectified above
      rectified: true,
      rotation: 0,
      filter: page.filter || 'auto',
      trimBorder: page.trimBorder !== false,
      autoDeskew: page.autoDeskew !== false,
      textCrop: page.textCrop !== false,
      paper: paperId || 'none',
    }, (stage) => { if (opts.onStage) opts.onStage(stage); });
  }

  // Optional "standard print size" boost: upscale small pages to the 200 DPI
  // A4 long edge (2339 px) with bilinear resampling + light sharpening. This
  // does not invent detail — it makes small pages print at the standard grid.
  if (page.dpiBoost) {
    const targetLong = 2339;
    const curLong = Math.max(res.raster.width, res.raster.height);
    if (curLong < targetLong) {
      let tw, th;
      if (paperId) {
        const sz = paperOutputSize(paperId, targetLong, res.raster.width > res.raster.height);
        tw = sz.width; th = sz.height;
      } else {
        const k = targetLong / curLong;
        tw = Math.max(2, Math.round(res.raster.width * k));
        th = Math.max(2, Math.round(res.raster.height * k));
      }
      const up = resizeRaster(res.raster, tw, th);
      sharpenScan(up, { fine: 0.45, fineThr: 2, wide: 0.2, wideThr: 8 });
      res.raster.data = null;
      res.raster = up;
    }
  }
  res.dpi = dpiForRaster(res.raster, paperId);
  page.procRotation = page.rotation || 0;

  // Hand the fresh bitmap to the caller before encoding: the editor can show
  // the result immediately instead of waiting for JPEG + IndexedDB + decode.
  if (opts.onRaster) { try { opts.onRaster(res.raster); } catch (e) { /* display only */ } }

  // block-scoped working buffers are released on return; result raster is encoded below
  const bilevel = isBilevelFilter(page.filter);
  const blob = await rasterToBlob(res.raster, bilevel, opts.quality ?? (bilevel ? 1 : 0.92));
  page.outW = res.raster.width;
  page.outH = res.raster.height;
  page.dpi = Math.round(res.dpi * 100) / 100;
  page.skew = res.meta.skew;
  page.textTrimmed = !!res.meta.textTrimmed;
  page.paperSize = res.meta.paper || '';
  page.bilevel = bilevel;
  page.cropped = !!quad;
  page.cropSource = quad ? (page.cornersManual ? 'manual' : (page.cropSource === 'live' ? 'live' : 'still')) : 'none';
  page.thumb = rasterToThumb(res.raster, 148);
  page.processedAt = Date.now();
  page.ocrLangs = [];
  delete page.ocrText;
  page.bytes = blob.size;
  page._type = blob.type;
  res.raster.data = null;

  if (opts.store === false) return page; // quick preview pass (caller restores metrics)
  await store.putBlob(store.blobKey(doc.id, page.id, 'proc'), blob);
  await store.deleteBlobsByPrefix(`${doc.id}:${page.id}:ocr:`);
  return page;
}

/**
 * Quick low-resolution first pass for a pending page.
 *
 * Decodes the stored original already scaled down (≈1100 px long side) so the
 * full-resolution pixel buffer (30+ MB) is never allocated just to paint the
 * first preview. The page record is not touched and nothing is stored: the
 * caller paints the returned raster, then runs `processStoredPage` for the
 * real result.
 */
export async function processStoredPageQuick(doc, page, { maxSide = 760, onRaster } = {}) {
  const orig = page.origRemoved ? null : await store.getBlob(store.blobKey(doc.id, page.id, 'orig'));
  if (!orig) return; // original cleaned or unavailable: caller runs full pass
  const k = Math.min(1, 1100 / Math.max(page.srcW, page.srcH));
  const dw = Math.max(8, Math.round(page.srcW * k));
  const dh = Math.max(8, Math.round(page.srcH * k));
  const bmp = await decodeImageScaled(orig, dw, dh);
  const bw = bmp.width || dw, bh = bmp.height || dh;
  const canvas = drawToCanvas(bmp, bw, bh, 0);
  if (bmp.close) bmp.close();
  const src = canvasToRaster(canvas);
  canvas.width = 0; canvas.height = 0;

  let quad = page.autoCrop !== false && page.corners && page.corners.length === 4 ? page.corners : null;
  if (quad) {
    const fixed = repairQuad(quad, page.srcW, page.srcH);
    quad = fixed
      ? fixed.quad.map((p) => ({ x: p.x * (bw / page.srcW), y: p.y * (bh / page.srcH) }))
      : null;
  }
  const paperId = resolvePaper(page, quad, bw, bh);
  const { raster } = warpAndRotate(src, page, quad, maxSide, paperId);
  src.data = null;

  const res = await processPage(raster, {
    quad: null, rectified: true, rotation: 0,
    filter: page.filter || 'auto',
    trimBorder: page.trimBorder !== false,
    autoDeskew: page.autoDeskew !== false,
    textCrop: page.textCrop !== false,
    paper: paperId || 'none',
  });
  if (onRaster) { try { onRaster(res.raster); } catch (e) { /* display only */ } }
  res.raster.data = null;
}

export { processPage, fullQuad };