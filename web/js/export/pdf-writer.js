/**
 * Document Scanner — dependency-free PDF writer.
 *
 * Supports:
 *  - multi-page documents
 *  - images embedded as JPEG (DCTDecode, passed through untouched) or as
 *    raw RGB / grayscale pixel buffers compressed with FlateDecode
 *  - an *invisible* text layer (Tr 3) for searchable "double-layer" PDFs:
 *      · ASCII words  → Helvetica (WinAnsiEncoding) with real AFM widths
 *      · other words  → Type0 CID font (Identity-H) + per-file ToUnicode CMap,
 *        so Chinese / Japanese / Korean / any BMP text extracts verbatim
 *    Each word's advance width is scaled to its OCR bounding box so selection
 *    highlights and search hits line up with the visible image text.
 *
 * No DOM or npm dependencies — works in browsers, WebViews and Node >= 18
 * (uses the WHATWG CompressionStream for Flate).
 */

// Helvetica AFM widths (per 1000 em) for ASCII 32..126.
const HELVETICA_WIDTHS = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, // 32-47
  556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, // 48-63
  1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, // 64-79
  667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, // 80-95
  333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, // 96-111
  556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,      // 112-126
];

const encoder = new TextEncoder();

function asciiBytes(str) {
  const out = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) out[i] = str.charCodeAt(i) & 0xff;
  return out;
}

function hex2(n) {
  return (n & 0xff).toString(16).padStart(2, '0').toUpperCase();
}

function toHex(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += hex2(bytes[i]);
  return s;
}

/** PDF text string: UTF-16BE with BOM as hex (safe for any language). */
function pdfTextString(str) {
  let hex = 'FEFF';
  for (let i = 0; i < str.length; i++) hex += str.charCodeAt(i).toString(16).padStart(4, '0').toUpperCase();
  return `<${hex}>`;
}

/** PDF date string: D:YYYYMMDDHHmmSS+HH'mm' */
function pdfDate(d) {
  const p = (n) => String(n).padStart(2, '0');
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? '+' : '-';
  const ao = Math.abs(off);
  return `D:${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}${sign}${p(Math.floor(ao / 60))}'${p(ao % 60)}'`;
}

async function deflate(bytes) {
  if (typeof CompressionStream === 'undefined') {
    throw new Error('CompressionStream is not available in this environment');
  }
  const cs = new CompressionStream('deflate');
  const writer = cs.writable.getWriter();
  writer.write(bytes);
  writer.close();
  const chunks = [];
  const reader = cs.readable.getReader();
  let total = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.length;
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) { out.set(c, off); off += c.length; }
  return out;
}

function isAsciiPrintable(s) {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 32 || c > 126) return false;
  }
  return true;
}

function helveticaWidth(text, fontSize) {
  let w = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    w += HELVETICA_WIDTHS[c >= 32 && c <= 126 ? c - 32 : 0];
  }
  return (w / 1000) * fontSize;
}

/**
 * Put OCR words into human reading order so that copying a selection (or a
 * screen reader) yields continuous text instead of Tesseract's block order,
 * which can interleave words of the same visual line.
 *
 * Words are clustered into visual lines by vertical overlap of their boxes
 * (robust against mixed font sizes on one line), lines are read top→bottom
 * and words inside a line left→right.
 *
 * @param {Array<{text:string,x0:number,y0:number,x1:number,y1:number}>} items
 * @returns {Array<{text:string,x0:number,y0:number,x1:number,y1:number}>}
 */
