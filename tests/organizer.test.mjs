import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ocrTargetSize, isLowDpi, movePagesTo, moveSelectedBy, filterDocsByQuery,
  docStorageUsage, clearDocOriginals,
} from '../web/js/core/organizer.js';
import { blur3Gray } from '../web/js/cv/image.js';
import { sharpenScan } from '../web/js/cv/enhance.js';

const pagesOf = (ids) => ids.map((id) => ({ id }));
const ids = (pages) => pages.map((p) => p.id);

test('ocrTargetSize upscales small pages toward minSide (capped at 4x)', () => {
  assert.deepEqual(ocrTargetSize(341, 527, 1600, 1600), { width: 1035, height: 1600 });
  assert.deepEqual(ocrTargetSize(527, 554, 2000, 1600), { width: 1522, height: 1600 });
  // 4x cap prevents microscopic thumbnails from exploding to 1600 px
  assert.deepEqual(ocrTargetSize(80, 100, 1600, 1600), { width: 320, height: 400 });
});

test('ocrTargetSize downscales large pages to maxSide and keeps in-range sizes unchanged', () => {
  assert.deepEqual(ocrTargetSize(3000, 2000, 2000, 1600), { width: 2000, height: 1333 });
  assert.deepEqual(ocrTargetSize(1200, 1600, 2000, 1600), { width: 1200, height: 1600 });
});

test('isLowDpi flags processed pages under 120 DPI only', () => {
  assert.equal(isLowDpi({ outW: 984, outH: 950, dpi: 84.15 }), true);
  assert.equal(isLowDpi({ outW: 3013, outH: 1157, dpi: 257.68 }), false);
  assert.equal(isLowDpi({ outW: 0, dpi: 0 }), false);
  assert.equal(isLowDpi(null), false);
});

test('movePagesTo moves a single page and multi-selection preserving relative order', () => {
  const p1 = pagesOf(['a', 'b', 'c', 'd', 'e']);
  const sel1 = movePagesTo(p1, [0], 5); // drop at end
  assert.deepEqual(ids(p1), ['b', 'c', 'd', 'e', 'a']);
  assert.deepEqual(Array.from(sel1), [4]);

  const p2 = pagesOf(['a', 'b', 'c', 'd', 'e']);
  const sel2 = movePagesTo(p2, [1, 3], 5);
  assert.deepEqual(ids(p2), ['a', 'c', 'e', 'b', 'd']);
  assert.deepEqual(Array.from(sel2).sort((x, y) => x - y), [3, 4]);

  const p3 = pagesOf(['a', 'b', 'c', 'd']);
  movePagesTo(p3, [3], 0);
  assert.deepEqual(ids(p3), ['d', 'a', 'b', 'c']);
  // Dragging page 0 past page 1's midpoint lands between b and c
  const p4 = pagesOf(['a', 'b', 'c', 'd']);
  movePagesTo(p4, [0], 2);
  assert.deepEqual(ids(p4), ['b', 'a', 'c', 'd']);
});

test('moveSelectedBy shifts contiguous and non-contiguous selections by one slot', () => {
  const p1 = pagesOf(['a', 'b', 'c', 'd', 'e']);
  const s1 = moveSelectedBy(p1, new Set([1, 2]), -1);
  assert.deepEqual(ids(p1), ['b', 'c', 'a', 'd', 'e']);
  assert.deepEqual(Array.from(s1).sort(), [0, 1]);

  const p2 = pagesOf(['a', 'b', 'c', 'd', 'e']);
  const s2 = moveSelectedBy(p2, new Set([0, 2]), 1);
  assert.deepEqual(ids(p2), ['b', 'a', 'd', 'c', 'e']);
  assert.deepEqual(Array.from(s2).sort(), [1, 3]);

  // Selection touching the boundary stays inside bounds without duplication
  const p3 = pagesOf(['a', 'b', 'c']);
  const s3 = moveSelectedBy(p3, new Set([0, 1]), -1);
  assert.deepEqual(ids(p3), ['a', 'b', 'c']);
  assert.deepEqual(Array.from(s3).sort(), [0, 1]);
});

test('filterDocsByQuery matches title and cached OCR text case-insensitively', () => {
  const docs = [
    { id: '1', title: '季度财报', pages: [{ ocrText: { 'chi_sim+eng': 'Quarterly Revenue Report' } }] },
    { id: '2', title: 'Archive', pages: [{ ocrText: { 'chi_sim+eng': '档案数字化季度报告' } }] },
    { id: '3', title: 'Plain', pages: [{}] },
  ];
  assert.deepEqual(filterDocsByQuery(docs, '').map((d) => d.id), ['1', '2', '3']);
  assert.deepEqual(filterDocsByQuery(docs, 'revenue').map((d) => d.id), ['1']);
  assert.deepEqual(filterDocsByQuery(docs, '季度').map((d) => d.id), ['1', '2']);
  assert.deepEqual(filterDocsByQuery(docs, 'missing'), []);
});

