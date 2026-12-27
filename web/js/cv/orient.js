/**
 * Document Scanner — automatic page-orientation detection.
 *
 * Decides how many clockwise 90° turns a rectified page needs to be upright.
 * Pure raster maths, no DOM, no OCR model — cheap enough (< ~25 ms at 720 px)
 * to run for every page right after corner detection.
 *
 * How it works
 *  1. Adaptive-ink binarize a ≤720 px grayscale copy (same local-mean idea as
 *     deskew.js, so shadows and lighting gradients do not register as ink).
 *  2. Ruled lines (table borders, underlines, page frames) are stripped, then
 *     the text-line axis is found by directional closing: dilating along the
 *     candidate line direction merges characters into lines so the
 *     perpendicular profile shows clean gaps between lines; the wrong axis
 *     leaves no gaps. The gap-fraction ratio picks horizontal vs vertical
 *     (ratio ≥ 1.8 wins; otherwise "unsure").
 *  3. 0° vs 180° (or 90° vs 270°): left-aligned body text has a straight left
 *     margin and a ragged right margin. We measure each text line's left /
 *     right edge, subtract a robust linear fit along the line axis (so a
 *     mildly skewed / perspective-residual page still reads as straight) and
 *     compare the residual spreads (IQR). Strong asymmetry decides the
 *     direction. Centred, symmetric-table or fully-ruled pages give no signal
 *     → we return 0 turns rather than risk flipping a page the wrong way.
 *
 * @returns {{turns:number, confidence:number, axis:'h'|'v'|null, ratio:number}}
 *          `turns` is the number of clockwise 90° steps to apply to make the
 *          page upright (0..3); `confidence` is 0..1 and below ~0.5 the
 *          caller should leave the page as it is.
 */
import { toGray, resizeGray } from './image.js';

const MAX_SIDE = 720;
const AXIS_RATIO = 1.8;    // gap-fraction ratio needed to pick a text-line axis
const MIN_AXIS_GAP = 0.12; // minimum inter-line gap fraction for a valid axis
const MARGIN_ASYMMETRY = 0.36;
const MIN_MARGIN_DIFF_FRAC = 0.008; // of preview width
const APPLY_CONFIDENCE = 0.5;

function pct(sorted, q) {
  if (!sorted.length) return 0;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos), hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

function normalisedVariance(profile) {
  let sum = 0, sum2 = 0;
  for (let i = 0; i < profile.length; i++) {
    const v = profile[i];
    sum += v; sum2 += v * v;
  }
  const n = profile.length;
  if (!n) return 0;
  const mean = sum / n;
  if (mean <= 1e-9) return 0;
  const variance = sum2 / n - mean * mean;
  return variance / (mean * mean);
}

/** Adaptive ink mask of a gray plane (Float32), outer 2% frame ignored. */
function binarize(gray, w, h) {
  const ink = new Uint8Array(w * h);
  // integral image
  const W = w + 1;
  const integral = new Float64Array(W * (h + 1));
  for (let y = 0; y < h; y++) {
    let rs = 0;
    for (let x = 0; x < w; x++) {
      rs += gray[y * w + x];
      integral[(y + 1) * W + x + 1] = integral[y * W + x + 1] + rs;
    }
  }
  const r = Math.max(7, Math.floor(Math.min(w, h) * 0.035));
  const bw = Math.max(1, Math.floor(w * 0.02));
  const bh = Math.max(1, Math.floor(h * 0.02));
  let count = 0;
  for (let y = bh; y < h - bh; y++) {
    const y0 = Math.max(0, y - r), y1 = Math.min(h, y + r + 1);
    for (let x = bw; x < w - bw; x++) {
      const x0 = Math.max(0, x - r), x1 = Math.min(w, x + r + 1);
      const area = (x1 - x0) * (y1 - y0);
      const s = integral[y1 * W + x1] - integral[y0 * W + x1] - integral[y1 * W + x0] + integral[y0 * W + x0];
      const v = gray[y * w + x];
      if (v < s / area - 14 && v < 215) {
        ink[y * w + x] = 1;
        count++;
      }
    }
  }
  return { ink, count };
}

