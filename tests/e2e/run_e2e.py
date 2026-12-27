#!/usr/bin/env python3
"""End-to-end test for Document Scanner (web/PWA) in headless Chromium.

Covers: import photos → edge detection → editor → filter reprocess → corner
editor (drag + apply) → OCR double-layer PDF export → images ZIP export →
language switch → live camera scan with a fake video device.

Usage:  python3 tests/e2e/run_e2e.py [--no-camera] [--keep-shots]
Requires: playwright (python), chromium, ffmpeg, PyMuPDF + pypdf (for PDF check).

Outputs: docs/screenshots/*.png, tests/.out/e2e-ocr.pdf, tests/.out/e2e-images.zip
"""
import base64
import functools
import http.server
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import threading
import zipfile

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "..", ".."))
WEB = os.path.join(ROOT, "web")
FIX = os.path.join(ROOT, "tests", "fixtures")
OUT = os.path.join(ROOT, "tests", ".out")
SHOTS = os.path.join(ROOT, "docs", "screenshots")
os.makedirs(OUT, exist_ok=True)
os.makedirs(SHOTS, exist_ok=True)

CHROME = os.environ.get("CHROMIUM_PATH", "/usr/local/bin/chromium")
if not os.path.exists(CHROME):
    CHROME = None

args = sys.argv[1:]
NO_CAMERA = "--no-camera" in args

from playwright.sync_api import sync_playwright  # noqa: E402


def free_port():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    p = s.getsockname()[1]
    s.close()
    return p


def start_server():
    port = free_port()
    class Quiet(http.server.SimpleHTTPRequestHandler):
        def log_message(self, *a, **k):
            pass
    handler = functools.partial(Quiet, directory=WEB)
    httpd = http.server.ThreadingHTTPServer(("127.0.0.1", port), handler)
    t = threading.Thread(target=httpd.serve_forever, daemon=True)
    t.start()
    return port, httpd


