/**
 * Document Scanner — automatic document boundary detection.
 *
 * Two complementary strategies (all plain JS, buffers reused between frames;
 * ~10–30 ms for a 320 px live frame):
 *
 *  1. Edge based:  gray → 3×3 blur → Sobel → Otsu threshold → 2× dilation
 *     → 8-connected components → largest candidate → convex hull
 *     → Douglas–Peucker → 4 corners → edge-support + paper/background contrast.
 *     Works on any background with a visible border (desk, table, dark surface).
 *
 *  2. Paper-region based:  "paperness" = luminance − 1.4·chroma (white, low
 *     saturation paper scores highest, warm wood does not) → Otsu → opening
 *     → largest bright component(s) → exterior contour → sequential RANSAC
 *     fit of the 4 dominant straight sides → quad, scored by gradient-step
 *     support and inside/outside contrast. Tolerates masks that leak into a
 *     pale desk or pages that touch the viewfinder edge.
 *
 * Both share validation + confidence scoring. Coordinates of the returned
 * quad are in the *source raster's* pixel space (corners may sit slightly
 * outside the frame when the page runs past the viewfinder — they are clamped
 * when converted back).
 */
import { orderCorners, quadArea, isConvexQuad, clampQuad, dist } from './geometry.js';

/* ------------------------------------------------------------------ scratch */

let SCRATCH = null;
function scratch(n) {
  if (!SCRATCH || SCRATCH.n < n) {
    SCRATCH = {
      n,
      gray: new Uint8Array(n),
      chroma: new Uint8Array(n),
      score: new Uint8Array(n),
      tmpF: new Float32Array(n),
      smooth: new Uint8Array(n),
      mag: new Uint16Array(n),
      hist: new Uint32Array(256),
      bin0: new Uint8Array(n),
      bin: new Uint8Array(n),
      tmpB: new Uint8Array(n),
      tmpC: new Uint8Array(n),
      mask: new Uint8Array(n),
      label: new Int32Array(n),
      stack: new Int32Array(n),
    };
  }
  return SCRATCH;
}

/* ---------------------------------------------------------------- utilities */

function otsuFromHist(hist) {
  let total = 0;
  for (let i = 0; i < 256; i++) total += hist[i];
  if (total === 0) return 0;
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sumB = 0, wB = 0, best = 0, bestVar = -1;
  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (wB === 0) continue;
    const wF = total - wB;
    if (wF === 0) break;
    sumB += t * hist[t];
    const mB = sumB / wB;
    const mF = (sum - sumB) / wF;
    const v = wB * wF * (mB - mF) * (mB - mF);
    if (v > bestVar) { bestVar = v; best = t; }
  }
  return best;
}

/**
 * Otsu threshold restricted to values above `lo`. Used to split the bright
 * class once more: real paper vs merely pale mid-tones (floor, wall, pale wood).
 */
function otsuAbove(hist, lo) {
  let total = 0, sum = 0;
  for (let v = lo + 1; v < 256; v++) { total += hist[v]; sum += v * hist[v]; }
  if (total <= 0) return -1;
  let wB = 0, sB = 0, best = -1, bestVar = -1;
  for (let t = lo + 1; t < 255; t++) {
    wB += hist[t];
    if (wB === 0) continue;
    const wF = total - wB;
    if (wF === 0) break;
    sB += t * hist[t];
    const mB = sB / wB, mF = (sum - sB) / wF;
    const v = wB * wF * (mB - mF) * (mB - mF);
    if (v > bestVar) { bestVar = v; best = t; }
  }
  return best;
}

/** Downsample RGBA raster into gray + chroma planes of size w×h (area sampling). */
function samplePlanes(raster, w, h, gray, chroma) {
  const { width: sw, height: sh, data } = raster;
  if (sw === w && sh === h) {
    for (let i = 0, p = 0; i < w * h; i++, p += 4) {
      const r = data[p], g = data[p + 1], b = data[p + 2];
      gray[i] = (r * 77 + g * 150 + b * 29 + 128) >> 8;
      const mx = r > g ? (r > b ? r : b) : (g > b ? g : b);
      const mn = r < g ? (r < b ? r : b) : (g < b ? g : b);
      chroma[i] = mx - mn;
    }
    return;
  }
  const fx = sw / w, fy = sh / h;
  for (let y = 0; y < h; y++) {
    const sy0 = Math.floor(y * fy);
    const sy1 = Math.max(sy0 + 1, Math.min(sh, Math.ceil((y + 1) * fy)));
    const stepY = Math.max(1, Math.floor((sy1 - sy0) / 3));
    for (let x = 0; x < w; x++) {
      const sx0 = Math.floor(x * fx);
      const sx1 = Math.max(sx0 + 1, Math.min(sw, Math.ceil((x + 1) * fx)));
      const stepX = Math.max(1, Math.floor((sx1 - sx0) / 3));
      let sr = 0, sg = 0, sb = 0, n = 0;
      for (let yy = sy0; yy < sy1; yy += stepY) {
        let p = (yy * sw + sx0) * 4;
        for (let xx = sx0; xx < sx1; xx += stepX, p += stepX * 4) {
          sr += data[p]; sg += data[p + 1]; sb += data[p + 2]; n++;
        }
      }
      const r = sr / n, g = sg / n, b = sb / n;
      const q = y * w + x;
      gray[q] = (r * 77 + g * 150 + b * 29 + 128) >> 8;
      const mx = r > g ? (r > b ? r : b) : (g > b ? g : b);
      const mn = r < g ? (r < b ? r : b) : (g < b ? g : b);
      chroma[q] = Math.round(mx - mn);
    }
  }
}

/** Separable 3×3 binomial blur (1,2,1). */
function blur3(src, w, h, tmp, out) {
  for (let y = 0; y < h; y++) {
    const row = y * w;
    tmp[row] = (src[row] * 3 + src[row + 1] + 2) >> 2;
    for (let x = 1; x < w - 1; x++) {
      const i = row + x;
      tmp[i] = (src[i - 1] + 2 * src[i] + src[i + 1] + 2) >> 2;
    }
    tmp[row + w - 1] = (src[row + w - 2] + src[row + w - 1] * 3 + 2) >> 2;
  }
  for (let x = 0; x < w; x++) {
    out[x] = (tmp[x] * 3 + tmp[w + x] + 2) >> 2;
    for (let y = 1; y < h - 1; y++) {
      const i = y * w + x;
      out[i] = (tmp[i - w] + 2 * tmp[i] + tmp[i + w] + 2) >> 2;
    }
    out[(h - 1) * w + x] = (tmp[(h - 2) * w + x] + tmp[(h - 1) * w + x] * 3 + 2) >> 2;
  }
}

/** 3×3 square dilation, separable (H then V). out-of-frame treated as 0. */
function dilate3(src, w, h, tmp, dst) {
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const i = row + x;
      tmp[i] = ((x > 0 && src[i - 1]) || src[i] || (x < w - 1 && src[i + 1])) ? 1 : 0;
    }
  }
  for (let y = 0; y < h; y++) {
    const row = y * w;
    const up = y > 0 ? -w : 0, dn = y < h - 1 ? w : 0;
    for (let x = 0; x < w; x++) {
      const i = row + x;
      dst[i] = ((y > 0 && tmp[i + up]) || tmp[i] || (y < h - 1 && tmp[i + dn])) ? 1 : 0;
    }
  }
}