/** Strip long ruled lines (table borders, underlines, page frames): any run
 *  of ink covering ≥ 50 % of a row or column is erased, so the axis and margin
 *  analysis below sees text lines instead of borders. */
function stripRules(ink, w, h) {
  const out = Uint8Array.from(ink);
  const minRunH = Math.max(24, Math.round(w * 0.5));
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let runStart = -1;
    for (let x = 0; x <= w; x++) {
      const on = x < w && out[row + x];
      if (on) { if (runStart < 0) runStart = x; }
      else if (runStart >= 0) {
        if (x - runStart >= minRunH) out.fill(0, row + runStart, row + x);
        runStart = -1;
      }
    }
  }
  const minRunV = Math.max(24, Math.round(h * 0.5));
  for (let x = 0; x < w; x++) {
    let runStart = -1;
    for (let y = 0; y <= h; y++) {
      const on = y < h && out[y * w + x];
      if (on) { if (runStart < 0) runStart = y; }
      else if (runStart >= 0) {
        if (y - runStart >= minRunV) { for (let yy = runStart; yy < y; yy++) out[yy * w + x] = 0; }
        runStart = -1;
      }
    }
  }
  return out;
}

/** Share of rows with (almost) no coverage inside the covered span. */
function gapFraction(profile) {
  let mx = 0;
  for (let i = 0; i < profile.length; i++) if (profile[i] > mx) mx = profile[i];
  if (mx <= 0) return 0;
  const thr = mx * 0.10;
  let first = -1, last = -1, on = 0;
  for (let i = 0; i < profile.length; i++) {
    if (profile[i] > thr) { if (first < 0) first = i; last = i; on++; }
  }
  if (first < 0 || last <= first) return 0;
  return 1 - on / (last - first + 1);
}

/**
 * Directional closing: dilate along the candidate text-line direction so
 * characters merge into lines; the perpendicular profile then shows clean
 * gaps between lines. Returns the gap fraction for the horizontal-line
 * (gh) and vertical-line (gv) hypotheses.
 */
function axisGapScores(ink, w, h) {
  const rx = Math.max(2, Math.round(w * 0.045));
  const ry = Math.max(2, Math.round(h * 0.045));
  const rowCov = new Int32Array(h);
  const diffW = new Int32Array(w + 1);
  for (let y = 0; y < h; y++) {
    diffW.fill(0);
    const row = y * w;
    for (let x = 0; x < w; x++) {
      if (ink[row + x]) {
        const a = x - rx < 0 ? 0 : x - rx;
        const b = x + rx + 1 > w ? w : x + rx + 1;
        diffW[a]++; diffW[b]--;
      }
    }
    let cover = 0, cnt = 0;
    for (let x = 0; x < w; x++) { cover += diffW[x]; if (cover > 0) cnt++; }
    rowCov[y] = cnt;
  }
  const colCov = new Int32Array(w);
  const diffH = new Int32Array(h + 1);
  for (let x = 0; x < w; x++) {
    diffH.fill(0);
    let any = false;
    for (let y = 0; y < h; y++) {
      if (ink[y * w + x]) {
        const a = y - ry < 0 ? 0 : y - ry;
        const b = y + ry + 1 > h ? h : y + ry + 1;
        diffH[a]++; diffH[b]--; any = true;
      }
    }
    if (!any) continue;
    let cover = 0, cnt = 0;
    for (let y = 0; y < h; y++) { cover += diffH[y]; if (cover > 0) cnt++; }
    colCov[x] = cnt;
  }
  return { gh: gapFraction(rowCov), gv: gapFraction(colCov) };
}

function rotateInkCW(ink, w, h, turns) {
  let t = ((turns % 4) + 4) % 4;
  let cur = ink, cw = w, ch = h;
  while (t > 0) {
    const out = new Uint8Array(cw * ch);
    // new[x' = ch-1-y][y' = x] — clockwise 90°
    for (let y = 0; y < ch; y++) {
      const row = y * cw;
      for (let x = 0; x < cw; x++) {
        if (cur[row + x]) out[x * ch + (ch - 1 - y)] = 1;
      }
    }
    cur = out;
    const tw = ch; ch = cw; cw = tw;
    t--;
  }
  return { ink: cur, w: cw, h: ch };
}

