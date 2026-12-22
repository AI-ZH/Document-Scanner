/**
 * Document Scanner — the page processing pipeline.
 *
 *   source raster + quad + filter
 *     → perspective warp
 *     → 90° rotation steps
 *     → (enhanced filters) black-border trim
 *     → illumination normalization / whitening
 *     → auto-straighten (deskew + auto trim)
 *     → per-filter finishing (tone, denoise, sharpen, Sauvola binarize…)
 *
 * The pipeline never touches the DOM; `onStage(name)` lets the UI update its
 * progress indicator and yield to the event loop between heavy steps.
 */
import { detectQuad } from './detect.js';
import {
  warpPerspective,
  quadOutputSize,
  rotate90,
  rotateArbitrary,
  trimUniformBorders,
  trimBlackBorders,
  whitenBorderResidue,
  insetQuad,
  orderCorners,
  clampQuad,
  quadAspect,
  paperSize,
  matchPaper,
  paperOutputSize,
  fitToSize,
  rotateInPlace,
} from './geometry.js';
import { estimateSkew } from './deskew.js';
import { trimToContent } from './content.js';
import {
  normalizeIllumination,
  toGrayscaleInPlace,
  sharpenScan,
  binarizeSauvola,
  despeckle,
  saturate,
} from './enhance.js';

export const MAX_SIDE = 4200; // hard cap for memory safety on phones

export const FILTERS = ['original', 'auto', 'color', 'gray', 'bw'];
/** Filters stored as 1-bit-ish grayscale (PNG) instead of JPEG. */
export function isBilevelFilter(f) {
  return f === 'bw';
}
/** Legacy filter names kept only so old documents can be migrated. */
export function legacyFilterTarget(f) {
  return f === 'archival' || f === 'archival_bw' ? 'auto' : null;
}

export function fullQuad(w, h) {
  return [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: 0, y: h }];
}

/** Effective DPI: the longer page edge mapped to A4 (297 mm) or to `paper`. */
export function dpiForRaster(raster, paper = null) {
  const pd = paperSize(paper);
  const mm = pd ? pd.long : 297;
  return Math.max(raster.width, raster.height) / (mm / 25.4);
}

/** Resolve the `opts.paper` preference into a concrete paper id (or null). */
function resolvePaperOpt(opts, w, h, hasQuad) {
  const pref = opts.paper ?? 'none';
  if (pref === 'none' || !pref) return null;
  if (pref !== 'auto') return paperSize(pref) ? pref : null;
  // 'auto' only makes sense on a real detected page quad — a full-frame photo
  // (auto crop off) has the camera's aspect, not a paper's.
  if (!hasQuad || !opts.quad) return null;
  const q = clampQuad(orderCorners(opts.quad), w, h);
  return matchPaper(quadAspect(q, w, h));
}

async function noop() {}

async function straighten(raster, stage) {
  const skew = estimateSkew(raster);
  if (Math.abs(skew) < 0.15) return { raster, skew: 0 };
  await stage('deskew');
  const a = (Math.abs(skew) * Math.PI) / 180;
  const maxTrim = Math.ceil(Math.max(raster.width, raster.height) * Math.sin(a)) + 6;
  let out = rotateArbitrary(raster, skew);
  out = trimUniformBorders(out, maxTrim);
  return { raster: out, skew };
}

/**
 * @param {object} source RGBA raster of the original photo
 * @param {object} opts { quad, rotation, filter, trimBorder, autoDeskew, textCrop, preview, maxSide, paper }
 *        paper: 'none' (default — free aspect) | 'auto' (match the quad) | a PAPER_SIZES id
 * @param {(stage:string)=>Promise|void} [onStage]
 */