/** 3×3 square erosion, separable. out-of-frame treated as 0. */
function erode3(src, w, h, tmp, dst) {
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const i = row + x;
      tmp[i] = ((x === 0 || src[i - 1]) && src[i] && (x === w - 1 || src[i + 1])) ? 1 : 0;
    }
  }
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const i = row + x;
      dst[i] = ((y === 0 || tmp[i - w]) && tmp[i] && (y === h - 1 || tmp[i + w])) ? 1 : 0;
    }
  }
}

/* -------------------------------------------------------------- geometry ops */

/** Convex hull (Andrew's monotone chain), returns points in CCW order. */
export function convexHull(points) {
  const pts = points.slice().sort((a, b) => (a[0] - b[0]) || (a[1] - b[1]));
  if (pts.length <= 2) return pts;
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

function perpDist(p, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const len = Math.hypot(dx, dy);
  if (len < 1e-9) return Math.hypot(p[0] - a[0], p[1] - a[1]);
  return Math.abs(dx * (a[1] - p[1]) - (a[0] - p[0]) * dy) / len;
}

/** Recursive Douglas–Peucker on an open polyline (returns kept points incl. ends). */
function rdpOpen(pts, eps) {
  if (pts.length < 3) return pts.slice();
  const keep = new Uint8Array(pts.length);
  keep[0] = 1;
  keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [s, e] = stack.pop();
    let maxD = -1, idx = -1;
    for (let i = s + 1; i < e; i++) {
      const d = perpDist(pts[i], pts[s], pts[e]);
      if (d > maxD) { maxD = d; idx = i; }
    }
    if (maxD > eps && idx > 0) {
      keep[idx] = 1;
      stack.push([s, idx], [idx, e]);
    }
  }
  const out = [];
  for (let i = 0; i < pts.length; i++) if (keep[i]) out.push(pts[i]);
  return out;
}

/** Douglas–Peucker on a closed polygon. */
function rdpClosed(poly, eps) {
  const n = poly.length;
  if (n < 4) return poly.slice();
  let far = 0, maxD = -1;
  for (let i = 1; i < n; i++) {
    const d = Math.hypot(poly[0][0] - poly[i][0], poly[0][1] - poly[i][1]);
    if (d > maxD) { maxD = d; far = i; }
  }
  const chainA = poly.slice(0, far + 1);
  const chainB = poly.slice(far).concat([poly[0]]);
  const a = rdpOpen(chainA, eps);
  const b = rdpOpen(chainB, eps);
  return a.concat(b.slice(1, -1));
}

function polygonPerimeter(poly) {
  let p = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length];
    p += Math.hypot(a[0] - b[0], a[1] - b[1]);
  }
  return p;
}

/** Remove the least significant vertices until 4 remain (rounded corners). */
function reduceToFour(poly) {
  const pts = poly.slice();
  while (pts.length > 4) {
    let bestI = -1, bestArea = Infinity;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[(i - 1 + pts.length) % pts.length];
      const b = pts[i];
      const c = pts[(i + 1) % pts.length];
      const area = Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
      if (area < bestArea) { bestArea = area; bestI = i; }
    }
    pts.splice(bestI, 1);
  }
  return pts;
}

/** Minimum-area bounding rectangle of a convex polygon (brute force over edges). */
function minAreaRect(hull) {
  let best = null, bestArea = Infinity;
  const n = hull.length;
  for (let i = 0; i < n; i++) {
    const a = hull[i], b = hull[(i + 1) % n];
    const ex = b[0] - a[0], ey = b[1] - a[1];
    const len = Math.hypot(ex, ey);
    if (len < 1e-6) continue;
    const ux = ex / len, uy = ey / len;
    const vx = -uy, vy = ux;
    let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
    for (let k = 0; k < n; k++) {
      const u = hull[k][0] * ux + hull[k][1] * uy;
      const v = hull[k][0] * vx + hull[k][1] * vy;
      if (u < minU) minU = u;
      if (u > maxU) maxU = u;
      if (v < minV) minV = v;
      if (v > maxV) maxV = v;
    }
    const area = (maxU - minU) * (maxV - minV);
    if (area < bestArea) {
      bestArea = area;
      const p = (u, v) => [u * ux + v * vx, u * uy + v * vy];
      best = [p(minU, minV), p(maxU, minV), p(maxU, maxV), p(minU, maxV)];
    }
  }
  return best;
}

function quadAngleOk(q) {
  for (let i = 0; i < 4; i++) {
    const prev = q[(i + 3) % 4], cur = q[i], next = q[(i + 1) % 4];
    const v1x = prev.x - cur.x, v1y = prev.y - cur.y;
    const v2x = next.x - cur.x, v2y = next.y - cur.y;
    const cos = (v1x * v2x + v1y * v2y) / (Math.hypot(v1x, v1y) * Math.hypot(v2x, v2y) + 1e-9);
    const ang = (Math.acos(Math.max(-1, Math.min(1, cos))) * 180) / Math.PI;
    if (ang < 28 || ang > 152) return false;
  }
  return true;
}

/** Fraction of quad-side samples that lie on a real (un-dilated) edge pixel. */
function edgeSupport(quad, bin0, w, h) {
  let total = 0, hits = 0;
  for (let s = 0; s < 4; s++) {
    const a = quad[s], b = quad[(s + 1) % 4];
    const samples = 24;
    for (let k = 1; k < samples - 1; k++) {
      const t = 0.04 + (0.92 * k) / (samples - 1);
      const x = Math.round(a.x + (b.x - a.x) * t);
      const y = Math.round(a.y + (b.y - a.y) * t);
      total++;
      let hit = 0;
      for (let dy = -1; dy <= 1 && !hit; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        const row = yy * w;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx >= 0 && xx < w && bin0[row + xx]) { hit = 1; break; }
        }
      }
      hits += hit;
    }
  }
  return total ? hits / total : 0;
}

/**
 * Samples pairs of points just inside / just outside each side of the quad
 * and returns the median brightness difference (signed: inside − outside).
 * A real page border separates the paper from a visually different background.
 */
function insideOutsideDiff(quad, gray, w, h) {
  const cx = (quad[0].x + quad[1].x + quad[2].x + quad[3].x) / 4;
  const cy = (quad[0].y + quad[1].y + quad[2].y + quad[3].y) / 4;
  const off = Math.max(5, Math.round(Math.min(w, h) * 0.014));
  const inside = [];
  const outside = [];
  for (let s = 0; s < 4; s++) {
    const a = quad[s], b = quad[(s + 1) % 4];
    let nx = (a.x + b.x) / 2 - cx, ny = (a.y + b.y) / 2 - cy;
    const nl = Math.hypot(nx, ny) || 1;
    nx /= nl; ny /= nl;
    for (let k = 0; k < 10; k++) {
      const t = 0.1 + (0.8 * k) / 9;
      const px = a.x + (b.x - a.x) * t, py = a.y + (b.y - a.y) * t;
      const ox = Math.round(px + nx * off), oy = Math.round(py + ny * off);
      const ix = Math.round(px - nx * off), iy = Math.round(py - ny * off);
      if (ox < 2 || oy < 2 || ox >= w - 2 || oy >= h - 2) continue; // outside frame
      if (ix < 0 || iy < 0 || ix >= w || iy >= h) continue;
      inside.push(gray[iy * w + ix]);
      outside.push(gray[oy * w + ox]);
    }
  }
  const cnt = inside.length;
  if (!cnt) return { diff: 0, absDiff: 0, count: 0 };
  inside.sort((p, q) => p - q);
  outside.sort((p, q) => p - q);
  const medIn = inside[cnt >> 1], medOut = outside[cnt >> 1];
  return { diff: medIn - medOut, absDiff: Math.abs(medIn - medOut), count: cnt };
}

