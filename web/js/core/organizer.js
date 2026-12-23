/**
 * Document / page organisation helpers shared by the UI and Node unit tests.
 * Pure functions stay free of DOM access; storage-touching helpers take the
 * `store` object explicitly so tests can pass an in-memory backend.
 */

export const LOW_DPI_THRESHOLD = 120;
export const BOOST_TARGET_LONG = 2339; // 200 DPI on A4's 297 mm long edge

/**
 * Pixel size for the OCR canvas. Large pages shrink to `maxSide`; small pages
 * are upscaled toward `minSide` (capped at 4×) because Tesseract's LSTM model
 * misreads glyphs rendered in only a handful of pixels. Upscaling the OCR
 * canvas does not change normalised word boxes or PDF page image size.
 */
export function ocrTargetSize(w, h, maxSide = 1600, minSide = 0) {
  w = Math.max(1, Math.round(w));
  h = Math.max(1, Math.round(h));
  const long = Math.max(w, h);
  let k = 1;
  if (maxSide > 0 && long > maxSide) k = maxSide / long;
  else if (minSide > 0 && long < minSide) k = Math.min(4, minSide / long);
  return { width: Math.max(1, Math.round(w * k)), height: Math.max(1, Math.round(h * k)) };
}

/** True when a processed page renders below the comfortable print DPI. */
export function isLowDpi(page) {
  if (!page || !(page.outW > 0)) return false;
  const dpi = Number(page.dpi);
  return dpi > 0 && dpi < LOW_DPI_THRESHOLD;
}

/**
 * Move a subset of pages (by their current indices) so that it starts at
 * `dropIndex` in the pre-move array. Mutates `pages` in place and returns a
 * Set of the moved pages' new indices.
 */
export function movePagesTo(pages, movingIndices, dropIndex) {
  const n = pages.length;
  const moving = new Set(
    Array.from(movingIndices || []).filter((i) => Number.isInteger(i) && i >= 0 && i < n),
  );
  if (!moving.size || !(n > 1)) return new Set(moving);
  const beforeCount = (dropIndex >= n)
    ? pages.reduce((acc, _, i) => acc + (moving.has(i) ? 0 : 1), 0)
    : (() => {
      let c = 0;
      for (let i = 0; i < Math.max(0, dropIndex); i++) if (!moving.has(i)) c++;
      return c;
    })();
  const movingItems = pages.filter((_, i) => moving.has(i));
  const rest = pages.filter((_, i) => !moving.has(i));
  const insertAt = Math.max(0, Math.min(rest.length, beforeCount));
  pages.splice(0, n, ...rest.slice(0, insertAt), ...movingItems, ...rest.slice(insertAt));
  return new Set(movingItems.map((_, k) => insertAt + k));
}

/**
 * Shift the selected pages one slot earlier (`delta < 0`) or later
 * (`delta > 0`) while keeping their relative order. Returns the updated
 * Set of selected indices.
 */
export function moveSelectedBy(pages, selectedIndices, delta) {
  const n = pages.length;
  const cur = new Set(
    Array.from(selectedIndices || []).filter((i) => Number.isInteger(i) && i >= 0 && i < n),
  );
  if (!cur.size || n < 2 || !delta) return cur;
  if (delta < 0) {
    for (let i = 0; i < n; i++) {
      if (cur.has(i) && i > 0 && !cur.has(i - 1)) {
        const t = pages[i - 1]; pages[i - 1] = pages[i]; pages[i] = t;
        cur.delete(i); cur.add(i - 1);
      }
    }
  } else {
    for (let i = n - 1; i >= 0; i--) {
      if (cur.has(i) && i < n - 1 && !cur.has(i + 1)) {
        const t = pages[i + 1]; pages[i + 1] = pages[i]; pages[i] = t;
        cur.delete(i); cur.add(i + 1);
      }
    }
  }
  return cur;
}

/** Filter documents by title or any cached OCR text (case-insensitive). */
export function filterDocsByQuery(docs, query) {
  const q = String(query || '').trim().toLowerCase();
  const list = Array.isArray(docs) ? docs : [];
  if (!q) return list;
  return list.filter((d) => {
    if (String(d.title || '').toLowerCase().includes(q)) return true;
    for (const p of d.pages || []) {
      if (!p.ocrText || typeof p.ocrText !== 'object') continue;
      for (const txt of Object.values(p.ocrText)) {
        if (txt && String(txt).toLowerCase().includes(q)) return true;
      }
    }
    return false;
  });
}

/** Exact byte footprint of a document's stored original + processed blobs. */
export async function docStorageUsage(doc, storage) {
  let origBytes = 0, procBytes = 0, origCount = 0;
  for (const p of doc.pages || []) {
    if (!p.origRemoved) {
      const ob = await storage.getBlob(storage.blobKey(doc.id, p.id, 'orig'));
      if (ob) { origBytes += ob.size || 0; origCount++; }
    }
    const pb = await storage.getBlob(storage.blobKey(doc.id, p.id, 'proc'));
    if (pb) procBytes += pb.size || 0;
  }
  return { origBytes, procBytes, totalBytes: origBytes + procBytes, origCount };
}

/**
 * Delete original photo blobs of already-processed pages to reclaim space.
 * Keeps processed page images intact (preview / export / OCR still work).
 * Re-filtering afterwards runs from the processed bitmap (see processor.js);
 * manual crop needs the original and is guarded in the UI.
 */
export async function clearDocOriginals(doc, storage, clearCache = null) {
  let freedBytes = 0, removedCount = 0;
  for (const p of doc.pages || []) {
    if (p.origRemoved || !p.outW || !p.processedAt) continue;
    const key = storage.blobKey(doc.id, p.id, 'orig');
    const ob = await storage.getBlob(key);
    if (ob) { freedBytes += ob.size || 0; await storage.deleteBlob(key); removedCount++; }
    p.origRemoved = true;
    p.origBytes = 0;
    if (typeof clearCache === 'function') { try { clearCache(p); } catch { /* ignore */ } }
  }
  await storage.putDoc(doc);
  return { freedBytes, removedCount };
}
