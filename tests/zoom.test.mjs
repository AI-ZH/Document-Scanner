import test from 'node:test';
import assert from 'node:assert/strict';
import { buildZoomStops, sliderRange, DIGITAL_STOPS } from '../web/js/core/zoom.js';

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

test('continuous slider range follows the lens configuration', () => {
  assert.deepEqual(sliderRange(buildZoomStops(null, false), false), { min: 1, max: 5 });
  assert.deepEqual(sliderRange(buildZoomStops({ min: 1, max: 8 }, false), false), { min: 1, max: 5 });
  // separate ultra-wide lens: slider starts at the discrete 0.5× position
  assert.deepEqual(sliderRange(buildZoomStops({ min: 1, max: 8 }, true), true), { min: 0.5, max: 5 });
  // native sub-1× HAL zoom: slider starts at the reported minimum
  assert.deepEqual(sliderRange(buildZoomStops({ min: 0.6, max: 6 }, false), false), { min: 0.6, max: 5 });
});
