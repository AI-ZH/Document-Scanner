#!/usr/bin/env python3
"""Generate synthetic "phone photo of a document" fixtures for CV tests, the
E2E run and the demo camera feed. Output: tests/fixtures/."""
import os, sys, math, random
import numpy as np
from PIL import Image, ImageDraw, ImageFont, ImageFilter

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "tests", "fixtures")
os.makedirs(OUT, exist_ok=True)

FONT_CJK = "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc"
FONT_CJK_BOLD = "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc"
if not os.path.exists(FONT_CJK):
    FONT_CJK = "/usr/share/fonts/truetype/droid/DroidSansFallbackFull.ttf"
    FONT_CJK_BOLD = FONT_CJK


def font(size, bold=False, cjk=True):
    path = FONT_CJK_BOLD if bold else FONT_CJK
    if cjk and path.endswith(".ttc"):
        try:
            return ImageFont.truetype(path, size, index=2)  # SC face
        except Exception:
            return ImageFont.truetype(path, size)
    return ImageFont.truetype(path, size)


def make_page_1(w=1200, h=1697):
    """A Chinese/English contract page."""
    img = Image.new("RGB", (w, h), (252, 250, 245))
    d = ImageDraw.Draw(img)
    m = int(w * 0.09)
    y = int(h * 0.07)
    # letterhead
    d.rectangle([m, y, m + 14, y + 52], fill=(28, 78, 160))
    d.text((m + 30, y - 2), "示例办公服务有限公司", font=font(40, True), fill=(24, 32, 48))
    d.text((m + 30, y + 52), "SAMPLE OFFICE SERVICES CO., LTD.", font=font(19), fill=(90, 98, 110))
    d.line([m, y + 100, w - m, y + 100], fill=(28, 78, 160), width=4)
    y += 140
    d.text((m, y), "文档扫描服务合同", font=font(58, True), fill=(15, 18, 24))
    d.text((w - m - 330, y + 26), "Contract No.: DS-2026-018", font=font(22), fill=(70, 76, 88))
    y += 120
    info = [
        ("甲方 Party A", "示例客户有限公司"),
        ("乙方 Party B", "示例办公服务有限公司"),
        ("签订日期 Date", "2026年12月18日"),
    ]
    for k, v in info:
        d.text((m, y), k, font=font(26, True), fill=(30, 36, 48))
        d.text((m + 260, y), v, font=font(26), fill=(30, 36, 48))
        y += 48
    y += 20
    paras = [
        "第一条 服务内容。乙方为甲方提供文档扫描、OCR 文字识别与双层 PDF 归档服务，",
        "扫描分辨率不低于 300 DPI，支持自动纠偏、去黑边与影像增强处理。",
        "1.1 The scanner shall rectify perspective distortion, trim dark borders, and",
        "remove shadows before exporting searchable PDF files (PDF/A friendly).",
        "1.2 All processing is performed on-device; no document ever leaves the phone.",
        "第二条 交付标准。输出文件须支持全文检索、复制与无障碍朗读，文本层与影像层",
        "须精确对齐；档案级模式输出 A4 幅面、300 DPI 的高质量影像。",
        "第三条 保密义务。双方对在合作过程中知悉的对方商业秘密负有保密责任。",
    ]
    for line in paras:
        d.text((m, y), line, font=font(25), fill=(28, 30, 36))
        y += 46
    y += 30
    # simple table
    cols = [m, m + 220, m + 560, w - m]
    rows = ["序号 No.", "项目 Item", "金额 Amount (CNY)"]
    for i, c in enumerate(rows):
        d.rectangle([cols[i], y, cols[i + 1], y + 52], outline=(40, 46, 58), width=2)
        d.text((cols[i] + 16, y + 12), c, font=font(24, True), fill=(24, 30, 40))
    data = [("01", "Document scanning (300 DPI)", "12,000.00"), ("02", "OCR double-layer PDF", "8,500.00"), ("03", "Archival enhancement", "6,800.00")]
    y += 52
    for r in data:
        for i, c in enumerate(r):
            d.rectangle([cols[i], y, cols[i + 1], y + 50], outline=(40, 46, 58), width=2)
            d.text((cols[i] + 16, y + 12), c, font=font(23), fill=(30, 34, 42))
        y += 50
    y += 70
    d.text((m, y), "甲方（盖章）：", font=font(26), fill=(30, 36, 48))
    d.text((w // 2 + 40, y), "乙方（盖章）：", font=font(26), fill=(30, 36, 48))
    # red seal (ellipse + star + text)
    cx, cy, rr = int(w * 0.72), y + 120, 96
    d.ellipse([cx - rr, cy - rr, cx + rr, cy + rr], outline=(196, 40, 40), width=6)
    d.ellipse([cx - rr + 12, cy - rr + 12, cx + rr - 12, cy + rr - 12], outline=(196, 40, 40), width=2)
    pts = []
    for k in range(10):
        ang = -math.pi / 2 + k * math.pi / 5
        r = 34 if k % 2 == 0 else 14
        pts.append((cx + r * math.cos(ang), cy + r * math.sin(ang)))
    d.polygon(pts, fill=(196, 40, 40))
    d.text((cx - 60, cy + rr - 40), "合同专用章", font=font(22, True), fill=(196, 40, 40))
    # handwriting-like signature (bezier-ish polyline)
    rnd = random.Random(7)
    sx, sy = int(w * 0.2), y + 110
    pts = []
    for k in range(40):
        pts.append((sx + k * 6, sy + math.sin(k * 0.7) * 16 + rnd.randint(-6, 6)))
    d.line(pts, fill=(20, 40, 120), width=4, joint="curve")
    return img


def make_page_2(w=1200, h=1697):
    """A mostly-English report page with a heading and English + Chinese lines."""
    img = Image.new("RGB", (w, h), (255, 255, 255))
    d = ImageDraw.Draw(img)
    m = int(w * 0.1)
    y = int(h * 0.08)
    d.text((m, y), "QUARTERLY ARCHIVE REPORT", font=font(52, True), fill=(18, 22, 30))
    y += 84
    d.text((m, y), "档案数字化季度报告 · 2026 Q4", font=font(30), fill=(52, 60, 74))
    y += 70
    d.line([m, y, w - m, y], fill=(110, 116, 128), width=2)
    y += 44
    lines = [
        "This report summarises the digitisation of paper archives for the fourth",
        "quarter of 2026. A total of 12,480 pages were scanned, indexed and",
        "released as searchable PDF documents with invisible OCR text layers.",
        "Key results:",
        "• Scan resolution: 300 DPI, colour balanced, deskewed automatically",
        "• Average pages per batch: 8.5 (single PDF per batch)",
        "• Archival quality images stored alongside the original captures",
        "本报告总结了 2026 年第四季度纸质档案数字化工作的完成情况。",
        "本季度共扫描、著录并发布 12,480 页双层 PDF 文档，全部支持全文检索。",
        "重点指标：扫描分辨率 300 DPI，自动纠偏，自动去除黑边与阴影。",
        "Next steps: complete the remaining boxes in Q1 and publish an open API.",
    ]
    for line in lines:
        d.text((m, y), line, font=font(26), fill=(26, 30, 38))
        y += 48
    y += 20
    # barcode-ish block
    rnd = random.Random(3)
    x = m
    while x < m + 330:
        bw = rnd.choice([2, 3, 5])
        if rnd.random() < 0.55:
            d.rectangle([x, y, x + bw, y + 70], fill=(20, 20, 20))
        x += bw + rnd.choice([2, 3])
    d.text((m + 360, y + 18), "ARCHIVE-ID 2026-Q4-000871", font=font(22), fill=(40, 46, 56))
    return img


def make_receipt(w=620, h=1500):
    img = Image.new("RGB", (w, h), (250, 250, 248))
    d = ImageDraw.Draw(img)
    m = 46
    y = 70
    d.text((m + 40, y), "便利店购物小票", font=font(40, True), fill=(20, 20, 20))
    y += 70
    d.text((m, y), "RECEIPT  No. 20261218-0042", font=font(22), fill=(40, 40, 40))
    d.text((m, y + 34), "2026-12-18  14:32  收银员: 07", font=font(22), fill=(40, 40, 40))
    y += 100
    d.line([m, y, w - m, y], fill=(60, 60, 60), width=2)
    y += 26
    items = [("矿泉水 550ml", "2.00"), ("全麦面包", "8.50"), ("鲜牛奶 250ml", "6.80"), ("笔记本 A5", "12.00"), ("中性笔 黑色", "3.50"), ("苹果 2个", "7.60"), ("洗衣液 1kg", "26.90"), ("抽纸 3包", "15.80")]
    for name, price in items:
        d.text((m, y), name, font=font(26), fill=(25, 25, 25))
        d.text((w - m - 110, y), price, font=font(26), fill=(25, 25, 25))
        y += 48
    d.line([m, y, w - m, y], fill=(60, 60, 60), width=2)
    y += 24
    d.text((m, y), "合计 TOTAL", font=font(34, True), fill=(15, 15, 15))
    d.text((w - m - 170, y), "83.10", font=font(36, True), fill=(15, 15, 15))
    y += 70
    d.text((m, y), "Thank you for shopping with us!", font=font(22), fill=(40, 40, 40))
    return img


def perspective_coeffs(src_size, dst_quad):
    """PIL PERSPECTIVE coefficients mapping output pixel (x,y) -> input (u,v),
    such that src rect (0,0,w,h) is drawn onto dst_quad [(x,y)*4 TL,TR,BR,BL]."""
    w, h = src_size
    src = [(0, 0), (w, 0), (w, h), (0, h)]
    dst = dst_quad
    A = []
    B = []
    for (u, v), (x, y) in zip(src, dst):
        A.append([x, y, 1, 0, 0, 0, -u * x, -u * y])
        B.append(u)
        A.append([0, 0, 0, x, y, 1, -v * x, -v * y])
        B.append(v)
    res = np.linalg.solve(np.array(A, dtype=np.float64), np.array(B, dtype=np.float64))
    return tuple(res.tolist())


def compose_photo(page, canvas_size, dst_quad, bg, light=None, shadow=False, noise=4.0, blur=0.6, seed=1, jpeg_q=88):
    """Render `page` onto a background with perspective + lighting."""
    W, H = canvas_size
    rnd = np.random.default_rng(seed)
    # background: base colour + vignette/gradient + fine noise
    base = np.zeros((H, W, 3), dtype=np.float32)
    for c in range(3):
        base[..., c] = bg[c]
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    grad = 0.82 + 0.30 * (xx / W) * (0.6 + 0.4 * yy / H)
    base *= grad[..., None]
    if light is not None:
        # a soft directional light gradient (0..1 multiplier range)
        lx, ly = light
        g = 1.0 - 0.5 * ((xx / W - lx) ** 2 + (yy / H - ly) ** 2)
        base *= np.clip(g, 0.45, 1.15)[..., None]
    base += rnd.normal(0, 3.2 if bg[0] < 100 else 1.8, size=base.shape).astype(np.float32)
    backdrop = Image.fromarray(np.clip(base, 0, 255).astype(np.uint8), "RGB")

    coeffs = perspective_coeffs(page.size, dst_quad)
    warped = page.transform(canvas_size, Image.Transform.PERSPECTIVE, coeffs, Image.Resampling.BICUBIC, fillcolor=None)
    # mask of where page was drawn
    mask_src = Image.new("L", page.size, 255)
    mask = mask_src.transform(canvas_size, Image.Transform.PERSPECTIVE, coeffs, Image.Resampling.BILINEAR, fillcolor=0)

    if shadow:
        sh = mask.filter(ImageFilter.GaussianBlur(10))
        sh_arr = np.asarray(sh, dtype=np.float32) / 255.0
        back_arr = np.asarray(backdrop, dtype=np.float32)
        # shadow offset slightly down-right
        off = np.roll(np.roll(sh_arr, 10, axis=0), 8, axis=1)
        back_arr *= (1 - 0.45 * off)[..., None]
        backdrop = Image.fromarray(np.clip(back_arr, 0, 255).astype(np.uint8), "RGB")

    # combine page over backdrop via mask
    out = Image.composite(warped, backdrop, mask)
    arr = np.asarray(out, dtype=np.float32)
    # uneven lighting across the page itself (shadow of the photographer)
    uneven = 0.80 + 0.28 * (1 - np.abs((xx / W) - 0.35) * 1.2) + 0.1 * (yy / H)
    arr *= np.clip(uneven, 0.62, 1.08)[..., None]
    arr += rnd.normal(0, noise, size=arr.shape).astype(np.float32)
    out = Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8), "RGB")
    if blur:
        out = out.filter(ImageFilter.GaussianBlur(blur))
    return out