function sortTextItems(items) {
  const words = [];
  for (const t of items || []) {
    const text = String(t.text || '').replace(/[\u0000-\u001f]/g, ' ').trim();
    if (!text || !(t.x1 > t.x0) || !(t.y1 > t.y0)) continue;
    words.push({ text, x0: t.x0, y0: t.y0, x1: t.x1, y1: t.y1, yc: (t.y0 + t.y1) / 2, h: t.y1 - t.y0 });
  }
  if (words.length < 2) return words.map((w) => ({ text: w.text, x0: w.x0, y0: w.y0, x1: w.x1, y1: w.y1 }));
  words.sort((a, b) => a.yc - b.yc || a.x0 - b.x0);
  const JOIN = 0.45, MERGE = 0.5;
  const lines = [];
  for (const w of words) {
    let host = null, bestOv = 0;
    for (let i = lines.length - 1; i >= 0 && i >= lines.length - 6; i--) {
      const L = lines[i];
      const ov = Math.min(w.y1, L.y1) - Math.max(w.y0, L.y0);
      if (ov <= 0) continue;
      const ratio = ov / Math.min(w.h, L.y1 - L.y0);
      if (ratio >= JOIN && ratio > bestOv) { host = L; bestOv = ratio; }
    }
    if (host) {
      host.items.push(w);
      host.y0 = Math.min(host.y0, w.y0);
      host.y1 = Math.max(host.y1, w.y1);
    } else {
      lines.push({ y0: w.y0, y1: w.y1, items: [w] });
    }
  }
  const mid = (L) => (L.y0 + L.y1) / 2;
  lines.sort((a, b) => mid(a) - mid(b));
  // Second pass: merge neighbouring bands that still overlap strongly.
  for (let i = 0; i < lines.length - 1;) {
    const A = lines[i], B = lines[i + 1];
    const ov = Math.min(A.y1, B.y1) - Math.max(A.y0, B.y0);
    if (ov > 0 && ov / Math.min(A.y1 - A.y0, B.y1 - B.y0) >= MERGE) {
      A.items.push(...B.items);
      A.y0 = Math.min(A.y0, B.y0);
      A.y1 = Math.max(A.y1, B.y1);
      lines.splice(i + 1, 1);
    } else i++;
  }
  lines.sort((a, b) => mid(a) - mid(b));
  const out = [];
  for (const L of lines) {
    L.items.sort((a, b) => a.x0 - b.x0);
    for (const w of L.items) out.push({ text: w.text, x0: w.x0, y0: w.y0, x1: w.x1, y1: w.y1 });
  }
  return out;
}

const A4 = { width: 595.28, height: 841.89 };

export class PdfBuilder {
  /**
   * @param {{title?:string, author?:string, subject?:string, keywords?:string,
   *          creator?:string, producer?:string, language?:string, createdAt?:Date}} [info]
   */
  constructor(info = {}) {
    this.info = {
      title: info.title || 'Scanned Document',
      author: info.author || '',
      subject: info.subject || '',
      keywords: info.keywords || '',
      creator: info.creator || 'Document Scanner',
      producer: info.producer || 'Document Scanner 1.0 (https://github.com/AI-ZH/Document-Scanner)',
      language: info.language || 'zh-CN',
      createdAt: info.createdAt || new Date(),
    };
    this.pages = [];
  }

  /**
   * @param {object} page
   * @param {{kind:'jpeg'|'rgb'|'gray', bytes:Uint8Array, width:number, height:number}} page.image
   * @param {number} [page.dpi]  used for physical page size when no pageSize is given
   * @param {{width:number,height:number}} [page.pageSize] fixed page size in points (e.g. A4)
   * @param {{margin?:number, fit?:'contain'|'stretch'}} [page.layout]
   * @param {Array<{text:string,x0:number,y0:number,x1:number,y1:number}>} [page.textItems]
   *        OCR words with bounding boxes normalized to the image (0..1, y grows downward)
   */
  addPage(page) {
    const img = page.image;
    if (!img || !img.bytes || !img.width || !img.height) throw new Error('addPage: image is required');
    const dpi = page.dpi && page.dpi > 10 ? page.dpi : 72;
    let pageW = (img.width * 72) / dpi;
    let pageH = (img.height * 72) / dpi;
    let pageSize = page.pageSize || null;
    if (pageSize) {
      pageW = pageSize.width;
      pageH = pageSize.height;
    }
    // Fit the image inside the page (contain, centred).
    const margin = page.layout?.margin ?? 0;
    const availW = pageW - margin * 2;
    const availH = pageH - margin * 2;
    const scale = Math.min(availW / img.width, availH / img.height);
    const drawW = img.width * scale;
    const drawH = img.height * scale;
    const offX = margin + (availW - drawW) / 2;
    const offY = margin + (availH - drawH) / 2;
    this.pages.push({ img, pageW, pageH, drawW, drawH, offX, offY, textItems: page.textItems || [] });
    return this;
  }

