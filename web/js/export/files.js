/**
 * Saving and sharing exported files.
 *  - Inside the Android app: chunked transfer over the JS bridge
 *    (window.DocScannerAndroid) → MediaStore Downloads / system share sheet.
 *  - In the browser/PWA: <a download> or the Web Share API (when available).
 */
import { arrayBufferToBase64 } from '../core/util.js';

const CHUNK = 192 * 1024;

export function androidBridge() {
  return (typeof window !== 'undefined' && window.DocScannerAndroid) ? window.DocScannerAndroid : null;
}

function transferChunks(bridge, beginResult, blob) {
  const token = beginResult;
  if (!token || typeof token !== 'string' || token.startsWith('ERR')) {
    throw new Error(token || 'bridge begin failed');
  }
  return (async () => {
    for (let off = 0; off < blob.size; off += CHUNK) {
      const part = await blob.slice(off, Math.min(blob.size, off + CHUNK)).arrayBuffer();
      const r = bridge.writeChunk(token, arrayBufferToBase64(part));
      if (r && r !== 'OK') throw new Error(String(r));
    }
    const fin = bridge.finishSave(token);
    let res;
    try { res = JSON.parse(fin); } catch { res = { ok: fin === 'OK' }; }
    if (!res.ok) throw new Error(res.error || 'save failed');
    return res;
  })();
}

/** Save a blob to the device. Returns { via, filename?, displayName?, uri? }. */
export async function saveFile(blob, filename) {
  const bridge = androidBridge();
  const mime = blob.type || 'application/octet-stream';
  if (bridge && bridge.beginSave && bridge.writeChunk && bridge.finishSave) {
    const token = bridge.beginSave(filename, mime);
    const res = await transferChunks(bridge, token, blob);
    return { via: 'android', ...res };
  }
  // Browser download
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
  return { via: 'download', filename };
}

/** Share a blob through the system share sheet. Returns null when unsupported. */
export async function shareFile(blob, filename) {
  const bridge = androidBridge();
  const mime = blob.type || 'application/octet-stream';
  if (bridge && bridge.beginShare && bridge.writeChunk && bridge.finishShare) {
    const token = bridge.beginShare(filename, mime);
    const res = await transferChunks(bridge, token, blob);
    return { via: 'android-share', ...res };
  }
  try {
    const file = new File([blob], filename, { type: mime });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file], title: filename });
      return { via: 'web-share' };
    }
  } catch (e) {
    if (e && (e.name === 'AbortError' || e.name === 'NotAllowedError')) return { via: 'cancelled' };
    throw e;
  }
  return null;
}

export function canShare() {
  const bridge = androidBridge();
  if (bridge && bridge.beginShare) return true;
  try {
    if (navigator.canShare) {
      const f = new File([new Uint8Array([1])], 'x.pdf', { type: 'application/pdf' });
      return navigator.canShare({ files: [f] });
    }
  } catch { /* ignore */ }
  return false;
}