/**
 * Sub-pixel corner refinement: fit a line (iterative PCA) through the edge
 * pixels lying along each side of the coarse quad, then intersect the four
 * lines. Turns hull-approximated corners (±10 px) into accurate ones.
 */
function refineQuad(quad, bin0, w, h) {
  const maxDev = 0.04 * Math.max(w, h);
  const lines = [];
  for (let s = 0; s < 4; s++) {
    const A = quad[s], B = quad[(s + 1) % 4];
    const dx = B.x - A.x, dy = B.y - A.y;
    const L = Math.hypot(dx, dy);
    if (L < 12) return quad;
    const ux = dx / L, uy = dy / L;
    const tau = Math.max(3, 0.022 * L);
    const pts = [];
    const x0 = Math.max(0, Math.floor(Math.min(A.x, B.x) - tau));
    const x1 = Math.min(w - 1, Math.ceil(Math.max(A.x, B.x) + tau));
    const y0 = Math.max(0, Math.floor(Math.min(A.y, B.y) - tau));
    const y1 = Math.min(h - 1, Math.ceil(Math.max(A.y, B.y) + tau));
    for (let y = y0; y <= y1; y++) {
      const row = y * w;
      for (let x = x0; x <= x1; x++) {
        if (!bin0[row + x]) continue;
        const rx = x - A.x, ry = y - A.y;
        const t = (rx * ux + ry * uy) / L;
        if (t < 0.1 || t > 0.9) continue;
        const d = Math.abs(rx * -uy + ry * ux);
        if (d <= tau) pts.push(x, y);
      }
    }
    const n = pts.length / 2;
    if (n < 14) return quad; // not enough evidence: keep the coarse quad
    let mx = 0, my = 0;
    for (let i = 0; i < pts.length; i += 2) { mx += pts[i]; my += pts[i + 1]; }
    mx /= n; my /= n;
    let angle = Math.atan2(uy, ux);
    let cx = mx, cy = my;
    for (let iter = 0; iter < 2; iter++) {
      let sxx = 0, syy = 0, sxy = 0, cnt = 0;
      let sx = 0, sy = 0;
      const c = Math.cos(angle), sn = Math.sin(angle);
      for (let i = 0; i < pts.length; i += 2) {
        const px = pts[i] - cx, py = pts[i + 1] - cy;
        const perp = Math.abs(-sn * px + c * py);
        if (iter > 0 && perp > 2.2) continue;
        sxx += px * px; syy += py * py; sxy += px * py; sx += px; sy += py; cnt++;
      }
      if (cnt < 10) break;
      const ox = sx / cnt, oy = sy / cnt;
      sxx = sxx / cnt - ox * ox; syy = syy / cnt - oy * oy; sxy = sxy / cnt - ox * oy;
      angle = 0.5 * Math.atan2(2 * sxy, sxx - syy);
      cx += ox; cy += oy;
    }
    const c = Math.cos(angle), sn = Math.sin(angle);
    const nx = -sn, ny = c;
    lines.push({ nx, ny, d: nx * cx + ny * cy });
  }
  const corners = [];
  for (let i = 0; i < 4; i++) {
    const l1 = lines[(i + 3) % 4], l2 = lines[i];
    const det = l1.nx * l2.ny - l2.nx * l1.ny;
    if (Math.abs(det) < 1e-6) return quad;
    const x = (l1.d * l2.ny - l2.d * l1.ny) / det;
    const y = (l1.nx * l2.d - l2.nx * l1.d) / det;
    const dev = Math.hypot(x - quad[i].x, y - quad[i].y);
    if (dev > maxDev) return quad;
    corners.push({ x, y });
  }
  if (!isConvexQuad(corners)) return quad;
  return corners;
}

/* ------------------------------------------------------------ components */

/**
 * 8-connected components of a binary plane. Returns the bounding-box records
 * in `out` (reused array), clears `label` first.
 */
function components(bin, w, h, label, stack, out) {
  legendReset(label, w * h);
  out.length = 0;
  let nextLabel = 0;
  for (let i = 0; i < w * h; i++) {
    if (!bin[i] || label[i]) continue;
    const L = ++nextLabel;
    let sp = 0;
    stack[sp++] = i;
    label[i] = L;
    let count = 0, minX = w, maxX = 0, minY = h, maxY = 0;
    while (sp > 0) {
      const p = stack[--sp];
      count++;
      const px = p % w;
      const py = (p - px) / w;
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (py < minY) minY = py;
      if (py > maxY) maxY = py;
      const y0 = py > 0 ? py - 1 : 0, y1 = py < h - 1 ? py + 1 : h - 1;
      const x0 = px > 0 ? px - 1 : 0, x1 = px < w - 1 ? px + 1 : w - 1;
      for (let yy = y0; yy <= y1; yy++) {
        const row = yy * w;
        for (let xx = x0; xx <= x1; xx++) {
          const q = row + xx;
          if (bin[q] && !label[q]) { label[q] = L; stack[sp++] = q; }
        }
      }
    }
    out.push({ label: L, count, minX, maxX, minY, maxY, bboxArea: (maxX - minX + 1) * (maxY - minY + 1) });
  }
  return out;
}

function legendReset(label, n) { label.fill(0, 0, n); }

function boundaryPoints(label, comp, w, h) {
  const pts = [];
  const L = comp.label;
  for (let y = comp.minY; y <= comp.maxY; y++) {
    const row = y * w;
    for (let x = comp.minX; x <= comp.maxX; x++) {
      const i = row + x;
      if (label[i] !== L) continue;
      const boundary =
        x === 0 || y === 0 || x === w - 1 || y === h - 1 ||
        label[i - 1] !== L || label[i + 1] !== L ||
        label[i - w] !== L || label[i + w] !== L;
      if (boundary) pts.push([x, y]);
    }
  }
  return pts;
}

/** Convex hull → 4-corner polygon (RDP / reduced / min-area rect). */
function pointsToQuad(pts, w, h) {
  let sample = pts;
  if (pts.length > 1500) {
    const stride = Math.ceil(pts.length / 1500);
    sample = [];
    for (let i = 0; i < pts.length; i += stride) sample.push(pts[i]);
  }
  const hull = convexHull(sample);
  if (hull.length < 4) return null;
  const perim = polygonPerimeter(hull);

  let poly = null;
  let method = 'quad';
  for (const frac of [0.006, 0.01, 0.015, 0.022, 0.03, 0.045, 0.065, 0.09, 0.12]) {
    const approx = rdpClosed(hull, frac * perim);
    if (approx.length === 4) { poly = approx; method = 'quad'; break; }
    if (approx.length < 8 && approx.length > 4) { poly = approx; method = 'reduced'; }
  }
  if (!poly) {
    poly = minAreaRect(hull);
    method = 'rect';
  } else if (method === 'reduced') {
    poly = reduceToFour(poly);
  }
  if (!poly || poly.length !== 4) return null;

  let quad = orderCorners(poly.map((p) => ({ x: p[0], y: p[1] })));
  quad = clampQuad(quad, w - 1, h - 1);
  if (!isConvexQuad(quad) || !quadAngleOk(quad)) return null;
  return { quad, method };
}