  /** Build the final PDF file bytes. */
  async build() {
    if (this.pages.length === 0) throw new Error('build: no pages');
    const objects = []; // 1-based; objects[i-1] = {dict: string, stream?: Uint8Array}
    const addObject = (dict, stream) => { objects.push({ dict, stream }); return objects.length; };

    // Reserve object numbers.
    const catalogId = 1, pagesId = 2, infoId = 3, helvId = 4;
    const cidType0Id = 5, cidFontId = 6, cidDescId = 7, cidToUnicodeId = 8;
    objects.length = 8; // placeholders
    let nextId = 9;
    const alloc = () => nextId++;

    // Collect all non-ASCII text so the ToUnicode CMap only lists used codes.
    const cidCodes = new Set();
    for (const p of this.pages) {
      for (const t of p.textItems) {
        if (!t.text || isAsciiPrintable(t.text)) continue;
        for (let i = 0; i < t.text.length; i++) {
          const unit = t.text.charCodeAt(i);
          if (unit >= 0x20 && unit !== 0xFEFF) cidCodes.add(unit);
        }
      }
    }

    // --- Pages ---------------------------------------------------------------
    const pageIds = [];
    for (const p of this.pages) {
      const imageId = alloc();
      const contentId = alloc();
      const pageId = alloc();
      pageIds.push(pageId);

      // Image XObject
      const { img } = p;
      let imgDict;
      let imgData;
      if (img.kind === 'jpeg') {
        imgDict = `<< /Type /XObject /Subtype /Image /Width ${img.width} /Height ${img.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${img.bytes.length} >>`;
        imgData = img.bytes;
      } else if (img.kind === 'gray') {
        const packed = await deflate(img.bytes);
        imgDict = `<< /Type /XObject /Subtype /Image /Width ${img.width} /Height ${img.height} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode /Length ${packed.length} >>`;
        imgData = packed;
      } else {
        const packed = await deflate(img.bytes);
        imgDict = `<< /Type /XObject /Subtype /Image /Width ${img.width} /Height ${img.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /Length ${packed.length} >>`;
        imgData = packed;
      }
      objects[imageId - 1] = { dict: imgDict, stream: imgData };

      // Content stream
      const ops = [];
      ops.push('q');
      ops.push(`${f(p.drawW)} 0 0 ${f(p.drawH)} ${f(p.offX)} ${f(p.offY)} cm`);
      ops.push('/Im0 Do');
      ops.push('Q');
      const items = sortTextItems(p.textItems);
      if (items.length) {
        ops.push('BT');
        ops.push('3 Tr'); // invisible text
        for (const t of items) {
          const text = t.text;
          const ascii = isAsciiPrintable(text);
          // OCR box (normalized, y grows downward) → PDF user space (y grows up).
          const X = p.offX + t.x0 * p.drawW;
          const boxBottom = p.offY + (1 - t.y1) * p.drawH;
          const boxTop = p.offY + (1 - t.y0) * p.drawH;
          const boxW = Math.max(0.5, (t.x1 - t.x0) * p.drawW);
          const boxH = Math.max(1, boxTop - boxBottom);
          if (X > p.pageW || boxTop < 0 || X + boxW < 0 || boxBottom > p.pageH) continue;
          // Em size ≈ box height. Baselines sit ~0.2 em above the box bottom
          // (Latin descenders −0.21 em / CJK ink −0.1 em hug the box bottom),
          // so selection highlights cover the visible words instead of the
          // line above.
          const fontSize = Math.min(boxH, 400);
          const natural = ascii ? helveticaWidth(text, fontSize) : text.length * fontSize;
          let hScale = boxW / Math.max(0.01, natural);
          hScale = Math.max(0.35, Math.min(3, hScale));
          const baseY = boxBottom + boxH * 0.2;
          const fontRes = ascii ? '/F1' : '/F2';
          ops.push(`${fontRes} ${f(fontSize)} Tf`);
          ops.push(`${f(hScale)} 0 0 1 ${f(X)} ${f(baseY)} Tm`);
          ops.push(ascii ? `<${toHex(asciiBytes(text))}> Tj` : `<${cidHex(text)}> Tj`);
        }
        ops.push('ET');
      }
      const contentBytes = asciiBytes(ops.join('\n'));
      const packedContent = await deflate(contentBytes);
      objects[contentId - 1] = {
        dict: `<< /Filter /FlateDecode /Length ${packedContent.length} >>`,
        stream: packedContent,
      };

      objects[pageId - 1] = {
        dict: `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${f(p.pageW)} ${f(p.pageH)}] /Resources << /XObject << /Im0 ${imageId} 0 R >> /Font << /F1 ${helvId} 0 R /F2 ${cidType0Id} 0 R >> /ProcSet [/PDF /ImageC /Text] >> /Contents ${contentId} 0 R >>`,
      };
    }

    // --- Fixed objects ---------------------------------------------------------
    objects[catalogId - 1] = { dict: `<< /Type /Catalog /Pages ${pagesId} 0 R /Lang (${this.info.language}) /ViewerPreferences << /DisplayDocTitle true >> >>` };
    objects[pagesId - 1] = { dict: `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>` };
    const now = this.info.createdAt;
    objects[infoId - 1] = {
      dict: `<< /Title ${pdfTextString(this.info.title)} /Author ${pdfTextString(this.info.author)} /Subject ${pdfTextString(this.info.subject)} /Keywords ${pdfTextString(this.info.keywords)} /Creator ${pdfTextString(this.info.creator)} /Producer ${pdfTextString(this.info.producer)} /CreationDate (${pdfDate(now)}) /ModDate (${pdfDate(new Date())}) >>`,
    };
    objects[helvId - 1] = { dict: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>' };

    const toUnicode = buildToUnicodeCMap(cidCodes);
    const cidName = 'STSong-Light';
    objects[cidType0Id - 1] = {
      dict: `<< /Type /Font /Subtype /Type0 /BaseFont /${cidName} /Encoding /Identity-H /DescendantFonts [${cidFontId} 0 R] /ToUnicode ${cidToUnicodeId} 0 R >>`,
    };
    objects[cidFontId - 1] = {
      dict: `<< /Type /Font /Subtype /CIDFontType2 /BaseFont /${cidName} /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor ${cidDescId} 0 R /DW 1000 /CIDToGIDMap /Identity >>`,
    };
    objects[cidDescId - 1] = {
      dict: `<< /Type /FontDescriptor /FontName /${cidName} /Flags 4 /FontBBox [-25 -254 1000 880] /ItalicAngle 0 /Ascent 880 /Descent -120 /CapHeight 880 /StemV 80 >>`,
    };
    const tuBytes = asciiBytes(toUnicode);
    const packedTu = await deflate(tuBytes);
    objects[cidToUnicodeId - 1] = { dict: `<< /Filter /FlateDecode /Length ${packedTu.length} >>`, stream: packedTu };

    // --- Serialize -------------------------------------------------------------
    const chunks = [];
    let offset = 0;
    const push = (data) => {
      const bytes = typeof data === 'string' ? asciiBytes(data) : data;
      chunks.push(bytes);
      offset += bytes.length;
    };
    const offsets = new Array(objects.length + 1).fill(0);
    push('%PDF-1.7\n');
    push(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a])); // binary comment marker
    for (let i = 0; i < objects.length; i++) {
      const id = i + 1;
      const obj = objects[i];
      if (!obj) throw new Error(`internal: missing object ${id}`);
      offsets[id] = offset;
      push(`${id} 0 obj\n${obj.dict}\n`);
      if (obj.stream) {
        push('stream\n');
        push(obj.stream);
        push('\nendstream\n');
      }
      push('endobj\n');
    }
    const xrefOffset = offset;
    let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
    for (let id = 1; id <= objects.length; id++) {
      xref += `${String(offsets[id]).padStart(10, '0')} 00000 n \n`;
    }
    push(xref);
    push(`trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R /Info ${infoId} 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`);

