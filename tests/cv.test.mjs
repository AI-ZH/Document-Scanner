/**
 * Unit tests for the pure-JS CV layer (run with `npm test`, Node >= 20).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRaster, toGray, resizeRaster } from '../web/js/cv/image.js';
import {
  orderCorners, warpPerspective, quadOutputSize, rotate90, rotateArbitrary,
  trimUniformBorders, trimBlackBorders, whitenBorderResidue, quadArea, insetQuad,
  quadAspect, ASSUMED_FOCAL, PAPER_SIZES, paperSize, matchPaper, paperOutputSize,
  fitToSize, rotateInPlace,
} from '../web/js/cv/geometry.js';
import { detectQuad } from '../web/js/cv/detect.js';
import { estimateSkew } from '../web/js/cv/deskew.js';
import { normalizeIllumination, binarizeSauvola, despeckle } from '../web/js/cv/enhance.js';
import { processPage } from '../web/js/cv/pipeline.js';
import { detectContentBox, trimToContent } from '../web/js/cv/content.js';

function fillRect(r, x0, y0, w, h, [rr, gg, bb]) {
  for (let y = y0; y < y0 + h; y++) {
    for (let x = x0; x < x0 + w; x++) {
      if (x < 0 || y < 0 || x >= r.width || y >= r.height) continue;
      const p = (y * r.width + x) * 4;
      r.data[p] = rr; r.data[p + 1] = gg; r.data[p + 2] = bb; r.data[p + 3] = 255;
    }
  }
}

/** Draw a filled rotated quad (convex) with a given colour. */
function fillQuad(r, quad, color) {
  const xs = quad.map((p) => p.x), ys = quad.map((p) => p.y);
  const minX = Math.floor(Math.min(...xs)), maxX = Math.ceil(Math.max(...xs));
  const minY = Math.floor(Math.min(...ys)), maxY = Math.ceil(Math.max(...ys));
  const inside = (x, y) => {
    let sign = 0;
    for (let i = 0; i < 4; i++) {
      const a = quad[i], b = quad[(i + 1) % 4];
      const c = (b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x);
      if (Math.abs(c) < 1e-9) continue;
      const s = Math.sign(c);
      if (sign === 0) sign = s; else if (s !== sign) return false;
    }
    return true;
  };
  for (let y = minY; y <= maxY; y++) for (let x = minX; x <= maxX; x++) {
    if (inside(x + 0.5, y + 0.5)) fillRect(r, x, y, 1, 1, color);
  }
}

function makeDocPhoto(w = 800, h = 600, quad = null) {
  const r = createRaster(w, h, 42, 34, 28); // dark desk
  quad = quad || [{ x: 120, y: 80 }, { x: 690, y: 95 }, { x: 700, y: 520 }, { x: 100, y: 530 }];
  fillQuad(r, quad, [250, 249, 246]);
  // some "text" blocks inside the page
  for (let i = 0; i < 6; i++) {
    fillRect(r, 200, 170 + i * 42, 380 - i * 22, 10, [40, 40, 46]);
  }
  return { raster: r, quad };
}

test('orderCorners + quadArea', () => {
  const q = orderCorners([{ x: 10, y: 90 }, { x: 100, y: 10 }, { x: 12, y: 8 }, { x: 95, y: 99 }]);
  assert.deepEqual(q.map((p) => [p.x, p.y]), [[12, 8], [100, 10], [95, 99], [10, 90]]);
  assert.ok(Math.abs(quadArea(q) - 7415) < 8, `area ${quadArea(q)}`);
});

test('insetQuad shrinks equally', () => {
  const q = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }];
  const r = insetQuad(q, 0.01);
  assert.ok(Math.abs(r[0].x - 1) < 1e-6 && Math.abs(r[2].x - 99) < 1e-6);
});

test('warpPerspective identity keeps pixels; quad warp maps corners', () => {
  const src = createRaster(64, 48, 0, 0, 0);
  fillRect(src, 20, 10, 10, 12, [255, 0, 0]);
  const ident = [{ x: 0, y: 0 }, { x: 64, y: 0 }, { x: 64, y: 48 }, { x: 0, y: 48 }];
  const out = warpPerspective(src, ident, 64, 48);
  const p = (20 + 5 + (10 + 6) * 64) * 4;
  assert.equal(out.data[p], 255);
  assert.equal(out.data[p + 1], 0);

  // A page drawn as a quad comes back as a full rectangle.
  const { raster, quad } = makeDocPhoto();
  const size = quadOutputSize(quad);
  const warped = warpPerspective(raster, quad, size.width, size.height);
  const g = toGray(warped);
  // Corners of the output are paper (~250), not desk (~35).
  for (const [x, y] of [[2, 2], [size.width - 3, 2], [size.width - 3, size.height - 3], [2, size.height - 3]]) {
    assert.ok(g[y * size.width + x] > 220, `corner (${x},${y}) should be paper, got ${g[y * size.width + x]}`);
  }
});

test('rotate90 four times is identity; 1 step moves known pixel', () => {
  const r = createRaster(5, 3, 0, 0, 0);
  fillRect(r, 0, 0, 1, 1, [255, 255, 255]);
  let cur = r;
  for (let i = 0; i < 4; i++) cur = rotate90(cur, 1);
  assert.equal(cur.width, 5);
  assert.equal(cur.data[0], 255);
  const one = rotate90(r, 1);
  assert.equal(one.width, 3);
  assert.equal(one.height, 5);
  // (0,0) -> (h-1-y, x) = (2, 0)
  assert.equal(one.data[(0 * 3 + 2) * 4], 255);
});

