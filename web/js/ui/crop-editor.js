/**
 * Interactive corner editor: drag the 4 page corners over the original photo
 * with a magnifier loupe for precision (touch-first, pointer events).
 */
import { detectQuad } from '../cv/detect.js';
import { orderCorners, clampQuad, isConvexQuad } from '../cv/geometry.js';
import { fullQuad } from '../cv/pipeline.js';
import { icon } from './icons.js';
import { t } from '../core/i18n.js';
import { escapeHtml, clamp } from '../core/util.js';

const HANDLE_HIT_PX = 30; // CSS px radius for grabbing a corner
const LOUPE_ZOOM = 2.6;
const LOUPE_SIZE = 132; // CSS px

export class CropEditor {
  /**
   * @param {HTMLElement} host
   * @param {{sourceCanvas: HTMLCanvasElement, corners: {x:number,y:number}[], autoDetected: boolean,
   *          onApply:(corners:{x:number,y:number}[])=>Promise<void>|void, onCancel:()=>void}} opts
   */
  constructor(host, opts) {
    this.host = host;
    this.opts = opts;
    this.src = opts.sourceCanvas;
    this.srcW = opts.sourceCanvas.width;
    this.srcH = opts.sourceCanvas.height;
    this.corners = orderCorners(opts.corners && opts.corners.length === 4 ? opts.corners : fullQuad(this.srcW, this.srcH));
    this.ratioMode = opts.ratio || 'free'; // 'free' | 'a4' | 'square'
    this.autoDetected = !!opts.autoDetected;
    this.active = -1;
    this.busy = false;
    this._render();
    this._bind();
    this._resize();
    this._redraw();
  }

  _render() {
    this.host.innerHTML = `
      <section class="view view-crop">
        <div class="crop-top">
          <button class="round-btn crop-cancel" aria-label="${escapeHtml(t('cancel'))}">${icon('x', 24)}</button>
          <div class="crop-title">
            <h3>${escapeHtml(t('cropTitle'))}</h3>
            <p class="crop-hint">${escapeHtml(this.autoDetected ? t('editorDetectedCorners') : t('cropHint'))}</p>
          </div>
          <button class="btn btn-primary btn-pill crop-apply">${escapeHtml(t('cropApply'))}</button>
        </div>
        <div class="crop-stage">
          <canvas class="crop-canvas"></canvas>
          <canvas class="crop-loupe" hidden></canvas>
        </div>
        <div class="crop-bottom">
          <div class="crop-ratio-row" role="group" aria-label="${escapeHtml(t('cropRatio'))}">
            <span class="crop-ratio-label">${escapeHtml(t('cropRatio'))}</span>
            <button type="button" class="ratio-chip ${this.ratioMode === 'free' ? 'on' : ''}" data-ratio="free">${escapeHtml(t('cropRatioFree'))}</button>
            <button type="button" class="ratio-chip ${this.ratioMode === 'a4' ? 'on' : ''}" data-ratio="a4">A4</button>
            <button type="button" class="ratio-chip ${this.ratioMode === 'square' ? 'on' : ''}" data-ratio="square">1:1</button>
          </div>
          <div class="crop-btns-row">
            <button class="btn btn-secondary crop-auto">${icon('sparkles', 18)}<span>${escapeHtml(t('cropAuto'))}</span></button>
            <button class="btn btn-secondary crop-reset">${icon('crop', 18)}<span>${escapeHtml(t('cropReset'))}</span></button>
          </div>
        </div>
        <div class="crop-busy" hidden><span class="spinner"></span><span>${escapeHtml(t('loading'))}</span></div>
      </section>`;
    const q = (s) => this.host.querySelector(s);
    this.el = {
      canvas: q('.crop-canvas'), loupe: q('.crop-loupe'), stage: q('.crop-stage'),
      cancel: q('.crop-cancel'), apply: q('.crop-apply'), auto: q('.crop-auto'),
      reset: q('.crop-reset'), busy: q('.crop-busy'), hint: q('.crop-hint'),
      ratioRow: q('.crop-ratio-row'),
    };
    this.ctx = this.el.canvas.getContext('2d');
    this.loupeCtx = this.el.loupe.getContext('2d');
  }

