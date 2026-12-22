/**
 * Document Scanner — geometry: corner ordering, perspective warp, rotation,
 * border trimming.
 *
 * Quads are always arrays of 4 points in the order [TL, TR, BR, BL].
 */
import { createRaster, toGray } from './image.js';

export function dist(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

export function quadArea(q) {
  // Shoelace formula (works for convex quads in TL,TR,BR,BL order).
  let s = 0;
  for (let i = 0; i < 4; i++) {
    const a = q[i], b = q[(i + 1) % 4];
    s += a.x * b.y - b.x * a.y;
  }
  return Math.abs(s) / 2;
}

/** Order 4 arbitrary points as [top-left, top-right, bottom-right, bottom-left]. */
export function orderCorners(pts) {
  let tl = pts[0], tr = pts[0], br = pts[0], bl = pts[0];
  let minSum = Infinity, maxSum = -Infinity, minDiff = Infinity, maxDiff = -Infinity;
  for (const p of pts) {
    const s = p.x + p.y, d = p.x - p.y;
    if (s < minSum) { minSum = s; tl = p; }
    if (s > maxSum) { maxSum = s; br = p; }
    if (d > maxDiff) { maxDiff = d; tr = p; }
    if (d < minDiff) { minDiff = d; bl = p; }
  }
  return [tl, tr, br, bl].map((p) => ({ x: p.x, y: p.y }));
}

export function isConvexQuad(q) {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const a = q[i], b = q[(i + 1) % 4], c = q[(i + 2) % 4];
    const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    if (Math.abs(cross) < 1e-6) return false;
    const s = Math.sign(cross);
    if (sign === 0) sign = s;
    else if (s !== sign) return false;
  }
  return true;
}

/** Shrink a quad towards its centroid by `fraction` on each side (0.003 = 0.3%). */
export function insetQuad(quad, fraction) {
  if (!fraction) return quad;
  const cx = (quad[0].x + quad[1].x + quad[2].x + quad[3].x) / 4;
  const cy = (quad[0].y + quad[1].y + quad[2].y + quad[3].y) / 4;
  const k = 1 - 2 * fraction;
  return quad.map((p) => ({ x: cx + (p.x - cx) * k, y: cy + (p.y - cy) * k }));
}

export function clampQuad(q, w, h) {
  return q.map((p) => ({
    x: Math.min(Math.max(p.x, 0), w),
    y: Math.min(Math.max(p.y, 0), h),
  }));
}

/**
 * Homography coefficients mapping the unit square (u,v) in [0,1]^2 to a quad
 * [TL, TR, BR, BL] — Heckbert's closed-form square-to-quad transform.
 * Returns [a, b, c, d, e, f, g, h] such that:
 *   x = (a*u + b*v + c) / (g*u + h*v + 1)
 *   y = (d*u + e*v + f) / (g*u + h*v + 1)
 */
export function unitSquareToQuad(quad) {
  const [p0, p1, p2, p3] = quad; // TL, TR, BR, BL
  const dx1 = p1.x - p2.x, dx2 = p3.x - p2.x, dx3 = p0.x - p1.x + p2.x - p3.x;
  const dy1 = p1.y - p2.y, dy2 = p3.y - p2.y, dy3 = p0.y - p1.y + p2.y - p3.y;
  const den = dx1 * dy2 - dx2 * dy1;
  if (Math.abs(den) < 1e-9) {
    // Degenerate quad — fall back to an affine approximation.
    return [p1.x - p0.x, p3.x - p0.x, p0.x, p1.y - p0.y, p3.y - p0.y, p0.y, 0, 0];
  }
  const g = (dx3 * dy2 - dx2 * dy3) / den;
  const h = (dx1 * dy3 - dx3 * dy1) / den;
  return [
    p1.x - p0.x + g * p1.x,
    p3.x - p0.x + h * p3.x,
    p0.x,
    p1.y - p0.y + g * p1.y,
    p3.y - p0.y + h * p3.y,
    p0.y,
    g,
    h,
  ];
}

