/**
 * Crop decision — the single place that decides which quad a captured page uses.
 *
 * Why this exists: earlier versions had two independent veto points (capture
 * fusion and the processing step), each able to silently throw away a detected
 * quad. The camera overlay kept showing a tight box while the saved page came
 * out as the whole photo. Users read that as "it detected the edges but did not
 * crop".
 *
 * Rules here:
 *  1. A quad is never dropped for being *slightly* outside the frame — it is
 *     repaired (clamped / scaled towards its centre) and kept, because a page
 *     that runs past the viewfinder still wants cropping.
 *  2. A confident still-image detection is the primary crop: it sees the whole
 *     photo at a much higher resolution than the live preview tracker. The
 *     live box refines the result when the two agree, takes over when the
 *     still detector is weak or missing, and never replaces a confident still
 *     quad it disagrees with.
 *  3. A quad that covers (almost) the whole frame is not a crop and is dropped.
 *  4. "No crop" is always reported (`suspect: true`), never silent.
 */
import { orderCorners, isConvexQuad, quadArea, dist } from '../cv/geometry.js';

const DEFAULTS = {
  slack: 0.06,          // corners may sit this far outside before repair kicks in
  minAreaRatio: 0.03,
  maxAreaRatio: 0.94,   // a "crop" that keeps (almost) the whole frame is not a crop
  minSideDiagRatio: 0.08,
  minAngleDeg: 14,
  maxAngleDeg: 166,
  agree: 0.045,         // still/live deviation treated as "same crop"
  agreeHighConf: 0.09,  // looser agreement for a very confident still detector
  trustStill: 0.55,     // still detection at or above this wins over a conflicting live box
  weak: 0.40,           // below this a chosen quad is flagged for review
};

function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

function anglesOk(q, cfg) {
  for (let i = 0; i < 4; i++) {
    const p0 = q[(i + 3) % 4], p1 = q[i], p2 = q[(i + 1) % 4];
    const ax = p0.x - p1.x, ay = p0.y - p1.y;
    const bx = p2.x - p1.x, by = p2.y - p1.y;
    const la = Math.hypot(ax, ay), lb = Math.hypot(bx, by);
    if (la < 1e-6 || lb < 1e-6) return false;
    const cos = clamp((ax * bx + ay * by) / (la * lb), -1, 1);
    const deg = (Math.acos(cos) * 180) / Math.PI;
    if (deg < cfg.minAngleDeg || deg > cfg.maxAngleDeg) return false;
  }
  return true;
}

function valid(q, w, h, cfg) {
  if (!q || q.length !== 4) return false;
  if (q.some((p) => !p || !Number.isFinite(p.x) || !Number.isFinite(p.y))) return false;
  if (!isConvexQuad(q)) return false;
  const areaRatio = quadArea(q) / (w * h);
  if (areaRatio < cfg.minAreaRatio || areaRatio > 1.02) return false;
  const diag = Math.hypot(w, h) || 1;
  const sides = [dist(q[0], q[1]), dist(q[1], q[2]), dist(q[2], q[3]), dist(q[3], q[0])];
  if (Math.min(...sides) / diag < cfg.minSideDiagRatio) return false;
  return anglesOk(q, cfg);
}

/**
 * Clamp a quad into the frame, shrinking towards the centroid only if plain
 * clamping breaks convexity. Returns a usable quad or null.
 */
export function repairQuad(input, w, h, opts = {}) {
  const cfg = { ...DEFAULTS, ...opts };
  if (!input || input.length !== 4) return null;
  let q = orderCorners(input);
  const inside = q.every((p) => p.x >= 0 && p.y >= 0 && p.x <= w && p.y <= h);
  if (inside && valid(q, w, h, cfg)) return { quad: q, repaired: false };

  // 1) Hard clamp to the frame: a page running off-screen is cropped at the edge.
  const clamped = q.map((p) => ({ x: clamp(p.x, 0, w), y: clamp(p.y, 0, h) }));
  if (valid(clamped, w, h, cfg)) return { quad: clamped, repaired: true };

  // 2) Otherwise pull the corners towards the centroid until it is sane.
  const cx = (q[0].x + q[1].x + q[2].x + q[3].x) / 4;
  const cy = (q[0].y + q[1].y + q[2].y + q[3].y) / 4;
  for (let s = 0.98; s >= 0.35; s -= 0.02) {
    const trial = q.map((p) => ({
      x: clamp(cx + (p.x - cx) * s, 0, w),
      y: clamp(cy + (p.y - cy) * s, 0, h),
    }));
    if (valid(trial, w, h, cfg)) return { quad: trial, repaired: true };
  }
  return null;
}

