/**
 * Live document scanner view: camera preview + real-time edge detection
 * overlay + batch capture (shutter & optional auto-capture).
 */
import { detectQuad } from '../cv/detect.js';
import { icon } from './icons.js';
import { t } from '../core/i18n.js';
import { escapeHtml } from '../core/util.js';

const DETECT_INTERVAL_MS = 70;
const STABLE_FRAMES_NEEDED = 8; // ~0.6 s of a stable quad
const STABLE_MAX_DEVIATION = 0.022; // relative to frame diagonal

export class CameraScanner {
  /**
   * @param {HTMLElement} host element to render into
   * @param {{onCapture:(blob:Blob)=>Promise<void>, onClose:()=>void, onDone:()=>void}} handlers
   */
  constructor(host, handlers) {
    this.host = host;
    this.handlers = handlers;
    this.stream = null;
    this.track = null;
    this.running = false;
    this.busy = false;          // processing a captured frame
    this.quad = null;           // smoothed quad in video-frame pixels
    this.misses = 0;
    this.autoCapture = false;
    this.stableFrames = 0;
    this.cooldownUntil = 0;
    this.torchOn = false;
    this.torchSupported = false;
    this.frameCanvas = document.createElement('canvas');
    this.lastDetect = 0;
    this.raf = 0;
    this.timer = 0;
    this.count = 0;
    this.destroyed = false;
    this._render();
    this._bind();
  }

  _render() {
    this.host.innerHTML = `
      <section class="view view-camera">
        <video class="cam-video" playsinline muted autoplay></video>
        <canvas class="cam-overlay"></canvas>
        <div class="cam-top">
          <button class="round-btn cam-close" aria-label="${escapeHtml(t('close'))}">${icon('x', 24)}</button>
          <div class="cam-status" id="cam-status">
            <span class="cam-status-dot"></span><span class="cam-status-text">${escapeHtml(t('camSearching'))}</span>
          </div>
          <button class="round-btn cam-torch" aria-label="${escapeHtml(t('camFlash'))}" hidden>${icon('zap', 22)}</button>
        </div>
        <div class="cam-fallback" hidden>
          <div class="cam-fallback-card">
            <div class="cam-fallback-ic">${icon('camera', 34)}</div>
            <h3>${escapeHtml(t('camPermission'))}</h3>
            <p>${escapeHtml(t('camPermissionSub'))}</p>
            <label class="btn btn-primary btn-block">
              ${icon('camera', 20)}<span>${escapeHtml(t('camSystemCamera'))}</span>
              <input type="file" accept="image/*" capture="environment" class="sr-only cam-sys-input">
            </label>
            <label class="btn btn-secondary btn-block">
              ${icon('images', 20)}<span>${escapeHtml(t('camChooseGallery'))}</span>
              <input type="file" accept="image/*" multiple class="sr-only cam-gal-input">
            </label>
          </div>
        </div>
        <div class="cam-guide" aria-hidden="true"><span></span><span></span><span></span><span></span></div>
        <div class="cam-bottom">
          <div class="cam-autocap-row">
            <button class="chip cam-auto" aria-pressed="false">${icon('scanLine', 16)}<span>${escapeHtml(t('camAutoOff'))}</span></button>
          </div>
          <div class="cam-controls">
            <button class="cam-thumb-btn" aria-label="pages">
              <span class="cam-thumb-empty">${icon('images', 22)}</span>
              <img alt="">
              <span class="cam-thumb-badge" hidden>0</span>
            </button>
            <button class="cam-shutter" aria-label="capture"><span></span></button>
            <button class="cam-done-btn" disabled>${escapeHtml(t('done'))}</button>
          </div>
          <div class="cam-hint">${escapeHtml(t('camBatchHint'))}</div>
        </div>
        <div class="cam-busy" hidden><span class="spinner"></span><span>${escapeHtml(t('camProcessing'))}</span></div>
      </section>`;
    const q = (s) => this.host.querySelector(s);
    this.el = {
      video: q('.cam-video'), overlay: q('.cam-overlay'), view: q('.view-camera'),
      status: q('.cam-status'), statusText: q('.cam-status-text'),
      torch: q('.cam-torch'), fallback: q('.cam-fallback'),
      autoBtn: q('.cam-auto'), shutter: q('.cam-shutter'),
      thumbBtn: q('.cam-thumb-btn'), thumbImg: q('.cam-thumb-btn img'), thumbBadge: q('.cam-thumb-badge'),
      done: q('.cam-done-btn'), busy: q('.cam-busy'), close: q('.cam-close'),
      sysInput: q('.cam-sys-input'), galInput: q('.cam-gal-input'),
    };
    this.ctx = this.el.overlay.getContext('2d');
  }

