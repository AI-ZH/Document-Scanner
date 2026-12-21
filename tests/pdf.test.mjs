/**
 * Tests for the PDF writer and ZIP writer.
 * Generates real files, then (when python3 + PyMuPDF/pypdf are available)
 * validates them with independent parsers: text extraction, search hits,
 * image counts, metadata.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { PdfBuilder, A4 } from '../web/js/export/pdf-writer.js';
import { buildZip, crc32 } from '../web/js/export/zip.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const OUT = path.join(ROOT, 'tests', '.out');
fs.mkdirSync(OUT, { recursive: true });

function hasPythonTools() {
  try {
    execFileSync('python3', ['-c', 'import fitz, pypdf'], { stdio: 'ignore' });
    return true;
  } catch { return false; }
}

test('crc32 matches the standard check value', () => {
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
});

test('buildZip creates a valid STORE archive', () => {
  const enc = new TextEncoder();
  const zip = buildZip([
    { name: 'page-01.jpg', data: enc.encode('hello'), date: new Date(2026, 11, 18) },
    { name: '文件夹/page-02.jpg', data: enc.encode('世界'), date: new Date(2026, 11, 18) },
  ]);
  assert.equal(zip[0], 0x50); assert.equal(zip[1], 0x4b);
  // END record signature
  assert.equal(zip[zip.length - 22], 0x50); assert.equal(zip[zip.length - 21], 0x4b);
  assert.equal(zip[zip.length - 20], 0x05); assert.equal(zip[zip.length - 19], 0x06);
  // unzip -t (if available)
  try {
    const f = path.join(OUT, 'test.zip');
    fs.writeFileSync(f, zip);
    const res = execFileSync('python3', ['-c', `import zipfile;z=zipfile.ZipFile(${JSON.stringify(f)});assert z.testzip() is None;print(len(z.namelist()))`], { encoding: 'utf8' });
    assert.equal(res.trim(), '2');
  } catch (e) {
    if (e.status === undefined) return; // python missing → skip
    throw e;
  }
});

test('PdfBuilder: multi-page, JPEG + gray images, invisible bilingual text layer', async () => {
  const jpeg = new Uint8Array(fs.readFileSync(path.join(ROOT, 'tests', 'fixtures', 'tiny.jpg')));
  const words = [
    { text: 'QUARTERLY', x0: 0.112, y0: 0.125, x1: 0.69, y1: 0.154 },
    { text: 'ARCHIVE', x0: 0.70, y0: 0.125, x1: 0.9, y1: 0.154 },
    { text: '文档扫描服务合同', x0: 0.12, y0: 0.20, x1: 0.78, y1: 0.245 },
    { text: '双层PDF', x0: 0.12, y0: 0.30, x1: 0.45, y1: 0.34 },
    { text: '（含标点！）', x0: 0.12, y0: 0.40, x1: 0.5, y1: 0.44 },
    { text: '档案级', x0: 0.12, y0: 0.50, x1: 0.32, y1: 0.54 },
  ];
  const pdf = new PdfBuilder({ title: '测试文档 Test', author: 'Document Scanner', subject: 'Scanned pages' });
  pdf.addPage({ image: { kind: 'jpeg', bytes: jpeg, width: 360, height: 480 }, dpi: 145, textItems: words });
  // second page: raw gray pixels compressed with Flate
  const gw = 120, gh = 90;
  const gray = new Uint8Array(gw * gh);
  for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) gray[y * gw + x] = (x * 2 + y) & 0xff;
  pdf.addPage({
    image: { kind: 'gray', bytes: gray, width: gw, height: gh },
    dpi: 72,
    pageSize: A4,
    layout: { margin: 12 },
    textItems: [{ text: 'Archival', x0: 0.3, y0: 0.5, x1: 0.6, y1: 0.56 }],
  });
  const bytes = await pdf.build();
  const outFile = path.join(OUT, 'double-layer.pdf');
  fs.writeFileSync(outFile, bytes);

  const head = new TextDecoder('latin1').decode(bytes.slice(0, 9));
  assert.equal(head, '%PDF-1.7\n');
  const tail = new TextDecoder('latin1').decode(bytes.slice(-40));
  assert.ok(tail.includes('%%EOF'));
  assert.ok(Buffer.from(bytes).includes(Buffer.from('/DCTDecode')));
  assert.ok(Buffer.from(bytes).includes(Buffer.from('/FlateDecode')));

  if (!hasPythonTools()) { console.warn('python verify tools missing — skipping parser validation'); return; }
  const terms = ['QUARTERLY', 'ARCHIVE', '文档扫描服务合同', '双层PDF', '档案级', 'Archival'];
  let out;
  try {
    out = execFileSync('python3', [path.join(ROOT, 'tools', 'verify_pdf.py'), outFile, JSON.stringify(terms)], { encoding: 'utf8' });
  } catch (e) {
    out = e.stdout || '';
    console.error(out);
    throw new Error('verify_pdf.py failed: ' + (e.stderr || ''));
  }
  const res = JSON.parse(out);
  assert.equal(res.ok, true);
  assert.equal(res.pages, 2);
  assert.equal(res.page_info[0].images, 1);
  assert.deepEqual(res.page_info[0].image_px, [360, 480]);
  assert.equal(res.page_info[1].images, 1);
  assert.deepEqual(res.page_info[1].image_px, [120, 90]);
  // page 1 = 360px @145dpi → 178.8 x 238.3 pt ≈ 63x84 mm
  assert.ok(Math.abs(res.page_info[0].size_pt[0] - 178.76) < 1, `page width ${res.page_info[0].size_pt[0]}`);
  // page 2 uses A4
  assert.ok(Math.abs(res.page_info[1].size_pt[0] - 595.28) < 1 && Math.abs(res.page_info[1].size_pt[1] - 841.89) < 1);
  // every term must be found by the search engine, with a sensible highlight box
  const hits = Object.fromEntries(res.page_info[0].hits.map((h) => [h.term, h.rect]));
  for (const t of terms) assert.ok(hits[t] || res.page_info[1].hits.some((h) => h.term === t), `term not searchable: ${t}`);
  // Chinese phrase highlight box should sit where the OCR box was (~12%..78% horizontally)
  const r = hits['文档扫描服务合同'];
  const x0n = r[0] / 178.76, x1n = r[2] / 178.76;
  assert.ok(Math.abs(x0n - 0.12) < 0.05, `highlight x0 ${x0n}`);
  assert.ok(Math.abs(x1n - 0.78) < 0.12, `highlight x1 ${x1n}`);
  // metadata survives
  assert.equal(res.metadata.title, '测试文档 Test');
  assert.ok(res.pypdf_text_len > 10);
});
test('sortTextItems puts words into reading order (rows top→bottom, words left→right)', async () => {
  const { sortTextItems } = await import('../web/js/export/pdf-writer.js');
  // Simulates Tesseract's block order: title split across blocks, a word from
  // row 2 emitted before row 1 finished.
  const raw = [
    { text: '合同', x0: 0.52, y0: 0.105, x1: 0.60, y1: 0.155 },
    { text: '甲方', x0: 0.10, y0: 0.20, x1: 0.20, y1: 0.24 },
    { text: '档扫描服务', x0: 0.10, y0: 0.10, x1: 0.50, y1: 0.16 },
    { text: '乙方', x0: 0.10, y0: 0.28, x1: 0.20, y1: 0.32 },
    { text: 'PartyA', x0: 0.21, y0: 0.205, x1: 0.30, y1: 0.235 },
  ];
  const sorted = sortTextItems(raw).map((w) => w.text);
  assert.deepEqual(sorted, ['档扫描服务', '合同', '甲方', 'PartyA', '乙方']);
});

test('text layer is drawn on top of the printed words (baseline inside OCR box)', async () => {
  if (!hasPythonTools()) { console.warn('python verify tools missing — skipping'); return; }
  const W = 600, H = 800;
  const gray = new Uint8Array(W * H).fill(255);
  const words = [
    { text: 'QUARTERLY', x0: 0.12, y0: 0.10, x1: 0.50, y1: 0.135 },
    { text: '文档扫描服务合同', x0: 0.12, y0: 0.22, x1: 0.72, y1: 0.27 },
    { text: '双层PDF', x0: 0.12, y0: 0.40, x1: 0.42, y1: 0.435 },
  ];
  for (const w of words) {
    for (let y = Math.round(w.y0 * H); y < Math.round(w.y1 * H); y++) {
      for (let x = Math.round(w.x0 * W); x < Math.round(w.x1 * W); x++) gray[y * W + x] = 0;
    }
  }
  const pdf = new PdfBuilder({ title: 'align' });
  pdf.addPage({ image: { kind: 'gray', bytes: gray, width: W, height: H }, dpi: 100, textItems: words });
  const file = path.join(OUT, 'text-align.pdf');
  fs.writeFileSync(file, await pdf.build());
  let out;
  try {
    out = execFileSync('python3', [path.join(ROOT, 'tools', 'verify_pdf.py'), file, JSON.stringify(['双层PDF']), '--align'], { encoding: 'utf8' });
  } catch (e) {
    console.error(e.stdout || '');
    throw new Error('verify_pdf.py --align failed: ' + (e.stderr || ''));
  }
  const res = JSON.parse(out);
  const al = res.page_info[0].text_align;
  // Old writer placed the baseline at the box TOP → text sat one line above
  // the ink (center_hit ≈ 0). Fixed writer: every word box sits on dark ink.
  assert.ok(al.center_hit >= 0.9, `center_hit ${al.center_hit}`);
  assert.ok(al.ink_cov >= 0.9, `ink_cov ${al.ink_cov}`);
  assert.equal(res.ok, true);
});
