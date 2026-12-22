/**
 * Live document scanner view — modelled after the native "document" camera
 * mode: full-screen preview, rule-of-thirds grid, a live quad that hugs the
 * paper edges (yellow while tracking, green once steady), quick filter
 * presets (Original / Auto / B&W), zoom stops (0.5× / 1× / 2× / 3× / 5× plus
 * pinch), an "Auto crop" switch and an "Auto capture" switch.
 *
 * Zoom
 *  - Hardware zoom is used when the camera exposes `zoom` capabilities
 *    (applyConstraints), including a sub-1× range (0.5× ultra-wide) when the
 *    device's camera HAL reports it.
 *  - When the HAL only exposes ≥1× but the phone has a separate ultra-wide rear
 *    lens, the scanner probes the other rear cameras once (comparing tiny
 *    frames to find the wider field of view) and offers a 0.5× stop that
 *    switches to that lens. If nothing wider is found the stop is not shown.
 *  - Every range also has a draggable slider and two-finger pinch for
 *    stepless zoom; hardware zoom requests are coalesced while gesturing.
 *  - Digital zoom is the always-available fallback: the preview is GPU-scaled
 *    with a CSS transform (no extra frames, no per-frame canvas work) and a
 *    capture crops the centre 1/zoom of the full-resolution still.
 *  - The live quad stays in full-frame video coordinates; the overlay and the
 *    capture hint are mapped through the same zoom / lens transform, so the
 *    crop is exactly what the user framed.
 *
 * Smoothness / battery notes
 *  - Edge detection runs on a 288 px frame: ~6×/s while the quad is moving,
 *    easing back to ~3×/s once the box is steady (~4×/s while searching for a
 *    page, ~5.5 Hz with auto-capture on). It is skipped completely while a
 *    capture is processed.
 *  - The drawn quad does not jump from one detection to the next: a
 *    requestAnimationFrame loop eases the on-screen box toward the latest
 *    measured quad (τ ≈ 70 ms) and stops on its own once it has settled, so
 *    the yellow box glides with the paper at display refresh rate without
 *    burning CPU (or battery) when nothing moves.
 *  - Switching "Auto crop" off stops the detection timer entirely — zero CPU
 *    for CV work, which is what makes long scanning sessions cool.
 *  - The overlay is a plain stroke (no shadow blur, no full-screen dimming
 *    fill) and only repaints on frames where the animated quad actually moved.
 */
import { detectQuad } from '../cv/detect.js';
import { icon, FILTER_ICONS } from './icons.js';
import { t } from '../core/i18n.js';
import { escapeHtml, imageDimensions } from '../core/util.js';
import { buildZoomStops, sliderRange, DIGITAL_STOPS, MAX_ZOOM } from '../core/zoom.js';
import { rankLensCandidates } from '../core/camera-devices.js';

