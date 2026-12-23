/**
 * Document Scanner — low-level raster helpers.
 *
 * A "raster" is a plain object compatible with ImageData:
 *   { width, height, data: Uint8ClampedArray }  // RGBA, 4 bytes per pixel
 * Everything in the CV layer works on these plain objects, so the whole
 * pipeline can be unit-tested in Node without a DOM.
 */

export function createRaster(width, height, r = 255, g = 255, b = 255, a = 255) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = r;
    data[i + 1] = g;
    data[i + 2] = b;
    data[i + 3] = a;
  }
  return { width, height, data };
}

export function cloneRaster(src) {
  return { width: src.width, height: src.height, data: new Uint8ClampedArray(src.data) };
}

/** BT.601 luma. */
export function luma(r, g, b) {
  return 0.299 * r + 0.587 * g + 0.114 * b;
}

/** Convert an RGBA raster to a Uint8Array gray image. */
export function toGray(raster) {
  const { width: w, height: h, data } = raster;
  const gray = new Uint8Array(w * h);
  for (let i = 0, p = 0; i < gray.length; i++, p += 4) {
    gray[i] = (data[p] * 77 + data[p + 1] * 150 + data[p + 2] * 29 + 128) >> 8;
  }
  return gray;
}

/** Float32 luma plane (for lighting estimation). */
export function toGrayFloat(raster) {
  const { width: w, height: h, data } = raster;
  const gray = new Float32Array(w * h);
  for (let i = 0, p = 0; i < gray.length; i++, p += 4) {
    gray[i] = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
  }
  return gray;
}

export function rasterFromGray(gray, w, h) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0, p = 0; i < gray.length; i++, p += 4) {
    const v = gray[i];
    data[p] = v;
    data[p + 1] = v;
    data[p + 2] = v;
    data[p + 3] = 255;
  }
  return { width: w, height: h, data };
}

