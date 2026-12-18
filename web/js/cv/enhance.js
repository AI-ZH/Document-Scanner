/**
 * Document Scanner — image enhancement primitives used by scan filters.
 * Everything works in place on RGBA rasters unless noted otherwise.
 */
import {
  toGray,
  toGrayFloat,
  resizeGray,
  blur3Gray,
  boxBlurGray,
  maxFilterGray,
  median3Gray,
  integralImages,
  resizeRaster,
} from './image.js';

const clamp255 = (v) => (v < 0 ? 0 : v > 255 ? 255 : v);

/** Build a 0..255 tone LUT between luminance percentiles [lo, hi] with gamma. */
export function buildToneLut(raster, loPct = 0.004, hiPct = 0.996, gamma = 1) {
  const hist = new Uint32Array(256);
  const d = raster.data;
  for (let p = 0; p < d.length; p += 16) { // sample every 4th pixel
    hist[(d[p] * 77 + d[p + 1] * 150 + d[p + 2] * 29 + 128) >> 8]++;
  }
  let total = 0;
  for (let i = 0; i < 256; i++) total += hist[i];
  let acc = 0, lo = 0, hi = 255;
  for (let i = 0; i < 256; i++) { acc += hist[i]; if (acc >= total * loPct) { lo = i; break; } }
  acc = 0;
  for (let i = 0; i < 256; i++) { acc += hist[i]; if (acc >= total * hiPct) { hi = i; break; } }
  if (hi - lo < 24) { lo = 0; hi = 255; } // almost flat image: don't stretch noise
  const lut = new Uint8Array(256);
  const range = hi - lo;
  for (let i = 0; i < 256; i++) {
    let t = (i - lo) / range;
    if (t < 0) t = 0; else if (t > 1) t = 1;
    if (gamma !== 1) t = Math.pow(t, gamma);
    lut[i] = Math.round(t * 255);
  }
  return lut;
}

/** Apply a luminance-derived tone LUT while preserving hue (channel delta). */
export function applyToneLut(raster, lut) {
  const d = raster.data;
  for (let p = 0; p < d.length; p += 4) {
    const r = d[p], g = d[p + 1], b = d[p + 2];
    const l = (r * 77 + g * 150 + b * 29 + 128) >> 8;
    const delta = lut[l] - l;
    if (delta !== 0) {
      d[p] = clamp255(r + delta);
      d[p + 1] = clamp255(g + delta);
      d[p + 2] = clamp255(b + delta);
    }
  }
}

export function stretchContrast(raster, loPct = 0.004, hiPct = 0.996, gamma = 1) {
  applyToneLut(raster, buildToneLut(raster, loPct, hiPct, gamma));
}

/**
 * Illumination normalization / "magic color" background whitening:
 *  1. estimate the paper background with a large max-filter + blur on a
 *     downscaled luminance plane (ink strokes vanish, shadows remain),
 *  2. divide every channel by that background → uneven light and shadows
 *     disappear while text and colours are preserved,
 *  3. neutralize the paper colour cast (grey-world on bright pixels),
 *  4. gentle tone stretch.
 */