  _bind() {
    const c = this.el.canvas;
    const toStage = (e) => {
      const r = c.getBoundingClientRect();
      return { x: ((e.clientX - r.left) / r.width) * c.width, y: ((e.clientY - r.top) / r.height) * c.height, cssX: e.clientX - r.left, cssY: e.clientY - r.top };
    };
    c.addEventListener('pointerdown', (e) => {
      if (this.busy) return;
      const p = toStage(e);
      const s = this.fit.scale;
      let best = -1, bestD = Infinity;
      for (let i = 0; i < 4; i++) {
        const cx = this.fit.ox + this.corners[i].x * s, cy = this.fit.oy + this.corners[i].y * s;
        const d = Math.hypot(p.x - cx, p.y - cy) / this.dpr;
        if (d < bestD) { bestD = d; best = i; }
      }
      if (bestD <= HANDLE_HIT_PX) {
        this.active = best;
        c.setPointerCapture(e.pointerId);
        e.preventDefault();
        this._moveTo(p);
      }
    });
    c.addEventListener('pointermove', (e) => {
      if (this.active < 0) return;
      e.preventDefault();
      this._moveTo(toStage(e));
    });
    const end = (e) => {
      if (this.active < 0) return;
      this.active = -1;
      this.el.loupe.hidden = true;
      try { c.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
      this._redraw();
    };
    c.addEventListener('pointerup', end);
    c.addEventListener('pointercancel', end);
    this.el.cancel.addEventListener('click', () => { if (!this.busy) this.opts.onCancel(); });
    this.el.apply.addEventListener('click', () => this._apply());
    this.el.reset.addEventListener('click', () => {
      this.corners = fullQuad(this.srcW, this.srcH);
      if (this.ratioMode !== 'free') { this._setRatioMode(this.ratioMode); return; }
      this.el.hint.textContent = t('cropHint');
      this._redraw();
    });
    this.el.auto.addEventListener('click', () => this._autoDetect());
    this.el.ratioRow.addEventListener('click', (e) => {
      const b = e.target.closest('.ratio-chip');
      if (!b || this.busy) return;
      this._setRatioMode(b.dataset.ratio || 'free');
    });
    this._onResize = () => { this._resize(); this._redraw(); };
    window.addEventListener('resize', this._onResize);
  }

  destroy() {
    window.removeEventListener('resize', this._onResize);
    this.host.innerHTML = '';
  }

  _resize() {
    const stage = this.el.stage;
    const rect = stage.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) return;
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    this.el.canvas.width = Math.round(rect.width * this.dpr);
    this.el.canvas.height = Math.round(rect.height * this.dpr);
    this.el.canvas.style.width = `${rect.width}px`;
    this.el.canvas.style.height = `${rect.height}px`;
    const pad = 18 * this.dpr;
    const cw = this.el.canvas.width, ch = this.el.canvas.height;
    const scale = Math.min((cw - pad * 2) / this.srcW, (ch - pad * 2) / this.srcH);
    this.fit = { scale, ox: (cw - this.srcW * scale) / 2, oy: (ch - this.srcH * scale) / 2 };
    this.cssW = rect.width; this.cssH = rect.height;
    const lc = this.el.loupe;
    lc.width = Math.round(LOUPE_SIZE * this.dpr);
    lc.height = Math.round(LOUPE_SIZE * this.dpr);
    lc.style.width = `${LOUPE_SIZE}px`;
    lc.style.height = `${LOUPE_SIZE}px`;
  }

