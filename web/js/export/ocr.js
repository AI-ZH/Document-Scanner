/**
 * OCR engine wrapper around the vendored tesseract.js (WASM, 100% on-device).
 * Languages bundled: eng + chi_sim (tessdata_fast).
 *
 * A single worker is kept alive and re-used across pages / exports;
 * `reinitialize` switches the recognition language set without reloading the
 * 4 MB WASM core.
 */
import Tesseract from '../../vendor/tesseract/tesseract.esm.min.js';

const VENDOR = new URL('../../vendor/', import.meta.url).href;

let worker = null;
let workerLangs = '';
let workerPromise = null;
let logger = null;

async function ensureWorker(langs, onProgress) {
  logger = (m) => { if (onProgress && m) onProgress(m); };
  if (worker) {
    if (langs !== workerLangs) {
      await worker.reinitialize(langs, 1);
      workerLangs = langs;
    }
    return worker;
  }
  if (!workerPromise) {
    workerPromise = Tesseract.createWorker(langs, 1, {
      workerPath: `${VENDOR}tesseract/worker.min.js`,
      corePath: `${VENDOR}tesseract-core/`,
      langPath: `${VENDOR}tessdata`,
      gzip: true,
      logger: (m) => { if (logger) logger(m); },
      errorHandler: (e) => console.warn('[ocr]', e),
    }).then((w) => {
      worker = w;
      workerLangs = langs;
      return w;
    }).catch((e) => {
      workerPromise = null;
      throw e;
    });
  }
  return workerPromise;
}

/**
 * @param {HTMLCanvasElement|OffscreenCanvas} canvas page image to recognise
 * @param {string} langs e.g. "chi_sim+eng" | "eng" | "chi_sim"
 * @param {{onProgress?:(p:number,status:string)=>void}} [opts]
 * @returns {Promise<{text:string, words:Array<{text:string,x0:number,y0:number,x1:number,y1:number,conf:number}>}>}
 */
export async function recognize(canvas, langs, opts = {}) {
  const w = await ensureWorker(langs, (m) => {
    if (opts.onProgress) {
      if (m.status === 'recognizing text') opts.onProgress(m.progress || 0, m.status);
      else opts.onProgress(null, m.status);
    }
  });
  const output = {
    text: true, blocks: true, hocr: false, tsv: false, box: false, unlv: false,
    osd: false, pdf: false, imageColor: false, imageGrey: false, imageBinary: false, debug: false,
  };
  let data;
  try {
    ({ data } = await w.recognize(canvas, {}, output));
  } catch (e) {
    // A broken worker cannot be reused — reset so the next call rebuilds it.
    try { await w.terminate(); } catch { /* ignore */ }
    worker = null; workerPromise = null; workerLangs = '';
    throw e;
  }
  const cw = canvas.width || 1, ch = canvas.height || 1;
  const words = [];
  const blocks = data.blocks || [];
  for (const b of blocks) {
    for (const p of (b.paragraphs || [])) {
      for (const l of (p.lines || [])) {
        for (const wd of (l.words || [])) {
          const text = (wd.text || '').trim();
          if (!text) continue;
          const conf = wd.confidence ?? 0;
          if (conf < (opts.minConfidence ?? 25)) continue;
          const bb = wd.bbox;
          if (!bb || bb.x1 <= bb.x0 || bb.y1 <= bb.y0) continue;
          words.push({
            text,
            x0: bb.x0 / cw, y0: bb.y0 / ch, x1: bb.x1 / cw, y1: bb.y1 / ch,
            conf: Math.round(conf),
          });
        }
      }
    }
  }
  return { text: (data.text || '').replace(/\r/g, '').trim(), words };
}

/** Warm up (and optionally language-switch) the OCR worker in the background. */
export function prewarmOcr(langs = 'chi_sim+eng') {
  return ensureWorker(langs, null).then(() => true, () => false);
}

export async function terminateOcr() {
  if (worker) {
    try { await worker.terminate(); } catch { /* ignore */ }
  }
  worker = null; workerPromise = null; workerLangs = '';
}