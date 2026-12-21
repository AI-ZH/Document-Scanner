import test from 'node:test';
import assert from 'node:assert/strict';
import { decideCrop, repairQuad, quadDeviation } from '../web/js/core/crop-decision.js';

const W = 1200, H = 900;

function quad(x0, y0, x1, y1) {
  return [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
}

test('crop-decision: a quad slightly past the frame is repaired, not dropped', () => {
  // 20 px outside left/right: happens whenever the page is framed tight.
  const q = quad(-20, 90, W + 20, 810);
  const fixed = repairQuad(q, W, H);
  assert.ok(fixed, 'quad must survive repair');
  assert.equal(fixed.repaired, true);
  for (const p of fixed.quad) {
    assert.ok(p.x >= 0 && p.x <= W && p.y >= 0 && p.y <= H, `corner inside: ${p.x},${p.y}`);
  }

  const d = decideCrop({ still: { quad: q, confidence: 0.8 }, live: null, width: W, height: H });
  assert.ok(d.quad, 'decided crop must exist');
  assert.equal(d.source, 'still');
  assert.equal(d.suspect, true, 'a repaired quad still invites a glance');
});

test('crop-decision: a quad covering the whole frame is not a crop', () => {
  // A live/leaked bright region often clamps down to the frame rectangle.
  const whole = quad(0, 0, W, H);
  assert.equal(decideCrop({ still: { quad: whole, confidence: 0.9 }, live: null, width: W, height: H }).quad, null);
  // ...and it must not beat a real still quad either.
  const paper = quad(200, 120, 1000, 780);
  const d = decideCrop({
    still: { quad: paper, confidence: 0.78 },
    live: { quad: whole, confidence: 0.86 },
    width: W, height: H,
  });
  assert.equal(d.source, 'still');
  assert.deepEqual(d.quad, paper);
  assert.equal(d.suspect, false);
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

test('crop-decision: a confident still quad wins over a conflicting live box', () => {
  // Real scene: still sees the sheet at 760 px (conf 0.79); the smoothed live
  // box lags a few percent behind. The still quad is the correct crop.
  const live = quad(100, 80, 1100, 820);
  const still = quad(140, 110, 1060, 760);
  const d = decideCrop({
    still: { quad: still, confidence: 0.79 },
    live: { quad: live, confidence: 0.84 },
    width: W, height: H,
  });
  assert.equal(d.source, 'still');
  assert.deepEqual(d.quad, still);
  assert.equal(d.suspect, false);
  assert.ok(d.reasons.includes('live-still-disagreement'));
});

test('crop-decision: a weak still quad yields to a clearly better live box (flagged)', () => {
  const live = quad(100, 80, 1100, 820);
  const still = quad(400, 300, 800, 600); // detector locked onto an inner table
  const d = decideCrop({
    still: { quad: still, confidence: 0.42 },
    live: { quad: live, confidence: 0.7 },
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
  const onlyStill = decideCrop({ still: { quad: still, confidence: 0.6 }, live: null, width: W, height: H });
  assert.equal(onlyStill.source, 'still');
  assert.equal(onlyStill.suspect, false);

  // A faint live-only box (no still result) asks for a quick review.
  const faintLive = decideCrop({ still: null, live: { quad: live, confidence: 0.3 }, width: W, height: H });
  assert.equal(faintLive.source, 'live');
  assert.equal(faintLive.suspect, true);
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