const FRAME_SIDE = 288;            // long side of the frame used for detection
const DETECT_MS = 240;             // steady quad: ~4 Hz (keeps the phone cool)
const DETECT_MS_TRACK = 130;       // quad moving: ~7.5 Hz — snappy tracking
const DETECT_MS_SEARCH = 200;      // nothing found yet
const DETECT_MS_AUTO = 140;        // ~7 Hz with auto-capture on
const DETECT_DUTY = 3.2;           // interval >= detection cost × DUTY (~24 % CPU cap)
const STEADY_DEV = 0.02;           // quad change (rel. to frame diagonal) below which it counts as steady
const STABLE_FRAMES_NEEDED = 5;
const STABLE_MAX_DEVIATION = 0.03; // relative to frame diagonal
const SMOOTH_ALPHA = 0.55;
const SNAP_DEVIATION = 0.12;
const OVERLAY_TAU = 70;            // ms — time constant of the animated overlay follow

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
    this.quad = null;            // smoothed target quad in video-frame pixels
    this.quadView = null;        // animated (on-screen) quad eased toward `quad`
    this.lastDev = 1;            // relative movement of the last accepted detection
    this._animRaf = 0;           // rAF id of the overlay ease loop
    this._animLast = 0;
    this.misses = 0;
    this.stableFrames = 0;
    this.history = [];
    this.cooldownUntil = 0;
    this.torchOn = false;
    this.torchSupported = false;
    this.zoom = 1;
    this.zoomMin = 1;
    this.zoomStops = DIGITAL_STOPS.slice();
    this.zoomMax = MAX_ZOOM;
    this.zoomMode = 'digital';   // 'hw' (applyConstraints) or 'digital'
    this.hwZoom = null;          // {min,max,step} when hardware zoom exists
    this.activeCam = 'main';     // 'main' | 'wide' (separate ultra-wide lens)
    this.wideCam = null;         // {deviceId,label,ratio} when discovered
    this.quadConfidence = 0;     // confidence of the last accepted live quad
    this.quadAt = 0;             // timestamp of the last accepted live quad
    this.lastCapture = null;     // {w,h,zoom,mode,liveQuad} for tests / debugging
    this._switching = false;
    this._probing = false;
    this._probeTimer = 0;
    this._pinch = null;
    this._zoomKey = '';          // last rendered zoom-control structure
    this._zoomDragging = false; // range slider pointer is down
    this._zoomTimer = 0;        // trailing hardware-zoom constraint flush
    this._hwPending = null;
    this._mainZoom = 1;         // main-lens zoom to restore after ultra-wide
    this._queuedZoom = null;    // zoom requested while a lens switch was in flight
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
        <input type="file" accept="image/*" capture="environment" class="sr-only cam-sys-input" hidden>
        <input type="file" accept="image/*" multiple class="sr-only cam-gal-input" hidden>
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
            <button type="button" class="btn btn-primary btn-block cam-sys-open">
              ${icon('camera', 20)}<span class="cam-sys-label">${escapeHtml(t('camSystemCamera'))}</span>
            </button>
            <button type="button" class="btn btn-secondary btn-block cam-gal-open">
              ${icon('images', 20)}<span>${escapeHtml(t('camChooseGallery'))}</span>
            </button>
          </div>
        </div>
        <div class="cam-bottom">
          <div class="cam-zoom" role="group" aria-label="${escapeHtml(t('camZoom'))}" hidden>
            <div class="cam-zoom-chips"></div>
            <div class="cam-zoom-slider-row">
              <input class="cam-zoom-range" type="range" min="1" max="5" step="0.05" value="1"
                     aria-label="${escapeHtml(t('camZoomSlider'))}">
              <span class="cam-zoom-val" hidden>1.0×</span>
            </div>
          </div>
          <div class="cam-toggles">
            <button class="chip cam-autocrop ${this.autoCrop ? 'on' : ''}" aria-pressed="${this.autoCrop}">${icon('crop', 15)}<span>${escapeHtml(t('camAutoCrop'))}</span></button>
            <button class="chip cam-auto ${this.autoCapture ? 'on' : ''}" aria-pressed="${this.autoCapture}">${icon(this.autoCapture ? 'zap' : 'zapOff', 15)}<span>${escapeHtml(t(this.autoCapture ? 'camAutoOn' : 'camAutoOff'))}</span></button>
            <button type="button" class="chip cam-external" title="${escapeHtml(t('camSystemCamera'))}">${icon('camera', 15)}<span>${escapeHtml(t('camSystemShort'))}</span></button>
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
      sysOpen: q('.cam-sys-open'), galOpen: q('.cam-gal-open'),
      externalBtn: q('.cam-external'), sysLabel: q('.cam-sys-label'),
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
    // Continuous zoom slider (event delegation: the row is rebuilt when the
    // lens / capabilities change, but the container itself stays).
    el.zoom.addEventListener('input', (e) => {
      const r = e.target.closest('.cam-zoom-range');
      if (!r) return;
      this._zoomDragging = true;
      let v = parseFloat(r.value);
      if (!Number.isFinite(v)) return;
      // On a separate ultra-wide lens the only sub-1× position is the 0.5×
      // stop; hold there until the drag crosses back into the main lens.
      if (this.activeCam === 'wide' && v <= 0.62) { r.value = '0.5'; this._syncZoomUI(); return; }
      this.setZoom(v);
    });
    const endSlider = (e) => {
      if (!e.target.closest || !e.target.closest('.cam-zoom-range')) return;
      this._zoomDragging = false;
      this._syncZoomUI();
    };
    el.zoom.addEventListener('change', endSlider);
    el.zoom.addEventListener('pointerup', endSlider);
    el.zoom.addEventListener('pointercancel', endSlider);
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
      const z = this._pinch.z0 * (d / this._pinch.d0);
      const minZ = this.activeCam === 'wide' ? 0.5 : this._zoomMin();
      const clamped = Math.max(minZ, Math.min(this.zoomMax, z));
      if (Math.abs(clamped - this.zoom) > 0.02) {
        if (e.cancelable) e.preventDefault();
        this.setZoom(Math.round(clamped * 100) / 100);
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
    const openSys = () => { try { el.sysInput.click(); } catch { /* ignore */ } };
    const openGal = () => { try { el.galInput.click(); } catch { /* ignore */ } };
    if (el.sysOpen) el.sysOpen.addEventListener('click', openSys);
    if (el.externalBtn) el.externalBtn.addEventListener('click', openSys);
    if (el.galOpen) el.galOpen.addEventListener('click', openGal);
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

  /** Minimum continuous zoom for the active lens (a separate UW lens is discrete). */
  _zoomMin() {
    if (this.activeCam === 'wide') return 0.5;
    if (this.zoomMode === 'hw' && this.hwZoom) return Math.min(1, this.hwZoom.min);
    return 1;
  }

  _sliderRange() {
    return sliderRange(
      { mode: this.zoomMode, hwZoom: this.hwZoom, zoomMax: this.zoomMax },
      !!this.wideCam,
    );
  }

  _renderZoom() {
    const el = this.el.zoom;
    if (!el) return;
    if (!this.running) { el.hidden = true; el.innerHTML = ''; this._zoomKey = ''; return; }
    el.hidden = false;
    const range = this._sliderRange();
    const key = JSON.stringify({
      stops: this.zoomStops, mode: this.zoomMode,
      min: range.min, max: range.max, wide: !!this.wideCam,
    });
    // Rebuild only when the stop set / lens capabilities actually change;
    // per-gesture updates go through _syncZoomUI so the slider is not replaced
    // while the user is dragging it.
    if (key !== this._zoomKey) {
      this._zoomKey = key;
      el.innerHTML = `
        <div class="cam-zoom-chips">${this.zoomStops.map((v) => `
          <button class="cam-zoom-btn" data-zoom="${v}" aria-pressed="false">${escapeHtml(String(+v.toFixed(1)))}×</button>`).join('')}</div>
        <div class="cam-zoom-slider-row">
          <input class="cam-zoom-range" type="range" min="${range.min}" max="${range.max}" step="0.05" value="1"
                 aria-label="${escapeHtml(t('camZoomSlider'))}">
          <span class="cam-zoom-val" hidden></span>
        </div>`;
    }
    el.setAttribute('aria-label', t('camZoom'));
    this._syncZoomUI();
  }

  /** Update chip highlight / slider position / value label without rebuild. */
  _syncZoomUI() {
    const el = this.el.zoom;
    if (!el || el.hidden || !this.running) return;
    const z = this.zoom;
    const onStop = this.zoomStops.find((v) => Math.abs(v - z) < 0.06);
    el.querySelectorAll('.cam-zoom-btn').forEach((b) => {
      const on = parseFloat(b.dataset.zoom) === onStop;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', String(on));
    });
    const val = el.querySelector('.cam-zoom-val');
    if (val) {
      const show = this._zoomDragging || !onStop;
      val.hidden = !show;
      if (show) val.textContent = `${z.toFixed(1)}×`;
    }
    const r = el.querySelector('.cam-zoom-range');
    if (r) {
      const range = this._sliderRange();
      if (r.min !== String(range.min)) r.min = String(range.min);
      if (r.max !== String(range.max)) r.max = String(range.max);
      if (!this._zoomDragging && document.activeElement !== r) r.value = String(z);
      const span = range.max > range.min ? (z - range.min) / (range.max - range.min) : 0;
      r.style.setProperty('--fill', `${Math.max(0, Math.min(1, span)) * 100}%`);
      r.setAttribute('aria-valuetext', `${z.toFixed(1)}×`);
    }
  }

  /** Coalesce rapid slider/pinch hardware-zoom requests (one constraint at rest). */
  _scheduleHwZoom(z) {
    this._hwPending = z;
    if (this._zoomTimer) return;
    this._zoomTimer = setTimeout(() => { this._zoomTimer = 0; this._flushHwZoom(); }, 70);
  }

  async _flushHwZoom() {
    if (this._zoomTimer) { clearTimeout(this._zoomTimer); this._zoomTimer = 0; }
    if (!this.track || this.zoomMode !== 'hw' || !this.hwZoom) { this._hwPending = null; return; }
    const z = this._hwPending != null ? this._hwPending : this.zoom;
    this._hwPending = null;
    const hz = Math.max(this.hwZoom.min, Math.min(this.hwZoom.max, z));
    try {
      await this.track.applyConstraints({ advanced: [{ zoom: hz }] });
    } catch (e) {
      this._degradeToDigital();
      this._renderZoom();
    }
  }

  /** Digital zoom factor applied to the preview video element (1 = none). */
  _digitalScale() {
    return this.zoomMode === 'digital' && this.activeCam === 'main' && this.zoom > 1.01 ? this.zoom : 1;
  }

  /** Apply the current zoom to the preview (digital mode scales the video). */
  _applyZoomVisual() {
    const video = this.el.video;
    if (video) {
      const d = this._digitalScale();
      video.style.transform = d > 1 ? `scale(${d})` : '';
    }
    const view = this.el.view;
    if (view) {
      view.dataset.zoom = String(Math.round(this.zoom * 100) / 100);
      view.dataset.zoomMode = this.zoomMode;
      view.dataset.camLens = this.activeCam;
      view.dataset.camCount = String(this.zoomStops.length);
    }
    this.lastDrawKey = '';
    if (this.quad && this.running) this._drawOverlay();
  }

  _degradeToDigital() {
    // Hardware zoom refused the constraint — fall back to the digital path.
    const plan = buildZoomStops(null, !!this.wideCam);
    this.zoomMode = plan.mode;
    this.hwZoom = plan.hwZoom;
    this.zoomMax = plan.zoomMax;
    this.zoomMin = plan.zoomMin;
    this.zoomStops = plan.stops;
  }

  async setZoom(v) {
    if (!this.running || !this.track || !Number.isFinite(v)) return;
    if (this._probing) return;
    if (this._switching) { this._queuedZoom = v; return; }
    // 0.5× on a phone whose 0.5× lives on a separate ultra-wide lens.
    if (this.wideCam && v <= 0.62) {
      if (this.activeCam !== 'wide') {
        const ok = await this._switchCamera('wide', 0.5);
        if (!ok) return;
      } else {
        this.zoom = 0.5;
        this._applyZoomVisual();
        this._syncZoomUI();
      }
      return;
    }
    // Leaving the separate ultra-wide lens back toward the main camera.
    if (this.activeCam === 'wide' && v > 0.62) {
      const ok = await this._switchCamera('main', v);
      if (!ok) return;
      return;
    }
    const minZ = this._zoomMin();
    const z = Math.max(minZ, Math.min(this.zoomMax, v));
    this.zoom = z;
    this._applyZoomVisual();
    this._syncZoomUI();
    if (this.zoomMode === 'hw' && this.hwZoom && this.activeCam === 'main') this._scheduleHwZoom(z);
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
      this.activeCam = 'main';
      stream = await this._openStreamFor('main');
    } catch (e) {
      console.warn('[camera] getUserMedia failed:', e);
      this._showFallback();
      return;
    }
    const ok = await this._attachLiveStream(stream, false);
    if (ok) {
      clearTimeout(this._probeTimer);
      this._probeTimer = setTimeout(() => {
        this._probeTimer = 0;
        if (this.running && this.wantRunning && !this.busy && !this.count && this.activeCam === 'main') this._probeWideCam();
      }, 700);
    }
  }

  async _openStreamFor(which) {
    const video = which === 'wide' && this.wideCam
      ? { deviceId: { exact: this.wideCam.deviceId }, width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } }
      : { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } };
    return navigator.mediaDevices.getUserMedia({ audio: false, video });
  }

  async _attachLiveStream(stream, preserveZoom) {
    if (!this.wantRunning || this.destroyed) {
      for (const tr of stream.getTracks()) { try { tr.stop(); } catch { /* ignore */ } }
      return false;
    }
    this.stream = stream;
    this.track = stream.getVideoTracks()[0] || null;
    const video = this.el.video;
    video.srcObject = stream;
    video.muted = true;
    video.playsInline = true;
    video.setAttribute('playsinline', '');
    try { await video.play(); } catch { /* autoplay may be blocked until tap */ }
    if (!this.wantRunning || this.destroyed) { this._stopStream(); return false; }
    this.running = true;
    this._setupTrackCaps(!!preserveZoom);
    this.el.fallback.hidden = true;
    video.style.display = '';
    this.el.overlay.style.display = '';
    this._resizeOverlay();
    this._renderZoom();
    this._afterStart();
    return true;
  }

  /**
   * Switch between the main rear lens and the discovered ultra-wide lens.
   * @param {'main'|'wide'} which
   * @param {number|null} [desiredZoom] zoom to apply after the switch
   */
  async _switchCamera(which, desiredZoom = null) {
    if (this._switching || this._probing || !this.running) return false;
    if (which === 'wide' && !this.wideCam) return false;
    if (which === 'wide' && this.activeCam === 'main' && this.zoom > 0.62) {
      this._mainZoom = this.zoom;
    }
    const target = desiredZoom != null
      ? desiredZoom
      : (which === 'wide' ? 0.5 : (this._mainZoom || 1));
    this._switching = true;
    this._queuedZoom = null;
    try {
      if (this.stream) {
        for (const tr of this.stream.getTracks()) { try { tr.stop(); } catch { /* ignore */ } }
      }
      this.stream = null; this.track = null;
      const stream = await this._openStreamFor(which);
      if (!this.wantRunning || this.destroyed) {
        for (const tr of stream.getTracks()) { try { tr.stop(); } catch { /* ignore */ } }
        return false;
      }
      this.activeCam = which;
      this.zoom = target; // read by _setupTrackCaps(preserveZoom) during attach
      this.torchOn = false;
      this.el.torch?.classList.remove('on');
      this._resetTracking();
      const ok = await this._attachLiveStream(stream, true);
      if (!ok) { this.activeCam = 'main'; return false; }
      this._applyZoomVisual();
      this._renderZoom();
      if (which === 'main' && this.zoomMode === 'hw' && this.hwZoom && this.zoom > 1.01) {
        this._scheduleHwZoom(this.zoom);
      }
      return true;
    } catch (e) {
      console.warn('[camera] lens switch failed:', e);
      try {
        this.activeCam = 'main';
        this.zoom = this._mainZoom || 1;
        const st = await this._openStreamFor('main');
        await this._attachLiveStream(st, true);
      } catch { /* ignore */ }
      return false;
    } finally {
      this._switching = false;
      // A slider/pinch value arriving while the switch was opening wins.
      if (this._queuedZoom != null && this.running && this.wantRunning) {
        const q = this._queuedZoom;
        this._queuedZoom = null;
        setTimeout(() => { if (!this.destroyed) this.setZoom(q); }, 0);
      } else {
        this._queuedZoom = null;
      }
    }
  }

  /** Downscaled, contrast-normalised luma frame used only for lens probing. */
  _tinyLuma() {
    const v = this.el.video;
    if (!v || v.readyState < 2 || !v.videoWidth) return null;
    const W = 40, H = 30;
    const c = this._tinyCanvas || (this._tinyCanvas = document.createElement('canvas'));
    if (c.width !== W || c.height !== H) { c.width = W; c.height = H; }
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(v, 0, 0, W, H);
    const d = ctx.getImageData(0, 0, W, H).data;
    const out = new Float32Array(W * H);
    let mean = 0;
    for (let i = 0; i < out.length; i++) {
      out[i] = (d[i * 4] * 77 + d[i * 4 + 1] * 150 + d[i * 4 + 2] * 29) / 256;
      mean += out[i];
    }
    mean /= out.length;
    let ss = 0;
    for (let i = 0; i < out.length; i++) { out[i] -= mean; ss += out[i] * out[i]; }
    const norm = Math.sqrt(ss) || 1;
    for (let i = 0; i < out.length; i++) out[i] /= norm;
    return out;
  }

  /**
   * How much of `probe`'s central field matches the `ref` frame, as a crop
   * fraction f (probe centre f×f resampled onto ref). A wider lens sees the
   * same scene demagnified, so its centre crop matches ref with f < 0.85.
   * Returns the best f when the match is convincing, otherwise 0.
   */
  _wideRatio(ref, probe) {
    const W = 40, H = 30;
    let best = -2, bestF = 0;
    for (let f = 0.4; f <= 1.001; f += 0.05) {
      let corr = 0;
      for (let y = 0; y < H; y++) {
        const v = ((1 - f) / 2 + (f * (y + 0.5)) / H) * H - 0.5;
        const y0 = Math.max(0, Math.min(H - 1, Math.floor(v)));
        const y1 = Math.min(H - 1, y0 + 1);
        const fy = Math.max(0, Math.min(1, v - y0));
        for (let x = 0; x < W; x++) {
          const u = ((1 - f) / 2 + (f * (x + 0.5)) / W) * W - 0.5;
          const x0 = Math.max(0, Math.min(W - 1, Math.floor(u)));
          const x1 = Math.min(W - 1, x0 + 1);
          const fx = Math.max(0, Math.min(1, u - x0));
          const val = probe[y0 * W + x0] * (1 - fx) * (1 - fy) + probe[y0 * W + x1] * fx * (1 - fy)
            + probe[y1 * W + x0] * (1 - fx) * fy + probe[y1 * W + x1] * fx * fy;
          corr += ref[y * W + x] * val;
        }
      }
      if (corr > best) { best = corr; bestF = f; }
    }
    return best > 0.5 ? bestF : 0;
  }

  /**
   * One-time probe for a separate ultra-wide rear lens (phones whose camera
   * HAL hides 0.5× behind another camera device). Briefly pauses the main
   * stream, opens each other rear camera, compares field of view, then
   * restores the main stream. Any failure leaves the scanner untouched.
   */
  async _probeWideCam() {
    if (this._probing || this._switching || this.wideCam || !this.running) return;
    if (this.zoomMode === 'hw' && this.hwZoom && this.hwZoom.min <= 0.55) return; // 0.5× already native
    // The user already framed a zoom level — don't interrupt the stream.
    if ((this.zoom || 1) > 1.05 || this.activeCam !== 'main') return;
    if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return;
    this._probing = true;
    let torn = false;
    try {
      const devs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
      if (devs.length < 2) return;
      let curId = '';
      try { curId = this.track.getSettings().deviceId || ''; } catch { /* ignore */ }
      const cands = rankLensCandidates(devs, curId);
      if (!cands.length) return;
      const ref = this._tinyLuma();
      if (!ref) return;
      this._resetTracking();
      torn = true;
      if (this.stream) {
        for (const tr of this.stream.getTracks()) { try { tr.stop(); } catch { /* ignore */ } }
      }
      this.stream = null; this.track = null;
      for (const c of cands.slice(0, 5)) {
        if (!this.wantRunning || this.destroyed || this._pendingCapture) break;
        let st = null;
        try {
          st = await navigator.mediaDevices.getUserMedia({
            audio: false,
            video: { deviceId: { exact: c.deviceId }, width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } },
          });
          const v = this.el.video;
          v.srcObject = st; v.muted = true; v.playsInline = true;
          try { await v.play(); } catch { /* ignore */ }
          await new Promise((r) => setTimeout(r, 280));
          const probe = this._tinyLuma();
          if (probe) {
            const ratio = this._wideRatio(ref, probe);
            if (ratio && ratio <= 0.85) { this.wideCam = { deviceId: c.deviceId, label: c.label || '', ratio }; break; }
          }
        } catch (e) { /* not openable / not a camera */ }
        finally { if (st) for (const tr of st.getTracks()) { try { tr.stop(); } catch { /* ignore */ } } }
      }
    } catch (e) { /* ignore */ }
    finally {
      // Restore the main stream only if the probe actually interrupted it.
      try {
        if (torn && this.wantRunning && !this.destroyed) {
          this.activeCam = 'main';
          const st = await this._openStreamFor('main');
          for (const tr of (this.stream ? this.stream.getTracks() : [])) { try { tr.stop(); } catch { /* ignore */ } }
          this.stream = st;
          this.track = st.getVideoTracks()[0] || null;
          const video = this.el.video;
          video.srcObject = st; video.muted = true;
          try { await video.play(); } catch { /* ignore */ }
        }
      } catch (e) { /* ignore */ }
      this._probing = false;
      // Only re-initialise the pipeline when the probe actually replaced the
      // stream; early exits (no extra lens / permission) must not reset zoom.
      if (torn && this.running && !this.destroyed && this.stream) {
        this.activeCam = 'main';
        this._setupTrackCaps(false);
        this._applyZoomVisual();
        this._renderZoom();
        this._afterStart();
      }
      if (this._pendingCapture && this.running && this.wantRunning && !this.destroyed) {
        this._pendingCapture = false;
        setTimeout(() => { this.capture(); }, 260);
      } else {
        this._pendingCapture = false;
      }
    }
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

  _setupTrackCaps(preserveZoom = false) {
    let caps = {};
    try { caps = this.track && this.track.getCapabilities ? this.track.getCapabilities() : {}; } catch { caps = {}; }
    this.torchSupported = !!(caps && caps.torch);
    this.el.torch.hidden = !this.torchSupported;
    const plan = buildZoomStops(caps && caps.zoom, !!this.wideCam);
    this.zoomMode = plan.mode;
    this.hwZoom = plan.hwZoom;
    this.zoomMax = plan.zoomMax;
    this.zoomMin = plan.zoomMin;
    this.zoomStops = plan.stops;
    if (!preserveZoom) this.zoom = 1;
    else this.zoom = this.activeCam === 'wide' ? 0.5 : Math.max(this.zoomMin, Math.min(this.zoomMax, this.zoom || 1));
    this._applyZoomVisual();
    this._renderZoom();
    // A freshly opened track starts at 1× even when we preserved the zoom value.
    if (preserveZoom && this.activeCam === 'main' && this.zoomMode === 'hw' && this.hwZoom && this.zoom > 1.01) {
      this._scheduleHwZoom(this.zoom);
    }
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
    clearTimeout(this._probeTimer); this._probeTimer = 0;
    clearTimeout(this._zoomTimer); this._zoomTimer = 0;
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
    clearTimeout(this._zoomTimer); this._zoomTimer = 0;
    this._hwPending = null;
    this._queuedZoom = null;
    this._zoomDragging = false;
    if (this.stream) {
      for (const tr of this.stream.getTracks()) { try { tr.stop(); } catch { /* ignore */ } }
    }
    this.stream = null;
    this.track = null;
    try { if (this.el.video) this.el.video.srcObject = null; } catch { /* ignore */ }
    this.torchOn = false;
    this.el.torch?.classList.remove('on');
    this.activeCam = 'main';
    this.zoom = 1;
    this._applyZoomVisual();
    this._renderZoom();
  }

  _resetTracking() {
    this.quad = null;
    this.quadView = null;
    this.lastDev = 1;
    this.quadConfidence = 0;
    this.quadAt = 0;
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
    // Track fast while the box is still chasing the paper, relax once steady
    // (and stay relaxed while nothing has been found yet — a desk with no page
    // in view should not run the CV pipeline 6 times a second).
    let ms;
    if (this.autoCapture) ms = DETECT_MS_AUTO;
    else if (this.quad && this.misses === 0) ms = this.lastDev >= STEADY_DEV ? DETECT_MS_TRACK : DETECT_MS;
    else ms = this.quad ? DETECT_MS : DETECT_MS_SEARCH;
    // Adaptive back-off: never let detection hog more than ~1/4 of the time.
    // Fast devices get the snappy nominal cadence above; slow phones widen
    // the interval automatically instead of dropping frames or heating up.
    if (this.detMs > 0) {
      const floor = Math.min(900, this.detMs * DETECT_DUTY);
      if (ms < floor) ms = floor;
    }
    this.timer = setTimeout(() => { this.timer = 0; this._tick(); }, ms);
  }

  _tick() {
    if (!this.running || this.destroyed) return;
    const video = this.el.video;
    try {
      if (!this.busy && !this._probing && !this._switching && video.readyState >= 2 && video.videoWidth > 0) this._detectFrame();
    } catch (e) { /* keep the loop alive */ }
    this._schedule();
  }

  _detectFrame() {
    const video = this.el.video;
    const vw = video.videoWidth, vh = video.videoHeight;
    // Digital zoom is a centre crop: run CV on exactly the zoomed field so the
    // paper fills the analysis frame and desktop outside the crop can't bias
    // the edges. Detected points are mapped back to full-video coordinates.
    const ds = this._digitalScale();
    const cropW = ds > 1.01 ? vw / ds : vw;
    const cropH = ds > 1.01 ? vh / ds : vh;
    const cropX = (vw - cropW) / 2;
    const cropY = (vh - cropH) / 2;
    let fw, fh;
    if (cropW >= cropH) { fw = FRAME_SIDE; fh = Math.max(2, Math.round((cropH / cropW) * FRAME_SIDE)); }
    else { fh = FRAME_SIDE; fw = Math.max(2, Math.round((cropW / cropH) * FRAME_SIDE)); }
    const fc = this.frameCanvas;
    if (fc.width !== fw || fc.height !== fh) {
      fc.width = fw; fc.height = fh;
      this.frameCtx = fc.getContext('2d', { willReadFrequently: true });
      this.frameCtx.imageSmoothingEnabled = true;
      this.frameCtx.imageSmoothingQuality = 'medium';
    }
    const fctx = this.frameCtx || fc.getContext('2d', { willReadFrequently: true });
    const t0 = performance.now();
    fctx.drawImage(video, cropX, cropY, cropW, cropH, 0, 0, fw, fh);
    const img = fctx.getImageData(0, 0, fw, fh);
    const raster = { width: fw, height: fh, data: img.data };
    const det = detectQuad(raster, { maxSide: FRAME_SIDE, contourFallback: false });
    const now = performance.now();
    // Smoothed per-frame cost (blit + readback + detection) for the duty-cycle cap.
    const cost = now - t0;
    this.detMs = this.detMs > 0 ? this.detMs * 0.7 + cost * 0.3 : cost;

    if (det.confidence > 0.25 && det.source !== 'full') {
      const kx = cropW / fw, ky = cropH / fh;
      const q = det.quad.map((p) => ({ x: cropX + p.x * kx, y: cropY + p.y * ky }));
      const diag = Math.hypot(vw, vh);
      let dev = 1;
      if (this.quad) {
        dev = 0;
        for (let i = 0; i < 4; i++) dev = Math.max(dev, Math.hypot(q[i].x - this.quad[i].x, q[i].y - this.quad[i].y) / diag);
        const a = dev > SNAP_DEVIATION ? 1 : SMOOTH_ALPHA;
        this.quad = q.map((p, i) => ({ x: this.quad[i].x * (1 - a) + p.x * a, y: this.quad[i].y * (1 - a) + p.y * a }));
      } else {
        this.quad = q;
      }
      this.lastDev = dev;
      this.misses = 0;
      this.quadConfidence = det.confidence;
      this.quadAt = now;
      this._trackStability();
      this._kickOverlayAnim();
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
      this.lastDev = 1;
      this.stableFrames = 0;
      this.history = [];
      if (this.misses > 3 && this.quad) { this.quad = null; this._clearOverlay(); }
      if (this.quad) this._setStatus(t('camEdgeUnstable'), 'warn');
      else this._setStatus(t('camSearching'), '');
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
    const s = Math.max(cw / vw, ch / vh) * this._digitalScale();
    const dw = vw * s, dh = vh * s;
    return { dx: (cw - dw) / 2, dy: (ch - dh) / 2, dw, dh, vw, vh };
  }

  _clearOverlay() {
    if (this._animRaf) { cancelAnimationFrame(this._animRaf); this._animRaf = 0; }
    this.quadView = null;
    if (this.lastDrawKey === 'clear') return;
    this.ctx.clearRect(0, 0, this.el.overlay.width, this.el.overlay.height);
    this.lastDrawKey = 'clear';
  }

  /**
   * Start easing the drawn quad toward the freshly measured `quad`. The loop
   * runs at display refresh rate, draws each frame the box actually moved, and
   * returns the CPU as soon as the view has caught up with the target (so a
   * steady scene costs nothing between detections).
   */
  _kickOverlayAnim() {
    if (!this.quad) return;
    if (!this.quadView || this.quadView.length !== 4) this.quadView = this.quad.map((p) => ({ x: p.x, y: p.y }));
    if (this._animRaf || this.destroyed) return;
    if (!this.running || (typeof document !== 'undefined' && document.hidden)) {
      this.quadView = this.quad.map((p) => ({ x: p.x, y: p.y }));
      this._drawOverlay();
      return;
    }
    this._animLast = 0;
    const step = (ts) => {
      this._animRaf = 0;
      if (this.destroyed || !this.running || !this.quad) return;
      if (!this.quadView || this.quadView.length !== 4) this.quadView = this.quad.map((p) => ({ x: p.x, y: p.y }));
      const dt = this._animLast ? Math.min(50, Math.max(4, ts - this._animLast)) : 16;
      this._animLast = ts;
      const k = 1 - Math.exp(-dt / OVERLAY_TAU);
      const video = this.el.video;
      const diag = Math.hypot(video.videoWidth || 1280, video.videoHeight || 720);
      let maxD = 0;
      for (let i = 0; i < 4; i++) {
        const v = this.quadView[i], t = this.quad[i];
        v.x += (t.x - v.x) * k;
        v.y += (t.y - v.y) * k;
        maxD = Math.max(maxD, Math.hypot(t.x - v.x, t.y - v.y));
      }
      if (maxD < diag * 0.0005) {
        // close enough: snap so the deduped paint can settle on the exact target
        for (let i = 0; i < 4; i++) { this.quadView[i].x = this.quad[i].x; this.quadView[i].y = this.quad[i].y; }
        this._drawOverlay();
        return;
      }
      this._drawOverlay();
      this._animRaf = requestAnimationFrame(step);
    };
    this._animRaf = requestAnimationFrame(step);
  }

  _drawOverlay() {
    const quad = this.quadView || this.quad;
    if (!quad) { this._clearOverlay(); return; }
    const c = this.el.overlay;
    const ctx = this.ctx;
    const r = this._videoRect();
    const pts = quad.map((p) => ({ x: r.dx + (p.x / r.vw) * r.dw, y: r.dy + (p.y / r.vh) * r.dh }));
    const stable = this.stableFrames >= STABLE_FRAMES_NEEDED - 1;
    const uncertain = this.misses > 0;
    const color = uncertain ? '#FF9F0A' : (stable ? COLOR_STABLE : COLOR_TRACK);
    // 0.25 px quantisation: sub-pixel ease steps still paint, but an idle loop
    // that converged on the same spot does not.
    let key = (uncertain ? 'u' : stable ? 's' : 't');
    for (const p of pts) key += `${Math.round(p.x * 4)},${Math.round(p.y * 4)};`;
    if (key === this.lastDrawKey) return;
    this.lastDrawKey = key;
    const dpr = Math.min(2, window.devicePixelRatio || 1);

    ctx.clearRect(0, 0, c.width, c.height);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    // Soft dark under-stroke keeps the yellow line readable on bright white
    // paper; the coloured stroke on top is a plain line, cheap to paint.
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < 4; i++) ctx.lineTo(pts[i].x, pts[i].y);
    ctx.closePath();
    ctx.lineWidth = 7 * dpr;
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.22)';
    ctx.stroke();
    ctx.lineWidth = 3.2 * dpr;
    ctx.strokeStyle = color;
    ctx.stroke();

    // corner handles
    const rr = 5.5 * dpr;
    for (const p of pts) {
      ctx.beginPath();
      ctx.arc(p.x, p.y, rr, 0, Math.PI * 2);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.lineWidth = 2.8 * dpr;
      ctx.strokeStyle = color;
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
    if (this._probing) { this._pendingCapture = true; return; }
    if (this._switching) return;
    if (this.el.fallback && !this.el.fallback.hidden) return;
    const video = this.el.video;
    if (!this.track || video.readyState < 2) return;
    this.busy = true;
    this.el.busy.hidden = false;
    this._flash();
    try {
      // Make sure the latest hardware zoom constraint reached the HAL before
      // grabbing a still (slider/pinch requests are coalesced).
      if (this.zoomMode === 'hw' && this.activeCam === 'main') await this._flushHwZoom();
      const vw = video.videoWidth, vh = video.videoHeight;
      const digital = this.activeCam === 'main' && this.zoomMode === 'digital' && this.zoom > 1.02;
      const quadAge = this.quadAt ? performance.now() - this.quadAt : Infinity;
      const fresh = this.quad && this.quad.length === 4 && quadAge < 1500;
      const quadVid = this.autoCrop && fresh ? this.quad.map((p) => ({ x: p.x, y: p.y })) : null;
      const hintMeta = {
        live: true,
        ageMs: Math.round(quadAge),
        stable: this.stableFrames >= STABLE_FRAMES_NEEDED - 1,
        confidence: this.quadConfidence || 0,
      };

      // 1. Grab the sharpest available still frame.
      let stillBlob = null;
      if (typeof window.ImageCapture === 'function') {
        try {
          const cap = new window.ImageCapture(this.track);
          const photo = await cap.takePhoto();
          if (photo && photo.size > 0) stillBlob = photo;
        } catch { /* fall back to the video frame */ }
      }
      // Size of the still (EXIF orientation applied) straight from its header —
      // no pixel decode here. Decoding a 12 MP still just to learn baseW×baseH
      // cost 0.3–0.6 s before the processor's own decode even started; the
      // photo is now decoded exactly once, in the processor.
      let baseW = vw, baseH = vh;
      if (stillBlob) {
        const dim = await imageDimensions(stillBlob);
        if (dim && dim.width > 0 && dim.height > 0) {
          baseW = dim.width; baseH = dim.height;
        } else if (typeof window.createImageBitmap === 'function') {
          // Unknown container: fall back to a real decode for the dimensions.
          try {
            const b = await window.createImageBitmap(stillBlob, { imageOrientation: 'from-image' });
            if (b && b.width > 0 && b.height > 0) { baseW = b.width; baseH = b.height; }
            if (b && b.close) b.close();
          } catch { /* keep preview dimensions */ }
        }
      }

      // Preview-video pixel → captured-image pixel. The still usually covers the
      // whole preview field and a bit more (e.g. 4:3 photo vs 16:9 preview),
      // centre aligned, so a "contain" mapping keeps the crop exactly on the
      // yellow box the user framed.
      const kBase = Math.min(baseW / vw, baseH / vh);
      const offX = (baseW - vw * kBase) / 2, offY = (baseH - vh * kBase) / 2;
      const mapBase = (p) => ({ x: p.x * kBase + offX, y: p.y * kBase + offY });

      if (!digital) {
        let blob = stillBlob;
        if (!blob) {
          // No ImageCapture (or it failed): grab the current video frame.
          baseW = vw; baseH = vh;
          const c = document.createElement('canvas');
          c.width = vw; c.height = vh;
          c.getContext('2d').drawImage(video, 0, 0, vw, vh);
          blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.95));
          c.width = 0; c.height = 0;
        }
        let hint = null;
        if (quadVid) {
          // mapBase is the identity when baseW/H are the preview's own size.
          hint = { quad: quadVid.map(mapBase), videoW: baseW, videoH: baseH, ...hintMeta };
        }
        this.lastCapture = { w: baseW, h: baseH, zoom: this.zoom, zoomMode: this.zoomMode, mode: this.activeCam === 'wide' ? 'wide' : (this.zoomMode === 'hw' ? 'hw' : 'video'), liveQuad: !!quadVid };
        if (navigator.vibrate) { try { navigator.vibrate(15); } catch { /* ignore */ } }
        await this.handlers.onCapture(blob, hint);
      } else {
        // 2. Digital zoom: crop exactly the centre region of the *preview* FOV
        // mapped into still coordinates. Cropping the centre of the whole photo
        // would misalign with the live yellow box when photo/preview aspects
        // differ (e.g. 4:3 still vs 16:9 stream with vertical centre offsets).
        const z = this.zoom;
        const vCx = (vw - vw / z) / 2, vCy = (vh - vh / z) / 2;
        const vCw = vw / z, vCh = vh / z;
        const sx = offX + vCx * kBase;
        const sy = offY + vCy * kBase;
        const sw = vCw * kBase;
        const sh = vCh * kBase;
        const cw = Math.max(16, Math.round(sw));
        const ch = Math.max(16, Math.round(sh));
        // Digital zoom crops from the full-resolution still, so decode it here
        // (only on this path — the normal path never decodes in the camera).
        let bmpSrc = null;
        if (stillBlob) {
          try { bmpSrc = await window.createImageBitmap(stillBlob, { imageOrientation: 'from-image' }); } catch { bmpSrc = null; }
        }
        const out = document.createElement('canvas');
        out.width = cw; out.height = ch;
        const octx = out.getContext('2d');
        octx.imageSmoothingEnabled = true;
        octx.imageSmoothingQuality = 'high';
        octx.drawImage(bmpSrc || video, sx, sy, sw, sh, 0, 0, cw, ch);
        if (bmpSrc && bmpSrc.close) bmpSrc.close();
        const blob = await new Promise((r) => out.toBlob(r, 'image/jpeg', 0.95));
        out.width = 0; out.height = 0;
        let hint = null;
        if (quadVid) {
          const kx = cw / sw, ky = ch / sh;
          const quad = quadVid.map((p) => {
            const q = mapBase(p);
            return { x: (q.x - sx) * kx, y: (q.y - sy) * ky };
          });
          hint = { quad, videoW: cw, videoH: ch, ...hintMeta };
        }
        this.lastCapture = { w: cw, h: ch, zoom: this.zoom, zoomMode: this.zoomMode, mode: 'digital', liveQuad: !!quadVid };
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
    else if (this.quad && this.misses > 0) el.statusText.textContent = t('camEdgeUnstable');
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
    if (el.sysLabel) el.sysLabel.textContent = t('camSystemCamera');
    if (el.sysOpen) el.sysOpen.querySelector('span').textContent = t('camSystemCamera');
    if (el.galOpen) el.galOpen.querySelector('span').textContent = t('camChooseGallery');
    if (el.externalBtn) {
      el.externalBtn.setAttribute('title', t('camSystemCamera'));
      const s = el.externalBtn.querySelector('span');
      if (s) s.textContent = t('camSystemShort');
    }
    el.close.setAttribute('aria-label', t('close'));
    el.torch.setAttribute('aria-label', t('camFlash'));
    this._renderZoom();
  }
}