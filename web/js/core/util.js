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

export function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}