/**
 * Focal length assumed for a phone main camera when the real intrinsics are
 * unknown, as a multiple of the image's long side (~26 mm equivalent). Only
 * used to recover a page's true aspect ratio under perspective.
 */
export const ASSUMED_FOCAL = 0.9;

/**
 * True width / height ratio of the flat rectangle that projects to `quad`
 * inside an `imgW × imgH` photo, assuming the principal point is the image
 * centre and the focal length is `focal × max(imgW, imgH)`.
 *
 * Zhang & He ("Whiteboard scanning and image enhancement"): the homography
 * H = [m1 m2 m3] mapping the unit square to the quad sends the rectangle's two
 * orthogonal edge directions to m1 and m2. After shifting H so the origin is
 * the principal point, their 3D lengths are
 *   |M|² = |m'|² / f² + mz²
 * and the aspect ratio is |M1| / |M2|. This undoes the keystone foreshortening
 * that makes near edges wider than far ones. Returns NaN for a degenerate quad.
 */
export function quadAspect(quad, imgW, imgH, focal = ASSUMED_FOCAL) {
  if (!(imgW > 0) || !(imgH > 0)) return NaN;
  const [a, b, c, d, e, f, g, h] = unitSquareToQuad(quad);
  const cx = imgW / 2, cy = imgH / 2;
  const F = focal * Math.max(imgW, imgH);
  const inv = 1 / (F * F);
  const x1 = a - cx * g, y1 = d - cy * g;
  const x2 = b - cx * h, y2 = e - cy * h;
  const m1 = (x1 * x1 + y1 * y1) * inv + g * g;
  const m2 = (x2 * x2 + y2 * y2) * inv + h * h;
  if (!(m1 > 0) || !(m2 > 0)) return NaN;
  return Math.sqrt(m1 / m2);
}

/**
 * Known paper formats in millimetres (portrait: short edge × long edge).
 * The IDs are persisted on page records (`page.paper`), so keep them stable.
 */
export const PAPER_SIZES = {
  a3: { name: 'A3', short: 297, long: 420 },
  a4: { name: 'A4', short: 210, long: 297 },
  a5: { name: 'A5', short: 148, long: 210 },
  b5: { name: 'B5', short: 176, long: 250 },
  k16: { name: '16K', short: 185, long: 260 },
  letter: { name: 'Letter', short: 215.9, long: 279.4 },
  legal: { name: 'Legal', short: 215.9, long: 355.6 },
};

/** Paper definition for an id, or null for 'auto' / 'none' / unknown ids. */
export function paperSize(id) {
  return id && Object.prototype.hasOwnProperty.call(PAPER_SIZES, id) ? PAPER_SIZES[id] : null;
}

// Aspect fingerprints used for automatic detection. A3/A4/A5/B5/16K are so
// close (0.70–0.71) that they are intentionally reported as A4 — the pixel
// output is identical — and the user can switch the label manually.
const PAPER_MATCH = [
  // [id, short/long, tolerance] — Letter is only 3 % away from a 3:4 phone
  // photo (0.75) and Legal from 3:5, so their tolerances are tighter.
  ['a4', 210 / 297, 0.045],
  ['letter', 215.9 / 279.4, 0.025],
  ['legal', 215.9 / 355.6, 0.035],
];

/**
 * Match a measured width/height aspect ratio to a standard paper format.
 * Accepts portrait or landscape input. `tol` is the relative error allowed
 * (0.045 = ±4.5 %), tight enough that a 4:5 phone photo (0.8) or a 3:4 photo
 * (0.75) is not mistaken for A4 (0.707).
 * @returns {string|null} paper id or null
 */
export function matchPaper(aspect, tol = 0) {
  if (!(aspect > 0) || !Number.isFinite(aspect)) return null;
  const a = aspect > 1 ? 1 / aspect : aspect;
  if (a < 0.3) return null;
  let best = null, bestErr = Infinity;
  for (const [id, ratio, tolDefault] of PAPER_MATCH) {
    const t = tol > 0 ? tol : tolDefault;
    const err = Math.abs(a - ratio) / ratio;
    if (err <= t && err < bestErr) { best = id; bestErr = err; }
  }
  return best;
}