test('rotateArbitrary + trimUniformBorders recovers dimensions and angle', () => {
  const r = createRaster(300, 200, 250, 250, 250);
  fillRect(r, 4, 4, 292, 192, [10, 10, 10]); // content reaches (almost) to the edges
  const rot = rotateArbitrary(r, 5);
  assert.ok(rot.width > 300);
  const trimmed = trimUniformBorders(rot, 100);
  // trimmed result = axis-aligned bbox of the rotated content
  const expW = 292 * Math.cos(Math.PI / 36) + 192 * Math.sin(Math.PI / 36);
  const expH = 292 * Math.sin(Math.PI / 36) + 192 * Math.cos(Math.PI / 36);
  assert.ok(Math.abs(trimmed.width - expW) <= 4, `width ${trimmed.width} vs ${expW.toFixed(1)}`);
  assert.ok(Math.abs(trimmed.height - expH) <= 4, `height ${trimmed.height} vs ${expH.toFixed(1)}`);
});

test('detectQuad finds the page corners within a few pixels', () => {
  const { raster, quad } = makeDocPhoto();
  const det = detectQuad(raster);
  assert.ok(det.source === 'quad' || det.source === 'bright', `source ${det.source}`);
  assert.ok(det.confidence > 0.4, `confidence ${det.confidence}`);
  for (let i = 0; i < 4; i++) {
    const dx = det.quad[i].x - quad[i].x, dy = det.quad[i].y - quad[i].y;
    assert.ok(Math.hypot(dx, dy) < 8, `corner ${i} off by ${Math.hypot(dx, dy).toFixed(1)}px`);
  }
});

test('detectQuad handles a dense table above a blank handwritten lower half', () => {
  // Regression for the real court-statistics photo: pale floor leaks into the
  // paper mask, while table rules and a cable create stronger edges than the
  // weak lower paper border.
  const W = 540, H = 720;
  const r = createRaster(W, H, 132, 88, 55);
  fillQuad(r, [
    { x: 0, y: 0 }, { x: 245, y: 0 }, { x: 178, y: 205 }, { x: 0, y: 318 },
  ], [202, 207, 205]);
  // Wood-grain-like broad stripes.
  for (let y = 0; y < H; y += 13) fillRect(r, 0, y, W, 2, [116, 76, 48]);

  const quad = [
    { x: 80, y: 210 }, { x: 493, y: 224 }, { x: 497, y: 505 }, { x: 59, y: 497 },
  ];
  fillQuad(r, quad, [239, 242, 241]);

  // Dense table occupying only the upper portion of the sheet.
  for (let y = 238; y <= 354; y += 12) fillRect(r, 92, y, 392, 2, [55, 58, 62]);
  for (let x = 92; x <= 484; x += 34) fillRect(r, x, 238, 2, 118, [55, 58, 62]);
  fillRect(r, 330, 226, 145, 12, [214, 190, 92]);
  // Sparse handwriting in the blank lower half.
  for (let i = 0; i < 7; i++) {
    fillRect(r, 150 + i * 38, 392 + (i % 3) * 24, 42, 2, [42, 45, 52]);
  }
  // Dark cable/background clutter outside the page.
  fillRect(r, 360, 168, 170, 7, [20, 20, 22]);
  fillRect(r, 500, 170, 8, 95, [20, 20, 22]);

  const det = detectQuad(r, { maxSide: 720 });
  assert.notEqual(det.source, 'full', `source=${det.source} conf=${det.confidence}`);
  assert.ok(det.confidence > 0.3, `confidence ${det.confidence}`);
  for (let i = 0; i < 4; i++) {
    const dx = det.quad[i].x - quad[i].x;
    const dy = det.quad[i].y - quad[i].y;
    assert.ok(Math.hypot(dx, dy) < 16,
      `corner ${i}: got (${det.quad[i].x.toFixed(1)},${det.quad[i].y.toFixed(1)}) expected (${quad[i].x},${quad[i].y})`);
  }
});

test('detectQuad ignores an inner table on a full-frame page', () => {
  const r = createRaster(600, 800, 252, 252, 252);
  // big black-bordered table with strong edges, touching nothing
  for (let y = 100; y <= 700; y += 40) fillRect(r, 60, y, 480, 3, [20, 20, 20]);
  fillRect(r, 60, 100, 3, 600, [20, 20, 20]);
  fillRect(r, 537, 100, 3, 600, [20, 20, 20]);
  for (let i = 0; i < 12; i++) fillRect(r, 80, 116 + i * 50, 300, 12, [40, 40, 40]);
  const det = detectQuad(r);
  assert.equal(det.source, 'full');
  assert.equal(det.quad[2].x, 600);
});

/** Deterministic pseudo-random generator for repeatable textures. */
function lcg(seed) { let s = seed >>> 0; return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; }; }

/**
 * Synthetic "hard scene": warm wood-grain desk, a pale strip on the right
 * touching the frame (bright-mask leak) and a near-white page that runs off
 * the left edge of the viewfinder.
 */