/** True when at least two corners sit on the frame border (the shape is the
 *  frame / background boundary, not a page lying inside the viewfinder). */
function touchesFrame(quad, w, h) {
  return frameContactCount(quad, w, h) >= 2;
}

/**
 * How many corners sit on the frame border. One contact usually means the
 * detected region was truncated by the viewfinder (a pale floor tile merging
 * with the sheet), which makes the quad unreliable even when it looks sane.
 */
function frameContactCount(quad, w, h) {
  const mx = w * 0.015, my = h * 0.015;
  let n = 0;
  for (const p of quad) {
    if (p.x <= mx || p.x >= w - 1 - mx || p.y <= my || p.y >= h - 1 - my) n++;
  }
  return n;
}

function quadAspectOk(quad) {
  const wTop = dist(quad[0], quad[1]), wBot = dist(quad[3], quad[2]);
  const hLeft = dist(quad[0], quad[3]), hRight = dist(quad[1], quad[2]);
  const avgW = (wTop + wBot) / 2, avgH = (hLeft + hRight) / 2;
  const aspect = Math.max(avgW, avgH) / Math.max(1, Math.min(avgW, avgH));
  return aspect <= 5 && aspect >= 0.2;
}

/**
 * Extract closed marching-squares contour loops from a binary edge plane.
 *
 * Connected-component boundaries are unordered and a page border can touch
 * wood grain, cables or pale floor tiles.  Unit grid edges keep every stroke
 * loop separate (including the inner hole of a thick page outline), allowing
 * the caller to approximate and score each candidate independently.
 *
 * Returns arrays of [x, y] points at half-pixel grid coordinates.
 */
// Reusable typed-array storage for the contour graph (avoids allocating a Map
// and thousands of tiny arrays on every detection frame).
const _loopBuf = { cap: 0, head: null, entSeg: null, entNext: null, ends: null, used: null };

function growLoopBuf(n) {
  const b = _loopBuf;
  const cap = Math.max(4096, b.cap * 2, n);
  const ends = new Int32Array(cap * 2); if (b.ends) ends.set(b.ends); b.ends = ends;
  const entSeg = new Int32Array(cap * 2); if (b.entSeg) entSeg.set(b.entSeg); b.entSeg = entSeg;
  const entNext = new Int32Array(cap * 2); if (b.entNext) entNext.set(b.entNext); b.entNext = entNext;
  const used = new Uint8Array(cap); if (b.used) used.set(b.used); b.used = used;
  b.cap = cap;
}

function extractContourLoops(bin, w, h) {
  const hEdges = (h + 1) * w;
  const V = hEdges + w * h + 4;
  const b = _loopBuf;
  if (!b.head || b.head.length < V) b.head = new Int32Array(V);
  const head = b.head;
  head.fill(-1, 0, V);
  let segCount = 0;

  const addSegment = (a, bb) => {
    if (segCount >= b.cap) growLoopBuf(segCount + 1);
    const sid = segCount++;
    b.ends[sid * 2] = a; b.ends[sid * 2 + 1] = bb;
    let e = sid * 2;
    b.entSeg[e] = sid; b.entNext[e] = head[a]; head[a] = e;
    e++;
    b.entSeg[e] = sid; b.entNext[e] = head[bb]; head[bb] = e;
  };

  for (let y = 0; y < h - 1; y++) {
    const row = y * w;
    for (let x = 0; x < w - 1; x++) {
      const i = row + x;
      const p0 = bin[i] ? 1 : 0, p1 = bin[i + 1] ? 1 : 0;
      const p3 = bin[i + w + 1] ? 1 : 0, p2 = bin[i + w] ? 1 : 0;
      const code = p0 | (p1 << 1) | (p3 << 2) | (p2 << 3);
      if (code === 0 || code === 15) continue;

      const T = row + x;                    // hId(x, y)
      const R = hEdges + (x + 1) * h + y;   // vId(x + 1, y)
      const B = row + w + x;                // hId(x, y + 1)
      const L = hEdges + x * h + y;         // vId(x, y)
      const t = p0 !== p1, r = p1 !== p3, b2 = p2 !== p3, l = p0 !== p2;

      if (t && r && b2 && l) {
        // Checkerboard saddles: connect diagonally equal foreground corners so
        // a one-pixel diagonal bridge does not merge unrelated contours.
        if (code === 5) { addSegment(T, L); addSegment(R, B); }
        else { addSegment(T, R); addSegment(L, B); }
        continue;
      }
      // Walk the (exactly two) crossed sides.
      let first = -1;
      if (t) { if (first < 0) first = T; else addSegment(first, T); }
      if (r) { if (first < 0) first = R; else addSegment(first, R); }
      if (b2) { if (first < 0) first = B; else addSegment(first, B); }
      if (l) { if (first < 0) first = L; else addSegment(first, L); }
    }
  }

  const used = b.used;
  used.fill(0, 0, segCount);
  const loops = [];
  const ptOf = (id) => {
    if (id < hEdges) {
      const y = (id / w) | 0;
      return [(id - y * w) + 0.5, y];
    }
    const v = id - hEdges;
    const px = (v / h) | 0;
    return [px, (v - px * h) + 0.5];
  };
  const ends = b.ends;

  for (let sid = 0; sid < segCount; sid++) {
    if (used[sid]) continue;
    const start = ends[sid * 2];
    let current = sid;
    let end = ends[sid * 2 + 1];
    const pts = [ptOf(start), ptOf(end)];
    let closed = false;

    for (let guard = 0; guard < segCount + 1; guard++) {
      if (end === start) { closed = true; break; }
      let next = -1;
      for (let e = head[end]; e !== -1; e = b.entNext[e]) {
        const candidate = b.entSeg[e];
        if (candidate !== current && !used[candidate]) { next = candidate; break; }
      }
      if (next < 0) break;
      used[current] = 1;
      const a = ends[next * 2], bb = ends[next * 2 + 1];
      if (a === end) { end = bb; pts.push(ptOf(bb)); }
      else if (bb === end) { end = a; pts.push(ptOf(a)); }
      else break;
      current = next;
    }
    used[current] = 1;

    if (closed && pts.length >= 12) loops.push(pts);
  }

  loops.sort((a, b2) => b2.length - a.length);
  return loops.slice(0, 16);
}

/** Score closed edge loops as page quads. Requires real boundary evidence. */
function contourLoopCandidate(bin, S, w, h, opts) {
  const { smooth } = S;
  const frameArea = w * h;
  const loops = extractContourLoops(bin, w, h);
  const minConf = opts.minContourConfidence ?? 0.34;
  let best = null;

  for (const pts of loops) {
    let minX = w, maxX = 0, minY = h, maxY = 0;
    for (const [x, y] of pts) {
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
    }
    if ((maxX - minX) * (maxY - minY) < frameArea * 0.035) continue;

    const pq = pointsToQuad(pts, w, h);
    if (!pq) continue;
    let { quad } = pq;
    if (!quadAspectOk(quad)) continue;
    const areaRatio = quadArea(quad) / frameArea;
    if (areaRatio < 0.04 || areaRatio > MAX_CROP_AREA) continue;
    if (touchesFrame(quad, w, h)) continue;

    const support = edgeSupport(quad, bin, w, h);
    if (support < 0.24) continue;
    const step = edgeStepScore(quad, S, w, h);
    if (step < 0.28) continue;
    const contrast = insideOutsideDiff(quad, smooth, w, h);
    if (contrast.count >= 8 && contrast.diff < 14) continue;

    const contrastScore = Math.max(0, Math.min(1, (contrast.diff - 8) / 52));
    let conf = 0.42 * support + 0.33 * step + 0.25 * contrastScore;
    if (pq.method === 'reduced') conf *= 0.92;
    if (pq.method === 'rect') conf *= 0.82;
    if (conf < minConf) continue;

    // Do not run PCA line refinement here: dense handwriting near a weak,
    // curved bottom edge can pull the fitted side inward.  RDP vertices from
    // the closed contour are already localized and preserve curled borders.
    if (!isConvexQuad(quad) || !quadAngleOk(quad)) continue;
    if (!best || conf > best.conf) {
      best = { quad, conf, areaRatio, method: 'outline', support, step };
    }
  }
  return best;
}