/**
 * Pixel size of a known paper format: the measured long edge is converted to
 * a round DPI for that paper, and both edges are derived from it (A4 @300 DPI
 * = 2480×3508, @200 DPI = 1654×2339). Returns null for unknown ids.
 */
export function paperOutputSize(paper, longPx, landscape = false) {
  const pd = paperSize(paper);
  if (!pd || !(longPx > 0)) return null;
  const dpi = Math.max(30, Math.round(longPx / (pd.long / 25.4)));
  const lPx = Math.max(2, Math.round((pd.long / 25.4) * dpi));
  const sPx = Math.max(2, Math.round((pd.short / 25.4) * dpi));
  return landscape ? { width: lPx, height: sPx, dpi } : { width: sPx, height: lPx, dpi };
}

/** Output size (pixels) that preserves source resolution for the given quad. */
export function quadOutputSize(quad, maxSide = 4200, imgW = 0, imgH = 0, paper = null) {
  const [tl, tr, br, bl] = quad;
  let w = Math.max(dist(tl, tr), dist(bl, br));
  let h = Math.max(dist(tl, bl), dist(tr, br));
  // Taking the largest of each pair of opposite edges over-estimates the page
  // aspect under an oblique camera (it mixes a near, enlarged edge with a far,
  // shrunken one), which squashed the rectified text horizontally. When the
  // photo size is known, recover the true aspect from the homography instead
  // and keep the larger measured edge only as the resolution anchor.
  const aspect = quadAspect(quad, imgW, imgH);
  if (paperSize(paper)) {
    // Known paper: snap to the exact physical aspect ratio.
    const measured = Math.max(w, h);
    const longPx = maxSide && measured > maxSide ? maxSide : measured;
    const landscape = Number.isFinite(aspect) && aspect > 0 ? aspect >= 1 : w >= h;
    const sz = paperOutputSize(paper, longPx, landscape);
    if (sz) return { width: sz.width, height: sz.height };
  }
  if (Number.isFinite(aspect) && aspect > 0.12 && aspect < 8) {
    const longPx = Math.max(w, h);
    if (aspect >= 1) { w = longPx; h = longPx / aspect; }
    else { h = longPx; w = longPx * aspect; }
  }
  w = Math.max(2, Math.round(w));
  h = Math.max(2, Math.round(h));
  const longSide = Math.max(w, h);
  if (maxSide && longSide > maxSide) {
    const k = maxSide / longSide;
    w = Math.max(2, Math.round(w * k));
    h = Math.max(2, Math.round(h * k));
  }
  return { width: w, height: h };
}

/**
 * Centre-crop or white-pad a raster to an exact size (no resampling, so the
 * pixels stay sharp). Used to keep a paper-locked page at exactly A4 px when
 * border clean-up shaved a few edge rows.
 */
export function fitToSize(src, outW, outH) {
  const { width: w, height: h, data } = src;
  if (w === outW && h === outH) return src;
  const out = new Uint8ClampedArray(outW * outH * 4).fill(255);
  const dx = Math.round((outW - w) / 2), dy = Math.round((outH - h) / 2);
  const xs = Math.max(0, -dx), xe = Math.min(w, outW - dx);
  if (xe > xs) {
    for (let y = 0; y < outH; y++) {
      const sy = y - dy;
      if (sy < 0 || sy >= h) continue;
      out.set(data.subarray((sy * w + xs) * 4, (sy * w + xe) * 4), (y * outW + (xs + dx)) * 4);
    }
  }
  return { width: outW, height: outH, data: out };
}

/**
 * Perspective-correct the quad region of `src` into an upright rectangular
 * raster of size outW x outH (bilinear sampling).
 */
