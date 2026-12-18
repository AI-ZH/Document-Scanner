#!/usr/bin/env python3
"""Generate the app icons (PNG + SVG favicon) without external assets.

Usage: python3 tools/make_icons.py
Outputs: web/icons/{icon-192,icon-512,maskable-512,apple-touch-icon,favicon-32}.png + favicon.svg
"""
import os
from PIL import Image, ImageDraw, ImageFilter

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "web", "icons")
os.makedirs(OUT, exist_ok=True)

BLUE_TOP = (59, 130, 246)
BLUE_BOTTOM = (29, 78, 216)


def lerp(a, b, k):
    return tuple(int(round(a[i] + (b[i] - a[i]) * k)) for i in range(3))


def make_icon(size, maskable=False, rounded=True):
    S = 4  # supersample factor
    W = size * S
    img = Image.new("RGBA", (W, W), (0, 0, 0, 0))
    # ---- background gradient (full bleed for maskable, rounded square otherwise)
    grad = Image.new("RGBA", (W, W))
    px = grad.load()
    for y in range(W):
        col = lerp(BLUE_TOP, BLUE_BOTTOM, y / max(1, W - 1)) + (255,)
        for x in range(W):
            px[x, y] = col
    mask = Image.new("L", (W, W), 0)
    md = ImageDraw.Draw(mask)
    if maskable or not rounded:
        md.rectangle([0, 0, W, W], fill=255)
    else:
        r = int(W * 0.225)
        md.rounded_rectangle([0, 0, W, W], radius=r, fill=255)
    img.paste(grad, (0, 0), mask)

    d = ImageDraw.Draw(img)
    # content scale: maskable keeps everything inside the 80% safe circle
    c = W / 2
    k = 0.66 if maskable else 0.80  # content box fraction
    w = W * k
    x0, y0 = c - w / 2, c - w / 2
    x1, y1 = c + w / 2, c + w / 2

    # soft glow under the sheet
    glow = Image.new("RGBA", (W, W), (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow)
    gw, gh = w * 0.60, w * 0.78
    gx0, gy0 = c - gw / 2, c - gh / 2 + w * 0.03
    gd.rounded_rectangle([gx0, gy0, gx0 + gw, gy0 + gh], radius=int(w * 0.07), fill=(2, 10, 40, 150))
    glow = glow.filter(ImageFilter.GaussianBlur(int(W * 0.035)))
    img.alpha_composite(glow)
    d = ImageDraw.Draw(img)

    # white document sheet with folded corner
    sw_, sh_ = w * 0.60, w * 0.76
    sx0, sy0 = c - sw_ / 2, c - sh_ / 2 + w * 0.01
    sx1, sy1 = sx0 + sw_, sy0 + sh_
    fold = w * 0.17
    sheet = [
        (sx0 + w * 0.045, sy0), (sx1 - fold, sy0), (sx1, sy0 + fold),
        (sx1, sy1 - w * 0.045), (sx1 - w * 0.045, sy1), (sx0 + w * 0.045, sy1), (sx0, sy1 - w * 0.045), (sx0, sy0 + w * 0.045),
    ]
    d.polygon(sheet, fill=(255, 255, 255, 255))
    # folded corner flap
    d.polygon([(sx1 - fold, sy0), (sx1, sy0 + fold), (sx1 - fold, sy0 + fold)], fill=(191, 219, 254, 255))

    # text lines on the sheet
    line_col = BLUE_BOTTOM + (255,)
    lx0 = sx0 + sw_ * 0.17
    lx1 = sx1 - sw_ * 0.17
    lh = max(2, int(w * 0.055))
    ys = sy0 + sh_ * 0.46
    gap = sh_ * 0.155
    for i, frac in enumerate((0.78, 1.0, 0.62)):
        yy = ys + i * gap
        d.rounded_rectangle([lx0, yy, lx0 + (lx1 - lx0) * frac, yy + lh], radius=lh // 2, fill=line_col)

    # scan corner brackets (white, rounded caps simulated with circles)
    bl = w * 0.17          # bracket arm length
    bw = max(3, int(w * 0.055))  # bracket thickness
    pad = w * 0.015
    bx0, by0, bx1, by1 = x0 + pad, y0 + pad, x1 - pad, y1 - pad
    col = (255, 255, 255, 255)

    def bracket(cx, cy, dx, dy):
        d.rounded_rectangle([min(cx, cx + dx * bl), min(cy, cy + dy * bl), max(cx, cx + dx * bl), max(cy, cy + dy * bl)], radius=bw // 2, fill=col)
        d.rounded_rectangle([min(cx, cx + dx * bl), min(cy, cy + dy * bl), max(cx, cx + dx * bl), max(cy, cy + dy * bl)], radius=bw // 2, fill=col)

    # horizontal + vertical arms at each corner (outer edge aligned)
    def corner(cx, cy, dx, dy):
        hx0 = cx if dx > 0 else cx - bl
        hy0 = cy if dy > 0 else cy - bw
        d.rounded_rectangle([hx0, hy0, hx0 + bl, hy0 + bw], radius=bw // 2, fill=col)
        vx0 = cx if dx > 0 else cx - bw
        vy0 = cy if dy > 0 else cy - bl
        d.rounded_rectangle([vx0, vy0, vx0 + bw, vy0 + bl], radius=bw // 2, fill=col)

    corner(bx0, by0, +1, +1)
    corner(bx1, by1, -1, -1)
    corner(bx1, by0, -1, +1)
    corner(bx0, by1, +1, -1)

    return img.resize((size, size), Image.LANCZOS)


def make_foreground(size):
    """Transparent adaptive-icon foreground (sheet + scan brackets inside the 66/108 safe zone)."""
    S = 4
    W = size * S
    img = Image.new("RGBA", (W, W), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    c = W / 2
    w = W * 0.54  # content box -> comfortably inside the safe circle
    x0, y0 = c - w / 2, c - w / 2
    x1, y1 = c + w / 2, c + w / 2
    sw_, sh_ = w * 0.60, w * 0.76
    sx0, sy0 = c - sw_ / 2, c - sh_ / 2 + w * 0.01
    sx1, sy1 = sx0 + sw_, sy0 + sh_
    fold = w * 0.17
    sheet = [
        (sx0 + w * 0.045, sy0), (sx1 - fold, sy0), (sx1, sy0 + fold),
        (sx1, sy1 - w * 0.045), (sx1 - w * 0.045, sy1), (sx0 + w * 0.045, sy1), (sx0, sy1 - w * 0.045), (sx0, sy0 + w * 0.045),
    ]
    d.polygon(sheet, fill=(255, 255, 255, 255))
    d.polygon([(sx1 - fold, sy0), (sx1, sy0 + fold), (sx1 - fold, sy0 + fold)], fill=(191, 219, 254, 255))
    lx0 = sx0 + sw_ * 0.17
    lx1 = sx1 - sw_ * 0.17
    lh = max(2, int(w * 0.055))
    ys = sy0 + sh_ * 0.46
    gap = sh_ * 0.155
    for i, frac in enumerate((0.78, 1.0, 0.62)):
        yy = ys + i * gap
        d.rounded_rectangle([lx0, yy, lx0 + (lx1 - lx0) * frac, yy + lh], radius=lh // 2, fill=BLUE_BOTTOM + (255,))
    bl = w * 0.17
    bw = max(3, int(w * 0.055))
    pad = w * 0.015
    bx0, by0, bx1, by1 = x0 + pad, y0 + pad, x1 - pad, y1 - pad
    col = (255, 255, 255, 255)

    def corner(cx, cy, dx, dy):
        hx0 = cx if dx > 0 else cx - bl
        hy0 = cy if dy > 0 else cy - bw
        d.rounded_rectangle([hx0, hy0, hx0 + bl, hy0 + bw], radius=bw // 2, fill=col)
        vx0 = cx if dx > 0 else cx - bw
        vy0 = cy if dy > 0 else cy - bl
        d.rounded_rectangle([vx0, vy0, vx0 + bw, vy0 + bl], radius=bw // 2, fill=col)

    corner(bx0, by0, +1, +1)
    corner(bx1, by1, -1, -1)
    corner(bx1, by0, -1, +1)
    corner(bx0, by1, +1, -1)
    return img.resize((size, size), Image.LANCZOS)


def make_android_icons():
    res = os.path.join(ROOT, "android", "app", "src", "main", "res")
    if not os.path.isdir(os.path.join(ROOT, "android")):
        return
    dens = {"mdpi": 1, "hdpi": 1.5, "xhdpi": 2, "xxhdpi": 3, "xxxhdpi": 4}
    for name, k in dens.items():
        d = os.path.join(res, "mipmap-" + name)
        os.makedirs(d, exist_ok=True)
        make_icon(int(48 * k), maskable=True, rounded=False).convert("RGB").save(os.path.join(d, "ic_launcher.png"))
        make_foreground(int(108 * k)).save(os.path.join(d, "ic_launcher_foreground.png"))


def main():
    make_icon(192).save(os.path.join(OUT, "icon-192.png"))
    make_icon(512).save(os.path.join(OUT, "icon-512.png"))
    make_icon(512, maskable=True).save(os.path.join(OUT, "maskable-512.png"))
    make_icon(180).save(os.path.join(OUT, "apple-touch-icon.png"))
    make_icon(32).save(os.path.join(OUT, "favicon-32.png"))
    with open(os.path.join(OUT, "favicon.svg"), "w", encoding="utf-8") as f:
        f.write('''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#3B82F6"/><stop offset="1" stop-color="#1D4ED8"/>
    </linearGradient>
  </defs>
  <rect width="64" height="64" rx="14" fill="url(#g)"/>
  <path d="M23 17h14l6 6v24H23z" fill="#fff"/>
  <path d="M37 17v6h6z" fill="#BFDBFE"/>
  <g stroke="#1D4ED8" stroke-width="3" stroke-linecap="round">
    <path d="M28 30h11M28 35h11M28 40h7"/>
  </g>
  <g stroke="#fff" stroke-width="3.4" stroke-linecap="round" fill="none">
    <path d="M12 20v-5a3 3 0 0 1 3-3h5"/><path d="M44 12h5a3 3 0 0 1 3 3v5"/>
    <path d="M52 44v5a3 3 0 0 1-3 3h-5"/><path d="M20 52h-5a3 3 0 0 1-3-3v-5"/>
  </g>
</svg>''')
    make_android_icons()
    print("icons written to", OUT)


if __name__ == "__main__":
    main()