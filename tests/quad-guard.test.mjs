import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateQuad, quadMaxDeviation, isMarginalQuad } from '../web/js/core/quad-guard.js';

const W = 1000, H = 1400;
const page = [
  { x: 180, y: 260 }, { x: 820, y: 220 },
  { x: 880, y: 1180 }, { x: 130, y: 1210 },
];

test('accepts a normal perspective page quad and orders it', () => {
  const shuffled = [page[2], page[0], page[3], page[1]];
  const r = evaluateQuad(shuffled, W, H);
  assert.equal(r.ok, true, r.reasons.join(','));
  assert.ok(r.areaRatio > 0.25);
  assert.equal(r.quad.length, 4);
});

test('rejects a quad extrapolated far outside the frame', () => {
  const bad = [
    { x: -500, y: -300 }, { x: 1500, y: -260 },
    { x: 1600, y: 1500 }, { x: -600, y: 1600 },
  ];
  const r = evaluateQuad(bad, W, H);
  assert.equal(r.ok, false);
  assert.ok(r.reasons.includes('too-far-outside'));
});

test('rejects a tiny table-edge false positive', () => {
  const tiny = [
    { x: 10, y: 700 }, { x: 990, y: 710 },
    { x: 990, y: 724 }, { x: 10, y: 714 },
  ];
  const r = evaluateQuad(tiny, W, H);
  assert.equal(r.ok, false);
  assert.ok(r.reasons.some((x) => x === 'too-small' || x === 'degenerate-side'));
});

test('rejects nearly collinear / degenerate points', () => {
  const line = [
    { x: 100, y: 700 }, { x: 900, y: 702 },
    { x: 900, y: 704 }, { x: 100, y: 701 },
  ];
  const r = evaluateQuad(line, W, H);
  assert.equal(r.ok, false);
  assert.ok(r.reasons.some((x) => x === 'too-small' || x === 'degenerate-side' || x === 'implausible-angle'));
});

test('allows a corner slightly beyond the frame for edge-touching paper', () => {
  const touching = page.map((p) => ({ ...p }));
  touching[2].x = W + 40; // 4% outside
  const r = evaluateQuad(touching, W, H);
  assert.equal(r.ok, true, r.reasons.join(','));
});

test('marks low coverage / weak confidence as marginal but usable', () => {
  const far = [
    { x: 330, y: 470 }, { x: 700, y: 470 },
    { x: 700, y: 950 }, { x: 330, y: 950 },
  ];
  const r = evaluateQuad(far, W, H);
  assert.equal(r.ok, true);
  assert.equal(isMarginalQuad(r, 0.3), true);
  assert.equal(isMarginalQuad(r, 0.9), true); // small coverage itself is marginal
});

test('quad deviation is normalized by image diagonal', () => {
  assert.equal(quadMaxDeviation(page, page, W, H), 0);
  const shifted = page.map((p) => ({ x: p.x + 100, y: p.y }));
  assert.ok(Math.abs(quadMaxDeviation(shifted, page, W, H) - 100 / Math.hypot(W, H)) < 1e-9);
  assert.equal(quadMaxDeviation(null, page, W, H), Infinity);
});