// A quad covering (almost) the whole frame brings nothing over the raw frame.
const MAX_CROP_AREA = 0.965;

function fullFrame(sw, sh, source = 'full') {
  return {
    quad: [{ x: 0, y: 0 }, { x: sw, y: 0 }, { x: sw, y: sh }, { x: 0, y: sh }],
    confidence: 0,
    areaRatio: 1,
    source,
  };
}

function toSource(cand, scale, sw, sh) {
  const inv = 1 / scale;
  // Keep extrapolated corners (a page running past the viewfinder): clamping
  // them onto the frame border would bend the quad and warp the wrong region.
  const quad = cand.quad.map((p) => ({ x: p.x * inv, y: p.y * inv }));
  return { quad, confidence: Math.min(1, cand.conf), areaRatio: cand.areaRatio, source: cand.method };
}

/* ------------------------------------------------------- strategy 1: edges */

function gradientCandidate(S, w, h, opts, compsOut) {
  const { gray, tmpF, smooth, mag, hist, bin0, bin, tmpB, label, stack } = S;
  blur3(gray, w, h, tmpF, smooth);

  hist.fill(0);
  for (let y = 1; y < h - 1; y++) {
    const r0 = (y - 1) * w, r1 = y * w, r2 = (y + 1) * w;
    for (let x = 1; x < w - 1; x++) {
      const a = smooth[r0 + x - 1], b = smooth[r0 + x], c = smooth[r0 + x + 1];
      const d = smooth[r1 + x - 1], f = smooth[r1 + x + 1];
      const g2 = smooth[r2 + x - 1], h2 = smooth[r2 + x], i = smooth[r2 + x + 1];
      const m = Math.abs((c + 2 * f + i) - (a + 2 * d + g2)) + Math.abs((g2 + 2 * h2 + i) - (a + 2 * b + c));
      mag[r1 + x] = m;
      hist[m > 255 ? 255 : m]++;
    }
  }
  const thr = Math.max(otsuFromHist(hist), opts.minGradient ?? 30);
  for (let i = 0; i < w * h; i++) bin0[i] = mag[i] > thr ? 1 : 0;

  // Closed contour loops work especially well for dense tables whose internal
  // rules connect to the page border: one dilation closes anti-alias gaps while
  // avoiding the two-dilation merge with wood grain/cables.  Live preview can
  // opt out because contour extraction is more expensive per frame.
  const useContours = opts.contourFallback !== false;
  let best = null;
  if (useContours) {
    try { best = contourLoopCandidate(bin0, S, w, h, opts); } catch (e) { best = null; }
  }
  dilate3(bin0, w, h, tmpB, bin);
  if (useContours) {
    try {
      const d1 = contourLoopCandidate(bin, S, w, h, opts);
      if (d1 && (!best || d1.conf > best.conf)) best = d1;
    } catch (e) { /* keep component candidate */ }
  }

  // Dilate again so broken document borders connect into one component.
  dilate3(bin, w, h, tmpB, bin);

  components(bin, w, h, label, stack, compsOut);
  const frameArea = w * h;
  const cands = compsOut
    .filter((c) => c.bboxArea >= frameArea * 0.04 && c.bboxArea <= frameArea * 1.01 && c.count >= 28)
    .sort((a, b) => b.bboxArea - a.bboxArea)
    .slice(0, 2);

  for (const comp of cands) {
    const pts = boundaryPoints(label, comp, w, h);
    if (pts.length < 12) continue;
    const pq = pointsToQuad(pts, w, h);
    if (!pq) continue;
    const { quad, method } = pq;
    if (!quadAspectOk(quad)) continue;
    const areaRatio = quadArea(quad) / frameArea;
    if (areaRatio < 0.05 || areaRatio > MAX_CROP_AREA) continue;
    if (touchesFrame(quad, w, h)) continue;
    const support = edgeSupport(quad, bin0, w, h);
    const contrast = insideOutsideDiff(quad, smooth, w, h);
    // A real page is brighter than what surrounds it. Inner boxes / tables on
    // a full-frame page are darker → negative diff → rejected.
    if (contrast.count >= 8 && contrast.diff < (opts.minBoundaryContrast ?? 22)) continue;
    let conf = support;
    if (method === 'reduced') conf *= 0.9;
    if (method === 'rect') conf *= 0.75;
    if (conf < (opts.minConfidence ?? 0.28)) continue;
    if (!best || conf > best.conf) {
      const refined = refineQuad(quad, bin0, w, h);
      best = { quad: refined, conf, areaRatio, method, support };
    }
  }
  return best;
}

/** Point-in-convex-quad test (corners ordered by orderCorners). */
function insideQuad(q, x, y) {
  let pos = 0, neg = 0;
  for (let i = 0; i < 4; i++) {
    const a = q[i], b = q[(i + 1) % 4];
    const c = (b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x);
    if (c > 0) pos++; else if (c < 0) neg++;
  }
  return pos === 0 || neg === 0;
}

/**
 * Agreement between a quad and the paper mask it was fitted to (IoU on a
 * coarse grid). A quad that leaves a chunk of the sheet outside — e.g. RANSAC
 * latching onto an interior line when the page is cut by the viewfinder —
 * scores low here, while a tight fit scores near 1.
 */
function maskIoU(quad, label, L, w, h) {
  const step = Math.max(2, Math.round(Math.min(w, h) / 110));
  let inter = 0, uni = 0;
  for (let y = 0; y < h; y += step) {
    const row = y * w;
    for (let x = 0; x < w; x += step) {
      const m = label[row + x] === L;
      const q = insideQuad(quad, x + 0.5, y + 0.5);
      if (m && q) inter++;
      if (m || q) uni++;
    }
  }
  return uni ? inter / uni : 0;
}

/* ------------------------------------------------- strategy 2: paper region */

/** Bilinear sample of an 8-bit plane, clamping at the borders. */
function bilinear(plane, w, h, x, y) {
  if (x < 0) x = 0; else if (x > w - 1) x = w - 1;
  if (y < 0) y = 0; else if (y > h - 1) y = h - 1;
  const x0 = x | 0, y0 = y | 0;
  const x1 = x0 < w - 1 ? x0 + 1 : x0;
  const y1 = y0 < h - 1 ? y0 + 1 : y0;
  const fx = x - x0, fy = y - y0;
  const r0 = y0 * w, r1 = y1 * w;
  const top = plane[r0 + x0] * (1 - fx) + plane[r0 + x1] * fx;
  const bot = plane[r1 + x0] * (1 - fx) + plane[r1 + x1] * fx;
  return top * (1 - fy) + bot * fy;
}

