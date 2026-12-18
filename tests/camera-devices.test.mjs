import test from 'node:test';
import assert from 'node:assert/strict';
import { isLikelyFrontLabel, hasWideLabel, rankLensCandidates } from '../web/js/core/camera-devices.js';

test('classifies common front and ultra-wide labels', () => {
  assert.equal(isLikelyFrontLabel('camera2 1, facing front'), true);
  assert.equal(isLikelyFrontLabel('前置摄像头'), true);
  assert.equal(isLikelyFrontLabel('camera2 0, facing back'), false);
  assert.equal(hasWideLabel('0.5x ultra wide'), true);
  assert.equal(hasWideLabel('超广角'), true);
});

test('ranks labelled wide rear cameras first and drops front cameras', () => {
  const devs = [
    { kind: 'videoinput', deviceId: 'main', label: 'back main' },
    { kind: 'videoinput', deviceId: 'front', label: 'facing front' },
    { kind: 'videoinput', deviceId: 'uw', label: 'ultra wide' },
    { kind: 'audioinput', deviceId: 'mic', label: '' },
  ];
  const ranked = rankLensCandidates(devs, 'main');
  assert.deepEqual(ranked.map((d) => d.deviceId), ['uw']);
});

test('keeps unlabelled devices when the WebView hides labels', () => {
  const devs = [
    { kind: 'videoinput', deviceId: 'a', label: '' },
    { kind: 'videoinput', deviceId: 'b', label: '' },
  ];
  assert.equal(rankLensCandidates(devs, 'a').length, 1);
});