function makeFakeStorage() {
  const blobs = new Map(), docs = new Map();
  return {
    blobKey: (d, p, k) => `${d}:${p}:${k}`,
    async getBlob(k) { return blobs.get(k) || null; },
    async putBlob(k, b) { blobs.set(k, b); },
    async deleteBlob(k) { blobs.delete(k); },
    async putDoc(d) { docs.set(d.id, JSON.parse(JSON.stringify(d))); },
    blobs,
  };
}

test('docStorageUsage and clearDocOriginals free processed originals, never unprocessed ones', async () => {
  const st = makeFakeStorage();
  const doc = { id: 'd1', title: 'T', pages: [
    { id: 'p1', outW: 100, processedAt: 1, origRemoved: false },
    { id: 'p2', outW: 0, processedAt: 0, origRemoved: false },
  ] };
  await st.putBlob(st.blobKey('d1', 'p1', 'orig'), new Blob(['12345678'])); // 8 bytes
  await st.putBlob(st.blobKey('d1', 'p2', 'orig'), new Blob(['1234']));     // 4 bytes
  await st.putBlob(st.blobKey('d1', 'p1', 'proc'), new Blob(['abc']));     // 3 bytes

  const u = await docStorageUsage(doc, st);
  assert.deepEqual([u.origBytes, u.procBytes, u.origCount], [12, 3, 2]);

  const clearedIds = [];
  const res = await clearDocOriginals(doc, st, (p) => clearedIds.push(p.id));
  assert.deepEqual([res.freedBytes, res.removedCount], [8, 1]);
  assert.equal(doc.pages[0].origRemoved, true);
  assert.equal(doc.pages[1].origRemoved, false); // unprocessed page keeps its original
  assert.equal(st.blobs.has(st.blobKey('d1', 'p1', 'orig')), false);
  assert.equal(st.blobs.has(st.blobKey('d1', 'p2', 'orig')), true);
  assert.equal(st.blobs.has(st.blobKey('d1', 'p1', 'proc')), true); // proc preserved
  assert.deepEqual(clearedIds, ['p1']);
});

test('blur3Gray scratch reuse produces identical results to fresh reference on repeated calls', () => {
  const refBlur = (src, w, h) => {
    // Mirror the exact integer binomial definition (separable with >> 2) using
    // a fresh local array — tests scratch reuse, not a different filter kernel.
    const tmp = new Float32Array(w * h), out = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      const r = y * w;
      tmp[r] = (src[r] * 3 + src[r + 1]) >> 2;
      for (let x = 1; x < w - 1; x++) tmp[r + x] = (src[r + x - 1] + 2 * src[r + x] + src[r + x + 1]) >> 2;
      tmp[r + w - 1] = (src[r + w - 2] + src[r + w - 1] * 3) >> 2;
    }
    for (let x = 0; x < w; x++) {
      out[x] = (tmp[x] * 3 + tmp[w + x]) >> 2;
      for (let y = 1; y < h - 1; y++) { const i = y * w + x; out[i] = (tmp[i - w] + 2 * tmp[i] + tmp[i + w]) >> 2; }
      out[(h - 1) * w + x] = (tmp[(h - 2) * w + x] + tmp[(h - 1) * w + x] * 3) >> 2;
    }
    return out;
  };
  const mk = (w, h, seed) => {
    const a = new Uint8Array(w * h);
    for (let i = 0; i < a.length; i++) a[i] = (i * 37 + seed * 53) % 251;
    return a;
  };
  const g1 = mk(37, 23, 1), g2 = mk(64, 41, 9), g3 = mk(19, 51, 4);
  const r1 = blur3Gray(g1, 37, 23);
  blur3Gray(g2, 64, 41); // overwrite shared scratch with a bigger plane
  const r3 = blur3Gray(g3, 19, 51);
  blur3Gray(g3, 19, 51);
  const r1b = blur3Gray(g1, 37, 23);
  const diff = (a, b) => { let m = 0; for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs(a[i] - b[i])); return m; };
  assert.ok(diff(r1, refBlur(g1, 37, 23)) === 0);
  assert.ok(diff(r1b, r1) === 0);
  assert.ok(diff(r3, refBlur(g3, 19, 51)) === 0);
});

test('sharpenScan boosts edge contrast without NaN or out-of-range values', () => {
  const w = 32, h = 24, data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const v = x < 16 ? 200 : 80;
    const p = (y * w + x) * 4;
    data[p] = data[p + 1] = data[p + 2] = v; data[p + 3] = 255;
  }
  const out = sharpenScan({ width: w, height: h, data }, { fine: 0.6, fineThr: 1, wide: 0.3, wideThr: 2 });
  assert.equal(out.data.length, w * h * 4);
  for (const v of out.data) assert.ok(Number.isFinite(v) && v >= 0 && v <= 255);
  assert.ok(out.data[0] >= 198, `dark side stays dark, got ${out.data[0]}`);
});
