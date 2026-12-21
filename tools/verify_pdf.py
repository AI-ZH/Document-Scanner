#!/usr/bin/env python3
"""Validate a generated PDF with independent parsers (PyMuPDF + pypdf).

Usage: python3 tools/verify_pdf.py file.pdf [terms.json]
Exit code 0 on success; prints a JSON summary.
"""
import sys, json, os
import fitz  # PyMuPDF
from pypdf import PdfReader


def text_align(page):
    """Does the invisible text layer sit on top of the visible ink?

    Rasterises the page and checks, for every extracted word box, whether the
    ink of the printed word falls inside that box (centre sample + ink share).
    A text layer shifted by a line (the classic double-layer bug) scores < 0.2
    on centre_hit, a well aligned layer scores > 0.8.
    """
    try:
        import numpy as np
    except Exception:
        return None
    S = 1.5
    pix = page.get_pixmap(matrix=fitz.Matrix(S, S))
    a = np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.h, pix.w, pix.n)[:, :, :3].mean(axis=2)
    dark = a < 120
    words = page.get_text("words")
    if not words or not dark.any():
        return {"words": len(words)}
    hit = 0
    mask = np.zeros_like(dark)
    for w in words:
        cx = int((w[0] + w[2]) / 2 * S)
        cy = int((w[1] + w[3]) / 2 * S)
        if dark[max(0, cy - 3):cy + 4, max(0, cx - 3):cx + 4].any():
            hit += 1
        mask[max(0, int(w[1] * S)):int(w[3] * S) + 1, max(0, int(w[0] * S)):int(w[2] * S) + 1] = 1
    return {
        "words": len(words),
        "center_hit": round(hit / len(words), 3),
        "ink_cov": round(float((dark & mask).sum() / dark.sum()), 3),
    }


def main():
    args = [a for a in sys.argv[1:] if not a.startswith('--')]
    flags = {a for a in sys.argv[1:] if a.startswith('--')}
    require_align = '--align' in flags
    pdf_path = args[0]
    terms = json.loads(args[1]) if len(args) > 1 and args[1] not in ('-', '') else None
    out = {"file": pdf_path, "size": os.path.getsize(pdf_path)}
    doc = fitz.open(pdf_path)
    out["pages"] = len(doc)
    out["metadata"] = {k: v for k, v in doc.metadata.items() if v}
    page_info = []
    all_text = ""
    for i, page in enumerate(doc):
        text = page.get_text()
        all_text += text + "\n"
        imgs = page.get_images(full=True)
        info = {
            "page": i + 1,
            "size_pt": [round(page.rect.width, 2), round(page.rect.height, 2)],
            "images": len(imgs),
            "image_px": [imgs[0][2], imgs[0][3]] if imgs else None,
            "text_len": len(text),
            "text_head": text.strip().replace("\n", " ")[:80],
        }
        al = text_align(page)
        if al and al.get("words"):
            info["text_align"] = al
        if terms:
            hits = []
            for t in terms:
                rects = page.search_for(t)
                if rects:
                    hits.append({"term": t, "rect": [round(v, 1) for v in rects[0]]})
            info["hits"] = hits
        page_info.append(info)
    out["page_info"] = page_info
    out["text"] = all_text

    # Second independent parser
    try:
        rd = PdfReader(pdf_path)
        out["pypdf_pages"] = len(rd.pages)
        out["pypdf_text_len"] = sum(len((p.extract_text() or "")) for p in rd.pages)
        out["pypdf_meta_title"] = str(rd.metadata.title) if rd.metadata else ""
        out["pdf_is_encrypted"] = rd.is_encrypted
    except Exception as e:  # noqa
        out["pypdf_error"] = repr(e)

    ok = out["pages"] >= 1 and all(p["images"] >= 1 for p in page_info)
    if terms:
        for p in page_info:
            ok = ok and len(p.get("hits", [])) > 0
    # Text layer must overlap the printed words it describes (opt-in: only
    # meaningful for OCR pages whose image really contains the words).
    if require_align:
        out["align_required"] = True
        for p in page_info:
            al = p.get("text_align")
            if al and al.get("words", 0) >= 3:
                ok = ok and al.get("center_hit", 0) >= 0.6
    out["ok"] = bool(ok)
    print(json.dumps(out, ensure_ascii=False, indent=1))
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    main()