    const out = new Uint8Array(offset);
    let pos = 0;
    for (const c of chunks) { out.set(c, pos); pos += c.length; }
    return out;
  }
}

function f(n) {
  return (Math.round(n * 100) / 100).toString();
}

/** UTF-16BE hex string for Identity-H CID font. */
function cidHex(text) {
  let hex = '';
  for (let i = 0; i < text.length; i++) {
    const unit = text.charCodeAt(i);
    if (unit >= 0xD800 && unit <= 0xDFFF) { hex += '003F'; continue; } // skip surrogate pairs
    hex += unit.toString(16).padStart(4, '0').toUpperCase();
  }
  return hex;
}

function buildToUnicodeCMap(codes) {
  const sorted = Array.from(codes).sort((a, b) => a - b);
  const lines = [
    '/CIDInit /ProcSet findresource begin',
    '12 dict begin',
    'begincmap',
    '/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def',
    '/CMapName /Adobe-Identity-UCS def',
    '/CMapType 2 def',
    '1 begincodespacerange',
    '<0000> <FFFF>',
    'endcodespacerange',
  ];
  for (let i = 0; i < sorted.length; i += 100) {
    const part = sorted.slice(i, i + 100);
    lines.push(`${part.length} beginbfchar`);
    for (const c of part) {
      const h = c.toString(16).padStart(4, '0').toUpperCase();
      lines.push(`<${h}> <${h}>`);
    }
    lines.push('endbfchar');
  }
  lines.push('endcmap', 'CMapName currentdict /CMap defineresource pop', 'end', 'end');
  return lines.join('\n');
}

export { A4, isAsciiPrintable, deflate, sortTextItems };