function makeHardScene(w = 600, h = 800) {
  const r = createRaster(w, h);
  const rnd = lcg(424242);
  const grainPhase = Array.from({ length: w }, () => rnd() * 6.28);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const streak = 0.5 + 0.5 * Math.sin(x * 0.11 + grainPhase[x] + Math.sin(y * 0.013 + x * 0.02) * 1.8);
      const fine = 0.5 + 0.5 * Math.sin(x * 0.45 + y * 0.06 + grainPhase[x] * 2);
      let v = 96 + 62 * streak + 16 * fine + 34 * (x / w) + 12 * (y / h);
      v = Math.max(30, Math.min(200, v + (rnd() - 0.5) * 8));
      const p = (y * w + x) * 4;
      r.data[p] = Math.min(255, v * 1.18);
      r.data[p + 1] = v * 0.9;
      r.data[p + 2] = v * 0.62;
      r.data[p + 3] = 255;
    }
  }
  for (let y = 260; y < 640; y++) {
    for (let x = w - 26; x < w; x++) {
      const p = (y * w + x) * 4;
      const n = (rnd() - 0.5) * 10;
      r.data[p] = 196 + n; r.data[p + 1] = 192 + n; r.data[p + 2] = 180 + n; r.data[p + 3] = 255;
    }
  }
  const quad = [
    { x: 78, y: 138 }, { x: 468, y: 118 }, { x: 540, y: 704 }, { x: -24, y: 690 },
  ];
  const inside = (x, y) => {
    let sign = 0;
    for (let i = 0; i < 4; i++) {
      const a = quad[i], b = quad[(i + 1) % 4];
      const c = (b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x);
      if (Math.abs(c) < 1e-9) continue;
      const s = Math.sign(c);
      if (sign === 0) sign = s; else if (s !== sign) return false;
    }
    return true;
  };
  for (let y = 80; y < 740; y++) {
    for (let x = 0; x < w; x++) {
      if (!inside(x + 0.5, y + 0.5)) continue;
      const t = (y - 120) / 580;
      const base = 246 - 22 * t + 8 * (0.5 - x / w);
      const p = (y * w + x) * 4;
      r.data[p] = Math.min(255, base - 2);
      r.data[p + 1] = Math.min(255, base + 1);
      r.data[p + 2] = Math.min(255, base + 3);
      r.data[p + 3] = 255;
    }
  }
  for (let row = 0; row < 9; row++) {
    const y = 230 + row * 46;
    const x0 = 130 - row * 6, len = 290 - row * 8;
    for (let x = x0; x < x0 + len; x++) {
      for (let dy = 0; dy < 2; dy++) {
        if (!inside(x, y + dy)) continue;
        const p = ((y + dy) * w + x) * 4;
        r.data[p] = 70; r.data[p + 1] = 70; r.data[p + 2] = 78;
      }
    }
    for (let cx = x0 + 40; cx < x0 + len; cx += 64) {
      for (let yy = y; yy < y + 40; yy++) {
        if (!inside(cx, yy)) continue;
        const p = (yy * w + cx) * 4;
        r.data[p] = 84; r.data[p + 1] = 84; r.data[p + 2] = 92;
      }
    }
  }
  for (let k = 0; k < 4; k++) {
    let sx = 150 + k * 26, sy = 600 - k * 18;
    for (let i = 0; i < 70; i++) {
      sx += 1; sy += Math.sin(i * 0.35 + k) * 1.6;
      for (let dy = 0; dy < 2; dy++) {
        const xx = Math.round(sx), yy = Math.round(sy + dy);
        if (!inside(xx, yy)) continue;
        const p = (yy * w + xx) * 4;
        r.data[p] = 42; r.data[p + 1] = 46; r.data[p + 2] = 62;
      }
    }
  }
  return { raster: r, quad };
}

test('detectQuad handles wood grain, pale-strip leak and a page running off-frame', () => {
  const { raster, quad } = makeHardScene();
  const det = detectQuad(raster);
  assert.ok(det.source === 'bright' || det.source === 'quad', `source ${det.source}`);
  assert.ok(det.confidence > 0.5, `confidence ${det.confidence}`);
  // Corner 3 lies outside the viewfinder: the detector extrapolates it along
  // the fitted paper edges instead of pinning it onto the frame border.
  const truth = quad;
  for (let i = 0; i < 4; i++) {
    const dx = det.quad[i].x - truth[i].x, dy = det.quad[i].y - truth[i].y;
    assert.ok(Math.hypot(dx, dy) < 10, `corner ${i} off by ${Math.hypot(dx, dy).toFixed(1)}px`);
  }
  // tiny scale must still work (live camera runs at ~320 px long side)
  const small = createRaster(240, 320);
  for (let y = 0; y < 320; y++) for (let x = 0; x < 240; x++) {
    const sx = Math.min(raster.width - 1, Math.floor((x * raster.width) / 240));
    const sy = Math.min(raster.height - 1, Math.floor((y * raster.height) / 320));
    const sp = (sy * raster.width + sx) * 4, dp = (y * 240 + x) * 4;
    for (let c = 0; c < 4; c++) small.data[dp + c] = raster.data[sp + c];
  }
  const det2 = detectQuad(small, { maxSide: 320 });
  assert.ok(det2.source !== 'full' && det2.confidence > 0.4, `small frame: ${det2.source} ${det2.confidence.toFixed(2)}`);
  // corners scale by 240/600 = 0.4
  for (let i = 0; i < 4; i++) {
    const ex = truth[i].x * 0.4, ey = truth[i].y * 0.4;
    assert.ok(Math.hypot(det2.quad[i].x - ex, det2.quad[i].y - ey) < 7,
      `small corner ${i} off by ${Math.hypot(det2.quad[i].x - ex, det2.quad[i].y - ey).toFixed(1)}px`);
  }
});