export function warpPerspective(src, quad, outW, outH) {
  const { width: sw, height: sh, data: sdata } = src;
  const out = new Uint8ClampedArray(outW * outH * 4);
  const [a, b, c, d, e, f, g, h] = unitSquareToQuad(quad);
  const maxX = sw - 1, maxY = sh - 1;
  let q = 0;
  const invW = 1 / outW, invH = 1 / outH;
  // Row-linear numerics: u = (x + 0.5) * invW makes the projective numerators
  // and denominator affine in x, so each row steps them incrementally and
  // divides once per pixel instead of twice.
  const dnx = a * invW, dny = d * invW, dnw = g * invW;
  for (let y = 0; y < outH; y++) {
    const v = (y + 0.5) * invH;
    const bx = b * v + c + dnx * 0.5, by = e * v + f + dny * 0.5, bw = h * v + 1 + dnw * 0.5;
    let nx = bx, ny = by, nw = bw;
    for (let x = 0; x < outW; x++, nx += dnx, ny += dny, nw += dnw) {
      const iw = 1 / nw;
      let sx = nx * iw - 0.5; // -0.5 to align with pixel centers
      let sy = ny * iw - 0.5;
      if (sx < 0) sx = 0; else if (sx > maxX) sx = maxX;
      if (sy < 0) sy = 0; else if (sy > maxY) sy = maxY;
      const x0 = sx | 0, y0 = sy | 0;
      const x1 = x0 < maxX ? x0 + 1 : maxX;
      const y1 = y0 < maxY ? y0 + 1 : maxY;
      const fx = sx - x0, fy = sy - y0;
      const p00 = (y0 * sw + x0) * 4, p10 = (y0 * sw + x1) * 4;
      const p01 = (y1 * sw + x0) * 4, p11 = (y1 * sw + x1) * 4;
      const w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy), w01 = (1 - fx) * fy, w11 = fx * fy;
      out[q] = sdata[p00] * w00 + sdata[p10] * w10 + sdata[p01] * w01 + sdata[p11] * w11;
      out[q + 1] = sdata[p00 + 1] * w00 + sdata[p10 + 1] * w10 + sdata[p01 + 1] * w01 + sdata[p11 + 1] * w11;
      out[q + 2] = sdata[p00 + 2] * w00 + sdata[p10 + 2] * w10 + sdata[p01 + 2] * w01 + sdata[p11 + 2] * w11;
      out[q + 3] = 255;
      q += 4;
    }
  }
  return { width: outW, height: outH, data: out };
}

/** Rotate a raster clockwise by 90° steps (steps = 1 → 90° CW). */
export function rotate90(src, steps) {
  const k = ((steps % 4) + 4) % 4;
  if (k === 0) return src;
  const { width: w, height: h, data } = src;
  if (k === 2) {
    const out = new Uint8ClampedArray(data.length);
    const n = w * h;
    for (let i = 0; i < n; i++) {
      const s = (n - 1 - i) * 4, q = i * 4;
      out[q] = data[s]; out[q + 1] = data[s + 1]; out[q + 2] = data[s + 2]; out[q + 3] = 255;
    }
    return { width: w, height: h, data: out };
  }
  const nw = h, nh = w;
  const out = new Uint8ClampedArray(nw * nh * 4);
  if (k === 1) {
    // (x, y) -> (h - 1 - y, x)
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const q = (x * nw + (h - 1 - y)) * 4;
        const s = (y * w + x) * 4;
        out[q] = data[s]; out[q + 1] = data[s + 1]; out[q + 2] = data[s + 2]; out[q + 3] = 255;
      }
    }
  } else {
    // k === 3 (270° CW = 90° CCW): (x, y) -> (y, w - 1 - x)
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const q = ((w - 1 - x) * nw + y) * 4;
        const s = (y * w + x) * 4;
        out[q] = data[s]; out[q + 1] = data[s + 1]; out[q + 2] = data[s + 2]; out[q + 3] = 255;
      }
    }
  }
  return { width: nw, height: nh, data: out };
}

/**
 * Rotate a raster clockwise by an arbitrary small angle. The output canvas is
 * expanded to fit the rotated image; uncovered corners are filled white and
 * subsequently trimmed by trimUniformBorders().
 */
