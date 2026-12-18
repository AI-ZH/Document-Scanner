/**
 * Document Scanner — automatic skew estimation ("auto-straighten").
 *
 * Text lines produce sharp peaks in a horizontal projection profile only when
 * the page is exactly upright. We binarize ink (adaptive local-mean
 * threshold so shadows don't matter), then search rotation angles and pick
 * the one maximizing the concentration (sum of squared bin counts) of the
 * rotated row histogram. Coarse 0.5° scan followed by a 0.1° refinement.
 */
import { toGray, resizeGray, boxBlurGray } from './image.js';

/**
 * @param {{width:number,height:number,data:Uint8ClampedArray}} raster
 * @param {{maxAngle?:number, coarse?:number, fine?:number}} [opts]
 * @returns {number} clockwise angle in degrees to rotate the raster by in
 *                   order to make text lines horizontal (0 when unsure).
 */
export function estimateSkew(raster, opts = {}) {
  const maxAngle = opts.maxAngle ?? 8;
  const coarse = opts.coarse ?? 0.5;
  const fine = opts.fine ?? 0.1;
  const { width: sw, height: sh } = raster;
  const target = Math.min(1, 720 / Math.max(sw, sh));
  const w = Math.max(48, Math.round(sw * target));
  const h = Math.max(48, Math.round(sh * target));
  let gray;
  if (target < 0.999) {
    gray = resizeGray(toGray(raster), sw, sh, w, h);
  } else {
    gray = new Float32Array(w * h);
    gray.set(toGray(raster));
  }

  // Adaptive ink mask: noticeably darker than the local background.
  const radius = Math.max(6, Math.round(Math.min(w, h) / 22));
  const bg = boxBlurGray(gray, w, h, radius);
  const margin = opts.inkMargin ?? 16;
  const xs = [];
  const ys = [];
  const cx = (w - 1) / 2, cy = (h - 1) / 2;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const i = row + x;
      // Ignore the outermost 3% (page edges, residual shadows).
      if (x < w * 0.03 || x > w * 0.97 || y < h * 0.03 || y > h * 0.97) continue;
      if (gray[i] < bg[i] - margin && gray[i] < 190) {
        xs.push(x - cx);
        ys.push(y - cy);
      }
    }
  }
  const n = xs.length;
  const inkRatio = n / (w * h);
  if (n < 120 || inkRatio < 0.002 || inkRatio > 0.6) return 0;

  const binSize = 2; // 2px histogram bins → robust to faint jitter
  const nb = Math.ceil((Math.hypot(w, h)) / binSize) + 2;
  const hist = new Float64Array(nb);
  const offset = nb / 2;
  const scoreAt = (deg) => {
    hist.fill(0);
    const a = (deg * Math.PI) / 180;
    const c = Math.cos(a), s = Math.sin(a);
    for (let i = 0; i < n; i++) {
      const yy = xs[i] * s + ys[i] * c;
      let b = Math.floor(yy / binSize + offset);
      if (b < 0) b = 0; else if (b >= nb) b = nb - 1;
      hist[b]++;
    }
    let sc = 0;
    for (let b = 0; b < nb; b++) sc += hist[b] * hist[b];
    return sc / n; // larger = more concentrated rows
  };

  const score0 = scoreAt(0);
  let bestA = 0, bestScore = score0;
  for (let a = -maxAngle; a <= maxAngle + 1e-9; a += coarse) {
    const sc = scoreAt(a);
    if (sc > bestScore) { bestScore = sc; bestA = a; }
  }
  // Refine around the coarse optimum.
  const center = bestA;
  for (let a = center - coarse; a <= center + coarse + 1e-9; a += fine) {
    if (Math.abs(a) > maxAngle) continue;
    const sc = scoreAt(a);
    if (sc > bestScore + 1e-9) { bestScore = sc; bestA = a; }
  }
  // Only rotate when the improvement is meaningful and the angle isn't noise.
  if (Math.abs(bestA) < 0.12) return 0;
  if (score0 > 0 && bestScore / score0 < 1.03) return 0;
  return Math.round(bestA * 10) / 10;
}