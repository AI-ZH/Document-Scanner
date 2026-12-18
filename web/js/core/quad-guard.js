/**
 * Quad trust guard — decides whether a detected/tracked perspective quad is
 * safe to warp.
 *
 * The detector can latch onto table edges, cables or tile lines. Warping such
 * a quad produces black/desk wedges and distorted text. The capture pipeline
 * prefers a conservative full-frame result (plus a manual-crop prompt) over a
 * confident-looking but geometrically impossible crop.
 *
 * Quads may be unordered; points are ordered [TL, TR, BR, BL] internally.
 */
import { orderCorners, isConvexQuad, quadArea, dist } from '../cv/geometry.js';

export const GUARD_DEFAULTS = {
  // A corner may sit slightly outside the frame when the page touches an edge.
  slackX: 0.16,
  slackY: 0.16,
  minAreaRatio: 0.02,
  minVisibleAreaRatio: 0.02,
  maxAreaRatio: 1.18,
  minSideDiagRatio: 0.075,
  minAngleDeg: 16,
  maxAngleDeg: 164,
};

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function interiorAngles(q) {
  const angles = [];
  for (let i = 0; i < 4; i++) {
    const p0 = q[(i + 3) % 4];
    const p1 = q[i];
    const p2 = q[(i + 1) % 4];
    const ax = p0.x - p1.x, ay = p0.y - p1.y;
    const bx = p2.x - p1.x, by = p2.y - p1.y;
    const la = Math.hypot(ax, ay), lb = Math.hypot(bx, by);
    if (la < 1e-6 || lb < 1e-6) { angles.push(0); continue; }
    const cos = clamp((ax * bx + ay * by) / (la * lb), -1, 1);
    angles.push((Math.acos(cos) * 180) / Math.PI);
  }
  return angles;
}

function clampedArea(q, w, h) {
  const c = q.map((p) => ({ x: clamp(p.x, 0, w), y: clamp(p.y, 0, h) }));
  return quadArea(c);
}

/**
 * Evaluate a quad in source pixel coordinates.
 * @returns {{ok:boolean, quad:Array<{x:number,y:number}>|null, reasons:string[],
 *   areaRatio:number, visibleAreaRatio:number, maxOutside:number, minSideRatio:number}}
 */
export function evaluateQuad(input, w, h, opts = {}) {
  const cfg = { ...GUARD_DEFAULTS, ...opts };
  const reasons = [];
  const empty = {
    ok: false, quad: null, reasons,
    areaRatio: 0, visibleAreaRatio: 0, maxOutside: Infinity, minSideRatio: 0,
  };
  if (!input || input.length !== 4 || !(w > 1) || !(h > 1)) {
    reasons.push('invalid-input');
    return empty;
  }
  if (input.some((p) => !p || !Number.isFinite(p.x) || !Number.isFinite(p.y))) {
    reasons.push('non-finite');
    return empty;
  }

  const q = orderCorners(input);
  const areaRatio = quadArea(q) / (w * h);
  const visibleAreaRatio = clampedArea(q, w, h) / (w * h);
  const diag = Math.hypot(w, h) || 1;
  const sides = [
    dist(q[0], q[1]), dist(q[1], q[2]), dist(q[2], q[3]), dist(q[3], q[0]),
  ];
  const minSideRatio = Math.min(...sides) / diag;

  let outsideX = 0, outsideY = 0;
  for (const p of q) {
    outsideX = Math.max(
      outsideX,
      p.x < 0 ? -p.x / w : p.x > w ? (p.x - w) / w : 0,
    );
    outsideY = Math.max(
      outsideY,
      p.y < 0 ? -p.y / h : p.y > h ? (p.y - h) / h : 0,
    );
  }
  const maxOutside = Math.max(outsideX, outsideY);

  if (!isConvexQuad(q)) reasons.push('not-convex');
  if (areaRatio < cfg.minAreaRatio) reasons.push('too-small');
  if (areaRatio > cfg.maxAreaRatio) reasons.push('too-large');
  if (visibleAreaRatio < cfg.minVisibleAreaRatio) reasons.push('not-enough-visible');
  if (outsideX > cfg.slackX || outsideY > cfg.slackY) reasons.push('too-far-outside');
  if (minSideRatio < cfg.minSideDiagRatio) reasons.push('degenerate-side');

  const angles = interiorAngles(q);
  if (angles.some((a) => a < cfg.minAngleDeg || a > cfg.maxAngleDeg)) {
    reasons.push('implausible-angle');
  }

  return {
    ok: reasons.length === 0,
    quad: q,
    reasons,
    areaRatio,
    visibleAreaRatio,
    maxOutside,
    minSideRatio,
  };
}

/** Largest corner displacement between two equally sized quads / diagonal. */
export function quadMaxDeviation(a, b, w, h) {
  if (!a || !b || a.length !== 4 || b.length !== 4) return Infinity;
  const diag = Math.hypot(w, h) || 1;
  let m = 0;
  for (let i = 0; i < 4; i++) {
    m = Math.max(m, Math.hypot(a[i].x - b[i].x, a[i].y - b[i].y) / diag);
  }
  return m;
}

/** True when a chosen quad is usable but close enough to rejection to prompt review. */
export function isMarginalQuad(evaluation, confidence = 1) {
  if (!evaluation || !evaluation.ok) return true;
  const lowCoverage = evaluation.visibleAreaRatio < 0.18;
  const nearEdge = evaluation.maxOutside > 0.055;
  const weakConfidence = confidence > 0 && confidence < 0.45;
  return lowCoverage || nearEdge || weakConfidence;
}