  _targetRatio() {
    if (this.ratioMode === 'square') return 1;
    if (this.ratioMode === 'a4') {
      const w = dist(this.corners[0], this.corners[1]) + dist(this.corners[3], this.corners[2]);
      const h = dist(this.corners[0], this.corners[3]) + dist(this.corners[1], this.corners[2]);
      return w >= h ? 297 / 210 : 210 / 297;
    }
    return 0;
  }

  _setRatioMode(mode) {
    this.ratioMode = ['free', 'a4', 'square'].includes(mode) ? mode : 'free';
    this.el.ratioRow.querySelectorAll('.ratio-chip').forEach((b) => b.classList.toggle('on', b.dataset.ratio === this.ratioMode));
    if (this.ratioMode !== 'free') {
      const r = this._targetRatio();
      // Preserve quad orientation and approximate area, center a rectangle of
      // exact aspect ratio and fit it inside the photo frame.
      const q = this.corners;
      const cx = (q[0].x + q[1].x + q[2].x + q[3].x) / 4;
      const cy = (q[0].y + q[1].y + q[2].y + q[3].y) / 4;
      const theta = Math.atan2(q[1].y - q[0].y, q[1].x - q[0].x);
      let area = 0;
      for (let i = 0; i < 4; i++) {
        const a = q[i], b = q[(i + 1) % 4];
        area += a.x * b.y - b.x * a.y;
      }
      area = Math.abs(area) / 2;
      let w = Math.sqrt(Math.max(area, 400) * r), h = w / r;
      const cos = Math.abs(Math.cos(theta)), sin = Math.abs(Math.sin(theta));
      const extX = w * cos + h * sin, extY = w * sin + h * cos;
      const shrink = Math.min(1, (this.srcW - 8) / extX, (this.srcH - 8) / extY);
      w *= shrink; h *= shrink;
      const ex = w * cos + h * sin, ey = w * sin + h * cos;
      const ccx = clamp(cx, ex / 2 + 4, this.srcW - ex / 2 - 4);
      const ccy = clamp(cy, ey / 2 + 4, this.srcH - ey / 2 - 4);
      const ux = Math.cos(theta), uy = Math.sin(theta), vx = -uy, vy = ux;
      this.corners = orderCorners([
        { x: ccx - ux * w / 2 - vx * h / 2, y: ccy - uy * w / 2 - vy * h / 2 },
        { x: ccx + ux * w / 2 - vx * h / 2, y: ccy + uy * w / 2 - vy * h / 2 },
        { x: ccx + ux * w / 2 + vx * h / 2, y: ccy + uy * w / 2 + vy * h / 2 },
        { x: ccx - ux * w / 2 + vx * h / 2, y: ccy - uy * w / 2 + vy * h / 2 },
      ]);
      this.autoDetected = false;
      this.el.hint.textContent = t('cropRatioHint');
    }
    this._redraw();
  }

  _moveTo(p) {
    const s = this.fit.scale;
    const ix = clamp((p.x - this.fit.ox) / s, 0, this.srcW - 1);
    const iy = clamp((p.y - this.fit.oy) / s, 0, this.srcH - 1);
    if (this.ratioMode !== 'free') {
      // Uniformly scale the quad about its centroid so the locked aspect ratio
      // is preserved on every corner drag.
      const q = this.corners;
      const cx = (q[0].x + q[1].x + q[2].x + q[3].x) / 4;
      const cy = (q[0].y + q[1].y + q[2].y + q[3].y) / 4;
      const a = q[this.active];
      const d0 = Math.hypot(a.x - cx, a.y - cy) || 1;
      const d1 = Math.hypot(ix - cx, iy - cy);
      let k = clamp(d1 / d0, 0.15, 5);
      for (const pt of q) {
        const ox = pt.x - cx, oy = pt.y - cy;
        if (ox > 0.01) k = Math.min(k, (this.srcW - 2 - cx) / ox);
        if (ox < -0.01) k = Math.min(k, (2 - cx) / ox);
        if (oy > 0.01) k = Math.min(k, (this.srcH - 2 - cy) / oy);
        if (oy < -0.01) k = Math.min(k, (2 - cy) / oy);
      }
      this.corners = q.map((pt) => ({ x: cx + (pt.x - cx) * k, y: cy + (pt.y - cy) * k }));
    } else {
      this.corners[this.active] = { x: ix, y: iy };
    }
    this._redraw();
    this._drawLoupe(p.cssX, p.cssY);
  }