/**
 * Boundary pixels of a component that face the *exterior* background (pixels
 * reachable from the frame border) — interior holes (text, table lines) are
 * ignored so they cannot pollute the line fit. `ext` is scratch w*h bytes.
 * Returns flat [x0,y0,x1,y1,...].
 */
function outerBoundary(label, comp, w, h, ext, stack) {
  const L = comp.label;
  ext.fill(0, 0, w * h);
  let sp = 0;
  const seed = (i) => { if (label[i] !== L && !ext[i]) { ext[i] = 1; stack[sp++] = i; } };
  for (let x = 0; x < w; x++) { seed(x); seed((h - 1) * w + x); }
  for (let y = 0; y < h; y++) { seed(y * w); seed(y * w + w - 1); }
  while (sp > 0) {
    const p = stack[--sp];
    const px = p % w, py = (p - px) / w;
    if (px > 0) seed(p - 1);
    if (px < w - 1) seed(p + 1);
    if (py > 0) seed(p - w);
    if (py < h - 1) seed(p + w);
  }
  const pts = [];
  for (let y = comp.minY; y <= comp.maxY; y++) {
    const row = y * w;
    for (let x = comp.minX; x <= comp.maxX; x++) {
      const i = row + x;
      if (label[i] !== L) continue;
      // Pixels on the frame border are where the page was cut off by the
      // viewfinder, not a real paper edge. Feeding them to RANSAC lets the
      // frame border win as a "page side" and pushes corners onto the frame
      // (a close-up sheet then warps into a skewed, half-desk image).
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1) continue;
      if (ext[i - 1] || ext[i + 1] || ext[i - w] || ext[i + w]) pts.push(x, y);
    }
  }
  return pts;
}

/**
 * Frame sides that cut the component — a sheet that runs past the viewfinder
 * has no boundary pixels there (outerBoundary skips them), so RANSAC alone
 * can never find its 4th side. Returns one line {nx,ny,d} per touched side
 * (same normal form as ransacQuad's fitted lines), only when the contact is
 * a substantial run along that border (not a stray corner touching it).
 */
function frameCutLines(label, comp, w, h) {
  const L = comp.label;
  const need = Math.max(6, Math.round(0.10 * Math.min(w, h)));
  const out = [];
  if (comp.minY <= 0) {
    let c = 0; for (let x = comp.minX; x <= comp.maxX; x++) if (label[x] === L) c++;
    if (c >= need) out.push({ nx: 0, ny: 1, d: 0 });
  }
  if (comp.maxY >= h - 1) {
    let c = 0; const row = (h - 1) * w;
    for (let x = comp.minX; x <= comp.maxX; x++) if (label[row + x] === L) c++;
    if (c >= need) out.push({ nx: 0, ny: 1, d: h - 1 });
  }
  if (comp.minX <= 0) {
    let c = 0; for (let y = comp.minY; y <= comp.maxY; y++) if (label[y * w] === L) c++;
    if (c >= need) out.push({ nx: 1, ny: 0, d: 0 });
  }
  if (comp.maxX >= w - 1) {
    let c = 0; for (let y = comp.minY; y <= comp.maxY; y++) if (label[y * w + w - 1] === L) c++;
    if (c >= need) out.push({ nx: 1, ny: 0, d: w - 1 });
  }
  return out;
}

/**
 * Fit the 4 dominant straight lines of a contour with sequential RANSAC (PCA
 * refinement per line) and intersect them into a quad. A bright mask often
 * leaks into a light table / wooden desk, or the paper may touch the frame —
 * the leaked blobs are irregular and lose the vote against the long, straight
 * paper sides. Deterministic RNG keeps live tracking stable frame to frame.
 *
 * `cutLines` (from frameCutLines) stand in for the sides of a page that was
 * cut off by the viewfinder: RANSAC only has to supply the remaining
 * (4 − cutLines.length) real paper edges.
 */
function ransacQuad(ptsIn, w, h, cutLines = []) {
  const total = ptsIn.length / 2;
  if (total < 24) return null;
  // Deterministic LCG — same frame gives the same quad (stable live tracking).
  let seed = 20260101;
  const rnd = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  // Unbiased random thinning of very long contours (a fixed stride would
  // alias against the row-major staircase of slanted edges and could drop a
  // whole side of the page).
  const maxPts = 1100;
  const keepP = Math.min(1, maxPts / total);
  const pts = [];
  for (let i = 0; i < total; i++) {
    if (total > maxPts && rnd() > keepP) continue;
    pts.push(ptsIn[i * 2], ptsIn[i * 2 + 1]);
  }
  const count = pts.length / 2;

  const diag = Math.hypot(w, h);
  const minSpan = 0.16 * diag;
  const tol = Math.max(1.5, diag * 0.0055);
  const alive = new Int32Array(count);
  for (let i = 0; i < count; i++) alive[i] = i;
  let aliveN = count;
  const inl = new Uint8Array(count);
  const lines = [];
  const TRIALS = 160;
  const need = Math.max(0, 4 - cutLines.length);

  for (let li = 0; li < need && aliveN >= 10; li++) {
    let bestScore = -1, bNx = 0, bNy = 0, bC = 0;
    for (let t = 0; t < TRIALS; t++) {
      const ia = alive[(rnd() * aliveN) | 0], ib = alive[(rnd() * aliveN) | 0];
      if (ia === ib) continue;
      const ax = pts[ia * 2], ay = pts[ia * 2 + 1];
      const dx = pts[ib * 2] - ax, dy = pts[ib * 2 + 1] - ay;
      const len = Math.hypot(dx, dy);
      if (len < minSpan) continue;
      const nx = -dy / len, ny = dx / len;
      const c = nx * ax + ny * ay;
      let cnt = 0, tMin = Infinity, tMax = -Infinity;
      for (let k = 0; k < aliveN; k++) {
        const p = alive[k];
        const px = pts[p * 2], py = pts[p * 2 + 1];
        const d = nx * px + ny * py - c;
        if (d > tol || d < -tol) continue;
        cnt++;
        const tt = (px - ax) * (dx / len) + (py - ay) * (dy / len);
        if (tt < tMin) tMin = tt;
        if (tt > tMax) tMax = tt;
      }
      if (cnt < 9) continue;
      const score = cnt * Math.min(1, (tMax - tMin) / len);
      if (score > bestScore) { bestScore = score; bNx = nx; bNy = ny; bC = c; }
    }
    if (bestScore < 0) break;

    // Re-collect inliers of the winning line, then refine it with PCA.
    let cnt = 0, mx = 0, my = 0;
    for (let k = 0; k < aliveN; k++) {
      const p = alive[k];
      const px = pts[p * 2], py = pts[p * 2 + 1];
      const d = bNx * px + bNy * py - bC;
      const ok = d <= tol && d >= -tol ? 1 : 0;
      inl[p] = ok;
      if (ok) { cnt++; mx += px; my += py; }
    }
    if (cnt < 9) break;
    mx /= cnt; my /= cnt;
    let sxx = 0, syy = 0, sxy = 0;
    for (let k = 0; k < aliveN; k++) {
      const p = alive[k];
      if (!inl[p]) continue;
      const dx = pts[p * 2] - mx, dy = pts[p * 2 + 1] - my;
      sxx += dx * dx; syy += dy * dy; sxy += dx * dy;
    }
    const ang = 0.5 * Math.atan2(2 * sxy, sxx - syy);
    const ux = Math.cos(ang), uy = Math.sin(ang);
    const nx = -uy, ny = ux, d = nx * mx + ny * my;
    lines.push({ nx, ny, d });
    let w2 = 0;
    for (let k = 0; k < aliveN; k++) {
      const p = alive[k];
      const px = pts[p * 2], py = pts[p * 2 + 1];
      const dd = nx * px + ny * py - d;
      if (dd > tol || dd < -tol) alive[w2++] = p;
    }
    aliveN = w2;
  }
  if (lines.length + cutLines.length < 4) return null;

  // Opposite sides of a quad are roughly parallel → pair lines by |dot| of normals.
  const L = lines.slice(0, need).concat(cutLines).slice(0, 4);
  const dotAbs = (a, b) => Math.abs(a.nx * b.nx + a.ny * b.ny);
  const pairings = [[[0, 1], [2, 3]], [[0, 2], [1, 3]], [[0, 3], [1, 2]]];
  let bestPair = null, bestS = -1;
  for (const pr of pairings) {
    const sc = dotAbs(L[pr[0][0]], L[pr[0][1]]) + dotAbs(L[pr[1][0]], L[pr[1][1]]);
    if (sc > bestS) { bestS = sc; bestPair = pr; }
  }
  const [a1, a2] = bestPair[0];
  const [b1, b2] = bestPair[1];
  const inter = (i, j) => {
    const l1 = L[i], l2 = L[j];
    const det = l1.nx * l2.ny - l2.nx * l1.ny;
    if (Math.abs(det) < 0.12) return null;
    return {
      x: (l1.d * l2.ny - l2.d * l1.ny) / det,
      y: (l1.nx * l2.d - l2.nx * l1.d) / det,
    };
  };
  const c0 = inter(a1, b1), c1 = inter(a1, b2), c2 = inter(a2, b2), c3 = inter(a2, b1);
  if (!c0 || !c1 || !c2 || !c3) return null;
  return [c0, c1, c2, c3];
}