function rowProfile(ink, w, h) {
  const p = new Float64Array(h);
  for (let y = 0; y < h; y++) {
    let s = 0;
    const row = y * w;
    for (let x = 0; x < w; x++) s += ink[row + x];
    p[y] = s;
  }
  return p;
}

function colProfile(ink, w, h) {
  const p = new Float64Array(w);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) p[x] += ink[row + x];
  }
  return p;
}

/** Residual IQR of the least-squares line x = a + b·(y − ȳ). */
function residualSpread(xs, ys) {
  const n = xs.length;
  let my = 0;
  for (let i = 0; i < n; i++) my += ys[i];
  my /= n;
  let sxx = 0, sxy = 0;
  for (let i = 0; i < n; i++) {
    const dy = ys[i] - my;
    sxx += dy * dy;
    sxy += dy * xs[i];
  }
  const b = sxx > 1e-6 ? sxy / sxx : 0;
  let ma = 0;
  for (let i = 0; i < n; i++) ma += xs[i] - b * (ys[i] - my);
  ma /= n;
  const res = new Array(n);
  for (let i = 0; i < n; i++) res[i] = xs[i] - (ma + b * (ys[i] - my));
  res.sort((a, b2) => a - b2);
  return pct(res, 0.75) - pct(res, 0.25);
}

/**
 * Margin asymmetry of a view whose text lines run horizontally.
 * Returns { leftSpread, rightSpread, width, lines } or null when there is not
 * enough line structure to judge.
 */
function marginCue(ink, w, h) {
  const rows = rowProfile(ink, w, h);
  let maxRow = 0;
  for (let y = 0; y < h; y++) if (rows[y] > maxRow) maxRow = rows[y];
  if (maxRow <= 0) return null;
  const thr = Math.max(1, maxRow * 0.05);
  const bands = [];
  for (let y = 0; y < h;) {
    if (rows[y] > thr) {
      const y0 = y;
      while (y < h && rows[y] > thr) y++;
      bands.push([y0, y, y - y0]);
    } else y++;
  }
  if (bands.length < 3) return null;
  const heights = bands.map((b) => b[2]).sort((a, b) => a - b);
  const med = pct(heights, 0.5);
  const lefts = [], rights = [], ycs = [], widths = [];
  for (const [y0, y1, hh] of bands) {
    if (hh < Math.max(3, med * 0.5)) continue;          // rules / noise
    if (hh > Math.max(med * 3.5, h * 0.09)) continue;    // graphics / photo blocks
    // column ink counts inside this band
    const colMin = Math.max(2, hh * 0.08);
    let l = -1, r = -1;
    // prefix: compute colsum for band
    const colsum = new Float64Array(w);
    for (let y = y0; y < y1; y++) {
      const row = y * w;
      for (let x = 0; x < w; x++) if (ink[row + x]) colsum[x]++;
    }
    for (let x = 0; x < w; x++) if (colsum[x] >= colMin) { l = x; break; }
    for (let x = w - 1; x >= 0; x--) if (colsum[x] >= colMin) { r = x; break; }
    if (l < 0 || r < 0 || r - l < 8) continue;
    // skip dense full-width rules (table borders / underlines)
    let fillSum = 0;
    for (let x = l; x <= r; x++) fillSum += colsum[x];
    const fill = fillSum / ((r - l + 1) * hh);
    if (fill > 0.8 && (r - l) > 0.9 * w) continue;
    lefts.push(l);
    rights.push(w - 1 - r);
    ycs.push((y0 + y1) / 2);
    widths.push(r - l + 1);
  }
  if (lefts.length < 3) return null;
  const sortedW = widths.slice().sort((a, b) => a - b);
  const maxW = pct(sortedW, 0.95);
  const bodyL = [], bodyR = [], bodyY = [];
  for (let i = 0; i < widths.length; i++) {
    if (widths[i] >= 0.5 * maxW) { bodyL.push(lefts[i]); bodyR.push(rights[i]); bodyY.push(ycs[i]); }
  }
  if (bodyL.length < 3) return null;
  return {
    leftSpread: residualSpread(bodyL, bodyY),
    rightSpread: residualSpread(bodyR, bodyY),
    width: w,
    lines: bodyL.length,
  };
}

