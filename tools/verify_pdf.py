#!/usr/bin/env python3
"""Validate a generated PDF with independent parsers (PyMuPDF + pypdf).

Usage: python3 tools/verify_pdf.py file.pdf [terms.json]
Exit code 0 on success; prints a JSON summary.
"""
import sys, json, os
import fitz  # PyMuPDF
from pypdf import PdfReader


def main():
    pdf_path = sys.argv[1]
    terms = json.loads(sys.argv[2]) if len(sys.argv) > 2 else None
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
    out["ok"] = bool(ok)
    print(json.dumps(out, ensure_ascii=False, indent=1))
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    main()