export function rotateArbitrary(src, angleDeg) {
  const a = (angleDeg * Math.PI) / 180;
  const cos = Math.cos(a), sin = Math.sin(a);
  const { width: w, height: h, data } = src;
  const nw = Math.ceil(w * Math.abs(cos) + h * Math.abs(sin));
  const nh = Math.ceil(w * Math.abs(sin) + h * Math.abs(cos));
  const out = new Uint8ClampedArray(nw * nh * 4).fill(255);
  const cx = (w - 1) / 2, cy = (h - 1) / 2;
  const ncx = (nw - 1) / 2, ncy = (nh - 1) / 2;
  // Inverse mapping: destination (x,y) -> source (sx, sy), rotate CCW by a.
  // Inverse mapping is affine in x, so step sx/sy incrementally per row.
  for (let y = 0; y < nh; y++) {
    const dy = y - ncy;
    let sx = -ncx * cos + dy * sin + cx;
    let sy = ncx * sin + dy * cos + cy;
    for (let x = 0; x < nw; x++, sx += cos, sy -= sin) {
      if (sx < 0 || sy < 0 || sx > w - 1 || sy > h - 1) continue; // stays white
      const x0 = sx | 0, y0 = sy | 0;
      const x1 = x0 < w - 1 ? x0 + 1 : w - 1;
      const y1 = y0 < h - 1 ? y0 + 1 : h - 1;
      const fx = sx - x0, fy = sy - y0;
      const p00 = (y0 * w + x0) * 4, p10 = (y0 * w + x1) * 4;
      const p01 = (y1 * w + x0) * 4, p11 = (y1 * w + x1) * 4;
      const w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy), w01 = (1 - fx) * fy, w11 = fx * fy;
      const q = (y * nw + x) * 4;
      out[q] = data[p00] * w00 + data[p10] * w10 + data[p01] * w01 + data[p11] * w11;
      out[q + 1] = data[p00 + 1] * w00 + data[p10 + 1] * w10 + data[p01 + 1] * w01 + data[p11 + 1] * w11;
      out[q + 2] = data[p00 + 2] * w00 + data[p10 + 2] * w10 + data[p01 + 2] * w01 + data[p11 + 2] * w11;
    }
  }
  return { width: nw, height: nh, data: out };
}

/**
 * Rotate clockwise by a small angle around the canvas centre WITHOUT
 * expanding the canvas (uncovered corners are white). Paper-locked pages use
 * this so straightening never changes the page size.
 */
export function rotateInPlace(src, angleDeg) {
  const a = (angleDeg * Math.PI) / 180;
  const cos = Math.cos(a), sin = Math.sin(a);
  const { width: w, height: h, data } = src;
  const out = new Uint8ClampedArray(w * h * 4).fill(255);
  const cx = (w - 1) / 2, cy = (h - 1) / 2;
  for (let y = 0; y < h; y++) {
    const dy = y - cy;
    let sx = -cx * cos + dy * sin + cx;
    let sy = cx * sin + dy * cos + cy;
    for (let x = 0; x < w; x++, sx += cos, sy -= sin) {
      if (sx < 0 || sy < 0 || sx > w - 1 || sy > h - 1) continue; // stays white
      const x0 = sx | 0, y0 = sy | 0;
      const x1 = x0 < w - 1 ? x0 + 1 : w - 1;
      const y1 = y0 < h - 1 ? y0 + 1 : h - 1;
      const fx = sx - x0, fy = sy - y0;
      const p00 = (y0 * w + x0) * 4, p10 = (y0 * w + x1) * 4;
      const p01 = (y1 * w + x0) * 4, p11 = (y1 * w + x1) * 4;
      const w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy), w01 = (1 - fx) * fy, w11 = fx * fy;
      const q = (y * w + x) * 4;
      out[q] = data[p00] * w00 + data[p10] * w10 + data[p01] * w01 + data[p11] * w11;
      out[q + 1] = data[p00 + 1] * w00 + data[p10 + 1] * w10 + data[p01 + 1] * w01 + data[p11 + 1] * w11;
      out[q + 2] = data[p00 + 2] * w00 + data[p10 + 2] * w10 + data[p01 + 2] * w01 + data[p11 + 2] * w11;
    }
  }
  return { width: w, height: h, data: out };
}