function clampInt(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

/** Bilinear resample of an RGBA raster to an arbitrary size. */
export function resizeRaster(src, newW, newH) {
  const { width: w, height: h, data } = src;
  newW = Math.max(1, Math.round(newW));
  newH = Math.max(1, Math.round(newH));
  if (newW === w && newH === h) return cloneRaster(src);
  const out = new Uint8ClampedArray(newW * newH * 4);
  const sx = w / newW;
  const sy = h / newH;

  // Fast path: box/area sampling when downscaling by >= 2x (avoids aliasing).
  if (sx >= 2 && sy >= 2) {
    const ix0 = new Int32Array(newW);
    const ix1 = new Int32Array(newW);
    for (let x = 0; x < newW; x++) {
      ix0[x] = Math.floor(x * sx);
      ix1[x] = Math.max(ix0[x] + 1, Math.min(w, Math.floor((x + 1) * sx)));
    }
    for (let y = 0; y < newH; y++) {
      const y0 = Math.floor(y * sy);
      const y1 = Math.max(y0 + 1, Math.min(h, Math.floor((y + 1) * sy)));
      for (let x = 0; x < newW; x++) {
        let r = 0, g = 0, b = 0, a = 0, n = 0;
        const xa = ix0[x], xb = ix1[x];
        for (let yy = y0; yy < y1; yy++) {
          let p = (yy * w + xa) * 4;
          for (let xx = xa; xx < xb; xx++, p += 4) {
            r += data[p]; g += data[p + 1]; b += data[p + 2]; a += data[p + 3];
            n++;
          }
        }
        const q = (y * newW + x) * 4;
        out[q] = r / n; out[q + 1] = g / n; out[q + 2] = b / n; out[q + 3] = a / n;
      }
    }
    return { width: newW, height: newH, data: out };
  }

  for (let y = 0; y < newH; y++) {
    const fy = (y + 0.5) * sy - 0.5;
    const y0 = clampInt(Math.floor(fy), 0, h - 1);
    const y1 = clampInt(y0 + 1, 0, h - 1);
    const wy = Math.min(1, Math.max(0, fy - y0));
    for (let x = 0; x < newW; x++) {
      const fx = (x + 0.5) * sx - 0.5;
      const x0 = clampInt(Math.floor(fx), 0, w - 1);
      const x1 = clampInt(x0 + 1, 0, w - 1);
      const wx = Math.min(1, Math.max(0, fx - x0));
      const p00 = (y0 * w + x0) * 4, p10 = (y0 * w + x1) * 4;
      const p01 = (y1 * w + x0) * 4, p11 = (y1 * w + x1) * 4;
      const q = (y * newW + x) * 4;
      for (let c = 0; c < 4; c++) {
        const top = data[p00 + c] * (1 - wx) + data[p10 + c] * wx;
        const bot = data[p01 + c] * (1 - wx) + data[p11 + c] * wx;
        out[q + c] = top * (1 - wy) + bot * wy;
      }
    }
  }
  return { width: newW, height: newH, data: out };
}

/** Bilinear resample of a Float32/Uint8 gray plane. */
export function resizeGray(gray, w, h, newW, newH) {
  newW = Math.max(1, Math.round(newW));
  newH = Math.max(1, Math.round(newH));
  const out = new Float32Array(newW * newH);
  if (newW === w && newH === h) {
    out.set(gray);
    return out;
  }
  const sx = w / newW;
  const sy = h / newH;
  if (sx >= 2 && sy >= 2) {
    for (let y = 0; y < newH; y++) {
      const y0 = Math.floor(y * sy);
      const y1 = Math.max(y0 + 1, Math.min(h, Math.floor((y + 1) * sy)));
      for (let x = 0; x < newW; x++) {
        const x0 = Math.floor(x * sx);
        const x1 = Math.max(x0 + 1, Math.min(w, Math.floor((x + 1) * sx)));
        let s = 0, n = 0;
        for (let yy = y0; yy < y1; yy++) {
          const row = yy * w;
          for (let xx = x0; xx < x1; xx++) { s += gray[row + xx]; n++; }
        }
        out[y * newW + x] = s / n;
      }
    }
    return out;
  }
  for (let y = 0; y < newH; y++) {
    const fy = (y + 0.5) * sy - 0.5;
    const y0 = clampInt(Math.floor(fy), 0, h - 1);
    const y1 = clampInt(y0 + 1, 0, h - 1);
    const wy = Math.min(1, Math.max(0, fy - y0));
    for (let x = 0; x < newW; x++) {
      const fx = (x + 0.5) * sx - 0.5;
      const x0 = clampInt(Math.floor(fx), 0, w - 1);
      const x1 = clampInt(x0 + 1, 0, w - 1);
      const wx = Math.min(1, Math.max(0, fx - x0));
      const top = gray[y0 * w + x0] * (1 - wx) + gray[y0 * w + x1] * wx;
      const bot = gray[y1 * w + x0] * (1 - wx) + gray[y1 * w + x1] * wx;
      out[y * newW + x] = top * (1 - wy) + bot * wy;
    }
  }
  return out;
}

// Shared horizontal-pass scratch: blur3Gray is synchronous and writes every
// entry of tmp before reading it, so reusing one growing Float32Array saves
// ~25 MB of allocation per call on a 3000 px page (4 calls per sharpenScan).
let _blur3Tmp = new Float32Array(0);

/** Separable 3x3 binomial blur (1,2,1) for gray planes. */
export function blur3Gray(gray, w, h, src = gray, dst = null) {
  const n = w * h;
  if (_blur3Tmp.length < n) _blur3Tmp = new Float32Array(n);
  const tmp = _blur3Tmp;
  const out = dst || new Uint8Array(w * h);
  // horizontal
  for (let y = 0; y < h; y++) {
    const row = y * w;
    tmp[row] = (src[row] * 3 + src[row + 1]) >> 2;
    for (let x = 1; x < w - 1; x++) {
      const i = row + x;
      tmp[i] = (src[i - 1] + 2 * src[i] + src[i + 1]) >> 2;
    }
    tmp[row + w - 1] = (src[row + w - 2] + src[row + w - 1] * 3) >> 2;
  }
  // vertical
  for (let x = 0; x < w; x++) {
    out[x] = (tmp[x] * 3 + tmp[w + x]) >> 2;
    for (let y = 1; y < h - 1; y++) {
      const i = y * w + x;
      out[i] = (tmp[i - w] + 2 * tmp[i] + tmp[i + w]) >> 2;
    }
    out[(h - 1) * w + x] = (tmp[(h - 2) * w + x] + tmp[(h - 1) * w + x] * 3) >> 2;
  }
  return out;
}

/** Separable box blur with running sums (edges clamped). Works on Float32 planes. */
export function boxBlurGray(gray, w, h, radius) {
  const r = Math.max(1, Math.round(radius));
  const win = 2 * r + 1;
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let sum = 0;
    for (let k = -r; k <= r; k++) sum += gray[row + clampInt(k, 0, w - 1)];
    for (let x = 0; x < w; x++) {
      tmp[row + x] = sum / win;
      sum += gray[row + clampInt(x + r + 1, 0, w - 1)] - gray[row + clampInt(x - r, 0, w - 1)];
    }
  }
  for (let x = 0; x < w; x++) {
    let sum = 0;
    for (let k = -r; k <= r; k++) sum += tmp[clampInt(k, 0, h - 1) * w + x];
    for (let y = 0; y < h; y++) {
      out[y * w + x] = sum / win;
      sum += tmp[clampInt(y + r + 1, 0, h - 1) * w + x] - tmp[clampInt(y - r, 0, h - 1) * w + x];
    }
  }
  return out;
}

/**
 * Separable max filter (sliding window maximum, monotonic deque) — used to
 * estimate the paper "background" while ignoring dark ink strokes.
 */