  _bind() {
    const el = this.el;
    el.close.addEventListener('click', () => this.handlers.onClose());
    el.shutter.addEventListener('click', () => this.capture());
    el.done.addEventListener('click', () => { if (this.count > 0) this.handlers.onDone(); });
    el.autoBtn.addEventListener('click', () => {
      this.autoCapture = !this.autoCapture;
      this.stableFrames = 0;
      el.autoBtn.classList.toggle('on', this.autoCapture);
      el.autoBtn.setAttribute('aria-pressed', String(this.autoCapture));
      el.autoBtn.querySelector('span').textContent = this.autoCapture ? t('camAutoOn') : t('camAutoOff');
    });
    el.torch.addEventListener('click', () => this.toggleTorch());
    el.thumbBtn.addEventListener('click', () => this.handlers.onDone());
    const onPick = async (input) => {
      const files = Array.from(input.files || []);
      input.value = '';
      for (const f of files) await this.handlers.onCapture(f);
    };
    el.sysInput.addEventListener('change', () => onPick(el.sysInput));
    el.galInput.addEventListener('change', () => onPick(el.galInput));
    this._onResize = () => this._resizeOverlay();
    window.addEventListener('resize', this._onResize);
    this._onVis = () => {
      if (document.hidden) this._stopStream();
      else if (this.running) this.start();
    };
    document.addEventListener('visibilitychange', this._onVis);
  }

