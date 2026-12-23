/**
 * Export orchestration: pages (stored processed blobs) → PDF (optionally with
 * an invisible OCR text layer) or image files / ZIP.
 */
import { PdfBuilder, A4 } from './pdf-writer.js';
import { buildZip } from './zip.js';
import { recognize } from './ocr.js';
import { store } from '../core/store.js';
import { decodeImage, decodeImageScaled, imageDimensions, sanitizeFilename } from '../core/util.js';
import { ocrTargetSize } from '../core/organizer.js';
import { APP_VERSION } from '../core/version.js';

export const PAGE_SIZES = { fit: null, a4: A4, letter: { width: 612, height: 792 } };
export const OCR_LANGS = { both: 'chi_sim+eng', en: 'eng', zh: 'chi_sim' };
const QUALITY = {
  // ocrMin keeps small cropped pages legible to Tesseract's LSTM (pages of a
  // few hundred pixels were producing garbled text and missing 2/3 of words).
  std: { ocrMax: 1400, ocrMin: 1300, jpegQ: 0.78 },
  high: { ocrMax: 2000, ocrMin: 1600, jpegQ: 0.93 },
};

function canvasFromBitmap(bmp, w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(bmp, 0, 0, w, h);
  return c;
}

async function blobToCanvas(blob, maxSide = 0, minSide = 0) {
  const dim = await imageDimensions(blob);
  let w, h, bmp;
  if (dim && dim.width > 0) {
    const sz = ocrTargetSize(dim.width, dim.height, maxSide, minSide);
    w = sz.width; h = sz.height;
    // Decode straight to target size where supported (no full-res bitmap).
    bmp = await decodeImageScaled(blob, w, h);
  } else {
    bmp = await decodeImage(blob);
    const sz = ocrTargetSize(bmp.width, bmp.height, maxSide, minSide);
    w = sz.width; h = sz.height;
  }
  const canvas = canvasFromBitmap(bmp, w, h);
  if (bmp.close) bmp.close();
  return canvas;
}

/**
 * Prepare one processed page for embedding.
 * @returns {Promise<{image:{kind,bytes,width,height}, width, height, canvasForOcr?:()=>Promise<HTMLCanvasElement>}>}
 */
async function preparePageImage(docId, page, quality) {
  const blob = await store.getBlob(store.blobKey(docId, page.id, 'proc'));
  if (!blob) throw new Error('missing processed page');
  const isJpeg = blob.type === 'image/jpeg';
  const isBilevel = !!page.bilevel || blob.type === 'image/png';

  if (isBilevel) {
    // Bilevel pages: decode → 8-bit grayscale samples → Flate in the PDF
    // (compresses far better than JPEG for text and has no ringing).
    const bmp = await decodeImage(blob);
    const w = page.outW || bmp.width, h = page.outH || bmp.height;
    const c = canvasFromBitmap(bmp, w, h);
    if (bmp.close) bmp.close();
    const img = c.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, w, h).data;
    const gray = new Uint8Array(w * h);
    for (let i = 0, p = 0; i < gray.length; i++, p += 4) {
      gray[i] = (img[p] * 77 + img[p + 1] * 150 + img[p + 2] * 29) >> 8;
    }
    c.width = 0; c.height = 0;
    return {
      image: { kind: 'gray', bytes: gray, width: w, height: h },
      width: w, height: h,
      ocrSource: () => blobToCanvas(blob, quality.ocrMax, quality.ocrMin),
    };
  }

  // Colour / grayscale JPEG
  if (quality === QUALITY.high && isJpeg) {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    return {
      image: { kind: 'jpeg', bytes, width: page.outW, height: page.outH },
      width: page.outW, height: page.outH,
      ocrSource: () => blobToCanvas(blob, quality.ocrMax, quality.ocrMin),
    };
  }
  // Standard quality: re-encode smaller JPEG
  const canvas = await blobToCanvas(blob, 0);
  const reencoded = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', quality.jpegQ));
  const bytes = new Uint8Array(await reencoded.arrayBuffer());
  const w = canvas.width, h = canvas.height;
  canvas.width = 0; canvas.height = 0;
  return {
    image: { kind: 'jpeg', bytes, width: w, height: h },
    width: w, height: h,
    ocrSource: () => blobToCanvas(reencoded, quality.ocrMax, quality.ocrMin),
  };
}

/**
 * Export selected pages of a document as PDF.
 * @param {object} args
 * @param {object} args.doc
 * @param {number[]} args.pageIndices
 * @param {{ocr:boolean, ocrLang:'both'|'en'|'zh', pageSize:'fit'|'a4'|'letter', quality:'std'|'high'}} args.options
 * @param {(info:object)=>void} [args.onProgress]
 * @returns {Promise<{blob:Blob, bytes:Uint8Array, filename:string, pages:number, ocrPages:number}>}
 */
