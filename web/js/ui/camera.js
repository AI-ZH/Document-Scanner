/**
 * Live document scanner view — modelled after the native "document" camera
 * mode: full-screen preview, rule-of-thirds grid, a live quad that hugs the
 * paper edges (yellow while tracking, green once steady), quick filter
 * presets (Original / Auto / B&W), zoom stops (1× / 2× / 3× / 5× plus pinch),
 * an "Auto crop" switch and an "Auto capture" switch.
 *
 * Zoom
 *  - Hardware zoom is used when the camera exposes `zoom` capabilities
 *    (applyConstraints). Most browsers do not, so a digital zoom is the
 *    always-available fallback: the preview is GPU-scaled with a CSS
 *    transform (no extra frames, no per-frame canvas work) and a capture
 *    crops the centre 1/zoom of the full-resolution still.
 *  - The live quad stays in full-frame video coordinates; the overlay and the
 *    capture hint are mapped through the same zoom transform, so the crop is
 *    exactly what the user framed.
 *
 * Battery / heat notes
 *  - Edge detection runs on a 288 px frame ~3 times per second (~4.5 Hz with
 *    auto-capture on) and is skipped completely while a capture is processed.
 *  - Switching "Auto crop" off stops the detection timer entirely — zero CPU
 *    for CV work, which is what makes long scanning sessions cool.
 *  - The overlay only repaints when the smoothed quad actually moved and is a
 *    simple stroke (no shadow blur, no full-screen dimming fill).
 */
import { detectQuad } from '../cv/detect.js';
import { icon, FILTER_ICONS } from './icons.js';
import { t } from '../core/i18n.js';
import { escapeHtml } from '../core/util.js';

const FRAME_SIDE = 288;            // long side of the frame used for detection
const DETECT_MS = 320;             // ~3 Hz while tracking (keeps the phone cool)
const DETECT_MS_AUTO = 210;        // ~4.7 Hz with auto-capture on
const ZOOM_STOPS = [1, 2, 3, 5];
const MAX_ZOOM = 5;
const STABLE_FRAMES_NEEDED = 5;
const STABLE_MAX_DEVIATION = 0.03; // relative to frame diagonal
const SMOOTH_ALPHA = 0.55;
const SNAP_DEVIATION = 0.12;

const CAM_FILTERS = ['original', 'auto', 'bw'];
const CAM_FILTER_KEYS = { original: 'camFilterOriginal', auto: 'camFilterAuto', bw: 'camFilterBw' };
const COLOR_TRACK = '#FFD60A';
const COLOR_STABLE = '#34D399';

export class CameraScanner {
  /**
   * @param {HTMLElement} host element to render into
   * @param {{onCapture:(blob:Blob, hint:object|null)=>Promise<void>, onClose:()=>void, onDone:()=>void, onPrefsChange?:(patch:object)=>void}} handlers
   * @param {{filter?:string, autoCrop?:boolean, autoCapture?:boolean}} [prefs]
   */
  constructor(host, handlers, prefs = {}) {
    this.host = host;
    this.handlers = handlers;
    this.stream = null;
    this.track = null;
    this.running = false;        // stream live and detection loop active
    this.wantRunning = false;    // user is on the scan screen
    this.busy = false;           // processing a captured frame
    this.quad = null;            // smoothed quad in video-frame pixels
    this.misses = 0;
    this.stableFrames = 0;
    this.history = [];
    this.cooldownUntil = 0;
    this.torchOn = false;
    this.torchSupported = false;
    this.zoom = 1;
    this.zoomStops = ZOOM_STOPS.slice();
    this.zoomMax = MAX_ZOOM;
    this.zoomMode = 'digital';   // 'hw' (applyConstraints) or 'digital'
    this.hwZoom = null;          // {min,max,step} when hardware zoom exists
    this.lastCapture = null;     // {w,h,zoom,mode} for tests / debugging
    this._pinch = null;
    this.autoCrop = prefs.autoCrop !== false;
    this.autoCapture = !!prefs.autoCapture;
    this.filter = CAM_FILTERS.includes(prefs.filter) ? prefs.filter : 'auto';
    this.frameCanvas = document.createElement('canvas');
    this.frameCtx = null;
    this.timer = 0;
    this.count = 0;
    this.lastDrawKey = '';
    this.statusKey = 'camSearching';
    this.destroyed = false;
    this._render();
    this._bind();
    this._applyZoomVisual();
  }