/**
 * Gradient-step support of a quad: along each side, compare the smoothed
 * brightness just inside vs just outside. A real paper edge steps from bright
 * (paper) to darker (background). Inward/outward is derived from the quad
 * centroid so the sign does not depend on corner ordering.
 */
function edgeStepScore(quad, S, w, h) {
  const { smooth } = S;
  const cx = (quad[0].x + quad[1].x + quad[2].x + quad[3].x) / 4;
  const cy = (quad[0].y + quad[1].y + quad[2].y + quad[3].y) / 4;
  const off = Math.max(2.2, Math.min(w, h) * 0.016);
  let hit = 0, total = 0;
  for (let s = 0; s < 4; s++) {
    const a = quad[s], b = quad[(s + 1) % 4];
    const ex = b.x - a.x, ey = b.y - a.y;
    const el = Math.hypot(ex, ey) || 1;
    let ox = -ey / el, oy = ex / el;
    if (ox * ((a.x + b.x) / 2 - cx) + oy * ((a.y + b.y) / 2 - cy) < 0) { ox = -ox; oy = -oy; }
    const K = 22;
    for (let k = 0; k < K; k++) {
      const t = 0.06 + (0.88 * k) / (K - 1);
      const px = a.x + (b.x - a.x) * t, py = a.y + (b.y - a.y) * t;
      const ix = px - ox * off, iy = py - oy * off, jx = px + ox * off, jy = py + oy * off;
      // A side that lies on the frame border has no pixels on the outside:
      // skip it instead of counting a guaranteed miss, otherwise a clipped
      // page (sheet running past the viewfinder) can never pass the check.
      if (ix < 0 || iy < 0 || ix > w - 1 || iy > h - 1 || jx < 0 || jy < 0 || jx > w - 1 || jy > h - 1) continue;
      const vin = bilinear(smooth, w, h, ix, iy);
      const vout = bilinear(smooth, w, h, jx, jy);
      total++;
      if (vin - vout > 11) hit++;
    }
  }
  return total >= 8 ? hit / total : 0;
}

/** Effective crop area after clamping the quad to the frame. */
function clampedAreaRatio(quad, w, h) {
  const c = clampQuad(quad, w - 1, h - 1);
  if (!isConvexQuad(c)) return 0;
  return quadArea(c) / (w * h);
}

/**
 * Paper-region strategy.
 *  "Paperness" = luminance − 1.4·chroma (white, low-saturation paper scores
 *  highest; even brightly lit wood stays warm/saturated and drops below the
 *  Otsu threshold) → morphological opening → largest bright component(s)
 *  → exterior contour → RANSAC 4-line fit → quad.
 * Unlike the hull-based fit this also works when the bright mask leaks into a
 * pale desk or the paper slightly runs past the viewfinder edge.
 */
