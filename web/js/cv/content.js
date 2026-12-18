/**
 * Text-content aware auto cropping ("text adaptive crop").
 *
 * After the page has been rectified and its black/dark borders removed, a lot
 * of empty paper margin often remains around the actual text block (scanned
 * receipts, single paragraphs on A4, photos taken from a distance…). This
 * module finds the bounding box of the *content* (ink) with a projection
 * profile analysis on a small grayscale copy and trims the empty margins.
 *
 * Design notes
 *  - Ink is measured against the local paper brightness (integral image), so
 *    smooth lighting gradients and shadows do not register as content.
 *  - A row/column only counts as content when its ink pixels form several
 *    separate runs: a shadow band or a full-width table rule forms one single
 *    run and is rejected, while real text produces many short runs.
 *  - The trim is conservative: it never removes more than 70% of either
 *    dimension and never cuts into the padding frame around the content.
 */
import { cropRaster } from './image.js';

function clampInt(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }

/** Convert a raster to a downsampled grayscale plane (area average). */
function sampleGray(raster, tw, th) {
  const { width: w, height: h, data } = raster;
  const gray = new Float32Array(tw * th);
  const sx = w / tw, sy = h / th;
  // integer sampling step inside each target cell
  const stepX = Math.max(1, Math.floor(sx / 2));
  const stepY = Math.max(1, Math.floor(sy / 2));
  for (let ty = 0; ty < th; ty++) {
    const y0 = Math.floor(ty * sy), y1 = Math.min(h, Math.max(y0 + 1, Math.floor((ty + 1) * sy)));
    for (let tx = 0; tx < tw; tx++) {
      const x0 = Math.floor(tx * sx), x1 = Math.min(w, Math.max(x0 + 1, Math.floor((tx + 1) * sx)));
      let sum = 0, n = 0;
      for (let y = y0; y < y1; y += stepY) {
        let i = (y * w + x0) * 4;
        const inc = stepX * 4;
        for (let x = x0; x < x1; x += stepX, i += inc) {
          sum += data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114;
          n++;
        }
      }
      gray[ty * tw + tx] = n ? sum / n : 255;
    }
  }
  return gray;
}

/**
 * Locate the bounding box of the printed content.
 * @param {{width:number,height:number,data:Uint8ClampedArray}} raster
 * @param {{delta?:number, minRunPixels?:number, maxSide?:number}} [opts]
 * @returns {{x:number,y:number,w:number,h:number}|null} in raster pixel coordinates
 */
