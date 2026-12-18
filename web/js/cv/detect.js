/**
 * Document Scanner — automatic document boundary detection.
 *
 * Pipeline (all in plain JS, tuned to run in a few ms on a ~720px frame):
 *   gray → 3x3 blur → Sobel magnitude → Otsu threshold → 2× dilation
 *   → 8-connected components → largest candidate → convex hull
 *   → Douglas–Peucker polygon simplification → 4 corners
 *   → edge-support verification & confidence score
 *
 * Coordinates of the returned quad are in the *source raster's* pixel space.
 */
import { toGray, resizeGray, blur3Gray } from './image.js';
import { orderCorners, quadArea, isConvexQuad, clampQuad, dist } from './geometry.js';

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

function dilate3(bin, w, h) {
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = y > 0 ? y - 1 : 0, y1 = y < h - 1 ? y + 1 : h - 1;
    for (let x = 0; x < w; x++) {
      const x0 = x > 0 ? x - 1 : 0, x1 = x < w - 1 ? x + 1 : w - 1;
      let v = 0;
      for (let yy = y0; yy <= y1 && !v; yy++) {
        const row = yy * w;
        for (let xx = x0; xx <= x1; xx++) {
          if (bin[row + xx]) { v = 1; break; }
        }
      }
      out[y * w + x] = v;
    }
  }
  return out;
}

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
  // Split at the vertex farthest from poly[0].
  let far = 0, maxD = -1;
  for (let i = 1; i < n; i++) {
    const d = dist({ x: poly[0][0], y: poly[0][1] }, { x: poly[i][0], y: poly[i][1] });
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
    const samples = 28;
    for (let k = 1; k < samples - 1; k++) {
      const t = 0.04 + (0.92 * k) / (samples - 1);
      const x = Math.round(a.x + (b.x - a.x) * t);
      const y = Math.round(a.y + (b.y - a.y) * t);
      total++;
      let hit = 0;
      for (let dy = -1; dy <= 1 && !hit; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= w) continue;
          if (bin0[yy * w + xx]) { hit = 1; break; }
        }
      }
      hits += hit;
    }
  }
  return total ? hits / total : 0;
}

/**
 * A page border separates the paper from a visually different background.
 * Samples pairs of points just inside / just outside each side and returns
 * the mean luminance difference. Inner content (a table or a text block on a
 * full-frame page) has paper on both sides → tiny difference → rejected.
 */
function insideOutsideContrast(quad, gray, w, h) {
  const cx = (quad[0].x + quad[1].x + quad[2].x + quad[3].x) / 4;
  const cy = (quad[0].y + quad[1].y + quad[2].y + quad[3].y) / 4;
  const off = Math.max(5, Math.round(Math.min(w, h) * 0.013));
  const inside = [];
  const outside = [];
  for (let s = 0; s < 4; s++) {
    const a = quad[s], b = quad[(s + 1) % 4];
    let nx = (a.x + b.x) / 2 - cx, ny = (a.y + b.y) / 2 - cy;
    const nl = Math.hypot(nx, ny) || 1;
    nx /= nl; ny /= nl;
    for (let k = 0; k < 12; k++) {
      const t = 0.1 + (0.8 * k) / 11;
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
  if (!cnt) return { meanDiff: 0, count: 0 };
  // Median makes the test robust against grid lines / text that the inner
  // sample ring happens to cross (a table on paper has paper outside too).
  inside.sort((p, q) => p - q);
  outside.sort((p, q) => p - q);
  const medIn = inside[cnt >> 1], medOut = outside[cnt >> 1];
  return { meanDiff: Math.abs(medIn - medOut), count: cnt };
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
    // Scan only the bounding box of the side (inflated by tau).
    const x0 = Math.max(0, Math.floor(Math.min(A.x, B.x) - tau));
    const x1 = Math.min(w - 1, Math.ceil(Math.max(A.x, B.x) + tau));
    const y0 = Math.max(0, Math.floor(Math.min(A.y, B.y) - tau));
    const y1 = Math.min(h - 1, Math.ceil(Math.max(A.y, B.y) + tau));
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        if (!bin0[y * w + x]) continue;
        const rx = x - A.x, ry = y - A.y;
        const t = (rx * ux + ry * uy) / L;
        if (t < 0.1 || t > 0.9) continue;
        const d = Math.abs(rx * -uy + ry * ux);
        if (d <= tau) pts.push(x, y);
      }
    }
    const n = pts.length / 2;
    if (n < 14) return quad; // not enough evidence: keep the coarse quad
    // Iterative PCA line fit.
    let mx = 0, my = 0;
    for (let i = 0; i < pts.length; i += 2) { mx += pts[i]; my += pts[i + 1]; }
    mx /= n; my /= n;
    let angle = Math.atan2(uy, ux);
    let cx = mx, cy = my;
    for (let iter = 0; iter < 2; iter++) {
      let sxx = 0, syy = 0, sxy = 0, cnt = 0;
      let sx = 0, sy = 0;
      let c = Math.cos(angle), sn = Math.sin(angle);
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
      // shift line origin to the inlier centroid
      cx += ox; cy += oy;
    }
    // Normal form: nx * x + ny * y = d
    const c = Math.cos(angle), sn = Math.sin(angle);
    const nx = -sn, ny = c;
    lines.push({ nx, ny, d: nx * cx + ny * cy });
  }
  const corners = [];
  // corner i = intersection of side (i+3)%4 and side i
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