  _drawLoupe(fingerCssX, fingerCssY) {
    const lc = this.el.loupe;
    const ctx = this.loupeCtx;
    const c = this.corners[this.active];
    const W = lc.width, H = lc.height;
    const s = this.fit.scale; // canvas px per source px
    const region = (W / s) / LOUPE_ZOOM; // source px shown across the loupe
    ctx.clearRect(0, 0, W, H);
    ctx.save();
    ctx.beginPath();
    ctx.arc(W / 2, H / 2, W / 2 - 2, 0, Math.PI * 2);
    ctx.clip();
    ctx.fillStyle = '#0b1020';
    ctx.fillRect(0, 0, W, H);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(this.src, c.x - region / 2, c.y - region / 2, region, region, 0, 0, W, H);
    // crosshair
    ctx.strokeStyle = 'rgba(96,165,250,0.95)';
    ctx.lineWidth = 1.5 * this.dpr;
    ctx.beginPath();
    ctx.moveTo(W / 2 - 14 * this.dpr, H / 2); ctx.lineTo(W / 2 + 14 * this.dpr, H / 2);
    ctx.moveTo(W / 2, H / 2 - 14 * this.dpr); ctx.lineTo(W / 2, H / 2 + 14 * this.dpr);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(W / 2, H / 2, 9 * this.dpr, 0, Math.PI * 2);
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2.5 * this.dpr;
    ctx.stroke();
    ctx.restore();
    // ring
    ctx.beginPath();
    ctx.arc(W / 2, H / 2, W / 2 - 2, 0, Math.PI * 2);
    ctx.lineWidth = 4 * this.dpr;
    ctx.strokeStyle = '#2563EB';
    ctx.stroke();

    // position loupe above the finger, or below when near the top edge
    const lcCss = LOUPE_SIZE;
    let lx = clamp(fingerCssX - lcCss / 2, 6, this.cssW - lcCss - 6);
    let ly = fingerCssY - lcCss - 46;
    if (ly < 6) ly = fingerCssY + 54;
    lc.style.left = `${lx}px`;
    lc.style.top = `${ly}px`;
    lc.hidden = false;
  }

  _redraw() {
    const ctx = this.ctx, c = this.el.canvas;
    if (!this.fit) return;
    const { scale: s, ox, oy } = this.fit;
    const dpr = this.dpr;
    ctx.clearRect(0, 0, c.width, c.height);
    ctx.fillStyle = '#0b1020';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(this.src, 0, 0, this.srcW, this.srcH, ox, oy, this.srcW * s, this.srcH * s);

    const pts = this.corners.map((p) => ({ x: ox + p.x * s, y: oy + p.y * s }));

    // dim everything outside the quad
    ctx.save();
    ctx.fillStyle = 'rgba(5,10,25,0.55)';
    ctx.beginPath();
    ctx.rect(0, 0, c.width, c.height);
    ctx.moveTo(pts[0].x, pts[0].y);
    ctx.lineTo(pts[1].x, pts[1].y);
    ctx.lineTo(pts[2].x, pts[2].y);
    ctx.lineTo(pts[3].x, pts[3].y);
    ctx.closePath();
    ctx.fill('evenodd');
    ctx.restore();

    // grid lines inside quad (thirds)
    ctx.save();
    ctx.strokeStyle = 'rgba(255,255,255,0.28)';
    ctx.lineWidth = 1 * dpr;
    ctx.setLineDash([5 * dpr, 5 * dpr]);
    for (let k = 1; k <= 2; k++) {
      const a = lerp(pts[0], pts[1], k / 3), b = lerp(pts[3], pts[2], k / 3);
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
      const c1 = lerp(pts[0], pts[3], k / 3), d1 = lerp(pts[1], pts[2], k / 3);
      ctx.beginPath(); ctx.moveTo(c1.x, c1.y); ctx.lineTo(d1.x, d1.y); ctx.stroke();
    }
    ctx.restore();

    // quad outline
    ctx.save();
    ctx.lineJoin = 'round';
    ctx.lineWidth = 2.5 * dpr;
    ctx.strokeStyle = '#60A5FA';
    ctx.shadowColor = 'rgba(37,99,235,0.8)';
    ctx.shadowBlur = 10 * dpr;
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < 4; i++) ctx.lineTo(pts[i].x, pts[i].y);
    ctx.closePath();
    ctx.stroke();
    ctx.restore();

