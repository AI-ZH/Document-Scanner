// Dev harness: node tools/cv_harness.mjs <raw.rgba> <meta.json> <outdir> <name>
import fs from 'node:fs';
import path from 'node:path';
import { detectQuad } from '../web/js/cv/detect.js';
import { processPage } from '../web/js/cv/pipeline.js';

const [rawPath, metaPath, outDir, name] = process.argv.slice(2);
const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
const data = new Uint8ClampedArray(fs.readFileSync(rawPath));
const src = { width: meta.w, height: meta.h, data };

const t0 = performance.now();
const det = detectQuad(src);
const tDet = performance.now() - t0;
console.log(`[${name}] detect ${tDet.toFixed(1)}ms conf=${det.confidence.toFixed(2)} src=${det.source} area=${det.areaRatio.toFixed(3)} quad=${det.quad.map(p => `(${p.x.toFixed(0)},${p.y.toFixed(0)})`).join(' ')}`);

const filters = process.argv[6] ? process.argv[6].split(',') : ['original', 'auto', 'color', 'gray', 'bw', 'archival', 'archival_bw'];
for (const filter of filters) {
  const t = performance.now();
  const res = await processPage(src, { quad: det.quad, filter, autoDeskew: true });
  const ms = performance.now() - t;
  const out = res.raster;
  fs.writeFileSync(path.join(outDir, `${name}.${filter}.rgba`), Buffer.from(out.data.buffer, out.data.byteOffset, out.data.byteLength));
  fs.writeFileSync(path.join(outDir, `${name}.${filter}.json`), JSON.stringify({ w: out.width, h: out.height, dpi: res.dpi, meta: res.meta, ms: Math.round(ms) }));
  console.log(`  ${filter.padEnd(12)} ${out.width}x${out.height} dpi=${res.dpi.toFixed(0)} skew=${res.meta.skew} trimmed=${res.meta.trimmed} ${Math.round(ms)}ms`);
}