export function detectContentBox(raster, opts = {}) {
  const { width: W, height: H } = raster;
  if (!W || !H) return null;
  const maxSide = opts.maxSide ?? 440;
  const scale = Math.min(1, maxSide / Math.max(W, H));
  const tw = Math.max(8, Math.round(W * scale));
  const th = Math.max(8, Math.round(H * scale));
  const gray = sampleGray(raster, tw, th);
  const n = tw * th;

  // --- local paper level via integral image --------------------------------
  const integ = new Float64Array((tw + 1) * (th + 1));
  for (let y = 0; y < th; y++) {
    let rs = 0;
    const row = y * tw, dst = (y + 1) * (tw + 1), prev = y * (tw + 1);
    for (let x = 0; x < tw; x++) {
      rs += gray[row + x];
      integ[dst + x + 1] = integ[prev + x + 1] + rs;
    }
  }
  const rad = Math.max(3, Math.round(Math.min(tw, th) * 0.03));
  const delta = opts.delta ?? 26;

  // ink mask (Uint8) + row / column statistics
  const ink = new Uint8Array(n);
  for (let y = 0; y < th; y++) {
    const ya = Math.max(0, y - rad), yb = Math.min(th, y + rad + 1);
    const ra = ya * (tw + 1), rb = yb * (tw + 1);
    for (let x = 0; x < tw; x++) {
      const xa = Math.max(0, x - rad), xb = Math.min(tw, x + rad + 1);
      const sum = integ[rb + xb] - integ[ra + xb] - integ[rb + xa] + integ[ra + xa];
      const localMean = sum / ((xb - xa) * (yb - ya));
      // ink = noticeably darker than the surrounding paper
      if (localMean - gray[y * tw + x] > delta) ink[y * tw + x] = 1;
    }
  }

  // Suppress long straight lines (shadow / scanner edges, table borders that
  // run across most of the page): real text never forms one unbroken run.
  const hMax = Math.max(8, Math.round(tw * 0.55));
  for (let y = 0; y < th; y++) {
    const row = y * tw;
    let x = 0;
    while (x < tw) {
      if (!ink[row + x]) { x++; continue; }
      let x2 = x;
      while (x2 < tw && ink[row + x2]) x2++;
      if (x2 - x > hMax) for (let k = x; k < x2; k++) ink[row + k] = 0;
      x = x2;
    }
  }
  const vMax = Math.max(8, Math.round(th * 0.55));
  for (let x = 0; x < tw; x++) {
    let y = 0;
    while (y < th) {
      if (!ink[y * tw + x]) { y++; continue; }
      let y2 = y;
      while (y2 < th && ink[y2 * tw + x]) y2++;
      if (y2 - y > vMax) for (let k = y; k < y2; k++) ink[k * tw + x] = 0;
      y = y2;
    }
  }

  const rowRuns = new Int32Array(th), rowCount = new Int32Array(th);
  for (let y = 0; y < th; y++) {
    const row = y * tw;
    let runs = 0, count = 0, prev = 0;
    for (let x = 0; x < tw; x++) {
      const v = ink[row + x];
      if (v) { count++; if (!prev) runs++; }
      prev = v;
    }
    rowRuns[y] = runs; rowCount[y] = count;
  }
  const colRuns = new Int32Array(tw), colCount = new Int32Array(tw);
  for (let x = 0; x < tw; x++) {
    let runs = 0, count = 0, prev = 0;
    for (let y = 0; y < th; y++) {
      const v = ink[y * tw + x];
      if (v) { count++; if (!prev) runs++; }
      prev = v;
    }
    colRuns[x] = runs; colCount[x] = count;
  }

  const minRowPx = opts.minRunPixels ?? Math.max(2, Math.round(tw * 0.008));
  const minColPx = opts.minRunPixels ?? Math.max(2, Math.round(th * 0.008));
  const rowIsInk = (y) => rowCount[y] >= minRowPx && rowRuns[y] >= 2;
  const colIsInk = (x) => colCount[x] >= minColPx && colRuns[x] >= 2;

  // Bridge tiny gaps (single blank text line between paragraphs is still fine
  // to keep: we only trim from the outside until we hit the first/last ink).
  let top = 0; while (top < th && !rowIsInk(top)) top++;
  let bottom = th - 1; while (bottom > top && !rowIsInk(bottom)) bottom--;
  let left = 0; while (left < tw && !colIsInk(left)) left++;
  let right = tw - 1; while (right > left && !colIsInk(right)) right--;
  if (top > bottom || left > right) return null;

  // Map back to raster pixel coordinates.
  const kx = W / tw, ky = H / th;
  // Ink was measured with a local window; strokes also bloom slightly during
  // downsampling, so step outward a couple of source pixels to be safe.
  const bleedX = Math.ceil(kx * 1.2), bleedY = Math.ceil(ky * 1.2);
  const x0 = clampInt(Math.floor(left * kx) - bleedX, 0, W - 1);
  const y0 = clampInt(Math.floor(top * ky) - bleedY, 0, H - 1);
  const x1 = clampInt(Math.ceil((right + 1) * kx) + bleedX, x0 + 1, W);
  const y1 = clampInt(Math.ceil((bottom + 1) * ky) + bleedY, y0 + 1, H);
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/**
 * Trim empty paper margins around the content.
 * @returns {{raster:object, trimmed:boolean, box:object|null}}
 */
export function trimToContent(raster, opts = {}) {
  const W = raster.width, H = raster.height;
  const box = detectContentBox(raster, opts);
  if (!box) return { raster, trimmed: false, box: null };
  const pad = opts.pad ?? Math.round(Math.min(W, H) * 0.03);
  const x0 = Math.max(0, box.x - pad), y0 = Math.max(0, box.y - pad);
  const x1 = Math.min(W, box.x + box.w + pad), y1 = Math.min(H, box.y + box.h + pad);
  const cw = x1 - x0, ch = y1 - y0;
  // Safety: never cut away most of the page.
  if (cw < W * 0.3 || ch < H * 0.3) return { raster, trimmed: false, box };
  const gain = 1 - (cw * ch) / (W * H);
  if (gain < (opts.minGain ?? 0.04)) return { raster, trimmed: false, box };
  const out = cropRaster(raster, x0, y0, cw, ch);
  return { raster: out, trimmed: true, box: { x: x0, y: y0, w: cw, h: ch } };
}