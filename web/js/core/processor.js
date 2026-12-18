/**
 * Browser glue between stored blobs / canvases and the pure-JS CV pipeline.
 */
import { createRaster, toGray } from '../cv/image.js';
import { detectQuad } from '../cv/detect.js';
import { fullQuad, processPage, isBilevelFilter, dpiForRaster } from '../cv/pipeline.js';
import { store } from './store.js';
import { uid, decodeImage, rasterToCanvas, clamp } from './util.js';

export const MAX_SOURCE_SIDE = 3400; // stored original resolution cap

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
 * Store a captured / imported photo as the page's original:
 * decode → cap resolution → re-encode as high-quality JPEG.
 * @returns {Promise<{blob:Blob, width:number, height:number}>}
 */
export async function normalizeSourceBlob(blob) {
  let bmp;
  try {
    bmp = await decodeImage(blob);
  } catch (e) {
    throw new Error('DECODE_FAILED');
  }
  const sw = bmp.width || bmp.naturalWidth, sh = bmp.height || bmp.naturalHeight;
  const canvas = drawToCanvas(bmp, sw, sh, MAX_SOURCE_SIDE);
  if (bmp.close) bmp.close();
  // If already JPEG within limits and not re-encoded before, still re-encode to
  // normalise EXIF orientation and colour profile.
  const out = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.93));
  const res = { blob: out, width: canvas.width, height: canvas.height };
  canvas.width = 0; canvas.height = 0;
  return res;
}

export function defaultFilterName() { return 'auto'; }

/** Create a new page record for a doc from a raw photo blob. */
export async function createPageFromPhoto(blob, { filter = 'auto', autoDeskew = true, trimBorder = true } = {}) {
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
    outW: 0, outH: 0, dpi: 0, skew: 0,
    bilevel: false,
    thumb: '',
    detected: false,
    ocrLangs: [],
    createdAt: Date.now(),
  };
  page._sourceBlob = src.blob; // transient, persisted by the caller
  return page;
}

/**
 * Detect corners for a page from its stored original blob.
 * Returns the quad in the page's original pixel coordinates (page.srcW × page.srcH).
 */
export async function detectPageCorners(page, origBlob) {
  const bmp = await decodeImage(origBlob);
  const fullW = page.srcW, fullH = page.srcH;
  const scale = Math.min(1, 1400 / Math.max(fullW, fullH));
  const cw = Math.round(fullW * scale), ch = Math.round(fullH * scale);
  const canvas = document.createElement('canvas');
  canvas.width = cw; canvas.height = ch;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(bmp, 0, 0, cw, ch);
  if (bmp.close) bmp.close();
  const raster = canvasToRaster(canvas);
  canvas.width = 0; canvas.height = 0;
  const det = detectQuad(raster, { maxSide: 720 });
  return {
    quad: det.quad.map((p) => ({ x: (p.x * fullW) / cw, y: (p.y * fullH) / ch })),
    confidence: det.confidence,
    source: det.source,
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
 * Process a page end-to-end: load original → run pipeline → store proc blob,
 * thumbnail and updated metrics on the page object. Caller persists the doc.
 * @param {object} doc
 * @param {object} page
 * @param {{onStage?:(stage:string)=>void, quality?:number}} [opts]
 */
export async function processStoredPage(doc, page, opts = {}) {
  const orig = await store.getBlob(store.blobKey(doc.id, page.id, 'orig'));
  if (!orig) throw new Error('missing original image');
  const bmp = await decodeImage(orig);
  const canvas = drawToCanvas(bmp, page.srcW, page.srcH, 0);
  if (bmp.close) bmp.close();
  const raster = canvasToRaster(canvas);
  canvas.width = 0; canvas.height = 0;

  const quad = page.corners && page.corners.length === 4 ? page.corners : null;
  const res = await processPage(raster, {
    quad,
    rotation: page.rotation || 0,
    filter: page.filter || 'auto',
    trimBorder: page.trimBorder !== false,
    autoDeskew: page.autoDeskew !== false,
  }, (stage) => { if (opts.onStage) opts.onStage(stage); });

  // release big buffers early
  raster.data = null;
  const bilevel = isBilevelFilter(page.filter);
  const blob = await rasterToBlob(res.raster, bilevel, opts.quality ?? (bilevel ? 1 : 0.92));
  page.outW = res.raster.width;
  page.outH = res.raster.height;
  page.dpi = Math.round(res.dpi * 100) / 100;
  page.skew = res.meta.skew;
  page.bilevel = bilevel;
  page.thumb = rasterToThumb(res.raster, 148);
  page.processedAt = Date.now();
  page.ocrLangs = [];
  page.bytes = blob.size;
  page._type = blob.type;
  res.raster.data = null;

  await store.putBlob(store.blobKey(doc.id, page.id, 'proc'), blob);
  await store.deleteBlobsByPrefix(`${doc.id}:${page.id}:ocr:`);
  return page;
}

export { processPage, fullQuad, dpiForRaster, toGray, createRaster };