function decideMargin(cue) {
  if (!cue) return { dir: 0, strength: 0 };
  const { leftSpread: ls, rightSpread: rs, width: w } = cue;
  const denom = Math.max(ls, rs, 1e-6);
  const asym = (rs - ls) / denom;
  const diff = rs - ls;
  const minDiff = Math.max(MIN_MARGIN_DIFF_FRAC * w, 3);
  if (asym >= MARGIN_ASYMMETRY && diff >= minDiff) {
    return { dir: 1, strength: Math.min(1, asym / 0.7) * Math.min(1, diff / (0.02 * w)) };
  }
  if (asym <= -MARGIN_ASYMMETRY && -diff >= minDiff) {
    return { dir: -1, strength: Math.min(1, -asym / 0.7) * Math.min(1, -diff / (0.02 * w)) };
  }
  return { dir: 0, strength: 0 };
}

export function detectOrientation(raster, opts = {}) {
  const out0 = { turns: 0, confidence: 0, axis: null, ratio: 0 };
  if (!raster || !raster.width || !raster.height || !raster.data) return out0;
  const sw = raster.width, sh = raster.height;
  if (Math.min(sw, sh) < 32 || Math.max(sw, sh) < 120) return out0;
  const maxSide = opts.maxSide ?? MAX_SIDE;
  const target = Math.min(1, maxSide / Math.max(sw, sh));
  const w = Math.max(32, Math.round(sw * target));
  const h = Math.max(32, Math.round(sh * target));
  let gray;
  if (target < 0.999) {
    gray = resizeGray(toGray(raster), sw, sh, w, h);
  } else {
    gray = new Float32Array(w * h);
    const g = toGray(raster);
    for (let i = 0; i < g.length; i++) gray[i] = g[i];
  }
  const { ink, count } = binarize(gray, w, h);
  if (count < 40 || count / (w * h) < 0.0015) return out0;

  const clean = stripRules(ink, w, h);
  let cleanCount = 0;
  for (let i = 0; i < clean.length; i++) cleanCount += clean[i];
  const axisInk = cleanCount >= 40 ? clean : ink;
  const { gh, gv } = axisGapScores(axisInk, w, h);
  const ratioH = (gh + 0.01) / (gv + 0.01);
  const ratioV = (gv + 0.01) / (gh + 0.01);

  let base = 0, ratio = 0, view = null;
  if (gh >= MIN_AXIS_GAP && gh >= AXIS_RATIO * Math.max(gv, 0.01)) {
    base = 0;
    ratio = ratioH;
    view = { ink: axisInk, w, h };
  } else if (gv >= MIN_AXIS_GAP && gv >= AXIS_RATIO * Math.max(gh, 0.01)) {
    base = 1; // rotate 90° clockwise so the text lines run horizontally
    ratio = ratioV;
    view = rotateInkCW(axisInk, w, h, 1);
  } else {
    return { turns: 0, confidence: 0, axis: null, ratio: Math.max(ratioH, ratioV) };
  }

  const axisConf = Math.min(1, Math.log(ratio) / Math.log(6));
  const cue = marginCue(view.ink, view.w, view.h);
  const { dir, strength } = decideMargin(cue);
  if (!dir) return { turns: 0, confidence: 0, axis: base === 0 ? 'h' : 'v', ratio };

  const turns = dir > 0 ? base : (base + 2) % 4;
  const confidence = Math.min(1, (0.45 + 0.55 * strength) * (0.55 + 0.45 * axisConf));
  // Prefer not to act on a marginal signal: a wrong 90° flip is worse than
  // leaving the page for the user's manual rotate button.
  if (confidence < APPLY_CONFIDENCE) {
    return { turns: 0, confidence, axis: base === 0 ? 'h' : 'v', ratio };
  }
  return { turns, confidence, axis: base === 0 ? 'h' : 'v', ratio };
}

export const ORIENT_APPLY_CONFIDENCE = APPLY_CONFIDENCE;