export function normalizeIllumination(raster, opts = {}) {
  const strength = opts.strength ?? 1;
  const whiteBalance = opts.whiteBalance ?? true;
  const satBoost = opts.satBoost ?? 0;
  const { width: w, height: h, data } = raster;
  const n = w * h;

  const L = toGrayFloat(raster);
  const dsW = Math.max(32, Math.round(w * Math.min(1, 480 / Math.max(w, h))));
  const dsH = Math.max(32, Math.round(h * Math.min(1, 480 / Math.max(w, h))));
  const Lds = resizeGray(L, w, h, dsW, dsH);
  const r = Math.max(3, Math.round(Math.max(dsW, dsH) / 34));
  const bgDs = boxBlurGray(maxFilterGray(Lds, dsW, dsH, r), dsW, dsH, Math.max(2, Math.round(r * 0.5)));
  const bg = resizeGray(bgDs, dsW, dsH, w, h);

  for (let i = 0, p = 0; i < n; i++, p += 4) {
    const b = bg[i] < 40 ? 40 : bg[i];
    const gain = 255 / b;
    const g = 1 + (gain - 1) * strength;
    data[p] = clamp255(data[p] * g);
    data[p + 1] = clamp255(data[p + 1] * g);
    data[p + 2] = clamp255(data[p + 2] * g);
  }

  // Tone stretch (after flattening, the paper sits at ~255 already).
  const lut = buildToneLut(raster, opts.loPct ?? 0.006, opts.hiPct ?? 0.995, 1);
  applyToneLut(raster, lut);

  // Paper white balance: neutralise the colour cast of bright pixels.
  if (whiteBalance) {
    const sum = [0, 0, 0];
    let cnt = 0;
    const step = Math.max(1, Math.floor(n / 60000));
    for (let i = 0; i < n; i += step) {
      const p = i * 4;
      const l = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
      if (l > 170) { sum[0] += data[p]; sum[1] += data[p + 1]; sum[2] += data[p + 2]; cnt++; }
    }
    if (cnt > 50) {
      const m = sum.map((s) => s / cnt);
      const target = (m[0] + m[1] + m[2]) / 3;
      const gains = m.map((v) => Math.min(1.25, Math.max(0.8, target / Math.max(1, v))));
      const k = 0.85; // blend factor: keep a hint of the original warmth
      const gr = 1 + (gains[0] - 1) * k, gg = 1 + (gains[1] - 1) * k, gb = 1 + (gains[2] - 1) * k;
      const lutR = new Uint8Array(256), lutG = new Uint8Array(256), lutB = new Uint8Array(256);
      for (let v = 0; v < 256; v++) {
        lutR[v] = clamp255(v * gr); lutG[v] = clamp255(v * gg); lutB[v] = clamp255(v * gb);
      }
      for (let p = 0; p < data.length; p += 4) {
        data[p] = lutR[data[p]]; data[p + 1] = lutG[data[p + 1]]; data[p + 2] = lutB[data[p + 2]];
      }
    }
  }

  if (satBoost) saturate(raster, 1 + satBoost);
}

export function saturate(raster, factor) {
  const d = raster.data;
  for (let p = 0; p < d.length; p += 4) {
    const r = d[p], g = d[p + 1], b = d[p + 2];
    const l = 0.299 * r + 0.587 * g + 0.114 * b;
    d[p] = clamp255(l + (r - l) * factor);
    d[p + 1] = clamp255(l + (g - l) * factor);
    d[p + 2] = clamp255(l + (b - l) * factor);
  }
}

export function toGrayscaleInPlace(raster) {
  const d = raster.data;
  for (let p = 0; p < d.length; p += 4) {
    const l = (d[p] * 77 + d[p + 1] * 150 + d[p + 2] * 29 + 128) >> 8;
    d[p] = l; d[p + 1] = l; d[p + 2] = l;
  }
}

/**
 * Edge-preserving-ish denoise: 3x3 median on luminance, applied to RGB as a
 * shared delta so colours don't fringe.
 */
export function denoiseMedian(raster, passes = 1) {
  const { width: w, height: h, data } = raster;
  const orig = toGray(raster);
  let med = orig;
  for (let k = 0; k < passes; k++) med = median3Gray(med, w, h);
  for (let i = 0, p = 0; i < orig.length; i++, p += 4) {
    const delta = med[i] - orig[i];
    if (delta !== 0) {
      data[p] = clamp255(data[p] + delta);
      data[p + 1] = clamp255(data[p + 1] + delta);
      data[p + 2] = clamp255(data[p + 2] + delta);
    }
  }
}

/** Unsharp mask on luminance (3x3 gaussian blur as the low-pass). */
export function unsharpMask(raster, amount = 0.5, threshold = 2) {
  const { width: w, height: h, data } = raster;
  const L = toGray(raster);
  const blur = blur3Gray(L, w, h);
  for (let i = 0, p = 0; i < L.length; i++, p += 4) {
    const diff = L[i] - blur[i];
    if (diff > threshold || diff < -threshold) {
      const dlt = diff * amount;
      data[p] = clamp255(data[p] + dlt);
      data[p + 1] = clamp255(data[p + 1] + dlt);
      data[p + 2] = clamp255(data[p + 2] + dlt);
    }
  }
}