/**
 * From a real user photo: the sheet lies on a pale tiled floor that touches
 * the sheet along its left edge and runs off the bottom/left viewfinder, so
 * the bright blob merges paper and tile and the page is cut by the frame.
 */
function makeTileMergeScene(w = 640, h = 480) {
  const r = createRaster(w, h);
  const rnd = lcg(777);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const streak = 0.5 + 0.5 * Math.sin(x * 0.09 + Math.sin(y * 0.02 + x * 0.015) * 2.1);
      const v = Math.max(34, Math.min(150, 76 + 30 * streak + 14 * (y / h) + (rnd() - 0.5) * 7));
      const p = (y * w + x) * 4;
      r.data[p] = Math.min(255, v * 1.16); r.data[p + 1] = v * 0.86; r.data[p + 2] = v * 0.6; r.data[p + 3] = 255;
    }
  }
  const paper = [
    { x: 246, y: 138 }, { x: 598, y: 152 }, { x: 602, y: h + 4 }, { x: 208, y: h + 4 },
  ];
  const tile = [
    { x: -4, y: 236 }, { x: 238, y: 236 }, { x: 204, y: h + 4 }, { x: -4, y: h + 4 },
  ];
  const inside = (quad, x, y) => {
    let sign = 0;
    for (let i = 0; i < 4; i++) {
      const a = quad[i], b = quad[(i + 1) % 4];
      const c = (b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x);
      if (Math.abs(c) < 1e-9) continue;
      const s = Math.sign(c);
      if (sign === 0) sign = s; else if (s !== sign) return false;
    }
    return true;
  };
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const px = x + 0.5, py = y + 0.5;
      const p = (y * w + x) * 4;
      if (inside(tile, px, py)) {
        const n = (rnd() - 0.5) * 6;
        const base = 208 + 8 * (y / h) - 14 * (x / w) + n;
        r.data[p] = base; r.data[p + 1] = base + 1; r.data[p + 2] = base - 2;
      }
      if (inside(paper, px, py)) {
        const n = (rnd() - 0.5) * 5;
        const base = 243 - 12 * (y / h) + n;
        r.data[p] = base - 1; r.data[p + 1] = base + 1; r.data[p + 2] = base + 2;
      }
    }
  }
  // table rules + handwritten strokes on the sheet
  for (let row = 0; row < 6; row++) {
    const y = 190 + row * 46;
    for (let x = 250; x < 590; x++) {
      const yy = Math.round(y + (x - 250) * 0.03);
      if (!inside(paper, x + 0.5, yy + 0.5)) continue;
      for (let dy = 0; dy < 2; dy++) {
        const p = ((yy + dy) * w + x) * 4;
        r.data[p] = 72; r.data[p + 1] = 72; r.data[p + 2] = 78;
      }
    }
  }
  return { raster: r, quad: [{ x: 246, y: 138 }, { x: 598, y: 152 }, { x: 601, y: h }, { x: 207, y: h }] };
}

test('detectQuad isolates a sheet cut by the frame from a merged pale floor tile', () => {
  const { raster, quad } = makeTileMergeScene();
  const det = detectQuad(raster);
  assert.equal(det.source, 'bright', `source ${det.source}`);
  assert.ok(det.confidence > 0.85, `confidence ${det.confidence.toFixed(2)}`);
  for (let i = 0; i < 4; i++) {
    const err = Math.hypot(det.quad[i].x - quad[i].x, det.quad[i].y - quad[i].y);
    assert.ok(err < 14, `corner ${i} off by ${err.toFixed(1)}px (${JSON.stringify(det.quad[i])})`);
  }
  // live camera scale (288 px long side): the same crop must come out.
  const sw = 288, sh = 216;
  const small = createRaster(sw, sh);
  for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) {
    const sx = Math.min(raster.width - 1, Math.floor((x * raster.width) / sw));
    const sy = Math.min(raster.height - 1, Math.floor((y * raster.height) / sh));
    const sp = (sy * raster.width + sx) * 4, dp = (y * sw + x) * 4;
    for (let c = 0; c < 4; c++) small.data[dp + c] = raster.data[sp + c];
  }
  const det2 = detectQuad(small, { maxSide: 288 });
  assert.equal(det2.source, 'bright', `small source ${det2.source}`);
  assert.ok(det2.confidence > 0.85, `small confidence ${det2.confidence.toFixed(2)}`);
  const kx = sw / raster.width, ky = sh / raster.height;
  for (let i = 0; i < 4; i++) {
    const err = Math.hypot(det2.quad[i].x - quad[i].x * kx, det2.quad[i].y - quad[i].y * ky);
    assert.ok(err < 8, `small corner ${i} off by ${err.toFixed(1)}px`);
  }
});

test('estimateSkew recovers a synthetic skew angle', () => {
  // horizontal dark "text lines" then rotate the whole page clockwise.
  const r = createRaster(700, 900, 252, 252, 252);
  for (let line = 0; line < 14; line++) {
    const y = 120 + line * 48;
    for (let x = 90; x < 600; x += 26) fillRect(r, x, y, 17, 6, [25, 25, 25]);
  }
  const skewed = rotateArbitrary(r, 2.5);
  const angle = estimateSkew(skewed);
  assert.ok(Math.abs(angle + 2.5) < 0.35, `expected ≈ -2.5°, got ${angle}`);

  // straight page → ~0
  assert.equal(estimateSkew(r), 0);
});