export function maxFilterGray(gray, w, h, radius) {
  const r = Math.max(1, Math.round(radius));
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  const dq = new Int32Array(Math.max(w, h) + 2);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let head = 0, tail = 0;
    for (let x = 0; x < w + r; x++) {
      const add = x + r < w ? x + r : w - 1;
      while (tail > head && gray[row + dq[tail - 1]] <= gray[row + add]) tail--;
      dq[tail++] = add;
      if (x >= r) {
        const cx = x - r;
        while (dq[head] < cx - r) head++;
        tmp[row + cx] = gray[row + dq[head]];
      }
    }
  }
  for (let x = 0; x < w; x++) {
    let head = 0, tail = 0;
    for (let y = 0; y < h + r; y++) {
      const add = y + r < h ? y + r : h - 1;
      while (tail > head && tmp[dq[tail - 1] * w + x] <= tmp[add * w + x]) tail--;
      dq[tail++] = add;
      if (y >= r) {
        const cy = y - r;
        while (dq[head] < cy - r) head++;
        out[cy * w + x] = tmp[dq[head] * w + x];
      }
    }
  }
  return out;
}

/** Separable min filter (erosion) on a Float32/Uint8 gray plane. */
export function minFilterGray(gray, w, h, radius) {
  const r = Math.max(1, Math.round(radius));
  const neg = new Float32Array(w * h);
  for (let i = 0; i < neg.length; i++) neg[i] = 255 - gray[i];
  const m = maxFilterGray(neg, w, h, r);
  const out = new Float32Array(w * h);
  for (let i = 0; i < out.length; i++) out[i] = 255 - m[i];
  return out;
}

/**
 * Morphological closing (dilate then erode) on a gray plane. Used to erase
 * dark ink strokes, text lines and table rules from a downscaled page so that
 * only the smooth illumination field ("paper brightness") is left.
 */
export function closeGray(gray, w, h, radius) {
  return minFilterGray(maxFilterGray(gray, w, h, radius), w, h, radius);
}

/** 3x3 median on a gray plane (Uint8 output). */
export function median3Gray(gray, w, h) {
  const out = new Uint8Array(w * h);
  const win = new Uint8Array(9);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - 1) * w, y1 = y * w, y2 = Math.min(h - 1, y + 1) * w;
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - 1), x2 = Math.min(w - 1, x + 1);
      win[0] = gray[y0 + x0]; win[1] = gray[y0 + x]; win[2] = gray[y0 + x2];
      win[3] = gray[y1 + x0]; win[4] = gray[y1 + x]; win[5] = gray[y1 + x2];
      win[6] = gray[y2 + x0]; win[7] = gray[y2 + x]; win[8] = gray[y2 + x2];
      // insertion sort of 9 elements
      for (let i = 1; i < 9; i++) {
        const v = win[i];
        let j = i - 1;
        while (j >= 0 && win[j] > v) { win[j + 1] = win[j]; j--; }
        win[j + 1] = v;
      }
      out[y1 + x] = win[4];
    }
  }
  return out;
}

/** Integral images (sum and sum of squares) of a gray plane, Float64 for safety. */
export function integralImages(gray, w, h) {
  const W = w + 1, H = h + 1;
  const sum = new Float64Array(W * H);
  const sq = new Float64Array(W * H);
  for (let y = 0; y < h; y++) {
    let rs = 0, rq = 0;
    for (let x = 0; x < w; x++) {
      const v = gray[y * w + x];
      rs += v;
      rq += v * v;
      sum[(y + 1) * W + x + 1] = sum[y * W + x + 1] + rs;
      sq[(y + 1) * W + x + 1] = sq[y * W + x + 1] + rq;
    }
  }
  return { sum, sq, W, H };
}

/** Crop a raster with clamping; returns a new raster. */
export function cropRaster(src, x0, y0, cw, ch) {
  const xa = clampInt(Math.round(x0), 0, src.width);
  const ya = clampInt(Math.round(y0), 0, src.height);
  const xb = clampInt(Math.round(x0 + cw), 0, src.width);
  const yb = clampInt(Math.round(y0 + ch), 0, src.height);
  const w = Math.max(1, xb - xa), h = Math.max(1, yb - ya);
  const out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    const s = ((ya + y) * src.width + xa) * 4;
    out.set(src.data.subarray(s, s + w * 4), y * w * 4);
  }
  return { width: w, height: h, data: out };
}

/** Histogram helpers ------------------------------------------------------ */
export function luminanceHistogram(raster, step = 1) {
  const hist = new Uint32Array(256);
  const d = raster.data;
  for (let p = 0; p < d.length; p += 4 * step) {
    const l = (d[p] * 77 + d[p + 1] * 150 + d[p + 2] * 29 + 128) >> 8;
    hist[l]++;
  }
  return hist;
}

/** Find luminance value at a given cumulative fraction (0..1). */
export function percentileFromHist(hist, frac) {
  let total = 0;
  for (let i = 0; i < 256; i++) total += hist[i];
  const target = total * frac;
  let acc = 0;
  for (let i = 0; i < 256; i++) {
    acc += hist[i];
    if (acc >= target) return i;
  }
  return 255;
}