#!/usr/bin/env node
/**
 * Re-download the third-party runtime assets bundled in web/vendor/.
 * The files are committed to the repository, so this is only needed when
 * bumping tesseract.js / tesseract.js-core / language data versions.
 *
 * Usage: node tools/fetch-vendor.mjs
 */
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VENDOR = path.join(ROOT, 'web', 'vendor');

const TESSERACT_VERSION = '5.1.1';
const CORE_VERSION = '5.1.1';
const JSD = 'https://cdn.jsdelivr.net/npm';

const FILES = [
  // tesseract.js (Apache-2.0)
  [`${JSD}/tesseract.js@${TESSERACT_VERSION}/dist/tesseract.esm.min.js`, 'tesseract/tesseract.esm.min.js'],
  [`${JSD}/tesseract.js@${TESSERACT_VERSION}/dist/worker.min.js`, 'tesseract/worker.min.js'],
  [`${JSD}/tesseract.js@${TESSERACT_VERSION}/LICENSE.md`, 'tesseract/LICENSE'],
  // tesseract.js-core (Apache-2.0) — WASM cores: LSTM-only, SIMD + non-SIMD fallback
  [`${JSD}/tesseract.js-core@${CORE_VERSION}/tesseract-core-simd-lstm.wasm.js`, 'tesseract-core/tesseract-core-simd-lstm.wasm.js'],
  [`${JSD}/tesseract.js-core@${CORE_VERSION}/tesseract-core-lstm.wasm.js`, 'tesseract-core/tesseract-core-lstm.wasm.js'],
  [`${JSD}/tesseract.js-core@${CORE_VERSION}/LICENSE`, 'tesseract-core/LICENSE'],
  // tessdata_fast language models (Apache-2.0), gz-compressed for tesseract.js
  ['https://tessdata.projectnaptha.com/4.0.0_fast/eng.traineddata.gz', 'tessdata/eng.traineddata.gz'],
  ['https://tessdata.projectnaptha.com/4.0.0_fast/chi_sim.traineddata.gz', 'tessdata/chi_sim.traineddata.gz'],
];

let total = 0;
for (const [url, rel] of FILES) {
  const out = path.join(VENDOR, rel);
  await mkdir(path.dirname(out), { recursive: true });
  process.stdout.write(`↓ ${rel} … `);
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) { console.log(`FAILED (${res.status})`); process.exitCode = 1; continue; }
  const buf = Buffer.from(await res.arrayBuffer());
  await writeFile(out, buf);
  total += buf.length;
  console.log(`${(buf.length / 1048576).toFixed(2)} MB`);
}
console.log(`done — ${(total / 1048576).toFixed(1)} MB in web/vendor`);