test('trimBlackBorders + whitenBorderResidue clean page borders', () => {
  const r = createRaster(400, 500, 20, 20, 20);
  fillRect(r, 30, 30, 340, 440, [250, 250, 250]);
  fillRect(r, 60, 80, 200, 8, [30, 30, 30]);
  fillRect(r, 30, 470, 340, 8, [150, 150, 150]); // residual sliver touching bottom
  const cropped = trimBlackBorders(r);
  assert.ok(cropped.width <= 360 && cropped.height <= 460, `${cropped.width}x${cropped.height}`);
  const g = toGray(cropped);
  assert.ok(g[5 * cropped.width + 5] > 200);
  const n = whitenBorderResidue(cropped, { darkLevel: 170, haloLevel: 200 });
  assert.ok(n > 100 || n === 0); // sliver may already be cropped; function must not throw
});

test('normalizeIllumination flattens uneven lighting', () => {
  const w = 300, h = 300;
  const r = createRaster(w, h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      // paper brightness fades from 250 (left) to 130 (right) with a warm cast
      const v = 250 - (120 * x) / w;
      const p = (y * w + x) * 4;
      r.data[p] = v; r.data[p + 1] = v * 0.95; r.data[p + 2] = v * 0.85; r.data[p + 3] = 255;
    }
  }
  fillRect(r, 40, 60, 120, 10, [30, 30, 30]);
  fillRect(r, 40, 200, 120, 10, [30, 30, 30]);
  normalizeIllumination(r, { strength: 1, whiteBalance: true });
  const g = toGray(r);
  const lum = (x, y) => g[y * w + x];
  assert.ok(lum(150, 20) > 235 && lum(280, 20) > 235, `paper should be white: ${lum(150, 20)}, ${lum(280, 20)}`);
  assert.ok(lum(60, 64) < 110, `text should stay dark: ${lum(60, 64)}`);
});

test('normalizeIllumination whitens shaded paper but keeps a dark desk dark', () => {
  // An uncropped photo: dark wooden desk on the left, a sheet of paper on the
  // right whose lower-left corner falls into a deep shadow.
  const w = 400, h = 300;
  const r = createRaster(w, h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = (y * w + x) * 4;
      if (x < 100) { r.data[p] = 42; r.data[p + 1] = 32; r.data[p + 2] = 26; }
      else {
        // paper: bright at the top-right, dipping to ~95 in the bottom-left shadow
        const k = Math.min(1, (Math.hypot((x - 100) / 300, (y - 0) / 300)) / 1.3);
        const v = 70 + 180 * k;
        r.data[p] = v; r.data[p + 1] = v * 0.93; r.data[p + 2] = v * 0.86;
      }
      r.data[p + 3] = 255;
    }
  }
  normalizeIllumination(r, { strength: 1, whiteBalance: true });
  const g = toGray(r);
  let desk = 0, dn = 0;
  for (let y = 20; y < h - 20; y++) for (let x = 10; x < 80; x++) { desk += g[y * w + x]; dn++; }
  desk /= dn;
  assert.ok(desk < 90, `dark desk must stay dark, mean ${desk.toFixed(1)}`);
  assert.ok(g[10 * w + 250] > 235, `lit paper should be white: ${g[10 * w + 250]}`);
  assert.ok(g[280 * w + 120] > 215, `shaded paper corner should be lifted: ${g[280 * w + 120]}`);
});

test('binarizeSauvola + despeckle produce clean bilevel output', () => {
  const w = 240, h = 160;
  const r = createRaster(w, h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const v = 235 - (90 * x) / w;
    const p = (y * w + x) * 4;
    r.data[p] = r.data[p + 1] = r.data[p + 2] = v; r.data[p + 3] = 255;
  }
  fillRect(r, 30, 40, 10, 10, [20, 20, 20]);
  fillRect(r, 180, 90, 10, 10, [20, 20, 20]);
  fillRect(r, 100, 20, 1, 1, [40, 40, 40]); // dust speck
  binarizeSauvola(r, { k: 0.2 });
  const g = toGray(r);
  assert.ok(g[45 * w + 35] < 60, 'text dark');
  assert.ok(g[95 * w + 185] < 60, 'text dark on darker paper');
  assert.ok(g[10 * w + 10] > 200, 'background white');
  const removed = despeckle(r, 6);
  assert.equal(removed, 1);
  const g2 = toGray(r);
  assert.ok(g2[20 * w + 100] > 200, 'speck is whitened');
  assert.ok(g2[45 * w + 35] < 60, 'real text survives despeckle');
});

test('pipeline: original keeps raw warp, auto trims & stays small for preview', async () => {
  const { raster, quad } = makeDocPhoto(800, 600);
  const orig = await processPage(raster, { quad, filter: 'original' });
  assert.ok(orig.raster.width < 650 && orig.raster.height < 500);
  const prev = await processPage(raster, { quad, filter: 'auto', preview: true });
  assert.ok(Math.max(prev.raster.width, prev.raster.height) <= 422);
});

test('pipeline: rectified input skips the warp and keeps its geometry', async () => {
  // The editor reuses a cached, already-corrected bitmap between filter
  // changes; the pipeline must then not warp again.
  const r = createRaster(400, 560, 245, 245, 242);
  fillRect(r, 60, 80, 280, 20, [30, 30, 30]);
  const res = await processPage(r, { filter: 'auto', rectified: true });
  assert.equal(res.meta.quad[1].x, 400);
  assert.ok(Math.abs(res.raster.width - 400) <= 2, `width ${res.raster.width}`);
  assert.ok(Math.abs(res.raster.height - 560) <= 2, `height ${res.raster.height}`);
});