  _render() {
    const filterBtns = CAM_FILTERS.map((f) => `
      <button class="cam-filter ${f === this.filter ? 'on' : ''}" data-cam-filter="${f}" role="tab" aria-selected="${f === this.filter}">${escapeHtml(t(CAM_FILTER_KEYS[f]))}</button>`).join('');
    this.host.innerHTML = `
      <section class="view view-camera">
        <video class="cam-video" playsinline muted autoplay></video>
        <div class="cam-grid" aria-hidden="true"><i></i><i></i><i></i><i></i></div>
        <canvas class="cam-overlay"></canvas>
        <div class="cam-flash" aria-hidden="true"></div>
        <header class="cam-top">
          <button class="round-btn cam-close" aria-label="${escapeHtml(t('close'))}">${icon('x', 24)}</button>
          <div class="cam-status" id="cam-status">
            <span class="cam-status-dot"></span><span class="cam-status-text">${escapeHtml(t('camSearching'))}</span>
          </div>
          <button class="round-btn cam-torch" aria-label="${escapeHtml(t('camFlash'))}" hidden>${icon('zap', 22)}</button>
        </header>
        <div class="cam-filters" role="tablist">${filterBtns}</div>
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
        <div class="cam-bottom">
          <div class="cam-zoom" role="group" aria-label="${escapeHtml(t('camZoom'))}" hidden></div>
          <div class="cam-toggles">
            <button class="chip cam-autocrop ${this.autoCrop ? 'on' : ''}" aria-pressed="${this.autoCrop}">${icon('crop', 15)}<span>${escapeHtml(t('camAutoCrop'))}</span></button>
            <button class="chip cam-auto ${this.autoCapture ? 'on' : ''}" aria-pressed="${this.autoCapture}">${icon(this.autoCapture ? 'zap' : 'zapOff', 15)}<span>${escapeHtml(t(this.autoCapture ? 'camAutoOn' : 'camAutoOff'))}</span></button>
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
      grid: q('.cam-grid'), flash: q('.cam-flash'),
      status: q('.cam-status'), statusText: q('.cam-status-text'),
      torch: q('.cam-torch'), fallback: q('.cam-fallback'),
      filters: q('.cam-filters'), filterBtns: Array.from(this.host.querySelectorAll('.cam-filter')),
      autoCropBtn: q('.cam-autocrop'), autoBtn: q('.cam-auto'),
      zoom: q('.cam-zoom'), toggles: q('.cam-toggles'),
      shutter: q('.cam-shutter'), thumbBtn: q('.cam-thumb-btn'),
      thumbImg: q('.cam-thumb-btn img'), thumbBadge: q('.cam-thumb-badge'),
      done: q('.cam-done-btn'), busy: q('.cam-busy'), close: q('.cam-close'),
      hint: q('.cam-hint'),
      sysInput: q('.cam-sys-input'), galInput: q('.cam-gal-input'),
    };
    this.ctx = this.el.overlay.getContext('2d');
  }

  _bind() {
    const el = this.el;
    el.close.addEventListener('click', () => this.handlers.onClose());
    el.shutter.addEventListener('click', () => this.capture());
    el.done.addEventListener('click', () => { if (this.count > 0) this.handlers.onDone(); });
    el.autoBtn.addEventListener('click', () => this.setAutoCapture(!this.autoCapture));
    el.autoCropBtn.addEventListener('click', () => this.setAutoCrop(!this.autoCrop));
    el.filters.addEventListener('click', (e) => {
      const b = e.target.closest('.cam-filter');
      if (b) this.setFilter(b.dataset.camFilter);
    });
    el.zoom.addEventListener('click', (e) => {
      const b = e.target.closest('.cam-zoom-btn');
      if (b) this.setZoom(parseFloat(b.dataset.zoom));
    });
    el.torch.addEventListener('click', () => this.toggleTorch());
    el.thumbBtn.addEventListener('click', () => { if (this.count > 0) this.handlers.onDone(); });
    // two-finger pinch zoom on the preview
    this._onTouchStart = (e) => {
      if (e.touches.length === 2) {
        const [a, b] = e.touches;
        this._pinch = { d0: Math.max(1, Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)), z0: this.zoom };
      } else if (e.touches.length < 2) this._pinch = null;
    };
    this._onTouchMove = (e) => {
      if (!this._pinch || e.touches.length !== 2) return;
      const [a, b] = e.touches;
      const d = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
      const z = Math.max(1, Math.min(this.zoomMax, this._pinch.z0 * (d / this._pinch.d0)));
      if (Math.abs(z - this.zoom) > 0.05) {
        if (e.cancelable) e.preventDefault();
        this.setZoom(Math.round(z * 10) / 10);
      }
    };
    this._onTouchEnd = (e) => { if (e.touches.length < 2) this._pinch = null; };
    el.view.addEventListener('touchstart', this._onTouchStart, { passive: true });
    el.view.addEventListener('touchmove', this._onTouchMove, { passive: false });
    el.view.addEventListener('touchend', this._onTouchEnd, { passive: true });
    el.view.addEventListener('touchcancel', this._onTouchEnd, { passive: true });
    const onPick = async (input) => {
      const files = Array.from(input.files || []);
      input.value = '';
      for (const f of files) await this.handlers.onCapture(f, null);
    };
    el.sysInput.addEventListener('change', () => onPick(el.sysInput));
    el.galInput.addEventListener('change', () => onPick(el.galInput));
    this._onResize = () => { this.lastDrawKey = ''; this._resizeOverlay(); if (this.quad) this._drawOverlay(); };
    window.addEventListener('resize', this._onResize);
    this._onVis = () => {
      if (document.hidden) this._pause();
      else if (this.wantRunning && !this.running) this.start();
    };
    document.addEventListener('visibilitychange', this._onVis);
  }

  /* ------------------------------------------------------------ prefs / UI */

  _emitPrefs(patch) {
    if (this.handlers.onPrefsChange) { try { this.handlers.onPrefsChange(patch); } catch { /* ignore */ } }
  }

  setFilter(f) {
    if (!CAM_FILTERS.includes(f) || f === this.filter) return;
    this.filter = f;
    for (const b of this.el.filterBtns) {
      const on = b.dataset.camFilter === f;
      b.classList.toggle('on', on);
      b.setAttribute('aria-selected', String(on));
    }
    this._emitPrefs({ filter: f });
  }

  setAutoCrop(v) {
    this.autoCrop = !!v;
    this.el.autoCropBtn.classList.toggle('on', this.autoCrop);
    this.el.autoCropBtn.setAttribute('aria-pressed', String(this.autoCrop));
    this.el.view.classList.toggle('auto-off', !this.autoCrop);
    this._resetTracking();
    clearTimeout(this.timer); this.timer = 0;
    if (this.autoCrop) this._afterStart();
    else { this._clearOverlay(); this._setStatus(t('camAutoCropOff'), ''); }
    this._emitPrefs({ autoCrop: this.autoCrop });
  }

  setAutoCapture(v) {
    this.autoCapture = !!v;
    this.stableFrames = 0;
    this.history = [];
    const el = this.el.autoBtn;
    el.classList.toggle('on', this.autoCapture);
    el.setAttribute('aria-pressed', String(this.autoCapture));
    const svg = el.querySelector('.ic');
    if (svg) svg.outerHTML = icon(this.autoCapture ? 'zap' : 'zapOff', 15);
    el.querySelector('span').textContent = t(this.autoCapture ? 'camAutoOn' : 'camAutoOff');
    this._emitPrefs({ autoCapture: this.autoCapture });
  }

  _renderZoom() {
    const el = this.el.zoom;
    if (!el) return;
    if (!this.running) { el.hidden = true; el.innerHTML = ''; return; }
    el.hidden = false;
    const onStop = this.zoomStops.find((v) => Math.abs(v - this.zoom) < 0.06);
    el.innerHTML = this.zoomStops.map((v) => {
      const on = onStop === v;
      return `<button class="cam-zoom-btn ${on ? 'on' : ''}" data-zoom="${v}" aria-pressed="${on}">${escapeHtml(String(+v.toFixed(1)))}×</button>`;
    }).join('') + (onStop ? '' : `<span class="cam-zoom-val">${escapeHtml(this.zoom.toFixed(1))}×</span>`);
    el.setAttribute('aria-label', t('camZoom'));
  }

  /** Apply the current zoom to the preview (digital mode scales the video). */
  _applyZoomVisual() {
    const video = this.el.video;
    if (video) {
      const digital = this.zoomMode === 'digital';
      video.style.transform = digital && this.zoom > 1.01 ? `scale(${this.zoom})` : '';
    }
    const view = this.el.view;
    if (view) {
      view.dataset.zoom = String(Math.round(this.zoom * 100) / 100);
      view.dataset.zoomMode = this.zoomMode;
    }
    this.lastDrawKey = '';
    if (this.quad && this.running) this._drawOverlay();
  }

  _degradeToDigital() {
    // Hardware zoom refused the constraint — fall back to the digital path.
    this.zoomMode = 'digital';
    this.hwZoom = null;
    this.zoomMax = MAX_ZOOM;
    this.zoomStops = ZOOM_STOPS.slice();
  }

  async setZoom(v) {
    if (!this.running || !this.track || !Number.isFinite(v)) return;
    const z = Math.max(1, Math.min(this.zoomMax, v));
    if (this.zoomMode === 'hw' && this.hwZoom) {
      const hz = Math.max(this.hwZoom.min, Math.min(this.hwZoom.max, z));
      try {
        await this.track.applyConstraints({ advanced: [{ zoom: hz }] });
        this.zoom = z;
      } catch (e) {
        this._degradeToDigital();
        this.zoom = z;
      }
    } else {
      this.zoom = z;
    }
    this._applyZoomVisual();
    this._renderZoom();
  }

  /* ---------------------------------------------------------- lifecycle */

  async start() {
    if (this.running) return;
    this.wantRunning = true;
    this.destroyed = false;
    this.host.hidden = false;
    this._resizeOverlay();
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      this._showFallback(); return;
    }
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1920 }, height: { ideal: 1080 },
          frameRate: { ideal: 30 },
        },
      });
    } catch (e) {
      console.warn('[camera] getUserMedia failed:', e);
      this._showFallback();
      return;
    }
    if (!this.wantRunning || this.destroyed) {
      for (const tr of stream.getTracks()) { try { tr.stop(); } catch { /* ignore */ } }
      return;
    }
    this.stream = stream;
    this.track = stream.getVideoTracks()[0] || null;
    const video = this.el.video;
    video.srcObject = stream;
    video.muted = true;
    video.playsInline = true;
    video.setAttribute('playsinline', '');
    try { await video.play(); } catch { /* autoplay may be blocked until tap */ }
    if (!this.wantRunning || this.destroyed) { this._stopStream(); return; }
    this.running = true;
    this._setupTrackCaps();
    this.el.fallback.hidden = true;
    video.style.display = '';
    this.el.overlay.style.display = '';
    this._resizeOverlay();
    this._renderZoom();
    this._afterStart();
  }

  _afterStart() {
    if (!this.running) return;
    if (!this.autoCrop) {
      this._clearOverlay();
      this._setStatus(t('camAutoCropOff'), '');
      return;
    }
    if (!this.timer) this._schedule();
    this._setStatus(this.quad ? t('camDetected') : t('camSearching'), this.quad ? 'ok' : '');
  }

  _setupTrackCaps() {
    let caps = {};
    try { caps = this.track && this.track.getCapabilities ? this.track.getCapabilities() : {}; } catch { caps = {}; }
    this.torchSupported = !!(caps && caps.torch);
    this.el.torch.hidden = !this.torchSupported;
    const zr = caps && caps.zoom;
    if (zr && typeof zr.min === 'number' && typeof zr.max === 'number' && zr.max >= 1.15) {
      this.zoomMode = 'hw';
      this.hwZoom = { min: zr.min, max: zr.max, step: zr.step || 0.1 };
      this.zoomMax = Math.min(MAX_ZOOM, zr.max);
      let stops = ZOOM_STOPS.filter((v) => v >= zr.min - 0.01 && v <= zr.max + 0.01);
      if (stops.length < 2) stops = [1, Number(this.zoomMax.toFixed(1))];
      this.zoomStops = Array.from(new Set(stops)).sort((a, b) => a - b);
    } else {
      // No hardware zoom (most mobile browsers): digital zoom is always available.
      this.zoomMode = 'digital';
      this.hwZoom = null;
      this.zoomMax = MAX_ZOOM;
      this.zoomStops = ZOOM_STOPS.slice();
    }
    this.zoom = 1;
    this._applyZoomVisual();
    this._renderZoom();
  }

  _showFallback() {
    this.running = false;
    this._renderZoom();
    this.el.fallback.hidden = false;
    this.el.video.style.display = 'none';
    this.el.overlay.style.display = 'none';
    this.el.grid.style.display = 'none';
    this.el.filters.style.display = 'none';
    this._setStatus(t('camPermission'), 'warn');
  }

  _pause() {
    clearTimeout(this.timer); this.timer = 0;
    this.running = false;
    this._stopStream();
    this._resetTracking();
  }

  stop() {
    this.wantRunning = false;
    this._pause();
  }

  destroy() {
    this.destroyed = true;
    this.stop();
    window.removeEventListener('resize', this._onResize);
    document.removeEventListener('visibilitychange', this._onVis);
    if (this.el && this.el.view) {
      this.el.view.removeEventListener('touchstart', this._onTouchStart);
      this.el.view.removeEventListener('touchmove', this._onTouchMove);
      this.el.view.removeEventListener('touchend', this._onTouchEnd);
      this.el.view.removeEventListener('touchcancel', this._onTouchEnd);
    }
    this.host.innerHTML = '';
  }

  _stopStream() {
    if (this.stream) {
      for (const tr of this.stream.getTracks()) { try { tr.stop(); } catch { /* ignore */ } }
    }
    this.stream = null;
    this.track = null;
    try { if (this.el.video) this.el.video.srcObject = null; } catch { /* ignore */ }
    this.torchOn = false;
    this.el.torch?.classList.remove('on');
    this.zoom = 1;
    this._applyZoomVisual();
    this._renderZoom();
  }

  _resetTracking() {
    this.quad = null;
    this.misses = 0;
    this.stableFrames = 0;
    this.history = [];
    this._clearOverlay();
  }

  _resizeOverlay() {
    const c = this.el.overlay;
    const rect = c.getBoundingClientRect();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (rect.width < 2 || rect.height < 2) return;
    c.width = Math.round(rect.width * dpr);
    c.height = Math.round(rect.height * dpr);
    this.lastDrawKey = '';
  }

  _setStatus(text, kind = '') {
    this.el.statusText.textContent = text;
    this.el.status.dataset.kind = kind;
  }

  /* ------------------------------------------------------- detection loop */

  _schedule() {
    clearTimeout(this.timer);
    this.timer = 0;
    if (!this.running || !this.wantRunning || !this.autoCrop || this.destroyed) return;
    const ms = this.autoCapture ? DETECT_MS_AUTO : DETECT_MS;
    this.timer = setTimeout(() => { this.timer = 0; this._tick(); }, ms);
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
    let fw, fh;
    if (vw >= vh) { fw = FRAME_SIDE; fh = Math.max(2, Math.round((vh / vw) * FRAME_SIDE)); }
    else { fh = FRAME_SIDE; fw = Math.max(2, Math.round((vw / vh) * FRAME_SIDE)); }
    const fc = this.frameCanvas;
    if (fc.width !== fw || fc.height !== fh) {
      fc.width = fw; fc.height = fh;
      this.frameCtx = fc.getContext('2d', { willReadFrequently: true });
      this.frameCtx.imageSmoothingEnabled = true;
      this.frameCtx.imageSmoothingQuality = 'medium';
    }
    const fctx = this.frameCtx || fc.getContext('2d', { willReadFrequently: true });
    fctx.drawImage(video, 0, 0, fw, fh);
    const img = fctx.getImageData(0, 0, fw, fh);
    const raster = { width: fw, height: fh, data: img.data };
    const det = detectQuad(raster, { maxSide: FRAME_SIDE });
    const now = performance.now();

    if (det.confidence > 0.25 && det.source !== 'full') {
      const kx = vw / fw, ky = vh / fh;
      const q = det.quad.map((p) => ({ x: p.x * kx, y: p.y * ky }));
      const diag = Math.hypot(vw, vh);
      if (this.quad) {
        let dev = 0;
        for (let i = 0; i < 4; i++) dev = Math.max(dev, Math.hypot(q[i].x - this.quad[i].x, q[i].y - this.quad[i].y) / diag);
        const a = dev > SNAP_DEVIATION ? 1 : SMOOTH_ALPHA;
        this.quad = q.map((p, i) => ({ x: this.quad[i].x * (1 - a) + p.x * a, y: this.quad[i].y * (1 - a) + p.y * a }));
      } else {
        this.quad = q;
      }
      this.misses = 0;
      this._trackStability();
      this._drawOverlay();
      const stable = this.stableFrames >= STABLE_FRAMES_NEEDED;
      if (this.autoCapture && stable && !this.busy && now >= this.cooldownUntil) {
        this._setStatus(t('camHoldStill'), 'stable');
        this.capture();
      } else if (this.autoCapture && this.stableFrames >= 2) {
        this._setStatus(t('camHoldStill'), 'stable');
      } else {
        this._setStatus(t('camDetected'), 'ok');
      }
    } else {
      this.misses++;
      this.stableFrames = 0;
      this.history = [];
      if (this.misses > 3 && this.quad) { this.quad = null; this._clearOverlay(); }
      this._setStatus(t('camSearching'), '');
    }
  }

  _trackStability() {
    if (!this.quad) { this.stableFrames = 0; this.history = []; return; }
    const video = this.el.video;
    const diag = Math.hypot(video.videoWidth || 1280, video.videoHeight || 720);
    this.history.push(this.quad);
    if (this.history.length > STABLE_FRAMES_NEEDED) this.history.shift();
    if (this.history.length < 3) { this.stableFrames = 0; return; }
    let maxDev = 0;
    const latest = this.quad;
    for (const q of this.history) {
      for (let i = 0; i < 4; i++) {
        maxDev = Math.max(maxDev, Math.hypot(q[i].x - latest[i].x, q[i].y - latest[i].y) / diag);
      }
    }
    if (maxDev < STABLE_MAX_DEVIATION) this.stableFrames++;
    else this.stableFrames = Math.max(0, this.stableFrames - 1);
    if (this.stableFrames >= STABLE_FRAMES_NEEDED) {
      this.stableFrames = STABLE_FRAMES_NEEDED;
      this.history = this.history.map(() => latest);
    }
  }

  _videoRect() {
    const c = this.el.overlay;
    const cw = c.width, ch = c.height;
    const video = this.el.video;
    const vw = video.videoWidth || 1280, vh = video.videoHeight || 720;
    // object-fit: cover; digital zoom scales the video element about its centre
    const zoom = this.zoomMode === 'digital' ? this.zoom : 1;
    const s = Math.max(cw / vw, ch / vh) * zoom;
    const dw = vw * s, dh = vh * s;
    return { dx: (cw - dw) / 2, dy: (ch - dh) / 2, dw, dh, vw, vh };
  }

  _clearOverlay() {
    if (this.lastDrawKey === 'clear') return;
    this.ctx.clearRect(0, 0, this.el.overlay.width, this.el.overlay.height);
    this.lastDrawKey = 'clear';
  }

  _drawOverlay() {
    if (!this.quad) { this._clearOverlay(); return; }
    const c = this.el.overlay;
    const ctx = this.ctx;
    const r = this._videoRect();
    const pts = this.quad.map((p) => ({ x: r.dx + (p.x / r.vw) * r.dw, y: r.dy + (p.y / r.vh) * r.dh }));
    const stable = this.stableFrames >= STABLE_FRAMES_NEEDED - 1;
    let key = stable ? 's' : 't';
    for (const p of pts) key += `${Math.round(p.x)},${Math.round(p.y)};`;
    if (key === this.lastDrawKey) return;
    this.lastDrawKey = key;
    const dpr = Math.min(2, window.devicePixelRatio || 1);

    ctx.clearRect(0, 0, c.width, c.height);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    // quad outline — plain stroke, cheap to paint
    ctx.lineWidth = 4 * dpr;
    ctx.strokeStyle = stable ? COLOR_STABLE : COLOR_TRACK;
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < 4; i++) ctx.lineTo(pts[i].x, pts[i].y);
    ctx.closePath();
    ctx.stroke();

    // corner handles
    const rr = 6 * dpr;
    for (const p of pts) {
      ctx.beginPath();
      ctx.arc(p.x, p.y, rr, 0, Math.PI * 2);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.lineWidth = 3 * dpr;
      ctx.strokeStyle = stable ? COLOR_STABLE : COLOR_TRACK;
      ctx.stroke();
    }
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

  _flash() {
    const el = this.el.flash;
    if (!el) return;
    el.classList.remove('go');
    void el.offsetWidth; // restart the animation
    el.classList.add('go');
  }

  /**
   * Capture a full-resolution frame and hand the blob (+ live quad hint, in
   * the blob's own pixel space) to the app. Digital zoom crops the centre
   * 1/zoom of the full-resolution still so no detail is lost to upscaling.
   */
  async capture() {
    if (this.busy || !this.running || !this.wantRunning) return;
    if (this.el.fallback && !this.el.fallback.hidden) return;
    const video = this.el.video;
    if (!this.track || video.readyState < 2) return;
    this.busy = true;
    this.el.busy.hidden = false;
    this._flash();
    try {
      const vw = video.videoWidth, vh = video.videoHeight;
      const digital = this.zoomMode === 'digital' && this.zoom > 1.02;
      const quadVid = this.autoCrop && this.quad && this.quad.length === 4
        ? this.quad.map((p) => ({ x: p.x, y: p.y })) : null;

      // 1. Grab the sharpest available still frame.
      let stillBlob = null;
      if (typeof window.ImageCapture === 'function') {
        try {
          const cap = new window.ImageCapture(this.track);
          const photo = await cap.takePhoto();
          if (photo && photo.size > 0) stillBlob = photo;
        } catch { /* fall back to canvas grab */ }
      }

      if (!digital) {
        let blob = stillBlob;
        if (!blob) {
          const c = document.createElement('canvas');
          c.width = vw; c.height = vh;
          c.getContext('2d').drawImage(video, 0, 0, vw, vh);
          blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.95));
          c.width = 0; c.height = 0;
        }
        this.lastCapture = { w: vw, h: vh, zoom: this.zoom, mode: this.zoomMode };
        if (navigator.vibrate) { try { navigator.vibrate(15); } catch { /* ignore */ } }
        await this.handlers.onCapture(blob, quadVid ? { quad: quadVid, videoW: vw, videoH: vh } : null);
      } else {
        // 2. Digital zoom: decode the still (if any), crop the centre 1/zoom.
        let bmp = null, srcW = vw, srcH = vh;
        if (stillBlob && typeof window.createImageBitmap === 'function') {
          try {
            bmp = await window.createImageBitmap(stillBlob);
            const ar = (bmp.width / bmp.height) / (vw / vh);
            if (ar > 0.96 && ar < 1.04) { srcW = bmp.width; srcH = bmp.height; }
            else { if (bmp.close) bmp.close(); bmp = null; }
          } catch { bmp = null; }
        }
        const cw = Math.max(16, Math.round(srcW / this.zoom));
        const ch = Math.max(16, Math.round(srcH / this.zoom));
        const ox = Math.round((srcW - cw) / 2), oy = Math.round((srcH - ch) / 2);
        const out = document.createElement('canvas');
        out.width = cw; out.height = ch;
        const octx = out.getContext('2d');
        octx.imageSmoothingEnabled = true;
        octx.imageSmoothingQuality = 'high';
        if (bmp) {
          octx.drawImage(bmp, ox, oy, cw, ch, 0, 0, cw, ch);
          if (bmp.close) bmp.close();
        } else {
          octx.drawImage(video, ox, oy, cw, ch, 0, 0, cw, ch);
        }
        const blob = await new Promise((r) => out.toBlob(r, 'image/jpeg', 0.95));
        out.width = 0; out.height = 0;
        let hint = null;
        if (quadVid) {
          const kx = srcW / vw, ky = srcH / vh;
          hint = {
            quad: quadVid.map((p) => ({ x: p.x * kx - ox, y: p.y * ky - oy })),
            videoW: cw, videoH: ch,
          };
        }
        this.lastCapture = { w: cw, h: ch, zoom: this.zoom, mode: this.zoomMode };
        if (navigator.vibrate) { try { navigator.vibrate(15); } catch { /* ignore */ } }
        await this.handlers.onCapture(blob, hint);
      }
      this.cooldownUntil = performance.now() + (this.autoCapture ? 1400 : 450);
      this.stableFrames = 0;
      this.history = [];
    } catch (e) {
      console.warn('[camera] capture failed:', e);
    } finally {
      this.busy = false;
      if (!this.destroyed && this.el.busy) this.el.busy.hidden = true;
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
    if (!this.running) el.statusText.textContent = this.quad ? t('camDetected') : t('camSearching');
    else if (!this.autoCrop) el.statusText.textContent = t('camAutoCropOff');
    else if (this.quad) el.statusText.textContent = this.stableFrames >= 2 ? t('camHoldStill') : t('camDetected');
    else el.statusText.textContent = t('camSearching');
    for (const b of el.filterBtns) b.textContent = t(CAM_FILTER_KEYS[b.dataset.camFilter]);
    el.autoCropBtn.querySelector('span').textContent = t('camAutoCrop');
    el.autoBtn.querySelector('span').textContent = this.autoCapture ? t('camAutoOn') : t('camAutoOff');
    el.done.textContent = this.count > 0 ? t('camDoneN', { n: this.count }) : t('done');
    el.hint.textContent = t('camBatchHint');
    el.busy.querySelector('span:last-child').textContent = t('camProcessing');
    el.fallback.querySelector('h3').textContent = t('camPermission');
    el.fallback.querySelector('p').textContent = t('camPermissionSub');
    el.fallback.querySelector('.cam-sys-input').closest('label').querySelector('span').textContent = t('camSystemCamera');
    el.fallback.querySelector('.cam-gal-input').closest('label').querySelector('span').textContent = t('camChooseGallery');
    el.close.setAttribute('aria-label', t('close'));
    el.torch.setAttribute('aria-label', t('camFlash'));
    this._renderZoom();
  }
}