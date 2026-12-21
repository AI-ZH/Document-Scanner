import test from 'node:test';
import assert from 'node:assert/strict';
import { imageDimensions } from '../web/js/core/util.js';

/** Build a minimal JPEG header: SOI + [APP1/EXIF orientation] + SOF0. */
function jpegHeader(w, h, orientation = 0, littleEndian = false) {
  const parts = [Uint8Array.from([0xFF, 0xD8])];
  if (orientation) {
    const exifBody = [0x45, 0x78, 0x69, 0x66, 0, 0]; // "Exif\0\0"
    const tiff = [];
    if (littleEndian) tiff.push(0x49, 0x49, 0x2A, 0x00, 0x08, 0x00, 0x00, 0x00);
    else tiff.push(0x4D, 0x4D, 0x00, 0x2A, 0x00, 0x00, 0x00, 0x08);
    const u16 = (v) => (littleEndian ? [v & 0xFF, v >> 8] : [v >> 8, v & 0xFF]);
    const u32 = (v) => (littleEndian
      ? [v & 0xFF, (v >> 8) & 0xFF, (v >> 16) & 0xFF, (v >> 24) & 0xFF]
      : [(v >> 24) & 0xFF, (v >> 16) & 0xFF, (v >> 8) & 0xFF, v & 0xFF]);
    tiff.push(...u16(1));              // one IFD entry
    tiff.push(...u16(0x0112));         // Orientation
    tiff.push(...u16(3), ...u32(1));   // SHORT × 1
    tiff.push(...u16(orientation), 0, 0);
    tiff.push(...u32(0));              // no next IFD
    const body = [...exifBody, ...tiff];
    const len = body.length + 2;
    parts.push(Uint8Array.from([0xFF, 0xE1, len >> 8, len & 0xFF, ...body]));
  }
  // SOF0: len(17) precision(8) height width components…
  parts.push(Uint8Array.from([0xFF, 0xC0, 0x00, 0x11, 0x08, h >> 8, h & 0xFF, w >> 8, w & 0xFF, 0x03, 0, 0, 0]));
  return new Blob(parts, { type: 'image/jpeg' });
}

test('reads JPEG dimensions from the SOF header without decoding', async () => {
  assert.deepEqual(await imageDimensions(jpegHeader(4000, 3000)), { width: 4000, height: 3000 });
});

test('applies EXIF orientation (5–8 rotate by 90°) in both byte orders', async () => {
  assert.deepEqual(await imageDimensions(jpegHeader(4000, 3000, 6)), { width: 3000, height: 4000 });
  assert.deepEqual(await imageDimensions(jpegHeader(4000, 3000, 8, true)), { width: 3000, height: 4000 });
  assert.deepEqual(await imageDimensions(jpegHeader(4000, 3000, 3, true)), { width: 4000, height: 3000 });
  assert.deepEqual(await imageDimensions(jpegHeader(4000, 3000, 1)), { width: 4000, height: 3000 });
});

test('reads PNG IHDR dimensions', async () => {
  const png = new Uint8Array(32);
  png.set([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  const dv = new DataView(png.buffer);
  dv.setUint32(16, 1338); dv.setUint32(20, 1584);
  assert.deepEqual(await imageDimensions(new Blob([png], { type: 'image/png' })), { width: 1338, height: 1584 });
});

test('returns null for unknown / truncated data', async () => {
  assert.equal(await imageDimensions(new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'application/octet-stream' })), null);
  assert.equal(await imageDimensions(new Blob([new Uint8Array([0xFF, 0xD8, 0xFF])], { type: 'image/jpeg' })), null);
});