test('resizeRaster area-averaging keeps average colour', () => {
  const r = createRaster(100, 100, 10, 20, 30);
  fillRect(r, 0, 0, 50, 100, [200, 100, 0]);
  const small = resizeRaster(r, 10, 10);
  assert.equal(small.width, 10);
  const p = (5 * 10 + 2) * 4;
  assert.ok(Math.abs(small.data[p] - 200) < 6);
  const q = (5 * 10 + 8) * 4;
  assert.ok(Math.abs(small.data[q] - 10) < 6);
});

/** White page with a block of "text" lines made of small runs. */
function makeTextPage(w = 800, h = 1000) {
  const r = createRaster(w, h, 250, 250, 248);
  for (let row = 0; row < 12; row++) {
    const y = 300 + row * 26;
    for (let x = 200; x < 600; x += 58) fillRect(r, x, y, 44, 9, [30, 30, 36]);
  }
  return r;
}

test('content crop: finds the text block and trims the empty margins', () => {
  const r = makeTextPage(800, 1000);
  const box = detectContentBox(r);
  assert.ok(box, 'content box found');
  assert.ok(box.x >= 180 && box.x <= 212, `x ${box.x}`);
  assert.ok(box.y >= 280 && box.y <= 312, `y ${box.y}`);
  assert.ok(box.x + box.w <= 620 && box.x + box.w >= 588, `right ${box.x + box.w}`);
  assert.ok(box.y + box.h <= 640 && box.y + box.h >= 588, `bottom ${box.y + box.h}`);
  const res = trimToContent(r, { pad: 20 });
  assert.equal(res.trimmed, true);
  assert.ok(res.raster.width < 520 && res.raster.height < 430, `${res.raster.width}x${res.raster.height}`);
  assert.ok(res.raster.width > 380 && res.raster.height > 300);
});

test('content crop: a blank page and a full-width shadow band are not treated as content', () => {
  const blank = createRaster(600, 800, 248, 248, 246);
  assert.equal(detectContentBox(blank), null);
  assert.equal(trimToContent(blank).trimmed, false);

  const r = makeTextPage(800, 1000);
  fillRect(r, 0, 820, 800, 50, [120, 120, 124]); // dark band touching both sides
  const box = detectContentBox(r);
  assert.ok(box, 'box still found');
  assert.ok(box.y + box.h < 700, `band ignored (bottom ${box.y + box.h})`);
  assert.ok(box.x >= 180 && box.x + box.w <= 620, 'band does not widen the box');
});

test('content crop: a dark desk around an uncropped sheet is not content', () => {
  // Paper on a dark desk: the paper edge is a perfect trap for the content
  // detector (boundary contrast looks like ink and spans the whole frame).
  const r = createRaster(800, 1000, 44, 33, 27);
  fillRect(r, 120, 110, 560, 780, [248, 246, 240]); // sheet with wide margins
  for (let row = 0; row < 13; row++) {
    const y = 380 + row * 30;
    for (let x = 240; x < 560; x += 58) fillRect(r, x, y, 44, 10, [30, 30, 36]);
  }
  const box = detectContentBox(r);
  assert.ok(box, 'content box found');
  assert.ok(box.x >= 220 && box.x <= 252, `left ${box.x} (paper edge 120 must be ignored)`);
  assert.ok(box.x + box.w <= 584 && box.x + box.w >= 550, `right ${box.x + box.w} (text ends 574, paper edge 680)`);
  assert.ok(box.y >= 360 && box.y <= 392, `top ${box.y}`);
  assert.ok(box.y + box.h <= 762 && box.y + box.h >= 720, `bottom ${box.y + box.h} (ink ends 750, paper edge 890)`);
  const res = trimToContent(r, { pad: 20 });
  assert.equal(res.trimmed, true);
  assert.ok(res.raster.width < 400 && res.raster.height < 420, `${res.raster.width}x${res.raster.height}`);
});

test('pipeline: textCrop option trims margins around the content', async () => {
  const r = createRaster(800, 1000, 250, 250, 248);
  fillRect(r, 0, 0, 800, 8, [20, 20, 20]); // a thin dark frame around the page
  fillRect(r, 0, 992, 800, 8, [20, 20, 20]);
  fillRect(r, 0, 0, 8, 1000, [20, 20, 20]);
  fillRect(r, 792, 0, 8, 1000, [20, 20, 20]);
  for (let row = 0; row < 10; row++) {
    const y = 360 + row * 28;
    for (let x = 220; x < 580; x += 60) fillRect(r, x, y, 46, 10, [25, 25, 30]);
  }
  const stages = [];
  const off = await processPage(r, { filter: 'auto', textCrop: false }, (s) => { stages.push(s); });
  const on = await processPage(r, { filter: 'auto', textCrop: true }, (s) => { stages.push(s); });
  assert.equal(off.meta.textTrimmed, false);
  assert.equal(on.meta.textTrimmed, true);
  assert.ok(stages.includes('content'));
  assert.ok(on.raster.width < off.raster.width * 0.72, `${on.raster.width} vs ${off.raster.width}`);
  assert.ok(on.raster.height < off.raster.height * 0.55, `${on.raster.height} vs ${off.raster.height}`);
});