def make_fake_video(tmp):
    """Letterbox photo_contract.jpg into a 1280x720 4s y4m loop for the fake camera."""
    out = os.path.join(tmp, "fake_cam.y4m")
    cmd = [
        "ffmpeg", "-y", "-loop", "1", "-i", os.path.join(FIX, "photo_contract.jpg"),
        "-t", "4", "-r", "12",
        "-vf", "scale=960:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2:color=0x8a8f98",
        "-pix_fmt", "yuv420p", out,
    ]
    r = subprocess.run(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
    if r.returncode != 0:
        print(r.stderr.decode()[-400:])
        raise SystemExit("ffmpeg failed to build fake camera video")
    return out


def shot(page, name):
    path = os.path.join(SHOTS, name)
    page.screenshot(path=path)
    print("  screenshot →", os.path.relpath(path, ROOT))


def blob_to_file(page, path):
    b64 = page.evaluate("""async () => {
        const buf = new Uint8Array(await window.__lastExport.blob.arrayBuffer());
        let s = ''; const CH = 0x8000;
        for (let i = 0; i < buf.length; i += CH) s += String.fromCharCode.apply(null, buf.subarray(i, i + CH));
        return btoa(s);
    }""")
    data = base64.b64decode(b64)
    with open(path, "wb") as f:
        f.write(data)
    return len(data)


def main():
    port, httpd = start_server()
    base = f"http://127.0.0.1:{port}/index.html"
    tmp = tempfile.mkdtemp(prefix="ds-e2e-")
    fake_video = None
    if not NO_CAMERA:
        try:
            fake_video = make_fake_video(tmp)
        except SystemExit as e:
            print("WARN:", e)

    logs = []
    failures = []

    def check(cond, msg):
        if cond:
            print("  ✓", msg)
        else:
            print("  ✗ FAIL:", msg)
            failures.append(msg)

    with sync_playwright() as p:
        launch_args = [
            "--no-sandbox", "--disable-gpu", "--enable-unsafe-swiftshader",
            "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream",
        ]
        if fake_video:
            launch_args.append(f"--use-file-for-fake-video-capture={fake_video}")
        browser = p.chromium.launch(executable_path=CHROME, headless=True, args=launch_args)
        ctx = browser.new_context(
            viewport={"width": 390, "height": 844}, device_scale_factor=2,
            is_mobile=True, has_touch=True, locale="en-US",
            permissions=["camera"],
        )
        page = ctx.new_page()
        page.on("console", lambda m: logs.append(f"[{m.type}] {m.text}") if m.type in ("error", "warning") else None)
        page.on("pageerror", lambda e: logs.append(f"[pageerror] {e}"))

        def wait_editor_ready(timeout=90000):
            page.wait_for_selector(".view-editor", timeout=timeout)
            page.wait_for_function("""() => {
                const s = window.__ds.state; const d = s.doc;
                const cv = document.querySelector('.preview-img');
                if (!d || !d.pages.length) return false;
                if (!d.pages.every(p => p.processedAt && p.outW)) return false;
                return cv && cv.width > 0;
            }""", timeout=timeout)

        def wait_reprocessed(prev_ts):
            page.wait_for_function("""(prev) => {
                const s = window.__ds.state; const d = s.doc;
                if (!d) return false;
                const p = d.pages[s.pageIndex];
                const busy = document.querySelector('.preview-busy');
                const cv = document.querySelector('.preview-img');
                return p && p.processedAt > prev && (!busy || busy.hidden) && cv && cv.width > 0;
            }""", arg=prev_ts, timeout=90000)

        print("1. Load home (English)")
        page.goto(base, wait_until="load")
        page.wait_for_selector(".view-home h1", timeout=15000)
        check(page.inner_text("h1").strip() == "Document Scanner", "home renders in English")
        check(page.evaluate("() => window.__ds.version") == "2.11.0", "app version is 2.11.0")
        page.wait_for_timeout(500)
        ls = page.evaluate("""() => { const b = document.querySelector('.lang-switch'); if (!b) return null;
            const r = b.getBoundingClientRect(); const sub = document.querySelector('.brand-text p');
            return {w: Math.round(r.width), h: Math.round(r.height), opts: [...b.querySelectorAll('.lang-opt')].map(e => e.textContent),
                    on: [...b.querySelectorAll('.lang-opt.on')].map(e => e.textContent), aria: b.getAttribute('aria-label'),
                    role: b.getAttribute('role'), subClip: sub.scrollWidth - sub.clientWidth}; }""")
        print("  lang switch:", ls)
        check(ls is not None and ls["opts"] == ["中", "EN"], "language switch shows both 中 and EN")
        check(ls["on"] == ["EN"] and ls["role"] == "switch" and "language" in ls["aria"].lower(), "active half is EN and the control is labelled as a language switch")
        check(ls["h"] >= 40 and ls["w"] >= 70, f"language switch is a comfortable tap target ({ls['w']}x{ls['h']})")
        check(ls["subClip"] <= 0, "header subtitle is not clipped next to the language switch")

        print("2. Import two photos → editor")
        page.click('[data-act="home-import"]')
        page.set_input_files("#global-import", [f"{FIX}/photo_contract.jpg", f"{FIX}/photo_report.jpg"])
        wait_editor_ready()
        info = page.evaluate("""() => { const d = window.__ds.state.doc; return d.pages.map(p => {
            const c = p.corners || [];
            const side = (a, b) => (c[a] && c[b]) ? Math.hypot(c[b].x - c[a].x, c[b].y - c[a].y) : 0;
            return {w:p.outW,h:p.outH,dpi:p.dpi,filter:p.filter,det:p.detected,skew:p.skew,c:p.corners,
                    textTrimmed:p.textTrimmed, autoCrop:p.autoCrop, textCrop:p.textCrop,
                    pagePortrait: side(3, 0) > side(1, 0)};
        }); }""")
        print("  pages:", json.dumps([{k: v for k, v in x.items() if k != 'c'} for x in info]))
        check(len(info) == 2, "two pages created")
        check(info[0]["det"] is True and info[0]["c"] is not None, "page 1 corners auto-detected")
        c0 = info[0]["c"]
        check(abs(c0[0]["x"] - 318) < 8 and abs(c0[0]["y"] - 118) < 8, f"page 1 TL corner ≈ ground truth ({c0[0]})")
        check(info[0]["w"] > 700 and info[0]["h"] > 700, "page 1 perspective-corrected")
        check(info[0]["textTrimmed"] is True and info[1]["textTrimmed"] is True, "text-adaptive crop trims blank margins by default")
        check(info[1]["pagePortrait"] is True, "page 2 is a portrait page in the photo (edges mapped upright)")
        page.wait_for_timeout(300)
        shot(page, "editor.png")
        fade = page.evaluate("""() => { const el = document.querySelector('.action-row'); if (!el) return null;
            return {fadeR: el.classList.contains('fade-r'), fadeL: el.classList.contains('fade-l'), more: el.scrollWidth - el.clientWidth}; }""")
        print("  action rail fades:", fade)
        check(fade is not None and fade["more"] > 0 and fade["fadeR"] is True and fade["fadeL"] is False, "action rail with off-screen chips fades its right edge")
        page.evaluate("() => { const el = document.querySelector('.action-row'); el.scrollLeft = el.scrollWidth; el.dispatchEvent(new Event('scroll')); }")
        page.wait_for_timeout(120)
        fade2 = page.evaluate("() => { const el = document.querySelector('.action-row'); return {fadeR: el.classList.contains('fade-r'), fadeL: el.classList.contains('fade-l')}; }")
        check(fade2["fadeR"] is False and fade2["fadeL"] is True, "at the end of the rail the fade flips to the left edge")
        page.evaluate("() => { const el = document.querySelector('.action-row'); el.scrollLeft = 0; el.dispatchEvent(new Event('scroll')); }")
        page.wait_for_timeout(120)

        print("2b. Editor toggles: text crop & auto crop on/off")
        wid0 = info[0]["w"]
        prev = page.evaluate("() => window.__ds.state.doc.pages[0].processedAt")
        page.click('[data-act="editor-textcrop"]')
        wait_reprocessed(prev)
        t1 = page.evaluate("() => { const p = window.__ds.state.doc.pages[0]; return {w:p.outW,h:p.outH,textCrop:p.textCrop,trim:p.textTrimmed}; }")
        print("  text crop off:", t1)
        check(t1["textCrop"] is False and t1["trim"] is False and t1["w"] > wid0 + 20, "text crop switch off → full page (wider)")
        prev = page.evaluate("() => window.__ds.state.doc.pages[0].processedAt")
        page.click('[data-act="editor-textcrop"]')
        wait_reprocessed(prev)
        t2 = page.evaluate("() => { const p = window.__ds.state.doc.pages[0]; return {w:p.outW,h:p.outH,textCrop:p.textCrop,trim:p.textTrimmed}; }")
        print("  text crop on:", t2)
        check(t2["textCrop"] is True and t2["trim"] is True and abs(t2["w"] - wid0) <= 2, "text crop switch on → trimmed again")
        prev = page.evaluate("() => window.__ds.state.doc.pages[0].processedAt")
        page.click('[data-act="editor-autocrop"]')
        wait_reprocessed(prev)
        a1 = page.evaluate("() => { const p = window.__ds.state.doc.pages[0]; return {w:p.outW,h:p.outH,autoCrop:p.autoCrop,trim:p.textTrimmed}; }")
        print("  auto crop off:", a1)
        check(a1["autoCrop"] is False and 900 < a1["w"] < 1150 and a1["trim"] is True, "auto crop switch off → page from the whole photo, text crop still trims to the text block")
        prev = page.evaluate("() => window.__ds.state.doc.pages[0].processedAt")
        page.click('[data-act="editor-textcrop"]')
        wait_reprocessed(prev)
        a1b = page.evaluate("() => { const p = window.__ds.state.doc.pages[0]; return {w:p.outW,h:p.outH,trim:p.textTrimmed}; }")
        print("  auto crop off + text crop off:", a1b)
        check(a1b["trim"] is False and a1b["w"] > a1["w"] + 30 and a1b["h"] >= a1["h"], "both switches off → no auto edge crop and no text trim (only border/deskew cleanup)")
        prev = page.evaluate("() => window.__ds.state.doc.pages[0].processedAt")
        page.click('[data-act="editor-textcrop"]')
        wait_reprocessed(prev)
        prev = page.evaluate("() => window.__ds.state.doc.pages[0].processedAt")
        page.click('[data-act="editor-autocrop"]')
        wait_reprocessed(prev)
        a2 = page.evaluate("() => { const p = window.__ds.state.doc.pages[0]; return {w:p.outW,h:p.outH,autoCrop:p.autoCrop,corners:!!(p.corners&&p.corners.length===4)}; }")
        print("  auto crop on:", a2)
        check(a2["autoCrop"] is True and a2["corners"] is True and a2["w"] < 1100, "auto crop switch on → cropped to the detected edges again")

        print("2c. Paper size: auto detect → pin A4 → original ratio → back to auto")
        st0 = page.evaluate("() => { const p = window.__ds.state.doc.pages[0]; return {paper:p.paper||'', paperSize:p.paperSize||'', w:p.outW, h:p.outH, trim:p.textTrimmed}; }")
        print("  paper default:", st0)
        check(st0["paper"] == "auto" and st0["paperSize"] == "" and st0["w"] == a2["w"], "default mode is auto; a 0.96-aspect form is not snapped to a paper")
        check("Paper · Auto detect" in page.inner_text('.act-chip[data-act="editor-paper"]'), "paper chip shows the auto mode")
        page.click('.act-chip[data-act="editor-paper"]')
        page.wait_for_selector('.sheet [data-paper="a4"]', timeout=5000)
        shot(page, "paper-sheet.png")
        prev = page.evaluate("() => window.__ds.state.doc.pages[0].processedAt")
        page.click('.sheet [data-paper="a4"]')
        wait_reprocessed(prev)
        page.wait_for_function("() => { const m = document.querySelector('.editor-meta .meta-text'); return m && m.textContent.startsWith('A4 · '); }", timeout=15000)
        pk = page.evaluate("""() => { const p = window.__ds.state.doc.pages[0]; return {paper:p.paper, paperSize:p.paperSize, w:p.outW, h:p.outH, dpi:p.dpi,
            trim:p.textTrimmed, textCrop:p.textCrop,
            meta: document.querySelector('.editor-meta .meta-text').textContent,
            chip: document.querySelector('.act-chip[data-act="editor-paper"]').innerText,
            locked: document.querySelector('.act-chip[data-act="editor-textcrop"]').classList.contains('is-locked')}; }""")
        print("  paper a4:", pk)
        check(pk["paper"] == "a4" and pk["paperSize"] == "a4", "page pinned to A4")
        check(abs(pk["w"] / pk["h"] - 210 / 297) < 0.004, f"A4 aspect ({pk['w']}x{pk['h']})")
        dpi_round = round(pk["dpi"])
        check(abs(pk["dpi"] - dpi_round) < 0.4 and max(pk["w"], pk["h"]) == round(dpi_round * 297 / 25.4), "A4 pixel grid at a round DPI")
        check(pk["trim"] is False, "paper lock disables text crop (full sheet)")
        check(pk["meta"].startswith("A4 · "), f"meta row shows the paper ({pk['meta']})")
        check("A4" in pk["chip"] and pk["locked"], "paper chip shows A4 and the text-crop chip is locked")
        shot(page, "paper-a4.png")
        page.evaluate("() => document.querySelector('[data-act=\"editor-textcrop\"]').click()")
        page.wait_for_selector('.toast', timeout=3000)
        tc = page.evaluate("() => { const p = window.__ds.state.doc.pages[0]; return {textCrop:p.textCrop, trim:p.textTrimmed}; }")
        check(tc["textCrop"] is True and tc["trim"] is False, "tapping text crop under a paper lock only shows a hint")
        page.click('.act-chip[data-act="editor-paper"]')
        page.wait_for_selector('.sheet [data-paper="none"]', timeout=5000)
        prev = page.evaluate("() => window.__ds.state.doc.pages[0].processedAt")
        page.click('.sheet [data-paper="none"]')
        wait_reprocessed(prev)
        page.wait_for_function("() => { const c = document.querySelector('.act-chip[data-act=\"editor-paper\"]'); return c && c.innerText.includes('Original ratio'); }", timeout=15000)
        pn = page.evaluate("() => { const p = window.__ds.state.doc.pages[0]; return {paper:p.paper, paperSize:p.paperSize, w:p.outW, h:p.outH, trim:p.textTrimmed}; }")
        print("  paper none:", pn)
        check(pn["paper"] == "none" and pn["paperSize"] == "" and pn["w"] == a2["w"] and pn["h"] == a2["h"] and pn["trim"] is True, "original ratio restores the un-snapped, text-trimmed page")
        page.click('.act-chip[data-act="editor-paper"]')
        page.wait_for_selector('.sheet [data-paper="auto"]', timeout=5000)
        prev = page.evaluate("() => window.__ds.state.doc.pages[0].processedAt")
        page.click('.sheet [data-paper="auto"]')
        wait_reprocessed(prev)
        page.wait_for_function("() => { const c = document.querySelector('.act-chip[data-act=\"editor-paper\"]'); return c && c.innerText.includes('Auto detect'); }", timeout=15000)
        pa = page.evaluate("() => { const p = window.__ds.state.doc.pages[0]; return {paper:p.paper, w:p.outW, h:p.outH}; }")
        print("  paper auto:", pa)
        check(pa["paper"] == "auto" and pa["w"] == a2["w"] and pa["h"] == a2["h"], "auto restores the auto-cropped page")

        print("3. Black & white filter — no blocking overlay, fast switch")
        prev = page.evaluate("() => window.__ds.state.doc.pages[0].processedAt")
        page.click('.filter-chip[data-filter="bw"]')
        # The overlay must not come back for a filter change: the preview keeps
        # the previous bitmap until the new one is ready.
        check(page.locator(".preview-busy").count() == 0, "no blocking spinner overlay exists on the editor")
        wait_reprocessed(prev)
        a = page.evaluate("() => { const p = window.__ds.state.doc.pages[0]; return {w:p.outW,h:p.outH,dpi:p.dpi,f:p.filter,bilevel:p.bilevel}; }")
        print("  bw:", a)
        check(a["f"] == "bw" and a["bilevel"] is True, "bw filter is bilevel")
        check(page.locator(".meta-tag").count() == 0, "no archival badge in the meta row")
        th = page.evaluate("""() => { const p = window.__ds.state.doc.pages[0];
            const img = document.querySelector('.thumbs-scroll .thumb[data-index="0"] img');
            return { same: !!img && img.getAttribute("src") === p.thumb, n: (p.thumb || "").length }; }""")
        print("  filmstrip thumbnail:", th)
        check(th["same"] is True and th["n"] > 1000, "filmstrip thumbnail follows the reprocessed B&W page")
        page.wait_for_timeout(250)
        shot(page, "bw.png")

        print("3b. Preview zoom: double-tap, drag-pan, badge reset")
        box = page.evaluate("() => { const r = document.querySelector('.preview-img').getBoundingClientRect(); return {x: r.left + r.width / 2, y: r.top + r.height / 2}; }")
        page.touchscreen.tap(box["x"], box["y"])
        page.wait_for_timeout(70)
        page.touchscreen.tap(box["x"], box["y"])
        page.wait_for_timeout(280)
        zt = page.evaluate("""() => { const cv = document.querySelector('.preview-img'); const b = document.querySelector('.zoom-badge');
            return {tf: cv.style.transform, hidden: b.hidden, badge: b.innerText.replace(/\\s+/g, " ").trim(),
                    zoomed: document.querySelector('.preview-wrap').classList.contains('is-zoomed')}; }""")
        print("  double-tap:", zt)
        check("scale(2.5" in zt["tf"] and zt["hidden"] is False and zt["zoomed"] is True, "double-tap zooms the preview to 2.5x")
        check("2.5×" in zt["badge"], "zoom badge shows the current zoom level")
        shot(page, "zoom.png")
        page.evaluate("""() => { const w = document.querySelector('.preview-wrap');
            const o = {bubbles: true, pointerId: 11, pointerType: 'touch', isPrimary: true, clientX: 200, clientY: 400};
            w.dispatchEvent(new PointerEvent('pointerdown', o));
            w.dispatchEvent(new PointerEvent('pointermove', {...o, clientX: 150, clientY: 370}));
            w.dispatchEvent(new PointerEvent('pointerup', {...o, clientX: 150, clientY: 370})); }""")
        page.wait_for_timeout(150)
        pan = page.evaluate("() => document.querySelector('.preview-img').style.transform")
        print("  after pan:", pan)
        check("translate(-50px, -30px)" in pan, "dragging pans the zoomed preview")
        page.tap(".zoom-badge")
        page.wait_for_timeout(220)
        zr = page.evaluate("() => ({tf: document.querySelector('.preview-img').style.transform, hidden: document.querySelector('.zoom-badge').hidden})")
        check(zr["tf"] == "" and zr["hidden"] is True, "the fit badge returns the preview to 1x")
        page.evaluate("""() => { const w = document.querySelector('.preview-wrap'); const mk = (t, id, x, y) => new PointerEvent(t, {bubbles: true, pointerId: id, pointerType: 'touch', isPrimary: id === 21, clientX: x, clientY: y});
            w.dispatchEvent(mk('pointerdown', 21, 180, 420)); w.dispatchEvent(mk('pointerdown', 22, 220, 420));
            for (let k = 1; k <= 6; k++) { w.dispatchEvent(mk('pointermove', 21, 180 - k * 15, 420)); w.dispatchEvent(mk('pointermove', 22, 220 + k * 15, 420)); }
            w.dispatchEvent(mk('pointerup', 22, 310, 420)); w.dispatchEvent(mk('pointerup', 21, 90, 420)); }""")
        page.wait_for_timeout(220)
        zp = page.evaluate("() => ({tf: document.querySelector('.preview-img').style.transform, hidden: document.querySelector('.zoom-badge').hidden, badge: document.querySelector('.zoom-badge').innerText})")
        print("  pinch:", zp)
        check("scale(" in zp["tf"] and zp["hidden"] is False and "1.0×" not in zp["badge"], "two-finger pinch zooms beyond 1x")
        page.tap(".zoom-badge")
        page.wait_for_timeout(200)
        check(page.evaluate("() => document.querySelector('.preview-img').style.transform") == "", "badge resets after a pinch too")

        print("4. Back to Auto, select page 2")
        prev = page.evaluate("() => window.__ds.state.doc.pages[0].processedAt")
        page.click('.filter-chip[data-filter="auto"]')
        wait_reprocessed(prev)
        page.click('.thumb[data-index="1"]')
        page.wait_for_timeout(500)
        check(page.evaluate("() => window.__ds.state.pageIndex") == 1, "page 2 selected")
        page.click('.thumb[data-index="0"]')
        page.wait_for_timeout(400)

        print("5. Corner editor: drag corner + loupe + apply")
        page.click('[data-act="editor-crop"]')
        page.wait_for_selector(".view-crop .crop-canvas", timeout=15000)
        page.wait_for_timeout(400)
        rect = page.evaluate("""() => {
            const s = window.__ds.state.crop; const c = document.querySelector('.crop-canvas').getBoundingClientRect();
            const p = s.corners[0];
            return {x: c.left + (s.fit.ox + p.x * s.fit.scale) / s.dpr, y: c.top + (s.fit.oy + p.y * s.fit.scale) / s.dpr, dpr: s.dpr};
        }""")
        before = page.evaluate("() => window.__ds.state.crop.corners[0]")
        page.mouse.move(rect["x"] + 4, rect["y"] + 4)
        page.mouse.down()
        page.mouse.move(rect["x"] + 26, rect["y"] - 18, steps=6)
        page.wait_for_timeout(150)
        check(page.evaluate("() => !document.querySelector('.crop-loupe').hidden"), "loupe visible while dragging")
        shot(page, "crop.png")
        page.mouse.up()
        after = page.evaluate("() => window.__ds.state.crop.corners[0]")
        check(abs(after["x"] - before["x"]) > 3 or abs(after["y"] - before["y"]) > 3, "corner moved by drag")
        prev = page.evaluate("() => window.__ds.state.doc.pages[0].processedAt")
        page.click(".crop-apply")
        wait_editor_ready()
        page.wait_for_function("(prev) => window.__ds.state.doc && window.__ds.state.doc.pages[0].processedAt > prev", arg=prev, timeout=60000)
        cnew = page.evaluate("() => window.__ds.state.doc.pages[0].corners[0]")
        check(abs(cnew["x"] - cnew["x"]) == 0 and abs(cnew["x"] - c0[0]["x"]) > 3, f"new corners persisted ({cnew})")
        page.wait_for_timeout(300)

        print("6. Export double-layer OCR PDF (zh + en)")
        page.click('[data-act="editor-export"]')
        page.wait_for_selector("#exp-go", timeout=10000)
        page.wait_for_timeout(400)
        shot(page, "export.png")
        page.fill("#exp-name", "e2e-ocr")
        page.click("#exp-go")
        page.wait_for_selector("#exp-result:not([hidden])", timeout=300000)
        page.wait_for_timeout(400)
        shot(page, "export-done.png")
        done_txt = page.inner_text("#exp-done-sub")
        print("  export result:", done_txt, "|", page.evaluate("() => window.__lastExport.filename"))
        pdf_path = os.path.join(OUT, "e2e-ocr.pdf")
        size = blob_to_file(page, pdf_path)
        check(size > 30000, f"PDF blob saved ({size} bytes)")
        check(page.evaluate("() => window.__lastExport.filename") == "e2e-ocr.pdf", "custom filename applied")
        r = subprocess.run([sys.executable, os.path.join(ROOT, "tools", "verify_pdf.py"), pdf_path, json.dumps(["QUARTERLY", "ARCHIVE", "文档", "扫描", "Archival enhancement"]), "--align"], capture_output=True, text=True)
        rep = json.loads(r.stdout)
        text_all = rep.pop("text", "")
        print("  pdf:", json.dumps({k: rep[k] for k in ("pages", "pypdf_pages", "page_info", "ok")}, ensure_ascii=False)[:900])
        open(os.path.join(OUT, "e2e-ocr.txt"), "w", encoding="utf-8").write(text_all)
        check(rep["pages"] == 2, "PDF has 2 pages")
        check(rep.get("pypdf_pages") == 2, "pypdf reads 2 pages")
        check(all(p["images"] >= 1 for p in rep["page_info"]), "every page has an image layer")
        hits_all = [h["term"] for p in rep["page_info"] for h in p.get("hits", [])]
        print("  search hits:", hits_all)
        check(any("QUARTERLY" in x or "ARCHIVE" in x for x in hits_all), "English OCR text is searchable with coordinates")
        check(any(x in ("文档", "扫描", "档案", "双层") for x in hits_all), "Chinese OCR text is searchable with coordinates")
        check(all(len(p.get("hits", [])) > 0 for p in rep["page_info"]), "both pages carry searchable text")
        aligns = [p.get("text_align", {}) for p in rep["page_info"]]
        print("  text layer alignment:", aligns)
        check(all(a.get("center_hit", 0) >= 0.6 for a in aligns), f"OCR text layer sits on the printed words ({aligns})")
        check(rep["ok"], "verify_pdf ok (incl. text layer alignment)")
        flat = " ".join(text_all.split())
        check("QUARTERLY ARCHIVE REPORT" in flat, "extracted text keeps reading order (title intact)")

        print("7. Export images (all pages → ZIP)")
        page.click("#exp-again")
        page.click('#exp-tabs .seg-btn[data-val="images"]')
        page.wait_for_timeout(200)
        page.fill("#exp-name", "e2e-images")
        page.click("#exp-go")
        page.wait_for_selector("#exp-result:not([hidden])", timeout=120000)
        zip_path = os.path.join(OUT, "e2e-images.zip")
        zsize = blob_to_file(page, zip_path)
        zf = zipfile.ZipFile(zip_path)
        names = zf.namelist()
        print("  zip:", names, zsize, "bytes")
        check(len(names) == 2 and all(n.endswith(".jpg") for n in names), "ZIP contains 2 JPG files")
        check(all(zf.getinfo(n).file_size > 20000 for n in names), "ZIP images have real content")
        check(zf.testzip() is None, "ZIP CRC valid")

        print("7b. Export preferences remembered")
        prefs = page.evaluate("() => window.__ds.state.settings.export")
        print("  saved export prefs:", prefs)
        check(prefs and prefs.get("format") == "jpeg" and prefs.get("scope") == "all" and prefs.get("imgQuality") == "high"
              and prefs.get("ocr") is True and prefs.get("quality") == "high" and prefs.get("pageSize") == "fit" and prefs.get("ocrLang") == "both",
              "export options are remembered after exporting")
        page.click("#exp-again")
        page.click('#exp-tabs .seg-btn[data-val="images"]')
        page.wait_for_timeout(150)
        img_on = page.evaluate("""() => ({fmt: document.querySelector('#exp-format .seg-btn.on')?.dataset.val,
            scope: document.querySelector('#exp-scope .seg-btn.on')?.dataset.val,
            q: document.querySelector('#exp-img-quality .seg-btn.on')?.dataset.val})""")
        check(img_on == {"fmt": "jpeg", "scope": "all", "q": "high"}, "image export pane reopens with the remembered choices")
        page.click('#exp-tabs .seg-btn[data-val="pdf"]')
        page.wait_for_timeout(150)
        pdf_on = page.evaluate("""() => ({ocr: document.querySelector('#exp-ocr').checked, lang: document.querySelector('#exp-ocr-lang').value,
            size: document.querySelector('#exp-size .seg-btn.on')?.dataset.val, q: document.querySelector('#exp-quality .seg-btn.on')?.dataset.val})""")
        check(pdf_on == {"ocr": True, "lang": "both", "size": "fit", "q": "high"}, "PDF pane reopens with the remembered choices")
        # change the remembered prefs: A4 + standard quality, export again (OCR is cached from step 6)
        page.click('#exp-size .seg-btn[data-val="a4"]')
        page.click('#exp-quality .seg-btn[data-val="std"]')
        page.fill("#exp-name", "e2e-prefs")
        prev_ts = page.evaluate("() => Date.now()")
        page.click("#exp-go")
        page.wait_for_selector("#exp-result:not([hidden])", timeout=300000)
        prefs2 = page.evaluate("() => window.__ds.state.settings.export")
        check(prefs2.get("pageSize") == "a4" and prefs2.get("quality") == "std", "changed export options are saved on the next export")
        prefs_pdf = os.path.join(OUT, "e2e-prefs.pdf")
        blob_to_file(page, prefs_pdf)
        from pypdf import PdfReader
        mb = PdfReader(prefs_pdf).pages[0].mediabox
        print("  prefs pdf mediabox:", float(mb.width), float(mb.height), "| producer:", PdfReader(prefs_pdf).metadata.producer)
        check(abs(float(mb.width) - 595.28) < 1.5 and abs(float(mb.height) - 841.89) < 1.5, "remembered A4 option drives the exported PDF page size")
        meta_txt = (PdfReader(prefs_pdf).metadata.producer or "") + " | " + (PdfReader(prefs_pdf).metadata.creator or "")
        check("2.11.0" in meta_txt, f"PDF metadata carries the real app version ({meta_txt})")
        # restore defaults for the rest of the run
        page.evaluate("() => { window.__ds.state.settings.export = null; }")
        page.click(".sheet-close")
        page.wait_for_timeout(350)

        print("8. Home with saved documents")
        page.click('[data-act="editor-back"]')
        page.wait_for_selector(".view-home .doc-item", timeout=10000)
        page.wait_for_timeout(400)
        check(page.locator(".doc-item").count() == 1, "one document listed on home")
        shot(page, "home.png")

        print("9. Chinese UI")
        page.click('[data-act="home-lang"]')
        page.wait_for_timeout(500)
        check("扫描文档" in page.inner_text(".hero-card h2"), "home switches to Chinese")
        zh_on = page.evaluate("() => [...document.querySelectorAll('.lang-switch .lang-opt.on')].map(e => e.textContent)")
        check(zh_on == ["中"] and page.evaluate("() => document.documentElement.lang") == "zh-CN", "language switch now highlights 中 and <html lang> follows")
        shot(page, "home-zh.png")
        page.click(".doc-open")
        wait_editor_ready()
        check("导出" in page.inner_text('[data-act="editor-export"]'), "editor bar in Chinese")
        page.wait_for_timeout(300)
        shot(page, "editor-zh.png")
        page.click('[data-act="editor-back"]')
        page.wait_for_timeout(500)
        page.click('[data-act="home-lang"]')
        page.wait_for_timeout(400)

        print("10. Settings sheet")
        page.click('[data-act="home-settings"]')
        page.wait_for_selector("#set-lang", timeout=8000)
        page.wait_for_timeout(500)
        shot(page, "settings.png")
        check(page.locator("#set-usage").inner_text() != "Loading…", "storage usage resolved")
        page.click(".sheet-close")
        page.wait_for_timeout(350)

        if not NO_CAMERA and fake_video:
            print("11. Live camera scan (fake video device)")
            page.click('[data-act="home-scan"]')
            page.wait_for_selector(".view-camera .cam-video", timeout=15000)
            page.wait_for_timeout(2600)
            status = page.evaluate("() => document.querySelector('.cam-status-text').textContent")
            print("  camera status:", status)
            page.wait_for_timeout(500)
            ok_stream = page.evaluate("() => { const v = document.querySelector('.cam-video'); return v && v.videoWidth > 0; }")
            check(ok_stream, "camera stream is live")
            check(page.locator(".cam-filters .cam-filter").count() == 3, "camera has 3 quick filter presets")
            check("on" in (page.get_attribute(".cam-autocrop", "class") or ""), "auto crop chip is on by default")
            live = page.evaluate("() => { const s = window.__ds.state.camera; return {quad: !!s.quad, autoCrop: s.autoCrop, conf: !!s.quad}; }")
            check(live["quad"] is True, "live quad tracked on the fake document stream (status: %s)" % status)
            check(status != "Looking for document edges…", "status shows the document is tracked")
            # The on-screen quad is eased toward the measured one by a rAF loop
            # that stops itself once it has caught up (no idle CPU / battery drain).
            page.wait_for_timeout(1200)
            anim = page.evaluate("""() => { const s = window.__ds.state.camera;
                const d = Math.hypot(s.el.video.videoWidth || 1280, s.el.video.videoHeight || 720);
                let md = 0;
                if (s.quad && s.quadView) for (let i = 0; i < 4; i++) md = Math.max(md, Math.hypot(s.quad[i].x - s.quadView[i].x, s.quad[i].y - s.quadView[i].y));
                return { raf: s._animRaf, dev: md / d, view: !!s.quadView }; }""")
            print("  overlay ease:", anim)
            check(anim["view"] and anim["raf"] == 0 and anim["dev"] < 0.01,
                  "overlay ease settles on the tracked quad and stops its rAF loop")
            zui = page.evaluate("""() => { const s = window.__ds.state.camera; return {
                mode: s.zoomMode, stops: s.zoomStops, hidden: document.querySelector('.cam-zoom').hidden,
                buttons: document.querySelectorAll('.cam-zoom-btn').length, zoom: s.zoom }; }""")
            print("  zoom ui:", zui)
            check(zui["hidden"] is False and zui["buttons"] >= 3, "zoom control is always available in the scanner")
            if zui["mode"] == "digital":
                check(zui["stops"] == [1, 2, 3, 5], "digital zoom offers 1×/2×/3×/5× stops")
            # zoom in with a stop chip: preview scales (digital) and overlay stays
            page.click('.cam-zoom-btn[data-zoom="2"]')
            page.wait_for_timeout(350)
            z1 = page.evaluate("""() => { const s = window.__ds.state.camera; const v = document.querySelector('.cam-video');
                return { zoom: s.zoom, mode: s.zoomMode, tf: v.style.transform, dataZoom: document.querySelector('.view-camera').dataset.zoom,
                         on: document.querySelector('.cam-zoom-btn.on') ? document.querySelector('.cam-zoom-btn.on').dataset.zoom : null,
                         quad: !!s.quad }; }""")
            print("  zoom 2×:", z1)
            check(abs(z1["zoom"] - 2) < 0.01 and z1["dataZoom"] == "2" and z1["on"] == "2", "tapping 2× sets zoom to 2 and highlights the chip")
            if z1["mode"] == "digital":
                check("scale(2)" in z1["tf"], "digital zoom scales the live preview")
                check(z1["quad"] is True, "live quad still tracked while zoomed")
            shot(page, "scanner.png")
            page.click('.cam-zoom-btn[data-zoom="1"]')
            page.wait_for_timeout(300)
            z2 = page.evaluate("""() => { const s = window.__ds.state.camera; return { zoom: s.zoom, tf: document.querySelector('.cam-video').style.transform }; }""")
            check(abs(z2["zoom"] - 1) < 0.01 and z2["tf"] == "", "tapping 1× resets the zoom and preview transform")
            # continuous slider: arbitrary non-stop value is accepted
            has_slider = page.locator(".cam-zoom-range").count() == 1
            check(has_slider, "continuous zoom slider is rendered")
            if has_slider:
                page.evaluate("""() => { const r = document.querySelector('.cam-zoom-range');
                    r.value = '2.7';
                    r.dispatchEvent(new Event('input', { bubbles: true }));
                    r.dispatchEvent(new Event('change', { bubbles: true })); }""")
                page.wait_for_timeout(300)
                zs = page.evaluate("""() => { const s = window.__ds.state.camera;
                    const val = document.querySelector('.cam-zoom-val');
                    return { zoom: s.zoom,
                             on: document.querySelector('.cam-zoom-btn.on') ? document.querySelector('.cam-zoom-btn.on').dataset.zoom : null,
                             label: val && !val.hidden ? val.textContent : null,
                             slider: document.querySelector('.cam-zoom-range').value }; }""")
                print("  zoom slider:", zs)
                check(abs(zs["zoom"] - 2.7) < 0.02 and zs["on"] is None and zs["label"] == "2.7×",
                      "slider sets a stepless 2.7× zoom with a value label")
                page.click('.cam-zoom-btn[data-zoom="1"]')
                page.wait_for_timeout(250)
            # auto-crop switch pauses detection entirely
            page.click(".cam-autocrop")
            page.wait_for_timeout(450)
            off_state = page.evaluate("() => { const s = window.__ds.state.camera; return {autoCrop: s.autoCrop, timer: s.timer, quad: !!s.quad, status: document.querySelector('.cam-status-text').textContent, saved: window.__ds.state.settings.camAutoCrop}; }")
            print("  auto crop off:", off_state)
            check(off_state["autoCrop"] is False and off_state["timer"] == 0 and off_state["quad"] is False, "auto crop off stops the detection timer and clears the quad")
            check("Auto crop off" in off_state["status"], "status explains that auto crop is off")
            page.click(".cam-autocrop")
            page.wait_for_timeout(900)
            check(page.evaluate("() => !!window.__ds.state.camera.quad"), "auto crop back on resumes tracking")
            # auto-capture chip text toggles (kept off for the deterministic shutter test)
            page.click(".cam-auto")
            check("on" in page.inner_text(".cam-auto").lower() and page.evaluate("() => window.__ds.state.camera.autoCapture === true"), "auto-capture chip switches on")
            page.click(".cam-auto")
            check(page.evaluate("() => window.__ds.state.camera.autoCapture === false"), "auto-capture chip switches off")
            # B&W preset becomes the page filter; capture at 2× digital zoom
            page.click('[data-cam-filter="bw"]')
            check(page.evaluate("() => window.__ds.state.settings.defaultFilter === 'bw'"), "camera filter preset updates the default filter")
            page.click('.cam-zoom-btn[data-zoom="2"]')
            page.wait_for_timeout(350)
            page.click(".cam-shutter")
            page.wait_for_function("() => window.__ds.state.scanDoc && window.__ds.state.scanDoc.pages.length >= 1", timeout=20000)
            page.wait_for_timeout(600)
            check(page.inner_text(".cam-done-btn").startswith("Done (1)"), "shutter adds a page (Done (1))")
            th = page.evaluate("""() => { const p = window.__ds.state.scanDoc.pages[0];
                const img = document.querySelector('.cam-thumb-btn img');
                return { thumb: p.thumb ? p.thumb.slice(0, 22) : '', shown: !!(img && img.getAttribute('src') === p.thumb) }; }""")
            print("  capture thumbnail:", th)
            check(th["thumb"].startswith("data:image/jpeg") and th["shown"],
                  "captured page shows a cropped thumbnail straight away")
            lc = page.evaluate("() => window.__ds.state.camera.lastCapture")
            print("  last capture:", lc)
            if lc and lc.get("mode") == "digital":
                check(abs(lc["w"] - lc["h"] * 16 / 9) < 4 and lc["w"] < 1000, "digital-zoom capture crops the centre of the still (half size at 2×)")
            shot(page, "scanner-captured.png")
            page.click(".cam-done-btn")
            page.wait_for_selector(".view-editor", timeout=30000)
            check(page.locator(".preview-busy").count() == 0,
                  "editor opens without a full-screen spinner (pages stream in behind a slim progress bar)")
            wait_editor_ready(120000)
            sp = page.evaluate("""() => { const p = window.__ds.state.doc.pages[0]; return {
                w:p.outW,h:p.outH,filter:p.filter,det:p.detected,autoCrop:p.autoCrop,textCrop:p.textCrop,
                suspect:!!p.cropSuspect, hasCorners:!!(p.corners && p.corners.length===4), reasons:p.cropGuardReasons||[] }; }""")
            print("  scanned page:", sp)
            check(sp["w"] > 300 and sp["h"] > 300, "camera capture processed into a page")
            check(sp["filter"] == "bw" and sp["autoCrop"] is True, "capture keeps the selected filter and auto-crop setting")
            check((sp["det"] and sp["hasCorners"]) or (not sp["det"] and sp["suspect"]),
                  "uncertain zoomed quad safely falls back to full frame and asks for review")
            if sp["suspect"]:
                check(page.locator(".crop-review-bar").count() >= 1, "editor shows the manual crop review banner")
            page.click('[data-act="editor-back"]')
            page.wait_for_selector(".view-home .doc-item", timeout=10000)
            page.wait_for_timeout(500)
            check(page.locator(".doc-item").count() == 2, "scanned document appears on home")
            shot(page, "home-scanned.png")

        print("12. v2.9.0: background processing, low-res OCR upscale, SW shell cache")
        page.goto(base, wait_until="load")
        page.wait_for_selector(".view-home .doc-item", timeout=15000)
        page.evaluate("() => { window.__ds.state.searchQuery = ''; }")

        # 12a. SW precache contains only the small app shell (no vendor binaries)
        sw_cache = page.evaluate("""async () => {
            await navigator.serviceWorker.ready;
            const keys = await caches.keys();
            let shellBytes = 0, vendorInShell = 0, shellFiles = 0;
            for (const k of keys) {
                if (k.startsWith('doc-scanner-ocr-')) continue;
                const c = await caches.open(k);
                for (const req of await c.keys()) {
                    shellFiles++;
                    if (req.url.includes('/vendor/')) vendorInShell++;
                    const r = await c.match(req);
                    if (r) shellBytes += (await r.arrayBuffer()).byteLength;
                }
            }
            return { shellFiles, shellMB: shellBytes / 1048576, vendorInShell };
        }""")
        print("  SW shell cache:", sw_cache)
        check(sw_cache["vendorInShell"] == 0 and sw_cache["shellMB"] < 1.0,
              f"SW precache is slim shell-only ({sw_cache['shellMB']:.2f} MB, {sw_cache['shellFiles']} files, 0 vendor binaries)")

        def poll_until(js_expr, arg=None, timeout=90, step_ms=400):
            end = time.time() + timeout
            while time.time() < end:
                if page.evaluate(js_expr, arg):
                    return True
                page.wait_for_timeout(step_ms)
            return False

        # 12b. Import 3 photos and leave the editor immediately: pages must still finish
        page.click('[data-act="home-import"]')
        page.set_input_files("#global-import", [f"{FIX}/photo_contract.jpg", f"{FIX}/photo_report.jpg", f"{FIX}/photo_receipt.jpg"])
        page.wait_for_selector(".view-editor", timeout=30000)
        bg_id = page.evaluate("() => window.__ds.state.doc.id")
        page.click('[data-act="editor-back"]')
        page.wait_for_selector(".view-home", timeout=10000)
        ok_bg = poll_until("""async (docId) => {
            const d = await window.__ds.store.getDoc(docId);
            return !!(d && d.pages.length === 3 && d.pages.every(p => p.processedAt && p.outW));
        }""", bg_id, timeout=150)
        bg_pages = page.evaluate("""async (docId) => {
            const d = await window.__ds.store.getDoc(docId);
            return d.pages.map(p => ({ w: p.outW, h: p.outH, dpi: p.dpi }));
        }""", bg_id)
        print("  background pages after leaving editor:", bg_pages)
        check(ok_bg and all(x["w"] > 0 for x in bg_pages), "leaving editor immediately does not abort batch processing (all 3 pages processed in background)")

        # 12c. Low-resolution page OCR uses an upscaled canvas with aligned PDF text boxes
        low_idx = min(range(len(bg_pages)), key=lambda i: bg_pages[i]["w"] * bg_pages[i]["h"])
        low_res = page.evaluate("""async ({ docId, idx }) => {
            const { exportPdf } = await import('./js/export/exporter.js');
            const d = await window.__ds.store.getDoc(docId);
            const res = await exportPdf({ doc: d, pageIndices: [idx], options: { ocr: true, ocrLang: 'both', pageSize: 'fit', quality: 'high' } });
            window.__lastExport = res;
            const txt = (d.pages[idx].ocrText && Object.values(d.pages[idx].ocrText)[0]) || '';
            return { outW: d.pages[idx].outW, chars: txt.length, sample: txt.slice(0, 90), hasQ: /quarterly/i.test(txt), words: res.pages };
        }""", {"docId": bg_id, "idx": low_idx})
        print("  low-res OCR (upscaled canvas):", low_res)
        check(low_res["outW"] < 900 and low_res["chars"] > 450 and low_res["hasQ"],
              f"low-resolution page ({low_res['outW']} px) OCR produces full, clean text ({low_res['chars']} chars)")
        low_pdf = os.path.join(OUT, "v290-lowres-ocr.pdf")
        blob_to_file(page, low_pdf)
        r_low = subprocess.run([sys.executable, os.path.join(ROOT, "tools", "verify_pdf.py"), low_pdf, json.dumps(["QUARTERLY", "ARCHIVE"]), "--align"], capture_output=True, text=True)
        rep_low = json.loads(r_low.stdout)
        hits_low = [h["term"] for p in rep_low.get("page_info", []) for h in p.get("hits", [])]
        align_low = [p.get("text_align", {}).get("center_hit", 0) for p in rep_low.get("page_info", [])]
        print("  low-res PDF verify:", {"hits": hits_low, "align": align_low, "ok": rep_low.get("ok")})
        check(any("QUARTERLY" in h or "ARCHIVE" in h for h in hits_low) and align_low and align_low[0] >= 0.6,
              "upscaled OCR canvas keeps searchable PDF text layer aligned with page image")

        print("13. v2.9.0: search, rename, multi-select/reorder, move-to-doc undo, batch, low DPI")
        # 13a. Home search matches OCR body text and shows match tag
        page.evaluate("() => { location.hash = '#/'; }")
        page.wait_for_selector("#home-search", timeout=10000)
        # Make sure metadata carrying ocrText is persisted in store
        page.fill("#home-search", "quarterly")
        page.wait_for_timeout(250)
        srch_items = page.locator(".doc-item").count()
        srch_tags = page.locator(".match-tag").count()
        check(srch_items >= 1 and srch_tags >= 1, f"home search finds document by OCR body text (items={srch_items}, match tags={srch_tags})")
        page.fill("#home-search", "zzz-no-such-doc-123")
        page.wait_for_timeout(200)
        check(page.locator(".search-empty").count() == 1, "no-match search shows a clear empty state")
        page.click('[data-act="home-search-clear"]')
        page.wait_for_timeout(150)
        check(page.locator(".doc-item").count() >= 3, "clearing search restores all documents")

        # 13b. Home rename icon updates title without opening doc
        page.locator(f'.doc-item[data-id="{bg_id}"] .doc-rename').click()
        page.wait_for_selector(".dialog-input")
        page.fill(".dialog-input", "季度档案合集")
        page.click('.dialog [data-act="ok"]')
        page.wait_for_timeout(250)
        renamed = page.locator(f'.doc-item[data-id="{bg_id}"] .doc-name').inner_text()
        check(renamed == "季度档案合集", f"home inline rename icon renames document ({renamed})")

        # Open that doc via its card
        page.locator(f'.doc-item[data-id="{bg_id}"] .doc-open').click()
        page.wait_for_selector(".view-editor")
        poll_until("() => window.__ds.state.doc && window.__ds.state.doc.pages.every(p => p.processedAt && p.outW)", timeout=90)

        # 13c. Multi-select + move earlier/later
        orig_order = page.evaluate("() => window.__ds.state.doc.pages.map(p => p.id)")
        page.click('[data-act="editor-select-mode"]')
        page.wait_for_selector(".select-bar")
        sel_txt = " ".join(page.locator(".select-bar .sel-btn").all_inner_texts())
        raw_keys = [k for k in ("moveEarly", "moveLate", "moveLater", "moveToDoc", "selectedCount", "selectAll", "exitSelect") if k in sel_txt]
        print("  select toolbar:", " ".join(sel_txt.split()))
        check(not raw_keys, f"multi-select toolbar labels are all translated (no raw keys: {raw_keys})")
        page.locator('.thumb[data-index="0"]').click()
        page.locator('.thumb[data-index="2"]').click()
        sel_n = page.evaluate("() => window.__ds.state.selected.size")
        page.click('[data-act="editor-move-late"]')
        page.wait_for_timeout(200)
        moved_order = page.evaluate("() => window.__ds.state.doc.pages.map(p => p.id)")
        check(sel_n == 2 and moved_order != orig_order, f"multi-select picks {sel_n} pages and moves them later in order")
        page.click('[data-act="editor-select-mode"]')  # exit select mode
        page.wait_for_timeout(200)

        # 13d. Mouse drag filmstrip thumbnail to reorder
        before_drag = page.evaluate("() => window.__ds.state.doc.pages.map(p => p.id)")
        boxes = page.evaluate("""() => [0, 1].map(i => { const r = document.querySelector(`.thumb[data-index="${i}"]`).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })""")
        page.mouse.move(boxes[0]["x"], boxes[0]["y"])
        page.mouse.down()
        page.mouse.move(boxes[1]["x"] + 40, boxes[1]["y"], steps=10)
        page.mouse.up()
        page.wait_for_timeout(400)
        after_drag = page.evaluate("() => window.__ds.state.doc.pages.map(p => p.id)")
        check(after_drag != before_drag and sorted(after_drag) == sorted(before_drag),
              "dragging a filmstrip thumbnail reorders pages")

        # 13e. Low-DPI warning badge + optional standard-size boost
        small_idx = page.evaluate("() => { const ps = window.__ds.state.doc.pages; let best = 0; ps.forEach((p, i) => { if ((p.dpi || 999) < (ps[best].dpi || 999)) best = i; }); return best; }")
        page.locator(f'.thumb[data-index="{small_idx}"]').click()
        page.wait_for_timeout(300)
        page.evaluate("() => { const p = window.__ds.state.doc.pages[window.__ds.state.pageIndex]; }")
        has_dpi_badge = page.locator(".editor-meta .dpi-warn").count() >= 1
        check(has_dpi_badge, "low-resolution page shows an amber low-DPI badge in editor meta")
        prev_ts = page.evaluate("() => window.__ds.state.doc.pages[window.__ds.state.pageIndex].processedAt")
        page.locator(".editor-meta .dpi-warn").click()
        page.wait_for_selector('.dialog [data-act="ok"]')
        page.click('.dialog [data-act="ok"]')
        boost_ok = poll_until("""(prev) => {
            const d = window.__ds.state.doc;
            const p = d.pages.find(x => x.dpiBoost);
            return !!(p && p.processedAt > prev && Math.max(p.outW, p.outH) >= 2300);
        }""", prev_ts, timeout=60)
        boosted_dims = page.evaluate("() => { const p = window.__ds.state.doc.pages.find(x => x.dpiBoost); return p ? [p.outW, p.outH, Math.round(p.dpi)] : null; }")
        print("  boosted dims:", boosted_dims)
        check(boost_ok and boosted_dims is not None, f"standard print-size boost upscales page to ~200 DPI grid ({boosted_dims})")
        # Turn boost back off to keep later steps small
        boost_pid = page.evaluate("() => { const p = window.__ds.state.doc.pages.find(x => x.dpiBoost); return p ? p.id : null; }")
        prev_ts = page.evaluate("(id) => window.__ds.state.doc.pages.find(x => x.id === id).processedAt", boost_pid)
        page.locator(".editor-meta .dpi-warn.boosted").click(timeout=15000)
        unboost_ok = poll_until("""({ id, prev }) => {
            const p = window.__ds.state.doc.pages.find(x => x.id === id);
            return !!(p && !p.dpiBoost && p.processedAt > prev);
        }""", {"id": boost_pid, "prev": prev_ts}, timeout=60)
        check(unboost_ok, "tapping the boosted badge again turns boost off and restores page")

        # 13f. Batch apply filter to all pages
        page.evaluate("() => { window.__ds.state.doc.pages[0].filter = 'color'; window.__ds.state.doc.pages[window.__ds.state.pageIndex].filter = 'color'; }")
        prev_max = page.evaluate("() => Math.max(...window.__ds.state.doc.pages.map(p => p.processedAt || 0))")
        page.click('[data-act="editor-batch"]')
        page.wait_for_selector('[data-batch="filter"]')
        page.click('[data-batch="filter"]')
        page.wait_for_selector('.dialog [data-act="ok"]')
        page.click('.dialog [data-act="ok"]')
        batch_ok = poll_until("""(prev) => {
            const d = window.__ds.state.doc;
            return d.pages.every(p => p.filter === 'color' && p.processedAt > prev) && !document.querySelector('.preview-progress.on');
        }""", prev_max, timeout=150)
        check(batch_ok, "batch 'apply current filter to all' reprocesses every page to the chosen filter")

        # 13g. Move selected page to a new document, then Undo leaves no empty doc shell
        n_docs_before = page.evaluate("async () => (await window.__ds.store.listDocs()).length")
        n_pages_before = page.evaluate("() => window.__ds.state.doc.pages.length")
        page.click('[data-act="editor-select-mode"]')
        page.wait_for_selector(".select-bar")
        page.locator('.thumb[data-index="0"]').click()
        page.click('[data-act="editor-move-doc"]')
        page.wait_for_selector('[data-target="new"]')
        page.click('[data-target="new"]')
        poll_until("(n) => window.__ds.state.doc && window.__ds.state.doc.pages.length === n - 1", n_pages_before, timeout=15)
        moved_n = page.evaluate("() => window.__ds.state.doc.pages.length")
        page.click(".toast-act-btn")  # Undo move
        undo_move_ok = poll_until("""async ({ beforeDocs, beforePages }) => {
            const ds = window.__ds;
            const docs = await ds.store.listDocs();
            const cur = await ds.store.getDoc(ds.state.doc.id);
            return docs.length === beforeDocs && cur && cur.pages.length === beforePages && docs.every(d => d.pages.length > 0);
        }""", {"beforeDocs": n_docs_before, "beforePages": n_pages_before}, timeout=15)
        check(moved_n == n_pages_before - 1 and undo_move_ok,
              "move-to-new-document works and Undo restores pages without leaving an empty document shell")

        # 13h. Delete page immediately + Undo restores it at its position
        before_del = page.evaluate("() => window.__ds.state.doc.pages.map(p => p.id)")
        page.click('.act-chip[data-act="editor-delete"]')
        page.wait_for_timeout(200)
        mid_del_n = page.evaluate("() => window.__ds.state.doc.pages.length")
        page.click(".toast-act-btn")
        undo_del_ok = poll_until("""(prev) => {
            const d = window.__ds.state.doc;
            return d && d.pages.length === prev.length && d.pages.every((p, i) => p.id === prev[i]);
        }""", before_del, timeout=10)
        check(mid_del_n == n_pages_before - 1 and undo_del_ok, f"delete page (no modal) is undoable ({len(before_del)} -> {mid_del_n} -> {len(before_del)})")

        # 13i. Manual crop uses <=1800px canvas and aspect ratio presets hold under drag
        page.click('.act-chip[data-act="editor-crop"]')
        page.wait_for_selector(".view-crop .crop-canvas", timeout=15000)
        srcw_crop = page.evaluate("() => window.__ds.state.crop.srcW")
        check(srcw_crop <= 1800, f"crop editor canvas is capped at 1800 px for low memory ({srcw_crop} px)")
        ratio_row_txt = page.locator('.crop-ratio-row').inner_text()
        crop_hint_txt = page.evaluate("() => { const h = document.querySelector('.view-crop .hint, .crop-hint, [class*=hint]'); return h ? h.textContent : ''; }")
        check('cropRatio' not in ratio_row_txt and ('自由' in ratio_row_txt or 'Free' in ratio_row_txt), f"crop ratio row uses translated labels ({ratio_row_txt.replace(chr(10), ' ')})")
        page.click('.ratio-chip[data-ratio="square"]')
        page.wait_for_timeout(120)
        r_sq = page.evaluate("""() => { const q = window.__ds.state.crop.corners;
            const w = Math.hypot(q[1].x-q[0].x, q[1].y-q[0].y), h = Math.hypot(q[3].x-q[0].x, q[3].y-q[0].y); return w / h; }""")
        check(abs(r_sq - 1) < 0.02, f"manual crop ratio preset locks 1:1 (aspect={r_sq:.4f})")
        page.click('.ratio-chip[data-ratio="a4"]')
        page.wait_for_timeout(120)
        r_a4 = page.evaluate("""() => { const q = window.__ds.state.crop.corners;
            const w = Math.hypot(q[1].x-q[0].x, q[1].y-q[0].y), h = Math.hypot(q[3].x-q[0].x, q[3].y-q[0].y); return w / h; }""")
        check(abs(r_a4 - (210 / 297)) < 0.02 or abs(r_a4 - (297 / 210)) < 0.02,
              f"manual crop A4 ratio preset matches √2 ({r_a4:.4f})")
        page.click(".crop-cancel")
        page.wait_for_selector(".view-editor", timeout=15000)

        # 13j. Settings per-doc storage cleanup of originals + offline OCR engine cache
        page.click('[data-act="editor-back"]')
        page.wait_for_selector(".view-home")
        page.click('[data-act="home-settings"]')
        page.wait_for_selector("#doc-storage-list .doc-storage-row", timeout=10000)
        check(page.locator("#doc-storage-list .doc-storage-row").count() >= 2, "settings lists per-document storage footprint")

        page.click("#set-ocr-offline")
        offline_cached = poll_until("""async () => {
            const keys = (await caches.keys()).filter(k => k.startsWith('doc-scanner-ocr-'));
            for (const k of keys) {
                const c = await caches.open(k);
                const m = await c.match(new URL('vendor/tessdata/eng.traineddata.gz', location.href).href);
                if (m) return true;
            }
            return false;
        }""", timeout=60, step_ms=500)
        shell_after = page.evaluate("""async () => {
            const keys = (await caches.keys()).filter(k => k.startsWith('doc-scanner-') && !k.startsWith('doc-scanner-ocr-'));
            let vendor = 0;
            for (const k of keys) for (const r of await (await caches.open(k)).keys()) if (r.url.includes('/vendor/')) vendor++;
            return vendor;
        }""")
        check(offline_cached and shell_after == 0, "offline OCR download caches models into dedicated long-lived cache, keeping shell cache slim")

        # Clean originals on bg doc row
        page.locator(f'[data-clean-doc="{bg_id}"]').click()
        page.wait_for_selector('.dialog [data-act="ok"]')
        page.click('.dialog [data-act="ok"]')
        orig_cleaned = poll_until("""async (docId) => {
            const d = await window.__ds.store.getDoc(docId);
            if (!d || !d.pages.every(p => p.origRemoved)) return false;
            for (const p of d.pages) {
                if (await window.__ds.store.getBlob(window.__ds.store.blobKey(d.id, p.id, 'orig'))) return false;
            }
            return true;
        }""", bg_id, timeout=60)
        check(orig_cleaned, "per-document 'clean originals' deletes original blobs and flags pages (processed pages kept)")
        page.click(".sheet-close")
        page.wait_for_timeout(300)

        # Open cleaned doc: crop is blocked with friendly toast, filter switch still works from proc
        page.locator(f'.doc-item[data-id="{bg_id}"] .doc-open').click()
        page.wait_for_selector(".view-editor")
        page.click('.act-chip[data-act="editor-crop"]')
        page.wait_for_timeout(400)
        crop_blocked = page.locator(".view-editor").count() == 1 and page.locator(".view-crop").count() == 0
        check(crop_blocked, "re-cropping a page whose original was cleaned is blocked gracefully (no crash)")
        prev_ts2 = page.evaluate("() => window.__ds.state.doc.pages[0].processedAt")
        page.click('.filter-chip[data-filter="auto"]')
        refilter_ok = poll_until("(prev) => { const p = window.__ds.state.doc.pages[0]; return p.processedAt > prev && p.outW > 0; }", prev_ts2, timeout=60)
        check(refilter_ok, "changing filter on an original-cleaned page still works via stored processed bitmap fallback")

        # ------------------------------------------------------------------
        print("14. v2.10.0/v2.11.0: auto orientation, selected-page batch ops, select-mode filmstrip scroll + long-press, batch progress")
        from PIL import Image
        rot90 = os.path.join(tmp, "page_cn_cw90.png")
        Image.open(os.path.join(FIX, "page_cn.png")).rotate(-90, expand=True).save(rot90)
        rot180 = os.path.join(tmp, "page_cn_cw180.png")
        Image.open(os.path.join(FIX, "page_cn.png")).rotate(180, expand=True).save(rot180)

        # 14a. Auto-orient on import: a sideways page comes out upright, and the per-page switch can undo/redo it
        page.evaluate("() => { location.hash = '#/'; }")
        page.wait_for_selector("#home-search", timeout=10000)
        page.click('[data-act="home-import"]')
        page.set_input_files("#global-import", [rot90])
        page.wait_for_selector(".view-editor", timeout=30000)
        ori_ready = poll_until("""() => { const s = window.__ds.state; const d = s.doc;
            return !!(d && d.pages.length === 1 && d.pages[0].processedAt && d.pages[0].outW>0 && !document.querySelector('.preview-busy:not([hidden])')); }""", timeout=90)
        ori1 = page.evaluate("""() => { const p = window.__ds.state.doc.pages[0];
            return {rot: p.rotation||0, auto: p.autoOrient, autoTurns: p.autoTurns||0, w: p.outW, h: p.outH, conf: p.orientConfidence}; }""")
        print("  auto-orient on cw90 import:", ori1)
        check(ori_ready and ori1["auto"] is True and ori1["rot"] == 3 and ori1["autoTurns"] == 3 and ori1["h"] > ori1["w"],
              f"importing a sideways (90° cw) page auto-rotates it upright (rotation={ori1['rot']}, out {ori1['w']}x{ori1['h']})")
        check(page.evaluate("() => { const b = document.querySelector('[data-act=\"editor-autoorient\"]'); return !!b && b.classList.contains('on'); }"),
              "editor shows the auto-orient chip in its ON state")
        prev_ts = page.evaluate("() => window.__ds.state.doc.pages[0].processedAt")
        page.click('[data-act="editor-autoorient"]')
        off_ok = poll_until("""(prev) => { const p = window.__ds.state.doc.pages[0];
            return p.processedAt > prev && p.autoOrient === false && (p.rotation||0) === 0 && p.outW > p.outH && !document.querySelector('.preview-busy:not([hidden])'); }""", prev_ts, timeout=60)
        off_info = page.evaluate("() => { const p = window.__ds.state.doc.pages[0]; return {w:p.outW, h:p.outH, rot:p.rotation||0, busy: !!document.querySelector('.preview-busy:not([hidden])')}; }")
        print("  after switch off:", off_info)
        check(off_ok, f"switching auto-orient OFF restores the original sideways orientation ({off_info})")
        prev_ts = page.evaluate("() => window.__ds.state.doc.pages[0].processedAt")
        page.click('[data-act="editor-autoorient"]')
        on_ok = poll_until("""(prev) => { const p = window.__ds.state.doc.pages[0];
            return p.processedAt > prev && p.autoOrient === true && (p.rotation||0) === 3 && p.outH > p.outW && !document.querySelector('.preview-busy:not([hidden])'); }""", prev_ts, timeout=60)
        check(on_ok, "switching auto-orient back ON re-detects the sideways page and turns it upright again")

        # Settings switch: present, on by default; when off, a sideways import is left as-is
        page.click('[data-act="editor-back"]')
        page.wait_for_selector("#home-search", timeout=10000)
        page.click('[data-act="home-settings"]')
        page.wait_for_selector("#set-auto-orient", timeout=5000)
        check(page.is_checked("#set-auto-orient"), "settings sheet exposes the auto-orientation switch and it is ON by default")
        page.uncheck("#set-auto-orient")
        page.click(".sheet-close")
        page.wait_for_timeout(350)
        page.click('[data-act="home-import"]')
        page.set_input_files("#global-import", [rot180])
        page.wait_for_selector(".view-editor", timeout=30000)
        skip_ready = poll_until("""() => { const s = window.__ds.state; const d = s.doc;
            return !!(d && d.pages.length === 1 && d.pages[0].processedAt && d.pages[0].outW>0) && !document.querySelector('.preview-busy:not([hidden])'); }""", timeout=90)
        skip_info = page.evaluate("""() => { const p = window.__ds.state.doc.pages[0];
            return {rot:p.rotation||0, auto:p.autoOrient, w:p.outW, h:p.outH}; }""")
        print("  import with setting OFF (180° image):", skip_info)
        check(skip_ready and skip_info["auto"] is False and skip_info["rot"] == 0,
              f"with the auto-orient setting OFF, import keeps the page as shot ({skip_info})")
        # Re-enable the setting for subsequent steps and confirm a 180° page is corrected
        page.click('[data-act="editor-back"]')
        page.wait_for_selector("#home-search", timeout=10000)
        page.click('[data-act="home-settings"]')
        page.wait_for_selector("#set-auto-orient", timeout=5000)
        page.check("#set-auto-orient")
        page.click(".sheet-close")
        page.wait_for_timeout(350)
        page.click('[data-act="home-import"]')
        page.set_input_files("#global-import", [rot180])
        page.wait_for_selector(".view-editor", timeout=30000)
        o180 = poll_until("""() => { const s = window.__ds.state; const d = s.doc;
            if (!(d && d.pages.length === 1 && d.pages[0].processedAt && d.pages[0].outW>0)) return false;
            const p = d.pages[0]; return (p.rotation||0) === 2 && p.autoOrient === true && p.autoTurns === 2; }""", timeout=90)
        check(o180, "importing an upside-down (180°) page auto-rotates it 2 quarter-turns upright")

        # 14b. Batch ops on selected pages vs all pages
        page.click('[data-act="editor-back"]')
        page.wait_for_selector("#home-search", timeout=10000)
        page.click('[data-act="home-import"]')
        page.set_input_files("#global-import", [f"{FIX}/page_cn.png", f"{FIX}/page_en.png"])
        page.wait_for_selector(".view-editor", timeout=30000)
        wait_editor_ready()
        batch_ready = poll_until("""() => { const d = window.__ds.state.doc;
            return d && d.pages.length === 2 && d.pages.every(p => p.processedAt && p.outW > 0) && !document.querySelector('.preview-busy:not([hidden])'); }""", timeout=120)
        check(batch_ready, "two-page document is ready for batch operations")
        page.click('[data-act="editor-select-mode"]')
        page.wait_for_selector(".select-bar", timeout=5000)
        page.locator('.thumb[data-index="1"]').click()
        page.wait_for_timeout(200)
        sel1 = page.evaluate("() => Array.from(window.__ds.state.selected)")
        check(sel1 == [1], f"tapping a thumbnail in select mode selects just that page (selected={sel1})")
        all_label = page.locator(".select-bar .sel-count-txt").inner_text().strip()
        page.click('[data-act="editor-select-all"]')
        page.wait_for_timeout(150)
        sel_all = page.evaluate("() => Array.from(window.__ds.state.selected)")
        none_label = page.locator(".select-bar .sel-count-txt").inner_text().strip()
        check(len(sel_all) == 2 and all_label == "All" and none_label == "Select none",
              f"'All' / 'Select none' toggle works independently (labels: '{all_label}' -> '{none_label}')")
        page.click('[data-act="editor-select-all"]')
        page.wait_for_timeout(120)
        page.locator('.thumb[data-index="1"]').click()
        page.wait_for_timeout(150)
        page.click('[data-act="editor-batch-selected"]')
        page.wait_for_selector("#batch-scope", timeout=5000)
        scope_txt = page.locator("#batch-scope").inner_text()
        check("1 selected" in scope_txt and "all 2 pages" in scope_txt,
              f"batch sheet offers a selected-vs-all scope switch ('{scope_txt.replace(chr(10), ' / ')}')")
        scope_default = page.evaluate("() => document.querySelector('#batch-scope [data-scope].on')?.dataset.scope")
        check(scope_default == "selected", "batch scope defaults to the current selection")
        prev_ts = page.evaluate("() => window.__ds.state.doc.pages.map(p => p.processedAt)")
        page.click('[data-batch="textcrop-off"]')
        page.wait_for_selector('.dialog [data-act="ok"]', timeout=5000)
        page.click('.dialog [data-act="ok"]')
        tc_ok = poll_until("""(prev) => { const d = window.__ds.state.doc;
            return d.pages[1].textCrop === false && d.pages[0].textCrop !== false &&
                d.pages[1].processedAt > prev[1] && d.pages[0].processedAt === prev[0] &&
                !document.querySelector('.preview-busy:not([hidden])'); }""", prev_ts, timeout=90)
        check(tc_ok, "batch 'turn off text crop' on a partial selection only reprocesses the selected page")
        check(page.evaluate("() => window.__ds.state.selected.size") == 1, "selection is preserved after a batch operation")
        prev_ts = page.evaluate("() => window.__ds.state.doc.pages.map(p => p.processedAt)")
        page.click('[data-act="editor-batch-selected"]')
        page.wait_for_selector("#batch-scope", timeout=5000)
        page.click('#batch-scope [data-scope="all"]')
        page.click('[data-batch="autocrop-off"]')
        page.wait_for_selector('.dialog [data-act="ok"]', timeout=5000)
        page.click('.dialog [data-act="ok"]')
        ac_ok = poll_until("""(prev) => { const d = window.__ds.state.doc;
            return d.pages.every((p,i) => p.autoCrop === false && p.processedAt > prev[i]) &&
                !document.querySelector('.preview-busy:not([hidden])'); }""", prev_ts, timeout=120)
        check(ac_ok, "batch 'turn off auto crop' applied to ALL pages reprocesses every page")
        rots_before = page.evaluate("() => window.__ds.state.doc.pages.map(p => p.rotation||0)")
        prev_ts = page.evaluate("() => window.__ds.state.doc.pages.map(p => p.processedAt)")
        page.click('[data-act="editor-batch-selected"]')
        page.wait_for_selector("#batch-scope", timeout=5000)
        page.click('#batch-scope [data-scope="all"]')
        page.click('[data-batch="rotate-ccw"]')
        page.wait_for_selector('.dialog [data-act="ok"]', timeout=5000)
        page.click('.dialog [data-act="ok"]')
        rot_ok = poll_until("""(arg) => { const d = window.__ds.state.doc;
            return d.pages.every((p,i) => ((p.rotation||0) === ((arg.rots[i]+3)%4)) && p.processedAt > arg.ts[i]) &&
                !document.querySelector('.preview-busy:not([hidden])'); }""", {"rots": rots_before, "ts": prev_ts}, timeout=120)
        check(rot_ok, "batch 'rotate counter-clockwise 90°' applies to the whole document")
        # Batch autocrop-ON back on the selected page only
        prev_ts = page.evaluate("() => window.__ds.state.doc.pages.map(p => p.processedAt)")
        page.click('[data-act="editor-batch-selected"]')
        page.wait_for_selector("#batch-scope", timeout=5000)
        page.click('[data-batch="autocrop-on"]')
        page.wait_for_selector('.dialog [data-act="ok"]', timeout=5000)
        page.click('.dialog [data-act="ok"]')
        acon_ok = poll_until("""(prev) => { const d = window.__ds.state.doc;
            return d.pages[1].autoCrop === true && d.pages[0].autoCrop === false && d.pages[1].processedAt > prev[1] &&
                !document.querySelector('.preview-busy:not([hidden])'); }""", prev_ts, timeout=90)
        check(acon_ok, "batch 'turn on auto crop' on the selected page restores auto-crop only for that page")
        page.click('[data-act="editor-select-mode"]')
        page.wait_for_timeout(250)
        check(page.locator(".select-bar").count() == 0, "leaving select mode hides the select bar")

        # 14c. Filmstrip with many pages: touch swipe scrolls in select mode, far pages can be tapped,
        # and long-press + drag still reorders
        clone_id = page.evaluate("""async () => {
            const ds = window.__ds; const src = ds.state.doc; const store = ds.store;
            const id = 'd-clone-' + Date.now();
            const pages = [];
            for (let k = 0; k < 8; k++) {
                const base = src.pages[k % src.pages.length];
                const pid = base.id + '-c' + k;
                const np = JSON.parse(JSON.stringify(base));
                np.id = pid; np.rotation = 0; np.autoOrient = true; np.autoTurns = 0; np.autoCrop = true;
                for (const kind of ['orig', 'proc']) {
                    const b = await store.getBlob(store.blobKey(src.id, base.id, kind));
                    if (b) await store.putBlob(store.blobKey(id, pid, kind), b);
                }
                pages.push(np);
            }
            const doc = { id, title: 'Filmstrip 8', pages, createdAt: Date.now(), updatedAt: Date.now() };
            await store.putDoc(doc);
            return id;
        }""")
        page.click('[data-act="editor-back"]')
        page.wait_for_selector("#home-search", timeout=10000)
        page.evaluate("(id) => { location.hash = '#/doc/' + id; }", clone_id)
        page.wait_for_selector(".view-editor", timeout=15000)
        page.wait_for_timeout(700)
        page.click('[data-act="editor-select-mode"]')
        page.wait_for_selector(".select-bar", timeout=5000)
        page.wait_for_timeout(200)
        ta = page.evaluate("() => getComputedStyle(document.querySelector('.thumbs-scroll')).touchAction")
        check(ta == "pan-x", f"select-mode filmstrip allows horizontal touch panning (touch-action={ta})")
        strip = page.evaluate("""() => { const el = document.querySelector('.thumbs-scroll'); const r = el.getBoundingClientRect();
            return {left:r.left, right:r.right, top:r.top, bottom:r.bottom, cw:el.clientWidth, sw:el.scrollWidth}; }""")
        print("  filmstrip:", strip)
        check(strip["sw"] > strip["cw"] + 20, f"8-page filmstrip overflows the viewport (scrollWidth {strip['sw']} > clientWidth {strip['cw']})")
        cdp = ctx.new_cdp_session(page)
        yy = (strip["top"] + strip["bottom"]) / 2
        x0 = strip["right"] - 24
        cdp.send("Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [{"x": x0, "y": yy, "id": 1}]})
        for step in range(1, 11):
            cdp.send("Input.dispatchTouchEvent", {"type": "touchMove", "touchPoints": [{"x": x0 - step * 22, "y": yy, "id": 1}]})
            page.wait_for_timeout(16)
        cdp.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})
        page.wait_for_timeout(450)
        scrolled = page.evaluate("() => document.querySelector('.thumbs-scroll').scrollLeft")
        sel_after_swipe = page.evaluate("() => window.__ds.state.selected.size")
        check(scrolled > 30, f"swiping the filmstrip in select mode scrolls to later pages (scrollLeft={scrolled:.0f})")
        check(sel_after_swipe == 0, "swiping in select mode does not accidentally select a page")
        page.evaluate("() => { const el = document.querySelector('.thumbs-scroll'); el.scrollLeft = el.scrollWidth; }")
        page.wait_for_timeout(250)
        box7 = page.evaluate("""() => { const r = document.querySelector('.thumb[data-index="7"]').getBoundingClientRect(); return {x: r.left + r.width/2, y: r.top + r.height/2}; }""")
        cdp.send("Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [{"x": box7["x"], "y": box7["y"], "id": 2}]})
        page.wait_for_timeout(70)
        cdp.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})
        page.wait_for_timeout(380)
        sel_far = page.evaluate("() => Array.from(window.__ds.state.selected)")
        check(sel_far == [7], f"after scrolling, a touch tap selects the far page 8/8 (selected={sel_far})")
        page.screenshot(path=os.path.join(SHOTS, "mobile-select-scroll.png"))
        # Long-press then drag page 8 onto page 7 to reorder
        order_before = page.evaluate("() => window.__ds.state.doc.pages.map(p => p.id)")
        cdp.send("Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [{"x": box7["x"], "y": box7["y"], "id": 3}]})
        page.wait_for_timeout(560)
        t6 = page.evaluate("""() => { const r = document.querySelector('.thumb[data-index="6"]').getBoundingClientRect(); return {x: r.left + r.width*0.28, y: r.top + r.height/2}; }""")
        for step in range(1, 10):
            x = box7["x"] + (t6["x"] - box7["x"]) * step / 9
            cdp.send("Input.dispatchTouchEvent", {"type": "touchMove", "touchPoints": [{"x": x, "y": box7["y"], "id": 3}]})
            page.wait_for_timeout(16)
        cdp.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})
        page.wait_for_timeout(600)
        order_after = page.evaluate("() => window.__ds.state.doc.pages.map(p => p.id)")
        moved_ok = (order_after != order_before and sorted(order_after) == sorted(order_before)
                    and order_after.index(order_before[7]) == 6)
        print("  reorder:", order_before.index(order_before[7]), "->", order_after.index(order_before[7]))
        check(moved_ok, "long-press (420ms) followed by drag reorders pages on touch without blocking swipe scrolling")

        # 14d. v2.11.0: multi-page work shows a determinate progress card with elapsed time
        # and an ETA; import shows per-page progress too.
        page.click('[data-act="editor-select-mode"]')
        page.wait_for_timeout(250)
        page.click('[data-act="editor-batch"]')
        page.wait_for_selector('[data-batch="textcrop-off"]', timeout=5000)
        prev_ts = page.evaluate("() => window.__ds.state.doc.pages.map(p => p.processedAt)")
        page.click('[data-batch="textcrop-off"]')
        page.wait_for_selector('.dialog [data-act="ok"]', timeout=5000)
        page.click('.dialog [data-act="ok"]')
        mid_prog = None
        deadline = time.time() + 10
        while time.time() < deadline:
            info = page.evaluate("""() => { const el = document.getElementById('work-progress');
                if (!el || !el.classList.contains('on')) return null;
                return {title: el.querySelector('.wp-title')?.textContent || '', pct: el.querySelector('.wp-pct')?.textContent || '',
                        width: el.querySelector('.wp-bar i')?.style.width || '', sub: el.querySelector('.wp-sub')?.textContent || '',
                        ariaNow: el.getAttribute('aria-valuenow'), ariaMax: el.getAttribute('aria-valuemax')}; }""")
            if info:
                mid_prog = info
                break
            page.wait_for_timeout(60)
        print("  progress card mid-batch:", mid_prog)
        check(mid_prog is not None, "batch processing 8 pages shows a determinate progress card")
        if mid_prog:
            check("Batch processing" in mid_prog["title"] and "/8" in mid_prog["title"] and mid_prog["ariaMax"] == "8",
                  f"progress card names the batch page count ('{mid_prog['title']}')")
            check("elapsed" in mid_prog["sub"] and ("left" in mid_prog["sub"] or "Estimating" in mid_prog["sub"] or "Almost done" in mid_prog["sub"]),
                  f"progress card shows elapsed time and a remaining-time estimate ('{mid_prog['sub']}')")
        page.wait_for_timeout(2800)
        later_prog = page.evaluate("""() => { const el = document.getElementById('work-progress');
            if (!el || !el.classList.contains('on')) return null;
            return {title: el.querySelector('.wp-title')?.textContent || '', pct: el.querySelector('.wp-pct')?.textContent || '',
                    width: el.querySelector('.wp-bar i')?.style.width || '', sub: el.querySelector('.wp-sub')?.textContent || '',
                    now: Number(el.getAttribute('aria-valuenow')), max: Number(el.getAttribute('aria-valuemax'))}; }""")
        print("  progress card after ~3s:", later_prog)
        page.screenshot(path=os.path.join(SHOTS, "mobile-batch-progress.png"))
        check(later_prog is not None and later_prog["now"] >= 1 and later_prog["now"] < 8 and later_prog["max"] == 8,
              f"progress advances page by page mid-batch ({later_prog and (str(later_prog['now']) + '/' + str(later_prog['max']))})")
        if later_prog:
            check("%" in later_prog["pct"] and later_prog["pct"] != "0%"
                  and ("left" in later_prog["sub"] or "Almost done" in later_prog["sub"]),
                  f"progress bar percentage and ETA update as pages finish ('{later_prog['pct']}', '{later_prog['sub']}')")
        done8 = poll_until("""(prev) => { const d = window.__ds.state.doc;
            return d.pages.every((p,i) => p.textCrop === false && p.processedAt > prev[i])
                && !document.getElementById('work-progress')?.classList.contains('on')
                && !document.querySelector('.preview-busy:not([hidden])'); }""", prev_ts, timeout=180)
        check(done8, "8-page batch finishes and the progress card hides itself")
        t8 = page.evaluate("() => document.querySelector('.toast-root')?.textContent || ''")
        check("Updated 8 pages" in t8, f"batch completion toast reports the total ('{t8}')")

        page.click('[data-act="editor-back"]')
        page.wait_for_selector("#home-search", timeout=10000)
        page.click('[data-act="home-import"]')
        page.set_input_files("#global-import", [f"{FIX}/page_cn.png", f"{FIX}/page_en.png", f"{FIX}/page_cn.png"])
        page.wait_for_selector(".view-editor", timeout=30000)
        imp_prog = None
        deadline = time.time() + 20
        while time.time() < deadline:
            info = page.evaluate("""() => { const el = document.getElementById('work-progress');
                if (!el || !el.classList.contains('on')) return null;
                return {title: el.querySelector('.wp-title')?.textContent || '', sub: el.querySelector('.wp-sub')?.textContent || '',
                        pct: el.querySelector('.wp-pct')?.textContent || ''}; }""")
            if info and "Processing page" in info["title"]:
                imp_prog = info
                break
            page.wait_for_timeout(50)
        print("  import progress card:", imp_prog)
        check(imp_prog is not None and "/3" in imp_prog["title"],
              f"importing 3 pages shows per-page progress ({imp_prog})")
        imp_done = poll_until("""() => { const d = window.__ds.state.doc;
            return !!(d && d.pages.length === 3 && d.pages.every(p => p.processedAt && p.outW > 0))
                && !document.getElementById('work-progress')?.classList.contains('on')
                && !document.querySelector('.preview-busy:not([hidden])'); }""", timeout=150)
        if not imp_done:
            print("  import done diag:", page.evaluate("""() => { const d = window.__ds.state.doc; const el = document.getElementById('work-progress');
                return {pages: d ? d.pages.map(p => ({pr: !!p.processedAt, w: p.outW||0})) : null, card: el ? el.className : null,
                        title: el?.querySelector('.wp-title')?.textContent, sub: el?.querySelector('.wp-sub')?.textContent,
                        pending: window.__ds.state.view}; }"""))
        check(imp_done, "3-page import finishes and hides the progress card")

        browser.close()

    httpd.shutdown()
    shutil.rmtree(tmp, ignore_errors=True)

    errs = [l for l in logs if "error" in l.lower() and "favicon" not in l.lower()]
    if errs:
        print("\nConsole errors/warnings during run:")
        for l in errs[:20]:
            print("  ", l)
    print("\n==== E2E RESULT ====")
    if failures:
        print("FAILED:", len(failures))
        for f in failures:
            print("  -", f)
        sys.exit(1)
    print("ALL CHECKS PASSED")


if __name__ == "__main__":
    main()