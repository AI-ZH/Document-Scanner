/** Small shared utilities. */

export function uid(prefix = 'id') {
  const rnd = (typeof crypto !== 'undefined' && crypto.getRandomValues)
    ? Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => b.toString(16).padStart(2, '0')).join('')
    : Math.random().toString(16).slice(2, 14);
  return `${prefix}_${Date.now().toString(36)}${rnd}`;
}

export function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

export function fmtBytes(n) {
  if (!Number.isFinite(n)) return '0 B';
  if (n < 1024) return `${Math.round(n)} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB`;
  return `${(n / 1024 / 1024).toFixed(n < 10 * 1024 * 1024 ? 2 : 1)} MB`;
}

export function pad2(n) {
  return String(n).padStart(2, '0');
}

export function formatDateTime(ts, lang) {
  const d = new Date(ts);
  const date = lang === 'zh'
    ? `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`
    : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  return `${date} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** "Scan 2026-12-18 14-32" — used as default document title. */
export function defaultDocTitle(ts) {
  const d = new Date(ts);
  return `Scan ${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}-${pad2(d.getMinutes())}`;
}

export function sanitizeFilename(name, fallback = 'document') {
  let s = String(name || '').trim().replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim();
  s = s.replace(/^\.+/, '').slice(0, 80);
  return s || fallback;
}

export function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

export function nextFrame() {
  return new Promise((r) => requestAnimationFrame(() => r()));
}

export function blobToArrayBuffer(blob) {
  return blob.arrayBuffer();
}

export function arrayBufferToBase64(buf) {
  const bytes = new Uint8Array(buf);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function groupDigits(n) {
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/** Convert ImageData-like raster to a canvas (browser only). */
export function rasterToCanvas(raster) {
  const c = document.createElement('canvas');
  c.width = raster.width;
  c.height = raster.height;
  const ctx = c.getContext('2d');
  const img = new ImageData(new Uint8ClampedArray(raster.data.buffer, raster.data.byteOffset, raster.data.byteLength), raster.width, raster.height);
  ctx.putImageData(img, 0, 0);
  return c;
}

/** Decode a blob into an ImageBitmap (with EXIF orientation honoured by the browser). */
export async function decodeImage(blob) {
  if (typeof createImageBitmap === 'function') {
    try {
      return await createImageBitmap(blob, { imageOrientation: 'from-image' });
    } catch (e) {
      return await createImageBitmap(blob);
    }
  }
  // Fallback via <img>
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.decoding = 'async';
    await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = url; });
    return img;
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }
}

/**
 * Decode a blob already scaled down to w×h (≈ w wide). Browsers that support
 * `createImageBitmap` resize options decode straight to the small size, so a
 * big camera JPEG never materialises as a full-resolution pixel buffer — that
 * is what makes the editor's first preview pass cheap.
 */
export async function decodeImageScaled(blob, w, h) {
  if (typeof createImageBitmap === 'function') {
    try {
      return await createImageBitmap(blob, {
        imageOrientation: 'from-image', resizeWidth: w, resizeHeight: h, resizeQuality: 'high',
      });
    } catch (e) { /* resize options unsupported: fall through */ }
  }
  const src = await decodeImage(blob);
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, 0, 0, w, h);
  if (src.close) src.close();
  return c;
}

function exifOrientation(d, start, end) {
  if (start + 8 > end) return 0;
  const le = d[start] === 0x49 && d[start + 1] === 0x49;
  const be = d[start] === 0x4D && d[start + 1] === 0x4D;
  if (!le && !be) return 0;
  const u16 = (o) => (le ? d[o] | (d[o + 1] << 8) : (d[o] << 8) | d[o + 1]);
  const u32 = (o) => (le
    ? (d[o] | (d[o + 1] << 8) | (d[o + 2] << 16) | (d[o + 3] << 24)) >>> 0
    : ((d[o] << 24) | (d[o + 1] << 16) | (d[o + 2] << 8) | d[o + 3]) >>> 0);
  if (u16(start + 2) !== 42) return 0;
  const ifd = start + u32(start + 4);
  if (ifd + 2 > end) return 0;
  const n = u16(ifd);
  for (let k = 0; k < n; k++) {
    const e = ifd + 2 + k * 12;
    if (e + 12 > end) break;
    if (u16(e) === 0x0112) return u16(e + 8);
  }
  return 0;
}

/**
 * Pixel dimensions of a JPEG / PNG / WebP blob **without decoding the pixels**,
 * with EXIF orientation applied (the same way `decodeImage` sees the image).
 * The capture path uses this so a fresh still's size is known instantly — a
 * full `createImageBitmap` just to read width/height cost several hundred ms
 * on a 12 MP photo before the real decode even started.
 * @returns {Promise<{width:number,height:number}|null>} null when unparseable
 */
export async function imageDimensions(blob) {
  try {
    const head = new Uint8Array(await blob.slice(0, 262144).arrayBuffer());
    const v = new DataView(head.buffer);
    // JPEG: walk the marker segments up to the first SOF.
    if (head[0] === 0xFF && head[1] === 0xD8) {
      let orientation = 0, width = 0, height = 0;
      let i = 2;
      while (i + 4 <= head.length) {
        if (head[i] !== 0xFF) { i++; continue; }
        const m = head[i + 1];
        if (m === 0xFF) { i++; continue; }
        if (m === 0x01 || (m >= 0xD0 && m <= 0xD7)) { i += 2; continue; }
        if (m === 0xD9 || m === 0xDA) break;
        const len = v.getUint16(i + 2);
        if (len < 2) break;
        const seg = i + 4;
        const segEnd = Math.min(head.length, i + 2 + len);
        if (m === 0xE1 && !orientation && seg + 6 <= segEnd
          && head[seg] === 0x45 && head[seg + 1] === 0x78 && head[seg + 2] === 0x69 && head[seg + 3] === 0x66) {
          orientation = exifOrientation(head, seg + 6, segEnd);
        }
        const isSof = m >= 0xC0 && m <= 0xCF && m !== 0xC4 && m !== 0xC8 && m !== 0xCC;
        if (isSof && seg + 5 <= segEnd) {
          height = v.getUint16(seg + 1); width = v.getUint16(seg + 3);
          break;
        }
        i += 2 + len;
      }
      if (width > 0 && height > 0) {
        // EXIF orientations 5–8 rotate the stored pixels by 90°.
        return orientation >= 5 && orientation <= 8
          ? { width: height, height: width } : { width, height };
      }
      return null;
    }
    // PNG: IHDR is always the first chunk.
    if (head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4E && head[3] === 0x47 && head.length >= 24) {
      const w = v.getUint32(16), h = v.getUint32(20);
      return w > 0 && h > 0 ? { width: w, height: h } : null;
    }
    // WebP: RIFF container.
    if (head.length >= 30 && head[0] === 0x52 && head[1] === 0x49 && head[2] === 0x46 && head[3] === 0x46
      && head[8] === 0x57 && head[9] === 0x45 && head[10] === 0x42 && head[11] === 0x50) {
      const tag = String.fromCharCode(head[12], head[13], head[14], head[15]);
      if (tag === 'VP8X') {
        return {
          width: 1 + (head[24] | (head[25] << 8) | (head[26] << 16)),
          height: 1 + (head[27] | (head[28] << 8) | (head[29] << 16)),
        };
      }
      if (tag === 'VP8 ') return { width: v.getUint16(26) & 0x3FFF, height: v.getUint16(28) & 0x3FFF };
      if (tag === 'VP8L') {
        const bits = v.getUint32(21, true);
        return { width: 1 + (bits & 0x3FFF), height: 1 + ((bits >> 14) & 0x3FFF) };
      }
    }
  } catch (e) { /* unparseable: caller falls back to a real decode */ }
  return null;
}

export function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}