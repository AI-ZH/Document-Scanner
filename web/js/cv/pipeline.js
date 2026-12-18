/**
 * Document Scanner — the page processing pipeline.
 *
 *   source raster + quad + filter
 *     → perspective warp
 *     → 90° rotation steps
 *     → (enhanced filters) black-border trim
 *     → (archival) resample to 300 DPI A4 long side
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
} from './geometry.js';
import { estimateSkew } from './deskew.js';
import { trimToContent } from './content.js';
import {
  normalizeIllumination,
  stretchContrast,
  toGrayscaleInPlace,
  unsharpMask,
  denoiseMedian,
  binarizeSauvola,
  despeckle,
  resizeToLongSide,
  saturate,
} from './enhance.js';

export const MAX_SIDE = 4200; // hard cap for memory safety on phones
export const ARCHIVAL_LONG_SIDE = 3508; // A4 @ 300 DPI
export const ARCHIVAL_MIN_SPECK = 10;

export const FILTERS = ['original', 'auto', 'color', 'gray', 'bw', 'archival', 'archival_bw'];

export function isBilevelFilter(f) {
  return f === 'bw' || f === 'archival_bw';
}
export function isArchivalFilter(f) {
  return f === 'archival' || f === 'archival_bw';
}

export function fullQuad(w, h) {
  return [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: 0, y: h }];
}

/** Effective DPI assuming the longer page edge corresponds to A4 (297 mm). */
export function dpiForRaster(raster) {
  return Math.max(raster.width, raster.height) / 11.6929;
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
 * @param {object} opts { quad, rotation, filter, trimBorder, autoDeskew, textCrop, preview, maxSide }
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

  const maxSide = preview ? 420 : (opts.maxSide ?? MAX_SIDE);
  const size = quadOutputSize(quad, maxSide);
  await stage('warp');
  let raster = warpPerspective(source, quad, size.width, size.height);
  if (rotation) raster = rotate90(raster, rotation);

  const meta = {
    filter,
    skew: 0,
    deskewed: false,
    trimmed: false,
    textTrimmed: false,
    quad: quad.map((p) => ({ x: Math.round(p.x), y: Math.round(p.y) })),
  };

  // Text-adaptive crop: trim empty paper margins around the content. Archival
  // filters keep their fixed A4 · 300 DPI output contract, so they opt out.
  const maybeTextCrop = async () => {
    if (!opts.textCrop || isArchivalFilter(filter)) return;
    const tr = trimToContent(raster, typeof opts.textCrop === 'object' ? opts.textCrop : {});
    if (tr.trimmed) {
      raster = tr.raster;
      meta.textTrimmed = true;
      await stage('content');
    }
  };

  if (filter === 'original') {
    await maybeTextCrop();
    return { raster, filter, dpi: dpiForRaster(raster), meta };
  }

  // --- Residual black-border cleanup --------------------------------------
  if (opts.trimBorder !== false) {
    const before = raster.width * raster.height;
    raster = trimBlackBorders(raster);
    const whitened = whitenBorderResidue(raster);
    meta.trimmed = raster.width * raster.height < before * 0.999 || whitened > 0;
    await stage('trim');
  }

  // --- Archival filters output at 300 DPI (A4 long side = 3508 px) ---------
  if (!preview && isArchivalFilter(filter)) {
    raster = resizeToLongSide(raster, ARCHIVAL_LONG_SIDE, true);
    await stage('scale');
  }

  const autoDeskew = opts.autoDeskew !== false;
  const finishStraighten = async () => {
    if (!autoDeskew) return;
    const res = await straighten(raster, stage);
    raster = res.raster;
    meta.skew = res.skew;
    meta.deskewed = res.skew !== 0;
  };

  switch (filter) {
    case 'auto': {
      normalizeIllumination(raster, { strength: 1, whiteBalance: true });
      stretchContrast(raster, 0.008, 0.997);
      await stage('enhance');
      await finishStraighten();
      break;
    }
    case 'color': {
      normalizeIllumination(raster, { strength: 1, whiteBalance: true, satBoost: 0.3 });
      stretchContrast(raster, 0.006, 0.996, 0.97);
      saturate(raster, 1.06);
      await stage('enhance');
      await finishStraighten();
      break;
    }
    case 'gray': {
      normalizeIllumination(raster, { strength: 1, whiteBalance: false });
      toGrayscaleInPlace(raster);
      stretchContrast(raster, 0.006, 0.996);
      await stage('enhance');
      await finishStraighten();
      unsharpMask(raster, 0.45);
      break;
    }
    case 'bw': {
      normalizeIllumination(raster, { strength: 1, whiteBalance: false });
      toGrayscaleInPlace(raster);
      await stage('enhance');
      await finishStraighten();
      binarizeSauvola(raster, { k: 0.2 });
      await stage('binarize');
      const longSide = Math.max(raster.width, raster.height);
      despeckle(raster, Math.max(3, Math.round(6 * Math.pow(longSide / 2480, 2))));
      break;
    }
    case 'archival': {
      normalizeIllumination(raster, { strength: 1, whiteBalance: true });
      await finishStraighten();
      denoiseMedian(raster, 1);
      stretchContrast(raster, 0.004, 0.997);
      unsharpMask(raster, 0.55);
      if (!preview) raster = resizeToLongSide(raster, ARCHIVAL_LONG_SIDE, true); // re-pin to exactly 3508 after straighten trims
      await stage('enhance');
      break;
    }
    case 'archival_bw': {
      normalizeIllumination(raster, { strength: 1, whiteBalance: false });
      toGrayscaleInPlace(raster);
      await finishStraighten();
      binarizeSauvola(raster, { k: 0.2 });
      await stage('binarize');
      despeckle(raster, ARCHIVAL_MIN_SPECK);
      if (!preview) raster = resizeToLongSide(raster, ARCHIVAL_LONG_SIDE, true); // re-pin to exactly 3508 after straighten trims
      break;
    }
    default:
      break;
  }

  await maybeTextCrop();
  return { raster, filter, dpi: dpiForRaster(raster), meta };
}

export { detectQuad };