/**
 * Trim rows/columns at the borders that are (almost) entirely white/near-white.
 * Used after arbitrary rotation to remove the triangular white padding without
 * eating into the actual page margins (maxTrim bounds how far we look).
 */
export function trimUniformBorders(raster, maxTrim) {
  const { width: w, height: h, data } = raster;
  const limitY = Math.min(Math.floor(h / 3), maxTrim == null ? Math.ceil(h / 3) : maxTrim);
  const limitX = Math.min(Math.floor(w / 3), maxTrim == null ? Math.ceil(w / 3) : maxTrim);
  const rowWhite = (y) => {
    let n = 0;
    const row = y * w * 4;
    for (let x = 0; x < w; x++) {
      const p = row + x * 4;
      if (data[p] > 244 && data[p + 1] > 244 && data[p + 2] > 244) n++;
    }
    return n >= w * 0.997;
  };
  const colWhite = (x) => {
    let n = 0;
    for (let y = 0; y < h; y++) {
      const p = (y * w + x) * 4;
      if (data[p] > 244 && data[p + 1] > 244 && data[p + 2] > 244) n++;
    }
    return n >= h * 0.997;
  };
  let top = 0, bottom = 0, left = 0, right = 0;
  while (top < limitY && rowWhite(top)) top++;
  while (bottom < limitY && rowWhite(h - 1 - bottom)) bottom++;
  while (left < limitX && colWhite(left)) left++;
  while (right < limitX && colWhite(w - 1 - right)) right++;
  // A tiny 1px safety margin keeps anti-aliased edges intact.
  if (top + bottom + left + right === 0) return raster;
  const x0 = left, y0 = top, cw = w - left - right, ch = h - top - bottom;
  const out = new Uint8ClampedArray(cw * ch * 4);
  for (let y = 0; y < ch; y++) {
    const s = ((y0 + y) * w + x0) * 4;
    out.set(data.subarray(s, s + cw * 4), y * cw * 4);
  }
  return { width: cw, height: ch, data: out };
}

/**
 * Trim residual dark borders (table / desk showing around an imperfectly
 * cropped page). Scans inward from each side while rows/columns are dark and
 * fairly uniform. Returns the same raster when nothing is trimmed.
 */
export function trimBlackBorders(raster, opts = {}) {
  const { width: w, height: h, data } = raster;
  const maxTrimX = Math.floor(w * (opts.maxFraction ?? 0.12));
  const maxTrimY = Math.floor(h * (opts.maxFraction ?? 0.12));
  const darkMean = opts.darkMean ?? 96;
  const uniformStd = opts.uniformStd ?? 46;
  const gray = toGray(raster);

  const rowStats = (y) => {
    let s = 0, s2 = 0;
    const row = y * w;
    for (let x = 0; x < w; x++) { const v = gray[row + x]; s += v; s2 += v * v; }
    const mean = s / w;
    const std = Math.sqrt(Math.max(0, s2 / w - mean * mean));
    return { mean, std };
  };
  const colStats = (x) => {
    let s = 0, s2 = 0;
    for (let y = 0; y < h; y++) { const v = gray[y * w + x]; s += v; s2 += v * v; }
    const mean = s / h;
    const std = Math.sqrt(Math.max(0, s2 / h - mean * mean));
    return { mean, std };
  };
  const isBorder = (st) => st.mean < darkMean && (st.std < uniformStd || st.mean < 44);

  let top = 0, bottom = 0, left = 0, right = 0;
  while (top < maxTrimY && isBorder(rowStats(top))) top++;
  while (bottom < maxTrimY && isBorder(rowStats(h - 1 - bottom))) bottom++;
  // Only trim sides if the outermost line was actually dark (guards against
  // rows of dark text being mistaken for a border).
  while (left < maxTrimX && isBorder(colStats(left))) left++;
  while (right < maxTrimX && isBorder(colStats(w - 1 - right))) right++;
  // Require a meaningful cut on a side; a 1-2px sliver is not worth a resample.
  if (top < 3) top = 0;
  if (bottom < 3) bottom = 0;
  if (left < 3) left = 0;
  if (right < 3) right = 0;
  if (top + bottom + left + right === 0) return raster;
  const x0 = left, y0 = top, cw = w - left - right, ch = h - top - bottom;
  if (cw < w * 0.3 || ch < h * 0.3) return raster;
  const out = new Uint8ClampedArray(cw * ch * 4);
  for (let y = 0; y < ch; y++) {
    const s = ((y0 + y) * w + x0) * 4;
    out.set(data.subarray(s, s + cw * 4), y * cw * 4);
  }
  return { width: cw, height: ch, data: out };
}