export async function processPage(source, opts = {}, onStage = noop) {
  const filter = FILTERS.includes(opts.filter) ? opts.filter : 'auto';
  const preview = !!opts.preview;
  const w = source.width, h = source.height;
  const stage = async (name) => { await onStage(name); };

  let quad = opts.quad && opts.quad.length === 4
    ? clampQuad(orderCorners(opts.quad), w, h)
    : fullQuad(w, h);
  // Tuck the crop 0.3% inside the detected border so the anti-aliased page
  // edge (and the shadow fringe around it) never makes it into the output.
  // Enhanced filters also clean up whatever residue is left.
  const inset = opts.inset ?? (opts.quad ? 0.003 : 0);
  quad = insetQuad(quad, inset);
  let rotation = (((opts.rotation ?? 0) % 4) + 4) % 4;

  // When the page itself was rotated by a quarter turn before cropping, the
  // quad must be rotated with it so the output comes out upright. We instead
  // rotate the rectified output afterwards, which is equivalent for 90° steps.

  const hasQuad = !!(opts.quad && opts.quad.length === 4 && !opts.rectified);
  const paperId = opts.rectified
    // Callers that already rectified (processor) pass the resolved id through.
    ? (opts.paper && opts.paper !== 'auto' && opts.paper !== 'none' ? (paperSize(opts.paper) ? opts.paper : null) : null)
    : resolvePaperOpt(opts, w, h, hasQuad);
  const paperLocked = !!paperId;

  let raster;
  if (opts.rectified) {
    // Caller already warped + rotated (cached between filter changes).
    raster = { width: source.width, height: source.height, data: new Uint8ClampedArray(source.data) };
    rotation = 0;
    quad = fullQuad(raster.width, raster.height);
  } else {
    const maxSide = preview ? 420 : (opts.maxSide ?? MAX_SIDE);
    const size = quadOutputSize(quad, maxSide, source.width, source.height, paperId);
    await stage('warp');
    raster = warpPerspective(source, quad, size.width, size.height);
    if (rotation) raster = rotate90(raster, rotation);
  }

  // Paper-locked pages keep the exact paper pixel size through every later
  // step (deskew rotates in place; the final fit crops/pads white margins).
  let paperTarget = null;
  if (paperLocked) {
    const t = paperOutputSize(paperId, Math.max(raster.width, raster.height), raster.width > raster.height);
    if (t) paperTarget = { width: t.width, height: t.height };
  }

  const meta = {
    filter,
    skew: 0,
    deskewed: false,
    trimmed: false,
    textTrimmed: false,
    paper: paperId || '',
    quad: quad.map((p) => ({ x: Math.round(p.x), y: Math.round(p.y) })),
  };

  // Text-adaptive crop: trim empty paper margins around the content. A
  // paper-locked page is always the full sheet, so the margins stay.
  const maybeTextCrop = async () => {
    if (!opts.textCrop || paperLocked) return;
    const tr = trimToContent(raster, typeof opts.textCrop === 'object' ? opts.textCrop : {});
    if (tr.trimmed) {
      raster = tr.raster;
      meta.textTrimmed = true;
      await stage('content');
    }
  };

  if (filter === 'original') {
    await maybeTextCrop();
    if (paperTarget) raster = fitToSize(raster, paperTarget.width, paperTarget.height);
    return { raster, filter, dpi: dpiForRaster(raster, paperId), meta };
  }

  // --- Residual black-border cleanup --------------------------------------
  const trimBorder = opts.trimBorder !== false;
  if (trimBorder) {
    const before = raster.width * raster.height;
    raster = trimBlackBorders(raster);
    meta.trimmed = raster.width * raster.height < before * 0.999;
    await stage('trim');
  }
  // Dark residue that hugs the page border (desk slivers, shadow wedges) is
  // painted white after the background has been flattened: on the raw photo a
  // deep shadow corner looks just like dark residue, on the whitened page the
  // paper is white and only real residue is still dark.
  const cleanResidue = () => {
    if (!trimBorder) return;
    if (whitenBorderResidue(raster) > 0) meta.trimmed = true;
  };

  const autoDeskew = opts.autoDeskew !== false;
  const finishStraighten = async () => {
    if (!autoDeskew) return;
    if (paperLocked) {
      // Rotate inside the sheet: expanding the canvas and trimming back would
      // change the page size and break the A4 grid.
      const skew = estimateSkew(raster);
      if (Math.abs(skew) >= 0.15) {
        await stage('deskew');
        raster = rotateInPlace(raster, skew);
        meta.skew = skew;
        meta.deskewed = true;
      }
      return;
    }
    const res = await straighten(raster, stage);
    raster = res.raster;
    meta.skew = res.skew;
    meta.deskewed = res.skew !== 0;
  };

  switch (filter) {
    case 'auto': {
      // Scanner look: white paper, black ink, crisp strokes (colour kept).
      normalizeIllumination(raster, { strength: 1, whiteBalance: true });
      cleanResidue();
      await stage('enhance');
      await finishStraighten();
      sharpenScan(raster, opts.sharp);
      break;
    }
    case 'color': {
      normalizeIllumination(raster, { strength: 1, whiteBalance: true, satBoost: 0.3 });
      cleanResidue();
      saturate(raster, 1.06);
      await stage('enhance');
      await finishStraighten();
      sharpenScan(raster, { fine: 0.42, fineThr: 3, wide: 0.15, wideThr: 8, ...(opts.sharp || {}) });
      break;
    }
    case 'gray': {
      normalizeIllumination(raster, { strength: 1, whiteBalance: false });
      cleanResidue();
      toGrayscaleInPlace(raster);
      await stage('enhance');
      await finishStraighten();
      sharpenScan(raster, opts.sharp);
      break;
    }
    case 'bw': {
      normalizeIllumination(raster, { strength: 1, whiteBalance: false });
      cleanResidue();
      toGrayscaleInPlace(raster);
      await stage('enhance');
      await finishStraighten();
      binarizeSauvola(raster, { k: 0.2 });
      await stage('binarize');
      const longSide = Math.max(raster.width, raster.height);
      despeckle(raster, Math.max(3, Math.round(6 * Math.pow(longSide / 2480, 2))));
      break;
    }
    default:
      break;
  }

  await maybeTextCrop();
  if (paperTarget) raster = fitToSize(raster, paperTarget.width, paperTarget.height);
  return { raster, filter, dpi: dpiForRaster(raster, paperId), meta };
}

export { detectQuad };