    // handles
    ctx.save();
    for (let i = 0; i < 4; i++) {
      const p = pts[i];
      const r = (i === this.active ? 15 : 12) * dpr;
      ctx.beginPath();
      ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(37,99,235,0.22)';
      ctx.fill();
      ctx.beginPath();
      ctx.arc(p.x, p.y, 8.5 * dpr, 0, Math.PI * 2);
      ctx.fillStyle = '#ffffff';
      ctx.shadowColor = 'rgba(0,0,0,0.45)';
      ctx.shadowBlur = 6 * dpr;
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.lineWidth = 3 * dpr;
      ctx.strokeStyle = '#2563EB';
      ctx.stroke();
    }
    ctx.restore();
  }

  async _apply() {
    if (this.busy) return;
    if (!isConvexQuad(this.corners)) {
      this.el.hint.textContent = t('editorNoDetect');
      return;
    }
    this.busy = true;
    this.el.busy.hidden = false;
    const span = this.el.busy.querySelector('span:last-child');
    span.textContent = t('cropApplying');
    try {
      await this.opts.onApply(clampQuad(this.corners, this.srcW, this.srcH));
    } finally {
      this.busy = false;
      if (this.el.busy) this.el.busy.hidden = true;
    }
  }

  async _autoDetect() {
    if (this.busy) return;
    this.busy = true;
    this.el.busy.hidden = false;
    const span = this.el.busy.querySelector('span:last-child');
    span.textContent = t('editorAnalyzing');
    try {
      await new Promise((r) => setTimeout(r, 30));
      const scale = Math.min(1, 720 / Math.max(this.srcW, this.srcH));
      const cw = Math.max(32, Math.round(this.srcW * scale)), ch = Math.max(32, Math.round(this.srcH * scale));
      const c = document.createElement('canvas');
      c.width = cw; c.height = ch;
      const ctx = c.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(this.src, 0, 0, cw, ch);
      const img = ctx.getImageData(0, 0, cw, ch);
      const det = detectQuad({ width: cw, height: ch, data: img.data }, { maxSide: 720 });
      c.width = 0; c.height = 0;
      if (det.confidence > 0.3 && det.source !== 'full') {
        this.corners = orderCorners(det.quad.map((p) => ({ x: (p.x * this.srcW) / cw, y: (p.y * this.srcH) / ch })));
        this.autoDetected = true;
        this.el.hint.textContent = t('editorDetectedCorners');
        if (this.ratioMode !== 'free') this._setRatioMode(this.ratioMode);
      } else {
        this.el.hint.textContent = t('editorNoDetect');
      }
      this._redraw();
    } finally {
      this.busy = false;
      this.el.busy.hidden = true;
    }
  }
}

function dist(a, b) { return Math.hypot(a.x - b.x, a.y - b.y); }

function lerp(a, b, k) {
  return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k };
}