def main():
    p1 = make_page_1()
    p2 = make_page_2()
    rc = make_receipt()
    p1.save(os.path.join(OUT, "page_cn.png"))
    p2.save(os.path.join(OUT, "page_en.png"))
    rc.save(os.path.join(OUT, "page_receipt.png"))

    # photo 1: landscape phone photo of the contract on a dark wooden desk
    ph1 = compose_photo(
        p1, (1600, 1200),
        dst_quad=[(318, 118), (1236, 88), (1322, 1096), (238, 1128)],
        bg=(46, 34, 26), light=(0.85, 0.15), shadow=True, seed=11, jpeg_q=88,
    )
    ph1.save(os.path.join(OUT, "photo_contract.jpg"), quality=88)

    # photo 2: report on a light grey desk with a ~3.2° clockwise skew
    ang = math.radians(3.4)
    cx, cy = 800, 600
    bw, bh = 306, 472  # half-extents of a ~612x944 page in the 1600x1200 photo
    base_quad = [(-bw, -bh), (bw, -bh), (bw, bh), (-bw, bh)]
    quad2 = []
    for (x, y) in base_quad:
        rx = x * math.cos(ang) - y * math.sin(ang)
        ry = x * math.sin(ang) + y * math.cos(ang)
        quad2.append((cx + rx, cy + ry))
    ph2 = compose_photo(
        p2, (1600, 1200), dst_quad=quad2,
        bg=(168, 166, 160), light=(0.1, 0.9), shadow=True, seed=23, jpeg_q=88,
    )
    ph2.save(os.path.join(OUT, "photo_report.jpg"), quality=88)

    # photo 3: narrow receipt on dark desk
    ph3 = compose_photo(
        rc, (1200, 1600),
        dst_quad=[(368, 96), (818, 86), (858, 1512), (336, 1522)],
        bg=(30, 30, 34), light=(0.5, 0.0), shadow=True, seed=31, jpeg_q=88,
    )
    ph3.save(os.path.join(OUT, "photo_receipt.jpg"), quality=88)

    # photo 4: document filling the whole frame, slight skew, shadow gradient
    ang = math.radians(-2.6)
    quad4 = []
    for (x, y) in [(-980, -1290), (980, -1290), (980, 1290), (-980, 1290)]:
        rx = x * math.cos(ang) - y * math.sin(ang)
        ry = x * math.sin(ang) + y * math.cos(ang)
        quad4.append((960 + rx, 1300 + ry))
    ph4 = compose_photo(
        p1, (1920, 2600), dst_quad=quad4,
        bg=(250, 250, 250), light=(0.2, 0.1), shadow=False, seed=41, jpeg_q=90, blur=0.8,
    )
    ph4.save(os.path.join(OUT, "photo_fullframe.jpg"), quality=90)

    print("fixtures written to", OUT)
    for f in sorted(os.listdir(OUT)):
        print("  ", f, os.path.getsize(os.path.join(OUT, f)))


if __name__ == "__main__":
    main()