  async start() {
    if (this.running) return;
    this.running = true;
    this.destroyed = false;
    this.host.hidden = false;
    this._resizeOverlay();
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      this._showFallback(); return;
    }
    try {
      const constraints = {
        audio: false,
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1920 }, height: { ideal: 1080 },
          frameRate: { ideal: 30 },
        },
      };
      this.stream = await navigator.mediaDevices.getUserMedia(constraints);
      if (!this.running) { this._stopStream(); return; }
      this.track = this.stream.getVideoTracks()[0] || null;
      const video = this.el.video;
      video.srcObject = this.stream;
      video.muted = true;
      video.playsInline = true;
      video.setAttribute('playsinline', '');
      await video.play().catch(() => {});
      try {
        const caps = this.track && this.track.getCapabilities ? this.track.getCapabilities() : {};
        this.torchSupported = !!(caps && caps.torch);
      } catch { this.torchSupported = false; }
      this.el.torch.hidden = !this.torchSupported;
      this.el.fallback.hidden = true;
      this._resizeOverlay();
      this._schedule();
    } catch (e) {
      console.warn('[camera] getUserMedia failed:', e);
      this._showFallback();
    }
  }

  _showFallback() {
    this.el.fallback.hidden = false;
    this.el.video.style.display = 'none';
    this.el.overlay.style.display = 'none';
    this._setStatus(t('camPermission'), 'warn');
    // Keep controls usable for "Done" when pages already exist.
  }

  stop() {
    this.running = false;
    cancelAnimationFrame(this.raf);
    clearTimeout(this.timer);
    this._stopStream();
    this.quad = null;
    this.stableFrames = 0;
  }

  destroy() {
    this.destroyed = true;
    this.stop();
    window.removeEventListener('resize', this._onResize);
    document.removeEventListener('visibilitychange', this._onVis);
    this.host.innerHTML = '';
  }

  _stopStream() {
    if (this.stream) {
      for (const tr of this.stream.getTracks()) { try { tr.stop(); } catch { /* ignore */ } }
    }
    this.stream = null;
    this.track = null;
    try { this.el.video.srcObject = null; } catch { /* ignore */ }
    this.torchOn = false;
    this.el.torch?.classList.remove('on');
  }

  _resizeOverlay() {
    const c = this.el.overlay;
    const rect = c.getBoundingClientRect();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (rect.width < 2 || rect.height < 2) return;
    c.width = Math.round(rect.width * dpr);
    c.height = Math.round(rect.height * dpr);
  }

  _setStatus(text, kind = '') {
    this.el.statusText.textContent = text;
    this.el.status.dataset.kind = kind;
  }

  _schedule() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.raf = requestAnimationFrame(() => this._tick());
    }, DETECT_INTERVAL_MS);
  }

  _tick() {
    if (!this.running || this.destroyed) return;
    const video = this.el.video;
    try {
      if (!this.busy && video.readyState >= 2 && video.videoWidth > 0) this._detectFrame();
    } catch (e) { /* keep the loop alive */ }
    this._schedule();
  }

  _detectFrame() {
    const video = this.el.video;
    const vw = video.videoWidth, vh = video.videoHeight;
    const fw = 480, fh = Math.max(2, Math.round((vh / vw) * fw));
    const fc = this.frameCanvas;
    if (fc.width !== fw || fc.height !== fh) { fc.width = fw; fc.height = fh; }
    const fctx = fc.getContext('2d', { willReadFrequently: true });
    fctx.drawImage(video, 0, 0, fw, fh);
    const img = fctx.getImageData(0, 0, fw, fh);
    const raster = { width: fw, height: fh, data: img.data };
    const det = detectQuad(raster, { maxSide: 480 });
    const now = performance.now();

    if (det.confidence > 0.3 && det.source !== 'full') {
      const kx = vw / fw, ky = vh / fh;
      const q = det.quad.map((p) => ({ x: p.x * kx, y: p.y * ky }));
      if (this.quad) {
        const a = 0.55;
        this.quad = q.map((p, i) => ({ x: this.quad[i].x * (1 - a) + p.x * a, y: this.quad[i].y * (1 - a) + p.y * a }));
      } else {
        this.quad = q;
      }
      this.misses = 0;
      this._trackStability();
      this._drawOverlay(det.confidence);
      if (this.stableFrames >= STABLE_FRAMES_NEEDED && this.autoCapture) {
        if (now >= this.cooldownUntil && !this.busy) this.capture();
        this._setStatus(t('camHoldStill'), 'stable');
      } else {
        this._setStatus(t('camDetected'), 'ok');
      }
    } else {
      this.misses++;
      this.stableFrames = 0;
      if (this.misses > 5) this.quad = null;
      this._drawOverlay(0);
      this._setStatus(t('camSearching'), '');
    }
  }

  _trackStability() {
    if (!this.quad) { this.stableFrames = 0; this._history = []; return; }
    const video = this.el.video;
    const diag = Math.hypot(video.videoWidth || 1280, video.videoHeight || 720);
    if (!this._history) this._history = [];
    this._history.push(this.quad);
    if (this._history.length > STABLE_FRAMES_NEEDED) this._history.shift();
    if (this._history.length < 4) { this.stableFrames = 0; return; }
    let maxDev = 0;
    const latest = this.quad;
    for (const q of this._history) {
      for (let i = 0; i < 4; i++) {
        maxDev = Math.max(maxDev, Math.hypot(q[i].x - latest[i].x, q[i].y - latest[i].y) / diag);
      }
    }
    if (maxDev < STABLE_MAX_DEVIATION) this.stableFrames++;
    else this.stableFrames = Math.max(0, this.stableFrames - 1);
    if (this.stableFrames >= STABLE_FRAMES_NEEDED) {
      this.stableFrames = STABLE_FRAMES_NEEDED;
      // freeze history so the counter doesn't wrap
      this._history = this._history.map(() => latest);
    }
  }

  _videoRect() {
    const c = this.el.overlay;
    const cw = c.width, ch = c.height;
    const video = this.el.video;
    const vw = video.videoWidth || 1280, vh = video.videoHeight || 720;
    const s = Math.max(cw / vw, ch / vh); // object-fit: cover
    const dw = vw * s, dh = vh * s;
    return { dx: (cw - dw) / 2, dy: (ch - dh) / 2, dw, dh, vw, vh };
  }

  _drawOverlay(confidence) {
    const c = this.el.overlay;
    const ctx = this.ctx;
    ctx.clearRect(0, 0, c.width, c.height);
    if (!this.quad) return;
    const r = this._videoRect();
    const pts = this.quad.map((p) => ({ x: r.dx + (p.x / r.vw) * r.dw, y: r.dy + (p.y / r.vh) * r.dh }));
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const stable = this.stableFrames >= STABLE_FRAMES_NEEDED - 2;

    // dim outside
    ctx.save();
    ctx.fillStyle = 'rgba(5, 10, 25, 0.42)';
    ctx.beginPath();
    ctx.rect(0, 0, c.width, c.height);
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 3; i >= 0; i--) {
      // reverse order: draw the quad as a hole (even-odd)
      if (i === 3) ctx.lineTo(pts[3].x, pts[3].y);
      if (i === 2) ctx.lineTo(pts[2].x, pts[2].y);
      if (i === 1) ctx.lineTo(pts[1].x, pts[1].y);
      if (i === 0) ctx.lineTo(pts[0].x, pts[0].y);
    }
    ctx.closePath();
    ctx.fill('evenodd');
    ctx.restore();

    // quad outline
    ctx.save();
    ctx.lineJoin = 'round';
    ctx.lineWidth = 3 * dpr;
    ctx.strokeStyle = stable ? '#34D399' : '#60A5FA';
    ctx.shadowColor = stable ? 'rgba(52,211,153,0.85)' : 'rgba(96,165,250,0.85)';
    ctx.shadowBlur = 14 * dpr;
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < 4; i++) ctx.lineTo(pts[i].x, pts[i].y);
    ctx.closePath();
    ctx.stroke();
    ctx.restore();

    // corner handles
    ctx.save();
    for (const p of pts) {
      ctx.beginPath();
      ctx.arc(p.x, p.y, 7 * dpr, 0, Math.PI * 2);
      ctx.fillStyle = '#ffffff';
      ctx.shadowColor = 'rgba(0,0,0,0.35)';
      ctx.shadowBlur = 6 * dpr;
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.lineWidth = 3 * dpr;
      ctx.strokeStyle = stable ? '#10B981' : '#2563EB';
      ctx.stroke();
    }
    ctx.restore();
    void confidence;
  }

  async toggleTorch() {
    if (!this.track || !this.torchSupported) return;
    try {
      this.torchOn = !this.torchOn;
      await this.track.applyConstraints({ advanced: [{ torch: this.torchOn }] });
      this.el.torch.classList.toggle('on', this.torchOn);
    } catch (e) {
      this.torchOn = false;
      this.el.torch.classList.remove('on');
    }
  }

  /** Capture a full-resolution frame and hand the blob to the app. */
  async capture() {
    if (this.busy || !this.running) return;
    if (this.el.fallback && !this.el.fallback.hidden) return;
    const video = this.el.video;
    if (!this.track || video.readyState < 2) return;
    this.busy = true;
    this.el.busy.hidden = false;
    try {
      let blob = null;
      if (typeof window.ImageCapture === 'function') {
        try {
          const cap = new window.ImageCapture(this.track);
          const photo = await cap.takePhoto();
          if (photo && photo.size > 0) blob = photo;
        } catch { /* fall back to canvas grab */ }
      }
      if (!blob) {
        const c = document.createElement('canvas');
        c.width = video.videoWidth; c.height = video.videoHeight;
        c.getContext('2d').drawImage(video, 0, 0);
        blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.95));
        c.width = 0; c.height = 0;
      }
      if (navigator.vibrate) { try { navigator.vibrate(15); } catch { /* ignore */ } }
      await this.handlers.onCapture(blob);
      this.cooldownUntil = performance.now() + (this.autoCapture ? 1300 : 350);
      this.stableFrames = 0;
      this._history = [];
    } catch (e) {
      console.warn('[camera] capture failed:', e);
    } finally {
      this.busy = false;
      if (!this.destroyed) this.el.busy.hidden = true;
    }
  }

  /** Refresh the page counter / last thumbnail in the bottom bar. */
  updateCount(count, thumbDataUrl) {
    this.count = count;
    const el = this.el;
    el.done.disabled = count === 0;
    el.done.textContent = count > 0 ? t('camDoneN', { n: count }) : t('done');
    el.thumbBadge.hidden = count === 0;
    el.thumbBadge.textContent = String(count);
    if (thumbDataUrl) {
      el.thumbImg.src = thumbDataUrl;
      el.thumbImg.style.display = 'block';
      el.thumbBtn.classList.add('has-thumb');
    } else if (count === 0) {
      el.thumbImg.style.display = 'none';
      el.thumbImg.removeAttribute('src');
      el.thumbBtn.classList.remove('has-thumb');
    }
  }

  /** Re-render localized strings after a language switch. */
  refreshTexts() {
    const el = this.el;
    el.statusText.textContent = this.quad ? t('camDetected') : t('camSearching');
    el.autoBtn.querySelector('span').textContent = this.autoCapture ? t('camAutoOn') : t('camAutoOff');
    el.autoBtn.classList.toggle('on', this.autoCapture);
    el.done.textContent = this.count > 0 ? t('camDoneN', { n: this.count }) : t('done');
    el.busy.querySelector('span:last-child').textContent = t('camProcessing');
    el.fallback.querySelector('h3').textContent = t('camPermission');
    el.fallback.querySelector('p').textContent = t('camPermissionSub');
    el.fallback.querySelector('.cam-sys-input').closest('label').querySelector('span').textContent = t('camSystemCamera');
    el.fallback.querySelector('.cam-gal-input').closest('label').querySelector('span').textContent = t('camChooseGallery');
    el.close.setAttribute('aria-label', t('close'));
  }
}