function fullFrame(sw, sh, source = 'full') {
  return {
    quad: [{ x: 0, y: 0 }, { x: sw, y: 0 }, { x: sw, y: sh }, { x: 0, y: sh }],
    confidence: 0,
    areaRatio: 1,
    source,
  };
}

/**
 * Detect the document quadrilateral in `raster`.
 * @returns {{quad: {x:number,y:number}[], confidence:number, areaRatio:number, source:string}}
 */
export function detectQuad(raster, opts = {}) {
  const maxSide = opts.maxSide ?? 720;
  const { width: sw, height: sh } = raster;
  if (sw < 32 || sh < 32) return fullFrame(sw, sh);
  const scale = Math.min(1, maxSide / Math.max(sw, sh));
  const w = Math.max(32, Math.round(sw * scale));
  const h = Math.max(32, Math.round(sh * scale));

  let gray;
  if (scale < 0.999) {
    gray = resizeGray(toGray(raster), sw, sh, w, h);
  } else {
    const g = toGray(raster);
    gray = new Float32Array(w * h);
    gray.set(g);
  }
  const smooth = blur3Gray(gray, w, h);

  // --- Sobel gradient magnitude -------------------------------------------
  const mag = new Uint16Array(w * h);
  const hist = new Uint32Array(256);
  for (let y = 1; y < h - 1; y++) {
    const r0 = (y - 1) * w, r1 = y * w, r2 = (y + 1) * w;
    for (let x = 1; x < w - 1; x++) {
      const a = smooth[r0 + x - 1], b = smooth[r0 + x], c = smooth[r0 + x + 1];
      const d = smooth[r1 + x - 1], f = smooth[r1 + x + 1];
      const g2 = smooth[r2 + x - 1], h2 = smooth[r2 + x], i = smooth[r2 + x + 1];
      const gx = (c + 2 * f + i) - (a + 2 * d + g2);
      const gy = (g2 + 2 * h2 + i) - (a + 2 * b + c);
      const m = Math.abs(gx) + Math.abs(gy);
      mag[r1 + x] = m;
      hist[m > 255 ? 255 : m]++;
    }
  }
  // Otsu on gradient magnitude, with a floor that rejects sensor noise and
  // paper texture.
  let thr = otsuFromHist(hist);
  thr = Math.max(thr, opts.minGradient ?? 36);

  const bin0 = new Uint8Array(w * h);
  for (let i = 0; i < bin0.length; i++) if (mag[i] > thr) bin0[i] = 1;

  // Dilate twice so broken document borders connect into one component.
  let bin = dilate3(bin0, w, h);
  bin = dilate3(bin, w, h);

  // --- Connected components (8-connectivity) -------------------------------
  const label = new Int32Array(w * h);
  const stack = new Int32Array(w * h);
  const comps = [];
  let nextLabel = 0;
  for (let i = 0; i < bin.length; i++) {
    if (!bin[i] || label[i]) continue;
    const L = ++nextLabel;
    let sp = 0;
    stack[sp++] = i;
    label[i] = L;
    let count = 0, minX = w, maxX = 0, minY = h, maxY = 0;
    while (sp > 0) {
      const p = stack[--sp];
      count++;
      const px = p % w, py = (p - px) / w;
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
    comps.push({ label: L, count, minX, maxX, minY, maxY, bboxArea: (maxX - minX + 1) * (maxY - minY + 1) });
  }

  // Rank candidates by bounding-box area (a document border spans the page).
  const frameArea = w * h;
  const candidates = comps
    .filter((c) => c.bboxArea >= frameArea * 0.04 && c.bboxArea <= frameArea * 1.01 && c.count >= 30)
    .sort((a, b) => b.bboxArea - a.bboxArea)
    .slice(0, 3);

  for (const comp of candidates) {
    // Collect boundary pixels of this component.
    const pts = [];
    const L = comp.label;
    for (let y = comp.minY; y <= comp.maxY; y++) {
      for (let x = comp.minX; x <= comp.maxX; x++) {
        const i = y * w + x;
        if (label[i] !== L) continue;
        const boundary =
          x === 0 || y === 0 || x === w - 1 || y === h - 1 ||
          label[i - 1] !== L || label[i + 1] !== L || label[i - w] !== L || label[i + w] !== L;
        if (boundary) pts.push([x, y]);
      }
    }
    if (pts.length < 12) continue;
    const hull = convexHull(pts);
    if (hull.length < 4) continue;
    const perim = polygonPerimeter(hull);

    // 1) Douglas–Peucker with progressively looser tolerance.
    let poly = null;
    let method = 'quad';
    for (const frac of [0.008, 0.012, 0.018, 0.025, 0.035, 0.05, 0.07, 0.09]) {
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
    if (!poly || poly.length !== 4) continue;

    let quad = orderCorners(poly.map((p) => ({ x: p[0], y: p[1] })));
    quad = clampQuad(quad, w - 1, h - 1);
    if (!isConvexQuad(quad)) continue;
    if (!quadAngleOk(quad)) continue;
    const areaRatio = quadArea(quad) / frameArea;
    if (areaRatio < 0.05) continue;
    // Document-like aspect ratio (long receipts may be narrow, but a 6:1
    // strip is a table row, not a page).
    const wTop = dist(quad[0], quad[1]), wBot = dist(quad[3], quad[2]);
    const hLeft = dist(quad[0], quad[3]), hRight = dist(quad[1], quad[2]);
    const avgW = (wTop + wBot) / 2, avgH = (hLeft + hRight) / 2;
    const aspect = Math.max(avgW, avgH) / Math.max(1, Math.min(avgW, avgH));
    if (aspect > 5 || aspect < 0.2) continue;
    const support = edgeSupport(quad, bin0, w, h);
    // Reject inner content that does not separate paper from background.
    const contrast = insideOutsideContrast(quad, smooth, w, h);
    if (contrast.count >= 8 && contrast.meanDiff < (opts.minBoundaryContrast ?? 16)) continue;
    // A quad covering (almost) the whole frame is only accepted when it is
    // really the page border; it brings little benefit over the raw frame.
    let conf = support;
    if (method === 'reduced') conf *= 0.9;
    if (method === 'rect') conf *= 0.75;
    if (areaRatio > 0.985) conf *= 0.6;

    if (conf >= (opts.minConfidence ?? 0.32)) {
      quad = refineQuad(quad, bin0, w, h);
      const inv = 1 / scale;
      const srcQuad = quad.map((p) => ({
        x: Math.max(0, Math.min(sw, p.x * inv)),
        y: Math.max(0, Math.min(sh, p.y * inv)),
      }));
      return { quad: srcQuad, confidence: Math.min(1, conf), areaRatio, source: method, support };
    }
  }
  return fullFrame(sw, sh);
}

export { dist };