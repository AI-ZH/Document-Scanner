/**
 * Document Scanner — automatic document boundary detection.
 *
 * Two complementary strategies (all plain JS, tuned for live frames of
 * ~320 px long side, ~5–15 ms on a phone):
 *
 *  1. Edge based:  gray → 3×3 blur → Sobel → Otsu threshold → 2× dilation
 *     → 8-connected components → largest candidate → convex hull
 *     → Douglas–Peucker → 4 corners → edge-support + paper/background contrast.
 *     Works on any background with a visible border (desk, table, dark surface).
 *
 *  2. Paper-region based:  "paperness" = luminance − 0.8·chroma (white, low
 *     saturation paper scores highest) → Otsu → morphological open
 *     → largest bright component → convex hull → 4 corners.
 *     Catches low-contrast borders (white paper on a light-grey desk or tiles)
 *     where gradient edges are too weak for strategy 1.
 *
 * Both share the same sub-pixel corner refinement and validation, and all
 * intermediate buffers are reused between frames to avoid GC churn (which is
 * what makes a phone warm during a long live-scan session).
 *
 * Coordinates of the returned quad are in the *source raster's* pixel space.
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
  const mx = w * 0.015, my = h * 0.015;
  let n = 0;
  for (const p of quad) {
    if (p.x <= mx || p.x >= w - 1 - mx || p.y <= my || p.y >= h - 1 - my) n++;
  }
  return n >= 2;
}

function quadAspectOk(quad) {
  const wTop = dist(quad[0], quad[1]), wBot = dist(quad[3], quad[2]);
  const hLeft = dist(quad[0], quad[3]), hRight = dist(quad[1], quad[2]);
  const avgW = (wTop + wBot) / 2, avgH = (hLeft + hRight) / 2;
  const aspect = Math.max(avgW, avgH) / Math.max(1, Math.min(avgW, avgH));
  return aspect <= 5 && aspect >= 0.2;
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
  const quad = cand.quad.map((p) => ({
    x: Math.max(0, Math.min(sw, p.x * inv)),
    y: Math.max(0, Math.min(sh, p.y * inv)),
  }));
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

  // Dilate twice so broken document borders connect into one component.
  dilate3(bin0, w, h, tmpB, bin);
  dilate3(bin, w, h, tmpB, bin);

  components(bin, w, h, label, stack, compsOut);
  const frameArea = w * h;
  const cands = compsOut
    .filter((c) => c.bboxArea >= frameArea * 0.04 && c.bboxArea <= frameArea * 1.01 && c.count >= 28)
    .sort((a, b) => b.bboxArea - a.bboxArea)
    .slice(0, 2);

  let best = null;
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

/* ------------------------------------------------- strategy 2: paper region */

function brightCandidate(S, w, h, opts, compsOut) {
  const { gray, chroma, score, hist, tmpB, tmpC, mask, label, stack } = S;
  const n = w * h;

  // "Paperness": white paper is bright and has little colour; wooden desks,
  // skin, fabric etc. lose points for saturation while grey tiles lose for
  // being darker.
  hist.fill(0);
  for (let i = 0; i < n; i++) {
    let s = (gray[i] - ((chroma[i] * 4) / 5)) | 0;
    if (s < 0) s = 0;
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

  for (let i = 0; i < n; i++) mask[i] = score[i] > thr ? 1 : 0;
  // Morphological opening (2 square passes) removes text strokes / specks.
  erode3(mask, w, h, tmpB, tmpC);
  erode3(tmpC, w, h, tmpB, mask);
  dilate3(mask, w, h, tmpB, tmpC);
  dilate3(tmpC, w, h, tmpB, mask);

  components(mask, w, h, label, stack, compsOut);
  const frameArea = n;
  const big = compsOut
    .filter((c) => c.count >= frameArea * 0.05 && c.bboxArea <= frameArea * 0.995 && c.count >= c.bboxArea * 0.5)
    .sort((a, b) => b.count - a.count)
    .slice(0, 1);
  if (!big.length) return null;

  // Hysteresis: grow the bright seed into slightly darker (shadowed) paper
  // pixels that are connected to it, so a page in uneven light is not cut in
  // half. `lowThr` sits between the shadowed-paper level and the background.
  const lowThr = Math.max(1, thr - Math.max(6, Math.min(16, Math.round(diff * 0.25))));
  if (lowThr < thr) {
    const seed = big[0];
    const L = seed.label;
    let sp = 0;
    for (let y = seed.minY; y <= seed.maxY; y++) {
      const row = y * w;
      for (let x = seed.minX; x <= seed.maxX; x++) {
        const i = row + x;
        if (label[i] === L) stack[sp++] = i;
      }
    }
    let count = 0, minX = w, maxX = 0, minY = h, maxY = 0;
    while (sp > 0) {
      const p = stack[--sp];
      count++;
      const px = p % w, py = (p - px) / w;
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (py < minY) minY = py;
      if (py > maxY) maxY = py;
      if (px > 0 && label[p - 1] !== L && score[p - 1] > lowThr) { label[p - 1] = L; stack[sp++] = p - 1; }
      if (px < w - 1 && label[p + 1] !== L && score[p + 1] > lowThr) { label[p + 1] = L; stack[sp++] = p + 1; }
      if (py > 0 && label[p - w] !== L && score[p - w] > lowThr) { label[p - w] = L; stack[sp++] = p - w; }
      if (py < h - 1 && label[p + w] !== L && score[p + w] > lowThr) { label[p + w] = L; stack[sp++] = p + w; }
    }
    big[0] = { label: L, count, minX, maxX, minY, maxY, bboxArea: (maxX - minX + 1) * (maxY - minY + 1) };
  }

  const pts = boundaryPoints(label, big[0], w, h);
  if (pts.length < 12) return null;
  const pq = pointsToQuad(pts, w, h);
  if (!pq) return null;
  const { quad, method } = pq;
  if (!quadAspectOk(quad)) return null;
  if (touchesFrame(quad, w, h)) return null; // page runs out of frame / merged with background
  const areaRatio = quadArea(quad) / frameArea;
  if (areaRatio < 0.06 || areaRatio > MAX_CROP_AREA) return null;
  // The paper must be clearly brighter than its surroundings.
  const contrast = insideOutsideDiff(quad, gray, w, h);
  if (contrast.count >= 8 && contrast.diff < 8) return null;

  const support = edgeSupport(quad, mask, w, h);
  const fill = Math.min(1, big[0].count / Math.max(1, big[0].bboxArea));
  let conf = 0.52 + 0.26 * Math.min(1, contrast.diff / 70) + 0.14 * fill + 0.08 * support;
  if (method === 'rect') conf *= 0.9;
  if (conf < (opts.minConfidence ?? 0.28)) return null;
  return { quad, conf, areaRatio, method: 'bright', support };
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

  // Strategy 1 first: when a real paper border is found by its gradient
  // edges it is sub-pixel accurate and cheap, so the second strategy is
  // skipped entirely (this is the fast path taken on most frames).
  try {
    best = gradientCandidate(S, w, h, opts, comps);
  } catch (e) { /* fall through to the paper-region strategy */ }

  if (!best && opts.bright !== false) {
    try {
      best = brightCandidate(S, w, h, opts, comps);
    } catch (e) { /* no candidate */ }
  }

  if (!best) return fullFrame(sw, sh);
  return toSource(best, scale, sw, sh);
}

export { dist };