/* ------------------------------------------------- aspect under perspective */

// Project a flat W×H rectangle (centred on the optical axis, tilted about the
// horizontal axis by `tilt`°, rolled about the optical axis by `roll`°) through
// a pinhole camera at distance D with focal length f.
function projectPage(W, H, { tilt, roll = 0, D, f }) {
  const t = (tilt * Math.PI) / 180, r = (roll * Math.PI) / 180;
  const pts = [[-W / 2, -H / 2], [W / 2, -H / 2], [W / 2, H / 2], [-W / 2, H / 2]];
  const out = pts.map(([x, y]) => {
    // tilt about x (paper leans away), then roll about the camera axis (z)
    const y1 = y * Math.cos(t), z1 = y * Math.sin(t);
    const x2 = x * Math.cos(r) - y1 * Math.sin(r);
    const y2 = x * Math.sin(r) + y1 * Math.cos(r);
    const z = D + z1;
    return { x: f * x2 / z, y: f * y2 / z };
  });
  return out;
}

test('quadAspect recovers the true page aspect under keystone foreshortening', () => {
  const W = 3000, H = 4000, f = ASSUMED_FOCAL * H;
  let worst = 0;
  for (const [pw, ph] of [[210, 297], [297, 210]]) {
    const truth = pw / ph;
    for (const tilt of [20, 35, 50]) {
      for (const roll of [0, 12, -25]) {
        const q = projectPage(pw, ph, { tilt, roll, D: 600, f });
        // order to TL,TR,BR,BL in image space (y grows downward)
        const ordered = orderCorners(q.map((p) => ({ x: p.x + W / 2, y: p.y + H / 2 })));
        const got = quadAspect(ordered, W, H);
        const err = Math.abs(got - truth) / truth;
        worst = Math.max(worst, err);
        assert.ok(err < 0.08, `tilt ${tilt} roll ${roll} ${pw}x${ph}: got ${got.toFixed(3)} vs ${truth.toFixed(3)}`);
      }
    }
  }
  assert.ok(worst < 0.08, `worst error ${(worst * 100).toFixed(1)}%`);
});

test('quadOutputSize uses the rectified aspect (real keystoned photo case)', () => {
  // A4 sheet seen from above at an angle: near edge is much wider than the
  // far edge. The old max-of-opposite-edges rule returned 853×943 (0.904);
  // the page is 0.707, so the rectified text came out ~22% too narrow.
  const quad = [{ x: 290, y: 358 }, { x: 905, y: 471 }, { x: 1009, y: 1373 }, { x: 160, y: 1292 }];
  const size = quadOutputSize(quad, 4200, 1338, 1584);
  const ratio = size.width / size.height;
  assert.ok(Math.abs(ratio - 0.707) < 0.05, `aspect ${ratio.toFixed(3)} (${size.width}x${size.height})`);
  assert.ok(Math.max(size.width, size.height) === 943, 'long side keeps the measured resolution');
});

test('quadOutputSize: full-frame quad matches the photo aspect; legacy call unchanged', () => {
  const full = [{ x: 0, y: 0 }, { x: 3000, y: 0 }, { x: 3000, y: 4000 }, { x: 0, y: 4000 }];
  const s = quadOutputSize(full, 4200, 3000, 4000);
  assert.deepEqual(s, { width: 3000, height: 4000 });
  // Without photo dimensions the previous heuristic still applies.
  assert.deepEqual(quadOutputSize(full, 4200), { width: 3000, height: 4000 });
  // maxSide still caps the long side.
  const capped = quadOutputSize(full, 1000, 3000, 4000);
  assert.deepEqual(capped, { width: 750, height: 1000 });
  // Degenerate quad (zero area) must not throw or produce NaN.
  const deg = [{ x: 5, y: 5 }, { x: 5, y: 5 }, { x: 5, y: 5 }, { x: 5, y: 5 }];
  const d = quadOutputSize(deg, 4200, 1000, 1000);
  assert.ok(d.width >= 2 && d.height >= 2 && Number.isFinite(d.width) && Number.isFinite(d.height));
});


/* ------------------------------------------------------- paper size (v2.5) */

test('matchPaper: A4/A3/A5 share the A-series ratio, Letter/Legal recognised, others rejected', () => {
  assert.equal(matchPaper(210 / 297), 'a4');
  assert.equal(matchPaper(297 / 210), 'a4');            // landscape input
  assert.equal(matchPaper(297 / 420), 'a4');            // A3 → A4 cluster
  assert.equal(matchPaper(148 / 210), 'a4');            // A5 → A4 cluster
  assert.equal(matchPaper(215.9 / 279.4), 'letter');
  assert.equal(matchPaper(215.9 / 355.6), 'legal');
  // Camera-native ratios must NOT be snapped by accident.
  assert.equal(matchPaper(0.75), null);                 // 3:4 photo
  assert.equal(matchPaper(0.8), null);                  // 4:5 photo
  assert.equal(matchPaper(0.96), null);                 // photo of a form, keystone-ish
  assert.equal(matchPaper(0.647), null);
  assert.equal(matchPaper(NaN), null);
  assert.equal(matchPaper(0), null);
  assert.equal(matchPaper(-1), null);
  assert.equal(paperSize('a4').long, 297);
  assert.equal(paperSize('auto'), null);
  assert.equal(paperSize('nope'), null);
});