/**
 * Sauvola adaptive binarization (local mean & std via integral images).
 * Produces a clean 0/255 bilevel raster in place.
 */
export function binarizeSauvola(raster, opts = {}) {
  const { width: w, height: h, data } = raster;
  const gray = toGray(raster);
  const longSide = Math.max(w, h);
  const k = opts.k ?? 0.2;
  const R = opts.R ?? 128;
  let win = opts.window ?? Math.round(longSide / 85);
  win = Math.max(15, Math.min(75, win));
  if (win % 2 === 0) win++;
  const half = win >> 1;
  const { sum, sq, W } = integralImages(gray, w, h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - half), y1 = Math.min(h, y + half + 1);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - half), x1 = Math.min(w, x + half + 1);
      const area = (x1 - x0) * (y1 - y0);
      const s = sum[y1 * W + x1] - sum[y0 * W + x1] - sum[y1 * W + x0] + sum[y0 * W + x0];
      const s2 = sq[y1 * W + x1] - sq[y0 * W + x1] - sq[y1 * W + x0] + sq[y0 * W + x0];
      const mean = s / area;
      const variance = Math.max(0, s2 / area - mean * mean);
      const std = Math.sqrt(variance);
      const T = mean * (1 + k * (std / R - 1));
      const p = (y * w + x) * 4;
      const v = gray[y * w + x] > T ? 255 : 0;
      data[p] = v; data[p + 1] = v; data[p + 2] = v;
    }
  }
}

/**
 * Remove small dark speckles from a bilevel raster (dust, JPEG noise).
 * @returns {number} number of removed pixels
 */
let speckBuf = new Int32Array(0);
let speckStack = new Int32Array(0);

/**
 * Remove isolated dark specks from a bilevel page.
 *
 * Connected components are flood filled on the ink mask. Component pixels go
 * into a reused typed buffer rather than a fresh JS array per component: a
 * dense table page has tens of thousands of glyphs and the per-component
 * allocation was the dominant cost of the whole B&W filter.
 */
export function despeckle(raster, minArea = 8) {
  const { width: w, height: h, data } = raster;
  const n = w * h;
  const ink = new Uint8Array(n);
  for (let i = 0, p = 0; i < n; i++, p += 4) ink[i] = data[p] < 128 ? 1 : 0;
  const seen = new Uint8Array(n);
  if (speckStack.length < n) speckStack = new Int32Array(n);
  if (speckBuf.length < minArea) speckBuf = new Int32Array(Math.max(16, minArea));
  const stack = speckStack;
  const buf = speckBuf;
  let removed = 0;

  for (let i = 0; i < n; i++) {
    if (!ink[i] || seen[i]) continue;
    let sp = 0, cn = 0;
    stack[sp++] = i;
    seen[i] = 1;
    while (sp > 0) {
      const p = stack[--sp];
      if (cn < minArea) buf[cn] = p; // only specks need their pixels back
      cn++;
      const px = p % w, py = (p - px) / w;
      const y0 = py > 0 ? py - 1 : 0, y1 = py < h - 1 ? py + 1 : h - 1;
      const x0 = px > 0 ? px - 1 : 0, x1 = px < w - 1 ? px + 1 : w - 1;
      for (let yy = y0; yy <= y1; yy++) {
        const row = yy * w;
        for (let xx = x0; xx <= x1; xx++) {
          const q = row + xx;
          if (ink[q] && !seen[q]) { seen[q] = 1; stack[sp++] = q; }
        }
      }
    }
    if (cn >= minArea) continue;
    for (let k = 0; k < cn; k++) {
      const p = buf[k] * 4;
      data[p] = 255; data[p + 1] = 255; data[p + 2] = 255;
    }
    removed += cn;
  }
  return removed;
}

/** Resize raster so its longer side equals `longSide` (never upscales by default). */
export function resizeToLongSide(raster, longSide, allowUpscale = true) {
  const cur = Math.max(raster.width, raster.height);
  if (!allowUpscale && cur <= longSide) return raster; // never upscale when not asked to
  if (cur === longSide) return raster;
  const k = longSide / cur;
  return resizeRaster(raster, Math.round(raster.width * k), Math.round(raster.height * k));
}