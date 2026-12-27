/**
 * Unit tests for automatic page-orientation detection (web/js/cv/orient.js).
 * Synthetic rasters only — real-photo coverage lives in the Playwright E2E run.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRaster } from '../web/js/cv/image.js';
import { rotate90 } from '../web/js/cv/geometry.js';
import { detectOrientation, ORIENT_APPLY_CONFIDENCE } from '../web/js/cv/orient.js';

function fillRect(r, x0, y0, w, h, v) {
  for (let y = Math.max(0, y0); y < Math.min(r.height, y0 + h); y++) {
    for (let x = Math.max(0, x0); x < Math.min(r.width, x0 + w); x++) {
      const p = (y * r.width + x) * 4;
      r.data[p] = v; r.data[p + 1] = v; r.data[p + 2] = v; r.data[p + 3] = 255;
    }
  }
}

/** Draw a text page: left-aligned lines with a ragged right edge. */
function makeTextPage({ w = 600, h = 850, centered = false } = {}) {
  const r = createRaster(w, h, 250, 250, 250);
  const left = Math.round(w * 0.12);
  let y = Math.round(h * 0.1);
  const lineH = 14, gap = 22;
  const widths = [0.62, 0.78, 0.7, 0.85, 0.6, 0.8, 0.66, 0.9, 0.58, 0.74, 0.68, 0.52];
  for (let i = 0; i < widths.length && y + lineH < h - 40; i++) {
    const len = Math.round(w * 0.76 * widths[i]);
    const x0 = centered ? Math.round((w - len) / 2) : left;
    // words: dark blocks separated by small gaps
    let x = x0;
    const end = x0 + len;
    while (x < end) {
      const bw = Math.min(end - x, 18 + ((i * 7 + x) % 22));
      fillRect(r, x, y, bw, lineH, 28);
      x += bw + 7;
    }
    y += lineH + gap;
  }
  return r;
}

test('detectOrientation: left-aligned text page is recognised in all 4 orientations', () => {
  const base = makeTextPage();
  for (let k = 0; k < 4; k++) {
    const img = k === 0 ? base : rotate90(base, k); // clockwise k quarter turns
    const expected = (4 - k) % 4;
    const res = detectOrientation(img);
    assert.equal(res.turns, expected, `rotated ${k * 90}°: expected ${expected} turns, got ${JSON.stringify(res)}`);
    assert.ok(res.confidence >= ORIENT_APPLY_CONFIDENCE, `confidence ${res.confidence} too low for ${k * 90}°`);
  }
});

test('detectOrientation: upright page needs no rotation (turns = 0)', () => {
  const res = detectOrientation(makeTextPage());
  assert.equal(res.turns, 0);
  assert.equal(res.axis, 'h');
});

test('detectOrientation: centred text has no margin signal → stays conservative (no risky flip)', () => {
  const base = makeTextPage({ centered: true });
  for (let k = 0; k < 4; k++) {
    const img = k === 0 ? base : rotate90(base, k);
    const res = detectOrientation(img);
    assert.equal(res.turns, 0, `centred page rotated ${k * 90}° must not be forced: ${JSON.stringify(res)}`);
    assert.ok(res.confidence < ORIENT_APPLY_CONFIDENCE);
  }
});

test('detectOrientation: blank / tiny rasters return 0 with zero confidence', () => {
  assert.deepEqual(detectOrientation(createRaster(400, 560)), { turns: 0, confidence: 0, axis: null, ratio: 0 });
  assert.deepEqual(detectOrientation(createRaster(20, 20, 0, 0, 0)), { turns: 0, confidence: 0, axis: null, ratio: 0 });
  assert.equal(detectOrientation(null).turns, 0);
});

test('detectOrientation: tolerance to a slightly skewed page', () => {
  // Build a page then shear it: text lines remain left-aligned in the skewed view.
  const base = makeTextPage({ w: 600, h: 850 });
  const skew = createRaster(620, 870, 250, 250, 250);
  // simple shear: row y of source drawn at x-offset 0.02*(y-400) (the software edge fit handles skew)
  for (let y = 0; y < base.height; y++) {
    const off = Math.round((y - base.height / 2) * 0.035);
    for (let x = 0; x < base.width; x++) {
      const sp = (y * base.width + x) * 4;
      const v = base.data[sp];
      const tx = x + off + 10, ty = y + 10;
      if (v < 128 && tx >= 0 && tx < skew.width) {
        const dp = (ty * skew.width + tx) * 4;
        skew.data[dp] = 28; skew.data[dp + 1] = 28; skew.data[dp + 2] = 28; skew.data[dp + 3] = 255;
      }
    }
  }
  const res = detectOrientation(skew);
  assert.equal(res.turns, 0, `skewed upright page should stay as is: ${JSON.stringify(res)}`);
});