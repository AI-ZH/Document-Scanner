import test from 'node:test';
import assert from 'node:assert/strict';
import { decideCrop, repairQuad, quadDeviation } from '../web/js/core/crop-decision.js';

const W = 1200, H = 900;

function quad(x0, y0, x1, y1) {
  return [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
}

test('crop-decision: a quad slightly past the frame is repaired, not dropped', () => {
  // 20 px outside on every side: happens whenever the page is framed tight.
  const q = quad(-20, -20, W + 20, H + 20);
  const fixed = repairQuad(q, W, H);
  assert.ok(fixed, 'quad must survive repair');
  assert.equal(fixed.repaired, true);
  for (const p of fixed.quad) {
    assert.ok(p.x >= 0 && p.x <= W && p.y >= 0 && p.y <= H, `corner inside: ${p.x},${p.y}`);
  }

  const d = decideCrop({ still: { quad: q, confidence: 0.8 }, live: null, width: W, height: H });
  assert.ok(d.quad, 'decided crop must exist');
  assert.equal(d.source, 'still');
});

test('crop-decision: a quad entirely outside the frame is rejected', () => {
  const q = quad(W + 300, H + 300, W + 900, H + 800);
  assert.equal(repairQuad(q, W, H), null);
  const d = decideCrop({ still: { quad: q, confidence: 0.9 }, live: null, width: W, height: H });
  assert.equal(d.quad, null);
  assert.equal(d.suspect, true);
  assert.equal(d.source, 'none');
});

test('crop-decision: agreeing still and live quads use the still refinement', () => {
  const live = quad(120, 90, 1080, 810);
  const still = quad(126, 96, 1074, 804);
  const d = decideCrop({
    still: { quad: still, confidence: 0.7 },
    live: { quad: live, confidence: 0.6 },
    width: W, height: H,
  });
  assert.equal(d.source, 'still');
  assert.equal(d.suspect, false);
  assert.deepEqual(d.quad, still);
  assert.ok(d.deviation < 0.045);
});

test('crop-decision: a conflicting still quad never overrides the framed box', () => {
  const live = quad(100, 80, 1100, 820);
  const still = quad(400, 300, 800, 600); // detector locked onto an inner table
  const d = decideCrop({
    still: { quad: still, confidence: 0.6 },
    live: { quad: live, confidence: 0.5 },
    width: W, height: H,
  });
  assert.equal(d.source, 'live');
  assert.deepEqual(d.quad, live);
  assert.equal(d.suspect, true, 'disagreement is surfaced, not hidden');
  assert.ok(d.reasons.includes('live-still-disagreement'));
});

test('crop-decision: a single usable source is used and the missing one flagged', () => {
  const live = quad(100, 80, 1100, 820);
  const onlyLive = decideCrop({ still: null, live: { quad: live, confidence: 0.5 }, width: W, height: H });
  assert.equal(onlyLive.source, 'live');
  assert.equal(onlyLive.suspect, false);

  const still = quad(100, 80, 1100, 820);
  const onlyStill = decideCrop({ still: { quad: still, confidence: 0.5 }, live: null, width: W, height: H });
  assert.equal(onlyStill.source, 'still');
  assert.equal(onlyStill.suspect, false);
});

test('crop-decision: no usable quad is reported as a suspect full page', () => {
  const d = decideCrop({ still: null, live: null, width: W, height: H });
  assert.equal(d.quad, null);
  assert.equal(d.suspect, true);
  assert.ok(d.reasons.includes('no-usable-quad'));
});

test('crop-decision: degenerate quads (collapsed side, tiny area) are rejected', () => {
  const sliver = [{ x: 100, y: 100 }, { x: 101, y: 100 }, { x: 101, y: 800 }, { x: 100, y: 800 }];
  assert.equal(repairQuad(sliver, W, H), null);
  const tiny = quad(10, 10, 40, 30);
  assert.equal(repairQuad(tiny, W, H), null);
});

test('crop-decision: deviation is measured on matching corner order', () => {
  const a = quad(0, 0, 100, 0) && [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }];
  const b = [{ x: 0, y: 100 }, { x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }];
  const dev = quadDeviation(a, b, 100, 100);
  assert.equal(dev, 0);
  assert.equal(quadDeviation(a, a, 100, 100), 0);
});