function brightCandidate(S, w, h, opts, compsOut) {
  const { gray, chroma, score, hist, tmpB, tmpC, mask, label, stack, smooth } = S;
  const n = w * h;

  blur3(gray, w, h, S.tmpF, smooth);

  hist.fill(0);
  for (let i = 0; i < n; i++) {
    let s = Math.round(gray[i] - chroma[i] * 1.4);
    if (s < 0) s = 0; else if (s > 255) s = 255;
    score[i] = s;
    hist[s]++;
  }
  const thr = otsuFromHist(hist);
  let total = 0, sum = 0, cLow = 0, sLow = 0, cHigh = 0, sHigh = 0;
  for (let v = 0; v < 256; v++) {
    const c = hist[v];
    total += c; sum += v * c;
    if (v <= thr) { cLow += c; sLow += v * c; } else { cHigh += c; sHigh += v * c; }
  }
  if (!cLow || !cHigh) return null;
  const fracHigh = cHigh / total;
  const diff = sHigh / cHigh - sLow / cLow;
  if (diff < 12) return null;             // not a two-class scene
  if (fracHigh < 0.05 || fracHigh > 0.95) return null;

  const ext = S.bin0;       // scratch byte plane (no longer needed from gradient pass)
  const minConf = opts.minConfidence ?? 0.28;
  const frameArea = n;

  const evalThreshold = (t) => {
    for (let i = 0; i < n; i++) mask[i] = score[i] > t ? 1 : 0;
    // One opening pass removes text specks while keeping thin page corners.
    erode3(mask, w, h, tmpB, tmpC);
    dilate3(tmpC, w, h, tmpB, mask);

    components(mask, w, h, label, stack, compsOut);
    const cands = compsOut
      .filter((c) => c.count >= frameArea * 0.05 && c.bboxArea <= frameArea * 0.995 && c.count >= c.bboxArea * 0.35)
      .sort((a, b) => b.count - a.count)
      .slice(0, 2);
    if (!cands.length) return { best: null, touch: false };
    // Does the winning blob run into the frame border? Then it may be the
    // sheet fused with a pale floor / wall behind it.
    const touch = cands.some((c) => c.minX <= 1 || c.minY <= 1 || c.maxX >= w - 2 || c.maxY >= h - 2);
    let best = null;

    // Validate a raw RANSAC quad (already ordered corners) and score it.
    const accept = (quad, comp, clippedByFrame) => {
      // Corners may sit slightly outside the viewfinder (paper runs off-frame),
      // but reject wild extrapolations.
      for (const p of quad) {
        if (p.x < -0.3 * w || p.x > 1.3 * w || p.y < -0.3 * h || p.y > 1.3 * h) return null;
      }
      if (!isConvexQuad(quad) || !quadAngleOk(quad) || !quadAspectOk(quad)) return null;
      const areaRatio = clampedAreaRatio(quad, w, h);
      if (areaRatio < 0.06 || areaRatio > MAX_CROP_AREA) return null;

      const step = edgeStepScore(quad, S, w, h);
      if (step < 0.42) return null;
      const contrast = insideOutsideDiff(quad, score, w, h);
      if (contrast.count >= 6 && contrast.diff < 10) return null;

      const fill = Math.min(1, comp.count / Math.max(1, comp.bboxArea));
      const cConf = Math.min(1, Math.max(0, contrast.diff - 6) / 60);
      const conf = 0.58 * step + 0.30 * cConf + 0.12 * Math.min(1, areaRatio / 0.4);
      if (conf < minConf) return null;
      return {
        quad, conf, areaRatio, method: 'bright', support: step, fill,
        clipped: clippedByFrame || frameContactCount(quad, w, h) >= 1,
      };
    };

    for (const comp of cands) {
      const pts = outerBoundary(label, comp, w, h, ext, stack);
      const scored = (raw, clippedByFrame) => {
        if (!raw) return null;
        const c = accept(orderCorners(raw), comp, clippedByFrame);
        if (!c) return null;
        c.iou = maskIoU(c.quad, label, comp.label, w, h);
        c.rank = c.conf * (0.5 + 0.5 * c.iou);
        return c;
      };
      // 1) Pure edge extrapolation: all 4 sides come from real paper edges,
      //    so a sheet running past the viewfinder keeps its true corner.
      let cand = scored(ransacQuad(pts, w, h), false);
      // 2) Frame-completed quad: when the mask is cut by the viewfinder, the
      //    frame border can stand in for the missing sides. Both candidates
      //    are ranked by confidence × mask agreement, so a proper extrapolated
      //    outline wins when it explains the mask, and a quad that only
      //    covers part of the sheet loses.
      const cut = frameCutLines(label, comp, w, h);
      if (cut.length) {
        const c2 = scored(ransacQuad(pts, w, h, cut), true);
        if (c2 && (!cand || c2.rank > cand.rank)) cand = c2;
      }
      if (cand && (!best || cand.rank > best.rank)) best = cand;
    }

    // Legacy fallback: convex hull → 4 corners (works on simple, clean scenes
    // when RANSAC cannot find 4 straight sides, e.g. very rounded contours).
    if (!best) {
      const comp = cands[0];
      const pts2 = boundaryPoints(label, comp, w, h);
      if (pts2.length >= 12) {
        const pq = pointsToQuad(pts2, w, h);
        if (pq) {
          const { quad, method } = pq;
          if (quadAspectOk(quad) && !touchesFrame(quad, w, h)) {
            const areaRatio = quadArea(quad) / frameArea;
            if (areaRatio >= 0.06 && areaRatio <= MAX_CROP_AREA) {
              const contrast = insideOutsideDiff(quad, gray, w, h);
              if (!(contrast.count >= 8 && contrast.diff < 8)) {
                const support = edgeSupport(quad, mask, w, h);
                const fill = Math.min(1, comp.count / Math.max(1, comp.bboxArea));
                let conf = 0.52 + 0.26 * Math.min(1, contrast.diff / 70) + 0.14 * fill + 0.08 * support;
                if (method === 'rect') conf *= 0.9;
                if (conf >= minConf) {
                  best = { quad, conf, areaRatio, method: 'bright', support, clipped: frameContactCount(quad, w, h) >= 1 };
                }
              }
            }
          }
        }
      }
    }
    return { best, touch };
  };

  const pickBetter = (a, b) => {
    if (!a) return b;
    if (!b) return a;
    if (a.clipped !== b.clipped) {
      const open = a.clipped ? b : a, clip = a.clipped ? a : b;
      return clip.conf > open.conf + 0.1 ? clip : open;
    }
    return b.conf > a.conf ? b : a;
  };

  // Pass 1 — global Otsu split between "bright" and "dark".
  const r1 = evalThreshold(thr);
  let best = r1.best;

  // Pass 2 — paper-only threshold. When the first mask merges the sheet with
  // a pale floor / wall / light table (their paperness sits between the dark
  // desk and real paper), the contour and its RANSAC lines describe the
  // merged blob and the page is lost. Splitting the bright class once more
  // isolates the paper; the two candidates are then compared (an unclipped
  // outline beats a clipped region unless the clipped one is far stronger).
  if (!best || best.clipped || r1.touch || best.conf < 0.8) {
    const t2 = otsuAbove(hist, thr);
    if (t2 >= thr + 12) {
      const r2 = evalThreshold(t2);
      best = pickBetter(best, r2.best);
    }
  }
  return best;
}

/**
 * Detect the document quadrilateral in `raster`.
 * @param {{width:number,height:number,data:Uint8ClampedArray}} raster
 * @param {{maxSide?:number, minConfidence?:number, bright?:boolean}} [opts]
 * @returns {{quad: {x:number,y:number}[], confidence:number, areaRatio:number, source:string}}
 */
export function detectQuad(raster, opts = {}) {
  const maxSide = opts.maxSide ?? 480;
  const { width: sw, height: sh } = raster;
  if (sw < 32 || sh < 32) return fullFrame(sw, sh);
  const scale = Math.min(1, maxSide / Math.max(sw, sh));
  const w = Math.max(32, Math.round(sw * scale));
  const h = Math.max(32, Math.round(sh * scale));
  const S = scratch(w * h);
  samplePlanes(raster, w, h, S.gray, S.chroma);

  const comps = [];
  let best = null;
  let edgeBest = null;

  // Strategy 2 first — paper region (mask + RANSAC straight sides). Slower
  // per frame but far more robust: textured wooden desks, pale tables,
  // shadows and sheets that run past the viewfinder edge.
  let brightBest = null;
  if (opts.bright !== false) {
    try { brightBest = brightCandidate(S, w, h, opts, comps); } catch (e) { brightBest = null; }
  }
  best = brightBest;

  // Strategy 1 — gradient edges. Sub-pixel accurate; only needed when the
  // paper-region strategy is missing or not confident (saves CPU on the
  // common case, which keeps a phone from heating up during live scanning).
  // A paper-region quad that touches the frame border is often a pale
  // background (floor, table top) merged with the sheet, so ask the contour
  // strategy as well and let a properly closed page outline win.
  // A frame-clipped quad whose mask fits it tightly (high conf) is trusted on
  // its own: the edge strategies are then pure extra CPU on every preview frame.
  if (!best || best.conf < 0.6 || (best.clipped && best.conf < 0.93)) {
    try {
      const g = edgeBest = gradientCandidate(S, w, h, opts, comps);
      if (g) {
        const gClipped = frameContactCount(g.quad, w, h) >= 1;
        if (!best) best = g;
        // A closed outline that fits inside the frame beats a region that was
        // truncated by the frame edge: the truncated region is usually the
        // background bleeding into the page.
        else if (best.clipped && !gClipped) best = g;
        else if (!best.clipped && gClipped) { if (g.conf > best.conf + 0.1) best = g; }
        else if (g.conf > best.conf) best = g;
      }
    } catch (e) { /* keep the paper-region candidate */ }
  }

  if (!best) return fullFrame(sw, sh);
  const res = toSource(best, scale, sw, sh);
  if (opts.explain) {
    // Debug aid (tests / tuning): expose the competing candidates.
    res.explain = { bright: brightBest && { conf: brightBest.conf, quad: brightBest.quad, clipped: !!brightBest.clipped }, edge: edgeBest && { conf: edgeBest.conf, quad: edgeBest.quad } };
  }
  return res;
}

export { dist };