function prepare(candidate, w, h, cfg) {
  if (!candidate || !candidate.quad || candidate.quad.length !== 4) return null;
  const fixed = repairQuad(candidate.quad, w, h, cfg);
  if (!fixed) return null;
  // A quad that, once clamped into the frame, still covers (almost) everything
  // is the frame itself: e.g. a low-confidence live box that leaked into the
  // background, or a region the detector let bleed into a bright wall. Keeping
  // it would "crop" to the whole photo and report success — reject it instead.
  if (quadArea(fixed.quad) / (w * h) > cfg.maxAreaRatio) return null;
  return {
    quad: fixed.quad,
    repaired: fixed.repaired,
    confidence: Number.isFinite(candidate.confidence) ? candidate.confidence : 0,
  };
}

/** Largest corner displacement between two quads, normalised by the diagonal. */
export function quadDeviation(a, b, w, h) {
  if (!a || !b || a.length !== 4 || b.length !== 4) return Infinity;
  // Normalise corner order first: callers may hand in any starting corner.
  a = orderCorners(a); b = orderCorners(b);
  const diag = Math.hypot(w, h) || 1;
  let m = 0;
  for (let i = 0; i < 4; i++) {
    m = Math.max(m, Math.hypot(a[i].x - b[i].x, a[i].y - b[i].y) / diag);
  }
  return m;
}

/**
 * @param {{still?:{quad:Array,confidence:number}, live?:{quad:Array,confidence:number}, width:number, height:number}} args
 * @returns {{quad:Array<{x:number,y:number}>|null, source:'live'|'still'|'none',
 *   suspect:boolean, deviation:number, repaired:boolean, reasons:string[]}}
 */
export function decideCrop({ still, live, width: w, height: h, opts = {} }) {
  const cfg = { ...DEFAULTS, ...opts };
  const S = prepare(still, w, h, cfg);
  const L = prepare(live, w, h, cfg);
  const reasons = [];

  if (S && L) {
    const dev = quadDeviation(S.quad, L.quad, w, h);
    const agree = dev <= cfg.agree || (S.confidence >= 0.85 && dev <= cfg.agreeHighConf);
    if (agree) {
      return {
        quad: S.quad, source: 'still', suspect: false,
        deviation: dev, repaired: S.repaired || L.repaired, reasons,
      };
    }
    reasons.push('live-still-disagreement');
    // Disagreement. The still detector runs at 760 px on the full-resolution
    // photo with both strategies; the live box comes from a 288 px preview
    // frame and its mapping into photo coordinates is only approximate (FOV
    // differences between stream and still, smoothed/ lagging quads). So a
    // confident still result is the better crop even when the live box says
    // something else — previously live won here, which turned a good still
    // quad into a full-frame "crop" whenever the live tracker drifted.
    if (S.confidence >= cfg.trustStill) {
      return {
        quad: S.quad, source: 'still', suspect: S.repaired,
        deviation: dev, repaired: S.repaired, reasons,
      };
    }
    // Weak still (the detector may be stuck on an inner table): only hand over
    // to the live box when it is clearly more confident, and keep the review
    // prompt on.
    if (L.confidence >= S.confidence + 0.12) {
      return {
        quad: L.quad, source: 'live', suspect: true,
        deviation: dev, repaired: L.repaired, reasons,
      };
    }
    return {
      quad: S.quad, source: 'still', suspect: true,
      deviation: dev, repaired: S.repaired, reasons,
    };
  }
  if (L) {
    if (still) reasons.push('still-rejected');
    return {
      quad: L.quad, source: 'live', suspect: L.repaired || L.confidence < cfg.weak,
      deviation: Infinity, repaired: L.repaired, reasons,
    };
  }
  if (S) {
    if (live) reasons.push('live-rejected');
    return {
      quad: S.quad, source: 'still', suspect: S.repaired, deviation: Infinity, repaired: S.repaired, reasons,
    };
  }
  reasons.push('no-usable-quad');
  return { quad: null, source: 'none', suspect: true, deviation: Infinity, repaired: false, reasons };
}