export async function exportPdf({ doc, pageIndices, options, onProgress }) {
  const progress = (info) => { if (onProgress) onProgress(info); };
  const quality = QUALITY[options.quality] || QUALITY.high;
  const n = pageIndices.length;
  const pdf = new PdfBuilder({
    title: doc.title || 'Scanned Document',
    author: '',
    subject: options.ocr ? 'Searchable scanned document (OCR text layer)' : 'Scanned document',
    keywords: 'scanned, document, ' + (options.ocr ? 'OCR, searchable PDF' : 'PDF'),
    creator: `Document Scanner ${APP_VERSION}`,
    producer: `Document Scanner ${APP_VERSION} (https://github.com/AI-ZH/Document-Scanner)`,
    language: options.ocr && options.ocrLang !== 'en' ? 'zh-CN' : 'en',
  });
  let ocrPages = 0;
  for (let k = 0; k < n; k++) {
    const page = doc.pages[pageIndices[k]];
    progress({ type: 'prepare', i: k + 1, n });
    const prepared = await preparePageImage(doc.id, page, quality);
    let textItems = [];
    if (options.ocr) {
      const lang = OCR_LANGS[options.ocrLang] || OCR_LANGS.both;
      const key = store.blobKey(doc.id, page.id, `ocr:${lang}`);
      let cached = null;
      if (Array.isArray(page.ocrLangs) && page.ocrLangs.includes(lang)) {
        const rec = await store.getBlob(key);
        if (rec) { try { cached = JSON.parse(await rec.text()); } catch { cached = null; } }
      }
      if (!cached) {
        const canvas = await prepared.ocrSource();
        progress({ type: 'ocr', i: k + 1, n, progress: 0 });
        const res = await recognize(canvas, lang, {
          onProgress: (p) => progress({ type: 'ocr', i: k + 1, n, progress: p ?? 0 }),
        });
        canvas.width = 0; canvas.height = 0;
        cached = { text: res.text, words: res.words, lang };
        await store.putBlob(key, new Blob([JSON.stringify(cached)], { type: 'application/json' }));
        if (!Array.isArray(page.ocrLangs)) page.ocrLangs = [];
        page.ocrLangs.push(lang);
      }
      // Keep plain text on the page record so the home search box can find
      // documents by OCR content without re-running recognition.
      if (!page.ocrText || typeof page.ocrText !== 'object') page.ocrText = {};
      page.ocrText[lang] = String(cached.text || '').slice(0, 20000);
      await store.putDoc(doc);
      textItems = cached.words || [];
      ocrPages++;
    }
    const pageSize = PAGE_SIZES[options.pageSize] || null;
    pdf.addPage({
      image: prepared.image,
      dpi: page.dpi || 150,
      pageSize,
      layout: { margin: 0 },
      textItems,
    });
  }
  progress({ type: 'build', i: n, n });
  const bytes = await pdf.build();
  const base = sanitizeFilename(doc.title || 'scan', 'scan');
  const blob = new Blob([bytes], { type: 'application/pdf' });
  progress({ type: 'done', i: n, n });
  return { blob, bytes, filename: `${base}.pdf`, pages: n, ocrPages };
}

/**
 * Export pages as image files (single file or a ZIP archive).
 * @param {{doc:object, pageIndices:number[], options:{format:'jpeg'|'png', quality:'std'|'high'}, onProgress?:Function}} args
 */
export async function exportImages({ doc, pageIndices, options, onProgress }) {
  const progress = (info) => { if (onProgress) onProgress(info); };
  const fmt = options.format === 'png' ? 'png' : 'jpeg';
  const ext = fmt === 'jpeg' ? 'jpg' : 'png';
  const q = options.quality === 'std' ? 0.78 : 0.93;
  const n = pageIndices.length;
  const base = sanitizeFilename(doc.title || 'scan', 'scan');
  const pad = (i) => String(i).padStart(2, '0');
  const files = [];
  for (let k = 0; k < n; k++) {
    const page = doc.pages[pageIndices[k]];
    progress({ type: 'prepare', i: k + 1, n });
    const src = await store.getBlob(store.blobKey(doc.id, page.id, 'proc'));
    if (!src) throw new Error('missing processed page');
    let outBlob;
    if (src.type === `image/${fmt}` && (fmt === 'png' || options.quality === 'high')) {
      outBlob = src;
    } else {
      const canvas = await blobToCanvas(src, 0);
      outBlob = await new Promise((r) => canvas.toBlob(r, `image/${fmt}`, q));
      canvas.width = 0; canvas.height = 0;
    }
    const name = n === 1 ? `${base}.${ext}` : `${base}-${pad(k + 1)}.${ext}`;
    files.push({ name, blob: outBlob });
  }
  if (files.length === 1) {
    progress({ type: 'done', i: n, n });
    return { blob: files[0].blob, filename: files[0].name, pages: n };
  }
  progress({ type: 'zip', i: n, n });
  const entries = [];
  for (const f of files) entries.push({ name: f.name, data: new Uint8Array(await f.blob.arrayBuffer()), date: new Date() });
  const zip = buildZip(entries);
  progress({ type: 'done', i: n, n });
  return { blob: new Blob([zip], { type: 'application/zip' }), filename: `${base}.zip`, pages: n };
}