/**
 * Paint over dark residue that touches the page border (thin table slivers
 * left by an imperfect corner, shadow wedges). Only dark pixels inside a
 * narrow band along the border are considered, so page content is untouched.
 * @returns {number} number of whitened pixels
 */
export function whitenBorderResidue(raster, opts = {}) {
  const { width: w, height: h, data } = raster;
  const darkLevel = opts.darkLevel ?? 96;
  const haloLevel = opts.haloLevel ?? 178; // hysteresis: eats anti-aliased fringes
  const depth = Math.max(4, Math.round(Math.min(w, h) * (opts.maxDepthFraction ?? 0.035)));
  const gray = toGray(raster);
  const n = w * h;
  const visited = new Uint8Array(n);
  const inBand = (x, y) => x < depth || y < depth || x >= w - depth || y >= h - depth;
  const white = [];
  const strict = [];
  // Round 1: strict flood from dark border pixels.
  const pushStrict = (x, y) => {
    const i = y * w + x;
    if (!visited[i] && gray[i] < darkLevel && inBand(x, y)) { visited[i] = 1; strict.push(i); }
  };
  for (let x = 0; x < w; x++) { pushStrict(x, 0); pushStrict(x, h - 1); }
  for (let y = 1; y < h - 1; y++) { pushStrict(0, y); pushStrict(w - 1, y); }
  while (strict.length) {
    const p = strict.pop();
    white.push(p);
    const px = p % w, py = (p - px) / w;
    if (px > 0) pushStrict(px - 1, py);
    if (px < w - 1) pushStrict(px + 1, py);
    if (py > 0) pushStrict(px, py - 1);
    if (py < h - 1) pushStrict(px, py + 1);
  }
  if (white.length === 0) return 0;
  // Round 2: grow over lighter anti-aliased fringe pixels connected to round 1.
  const halo = [];
  const tryPush = (x, y) => {
    const i = y * w + x;
    if (!visited[i] && gray[i] < haloLevel && inBand(x, y)) { visited[i] = 1; halo.push(i); }
  };
  for (const p of white) {
    const px = p % w, py = (p - px) / w;
    if (px > 0) tryPush(px - 1, py);
    if (px < w - 1) tryPush(px + 1, py);
    if (py > 0) tryPush(px, py - 1);
    if (py < h - 1) tryPush(px, py + 1);
  }
  while (halo.length) {
    const p = halo.pop();
    white.push(p);
    const px = p % w, py = (p - px) / w;
    if (px > 0) tryPush(px - 1, py);
    if (px < w - 1) tryPush(px + 1, py);
    if (py > 0) tryPush(px, py - 1);
    if (py < h - 1) tryPush(px, py + 1);
  }
  for (const p of white) {
    const q = p * 4;
    data[q] = 255; data[q + 1] = 255; data[q + 2] = 255;
  }
  return white.length;
}

/** Average color of the outer 1px frame (useful for debugging). */
export function borderMean(raster) {
  const g = toGray(raster);
  const { width: w, height: h } = raster;
  let s = 0, n = 0;
  for (let x = 0; x < w; x++) { s += g[x] + g[(h - 1) * w + x]; n += 2; }
  for (let y = 1; y < h - 1; y++) { s += g[y * w] + g[y * w + w - 1]; n += 2; }
  return s / n;
}

export { createRaster };