test('paperOutputSize / quadOutputSize: exact standard pixel sizes and round DPI', () => {
  // A4 at 300 DPI and 200 DPI are the canonical numbers.
  assert.deepEqual(paperOutputSize('a4', 3508), { width: 2480, height: 3508, dpi: 300 });
  assert.deepEqual(paperOutputSize('a4', 2341), { width: 1654, height: 2339, dpi: 200 });
  assert.deepEqual(paperOutputSize('a4', 2480, true), { width: 2479, height: 1753, dpi: 212 });
  assert.equal(paperOutputSize('auto', 2000), null);
  // Free-aspect call (no paper) is untouched.
  const quad = [{ x: 0, y: 0 }, { x: 3000, y: 0 }, { x: 3000, y: 4000 }, { x: 0, y: 4000 }];
  const free = quadOutputSize(quad, 4200, 3000, 4000);
  assert.equal(free.width / free.height, 0.75);
  // Paper-locked: snapped to 210:297 regardless of the 0.75 measured aspect.
  const locked = quadOutputSize(quad, 4200, 3000, 4000, 'a4');
  assert.deepEqual(locked, { width: 2828, height: 3999 });
  assert.ok(Math.abs(locked.width / locked.height - 210 / 297) < 0.0005);
  // maxSide still caps the preview raster.
  const prev = quadOutputSize(quad, 820, 3000, 4000, 'a4');
  assert.ok(Math.max(prev.width, prev.height) <= 830, `${prev.width}x${prev.height}`);
  assert.ok(Math.abs(prev.width / prev.height - 210 / 297) < 0.004);
  // Unknown id falls back to free aspect.
  assert.deepEqual(quadOutputSize(quad, 4200, 3000, 4000, 'auto'), free);
});

test('fitToSize crops/pads to exact dims without scaling; rotateInPlace keeps dims', () => {
  const r = createRaster(100, 80, 250, 250, 250);
  fillRect(r, 10, 10, 20, 20, [10, 10, 10]);
  const out = fitToSize(r, 96, 96);
  assert.equal(out.width, 96); assert.equal(out.height, 96);
  // pixel (10..29, 10..29) of the source → shifted by dx=-2, dy=+8
  const p = ((20 + 8) * 96 + (20 - 2)) * 4;
  assert.ok(out.data[p] < 40, 'content kept (centre crop/pad, no resample)');
  const same = fitToSize(r, 100, 80);
  assert.equal(same, r);
  const rot = rotateInPlace(r, 2);
  assert.equal(rot.width, 100); assert.equal(rot.height, 80);
});

test('pipeline: paper lock snaps to A4 pixel grid and disables text crop', async () => {
  // Sheet-shaped source 800×1000 (0.8 aspect — NOT A4-like), text block in the middle.
  const r = createRaster(800, 1000, 250, 250, 248);
  fillRect(r, 0, 0, 800, 6, [20, 20, 20]);
  fillRect(r, 0, 994, 800, 6, [20, 20, 20]);
  fillRect(r, 0, 0, 6, 1000, [20, 20, 20]);
  fillRect(r, 794, 0, 6, 1000, [20, 20, 20]);
  for (let row = 0; row < 10; row++) {
    const y = 380 + row * 26;
    for (let x = 240; x < 560; x += 60) fillRect(r, x, y, 46, 10, [25, 25, 30]);
  }
  const free = await processPage(r, { filter: 'auto', textCrop: false });
  assert.equal(free.meta.paper, '');
  assert.ok(Math.abs(free.raster.width / free.raster.height - 0.8) < 0.005, `${free.raster.width}x${free.raster.height}`);
  // paper: 'auto' with no quad → no snapping (full frame keeps the camera aspect)
  const auto = await processPage(r, { filter: 'auto', textCrop: true, paper: 'auto' });
  assert.equal(auto.meta.paper, '');
  assert.equal(auto.meta.textTrimmed, true, 'auto without a quad behaves exactly like before');
  // Explicit A4: exact A4 ratio, text crop skipped, dpi derived from 297 mm.
  const a4 = await processPage(r, { filter: 'auto', textCrop: true, paper: 'a4' });
  assert.equal(a4.meta.paper, 'a4');
  assert.equal(a4.meta.textTrimmed, false);
  assert.ok(Math.abs(a4.raster.width / a4.raster.height - 210 / 297) < 0.002, `${a4.raster.width}x${a4.raster.height}`);
  const dpi = Math.round(a4.dpi);
  assert.ok(dpi >= 30 && Math.abs(a4.dpi - dpi) < 0.5, `dpi ${a4.dpi}`);
  assert.ok(Math.abs(Math.max(a4.raster.width, a4.raster.height) - dpi * 297 / 25.4) <= 1);
  // original filter also respects paper
  const orig = await processPage(r, { filter: 'original', paper: 'a4', textCrop: true });
  assert.equal(orig.meta.paper, 'a4');
  assert.ok(Math.abs(orig.raster.width / orig.raster.height - 210 / 297) < 0.002);
  // non-square paper in landscape mode swaps dims
  const land = await processPage(r, { filter: 'auto', paper: 'a4', rotation: 1 });
  assert.ok(land.raster.width > land.raster.height, `${land.raster.width}x${land.raster.height}`);
  assert.ok(Math.abs(land.raster.width / land.raster.height - 297 / 210) < 0.002);
  // unknown id → free aspect
  assert.equal(PAPER_SIZES.a4.short, 210);
});
