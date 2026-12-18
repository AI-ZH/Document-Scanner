import test from 'node:test';
import assert from 'node:assert/strict';
import { buildZoomStops, DIGITAL_STOPS } from '../web/js/core/zoom.js';

test('hardware zoom range that already includes 0.5× exposes a 0.5× stop', () => {
  const p = buildZoomStops({ min: 0.5, max: 10, step: 0.1 }, false);
  assert.equal(p.mode, 'hw');
  assert.deepEqual(p.stops, [0.5, 1, 2, 3, 5]);
  assert.equal(p.zoomMin, 0.5);
  assert.equal(p.zoomMax, 5);
});

test('non-standard sub-1× minimum gets its own rounded stop', () => {
  const p = buildZoomStops({ min: 0.6, max: 6 }, false);
  assert.deepEqual(p.stops, [0.6, 1, 2, 3, 5]);
});

test('hardware stops are clipped to the camera range', () => {
  assert.deepEqual(buildZoomStops({ min: 1, max: 4 }, false).stops, [1, 2, 3]);
  assert.deepEqual(buildZoomStops({ min: 1, max: 2.4 }, false).stops, [1, 2]);
});

test('a discovered ultra-wide lens adds a 0.5× stop in both modes', () => {
  assert.deepEqual(buildZoomStops({ min: 1, max: 8 }, true).stops, [0.5, 1, 2, 3, 5]);
  assert.deepEqual(buildZoomStops(null, true).stops, [0.5, 1, 2, 3, 5]);
  assert.deepEqual(buildZoomStops(null, false).stops, DIGITAL_STOPS);
});
