/**
 * Document Scanner — application shell & views.
 * Routes: #/ (home) · #/scan (camera) · #/doc/<id> (editor) · #/doc/<id>/crop/<i>
 */
import { t, setLang, getLang, resolveLang, filterName, filterDesc } from './core/i18n.js';
import { APP_VERSION } from './core/version.js';
import { store } from './core/store.js';
import {
  uid, fmtBytes, formatDateTime, defaultDocTitle, sanitizeFilename, escapeHtml, decodeImage, nextFrame,
  rasterToCanvas,
} from './core/util.js';
import { FILTERS, fullQuad } from './cv/pipeline.js';
import { PAPER_SIZES } from './cv/geometry.js';
import {
  createPageFromPhoto, detectPageCorners, processStoredPage, processStoredPageQuick, drawToCanvas,
  previewThumb,
} from './core/processor.js';
import { decideCrop } from './core/crop-decision.js';
import { icon, FILTER_ICONS } from './ui/icons.js';
import { toast, openSheet, confirmDialog, promptDialog } from './ui/dom.js';
import { CameraScanner } from './ui/camera.js';
import { CropEditor } from './ui/crop-editor.js';
import { saveFile, shareFile, canShare, androidBridge } from './export/files.js';
import { exportPdf, exportImages } from './export/exporter.js';

/* ------------------------------------------------------------------ state */

const LS_SETTINGS = 'ds.settings';
const STAGE_TEXT = {
  warp: 'stageWarp', trim: 'stageTrim', enhance: 'stageEnhance',
  deskew: 'stageDeskew', binarize: 'stageBinarize', scale: 'stageScale',
  content: 'stageContent',
};

const state = {
  view: 'home',
  settings: { lang: 'auto', defaultFilter: 'auto', camAutoCrop: true, camAutoCapture: false, export: null },
  docs: [],
  doc: null,
  pageIndex: 0,
  scanCtx: null,       // { docId, fromEditor } while scanning
  scanDoc: null,       // working document during a scan session
  camera: null,
  crop: null,
  cropSrcCanvas: null,
  busy: false,
  routeSeq: 0,
};
let deferredPrompt = null;

/* ---------------------------------------------------------------- helpers */

const appRoot = () => document.getElementById('app');

/* Paper formats offered in the editor's paper picker (auto + original first). */
const PAPER_ORDER = ['a4', 'a5', 'b5', 'k16', 'letter', 'legal', 'a3'];
function paperName(id) {
  return (id && PAPER_SIZES[id] && PAPER_SIZES[id].name) || String(id || '');
}
/** True when the page is locked to a physical paper format (text crop off). */
function paperLocked(page) {
  return !!(page && page.paperSize && page.paper !== 'none');
}
function paperChipLabel(page) {
  if (page.paper === 'none') return t('paperNone');
  if (page.paperSize) return paperName(page.paperSize);
  return t('paperAuto');
}
function metaLine(page) {
  const base = t('dpiLabel', { w: page.outW, h: page.outH, dpi: Math.round(page.dpi || 0) });
  return page.paperSize ? `${paperName(page.paperSize)} · ${base}` : base;
}

/* Export options remembered between exports (and sessions). */
const EXPORT_DEFAULTS = {
  ocr: true, ocrLang: 'both', pageSize: 'fit', quality: 'high',
  format: 'jpeg', scope: 'all', imgQuality: 'high',
};
function normalizeExportSettings(raw) {
  const ex = { ...EXPORT_DEFAULTS, ...(raw && typeof raw === 'object' ? raw : {}) };
  if (typeof ex.ocr !== 'boolean') ex.ocr = true;
  if (!['both', 'en', 'zh'].includes(ex.ocrLang)) ex.ocrLang = 'both';
  if (!['fit', 'a4', 'letter'].includes(ex.pageSize)) ex.pageSize = 'fit';
  if (!['std', 'high'].includes(ex.quality)) ex.quality = 'high';
  if (!['jpeg', 'png'].includes(ex.format)) ex.format = 'jpeg';
  if (!['all', 'current'].includes(ex.scope)) ex.scope = 'all';
  if (!['std', 'high'].includes(ex.imgQuality)) ex.imgQuality = 'high';
  return ex;
}

function loadSettings() {
  try {
    const raw = localStorage.getItem(LS_SETTINGS);
    if (raw) {
      const s = JSON.parse(raw);
      if (s && typeof s === 'object') Object.assign(state.settings, s);
    }
  } catch { /* ignore */ }
  if (!['auto', 'zh', 'en'].includes(state.settings.lang)) state.settings.lang = 'auto';
  if (!FILTERS.includes(state.settings.defaultFilter)) state.settings.defaultFilter = 'auto';
  if (typeof state.settings.camAutoCrop !== 'boolean') state.settings.camAutoCrop = true;
  if (typeof state.settings.camAutoCapture !== 'boolean') state.settings.camAutoCapture = false;
  state.settings.export = normalizeExportSettings(state.settings.export);
}
function saveSettings() {
  try { localStorage.setItem(LS_SETTINGS, JSON.stringify(state.settings)); } catch { /* ignore */ }
}
function applyLanguage() {
  setLang(resolveLang(state.settings.lang));
  document.title = t('appName');
}

function showBusy(text = '') {
  const el = document.getElementById('busy-root');
  if (!el) return;
  el.hidden = false;
  el.querySelector('.busy-text').textContent = text || t('loading');
}
function setBusyText(text) {
  const el = document.getElementById('busy-root');
  if (el) el.querySelector('.busy-text').textContent = text;
}
function hideBusy() {
  const el = document.getElementById('busy-root');
  if (el) el.hidden = true;
}

function newDoc() {
  const ts = Date.now();
  return { id: uid('doc'), title: defaultDocTitle(ts), createdAt: ts, updatedAt: ts, pages: [], cover: '' };
}

function syncDocCover(doc) {
  if (doc && doc.pages && doc.pages.length) doc.cover = doc.pages[0].thumb || '';
}

async function makeThumbFromBlob(blob, maxSize = 148) {
  try {
    const bmp = await decodeImage(blob);
    const w = bmp.width || bmp.naturalWidth, h = bmp.height || bmp.naturalHeight;
    const k = Math.min(1, maxSize / Math.max(w, h));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w * k));
    c.height = Math.max(1, Math.round(h * k));
    const ctx = c.getContext('2d');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bmp, 0, 0, c.width, c.height);
    if (bmp.close) bmp.close();
    const url = c.toDataURL('image/jpeg', 0.7);
    c.width = 0; c.height = 0;
    return url;
  } catch {
    return '';
  }
}

const HINT_MAX_AGE_MS = 1500;
const QUAD_GUARD_OPTS = {
  slackX: 0.16, slackY: 0.16, minAreaRatio: 0.02, minSideDiagRatio: 0.06,
};

/**
 * Map a live-preview quad into the captured photo's pixel space.
 *
 * The preview track and the still photo do not always share an aspect ratio
 * (a 16:9 preview of a 4:3 sensor, for example). In that case the preview is a
 * centre crop of the photo, so we scale uniformly and offset, instead of
 * throwing the user's box away — that hard aspect gate was one of the reasons a
 * clearly framed page ended up uncropped.
 * @returns {Array<{x:number,y:number}>|null}
 */
function mapHintQuad(quad, vw, vh, W, H) {
  if (!(vw > 0 && vh > 0 && W > 0 && H > 0)) return null;
  const srcAspect = W / H, vidAspect = vw / vh;
  if (Math.abs(srcAspect - vidAspect) / vidAspect < 0.04) {
    const kx = W / vw, ky = H / vh;
    return quad.map((p) => ({ x: p.x * kx, y: p.y * ky }));
  }
  if (srcAspect > vidAspect) {
    // Preview is narrower than the photo: full height, centred horizontally.
    const k = H / vh;
    const viewW = vh * vidAspect;
    const x0 = (W - viewW) / 2;
    return quad.map((p) => ({ x: x0 + p.x * k, y: p.y * k }));
  }
  // Preview is wider than the photo: full width, centred vertically.
  const k = W / vw;
  const viewH = vw / vidAspect;
  const y0 = (H - viewH) / 2;
  return quad.map((p) => ({ x: p.x * k, y: y0 + p.y * k }));
}

/**
 * Decode a photo, store the original, detect corners and append a page to doc.
 * `hint` is the live quad the camera preview tracked. The live box the user
 * framed is the primary crop; still-image detection refines it only when the
 * two agree. Anything unusable is flagged (`cropSuspect`) rather than silently
 * falling back to the whole photo.
 */
async function addPhotoToDoc(doc, blob, hint = null) {
  const autoCrop = state.settings.camAutoCrop !== false;
  const page = await createPageFromPhoto(blob, {
    filter: state.settings.defaultFilter || 'auto',
    autoDeskew: true,
    trimBorder: true,
    autoCrop,
    textCrop: true,
  });
  if (autoCrop) {
    const W = page.srcW, H = page.srcH;
    const still = page.detected && page.corners
      ? { quad: page.corners, confidence: page.detConfidence || 0 }
      : null;
    // The live box is what the user framed; a stale or wildly different still
    // quad must not silently replace it.
    let live = null;
    if (hint && hint.quad && hint.quad.length === 4 && hint.videoW > 0 && hint.videoH > 0) {
      const ageOk = !Number.isFinite(hint.ageMs) || hint.ageMs <= HINT_MAX_AGE_MS;
      if (ageOk) {
        const mapped = mapHintQuad(hint.quad, hint.videoW, hint.videoH, W, H);
        if (mapped) live = { quad: mapped, confidence: hint.confidence || 0 };
      }
    }

    const decision = decideCrop({ still, live, width: W, height: H });
    if (decision.quad) {
      page.corners = decision.quad;
      page.detected = true;
      page.cornersManual = false;
      page.cropSource = decision.source;
      page.cropSuspect = decision.suspect;
      page.cropGuardReasons = decision.reasons;
    } else {
      page.corners = null;
      page.detected = false;
      page.cornersManual = false;
      page.cropSource = 'none';
      page.cropSuspect = true;
      page.cropGuardReasons = decision.reasons;
    }
  } else {
    page.cropSuspect = false;
    page.cropSource = 'none';
  }
  const origBlob = page._sourceBlob;
  delete page._sourceBlob;
  const preview = page._previewRaster || null;
  delete page._previewRaster;
  // Cropped + enhanced thumbnail from the tiny preview raster (a few ms), so
  // the filmstrip and the editor's first frame show the page as it will be,
  // not the raw desk photo. Falls back to the plain original thumbnail.
  let thumb = '';
  if (preview) {
    try { thumb = await previewThumb(preview, page.corners, page, page.srcW, page.srcH); } catch (e) { thumb = ''; }
  }
  await store.putBlob(store.blobKey(doc.id, page.id, 'orig'), origBlob);
  page.thumb = thumb || await makeThumbFromBlob(origBlob);
  doc.pages.push(page);
  if (doc.pages.length === 1) doc.cover = page.thumb;
  await store.putDoc(doc);
  return page;
}

/* ---------------------------------------------------------------- routing */

function parseHash() {
  const h = location.hash.replace(/^#\/?/, '');
  const parts = h.split('/').filter(Boolean).map((s) => { try { return decodeURIComponent(s); } catch { return s; } });
  if (parts[0] === 'scan') return { name: 'scan' };
  if (parts[0] === 'doc' && parts[1]) {
    if (parts[2] === 'crop' && parts[3] !== undefined) {
      return { name: 'crop', docId: parts[1], index: Math.max(0, parseInt(parts[3], 10) || 0) };
    }
    return { name: 'editor', docId: parts[1] };
  }
  return { name: 'home' };
}

function cleanupView() {
  if (state.camera) { try { state.camera.destroy(); } catch { /* ignore */ } state.camera = null; }
  if (state.crop) { try { state.crop.destroy(); } catch { /* ignore */ } state.crop = null; }
  state.cropSrcCanvas = null;
}

async function handleRoute() {
  const seq = ++state.routeSeq;
  const route = parseHash();
  cleanupView();
  state.busy = false;
  if (route.name === 'home') {
    state.view = 'home'; state.crop = null;
    await renderHome(seq);
  } else if (route.name === 'scan') {
    state.view = 'scan';
    await renderScan(seq);
  } else if (route.name === 'editor') {
    state.view = 'editor';
    await renderEditorRoute(route.docId, seq);
  } else if (route.name === 'crop') {
    state.view = 'crop';
    await renderCropRoute(route.docId, route.index, seq);
  }
}

/** Replace the current history entry with the editor and render it. */
function replaceRouteToEditor(docId) {
  const hash = `#/doc/${encodeURIComponent(docId)}`;
  try { history.replaceState(null, '', hash); } catch { location.hash = hash; return; }
  handleRoute();
}
function navTo(hash) { if (location.hash === hash) handleRoute(); else location.hash = hash; }
function goHome() { state.pageIndex = 0; navTo('#/'); }

/* ------------------------------------------------------------------- home */

function homeHtml(docs) {
  const lang = getLang();
  const showInstall = !isStandalone() && (deferredPrompt || isIOS());
  const items = docs.map((d) => {
    const n = d.pages.length;
    const cover = d.cover || (d.pages[0] && d.pages[0].thumb) || '';
    return `
      <div class="doc-item" data-id="${escapeHtml(d.id)}">
        <button class="doc-open" data-act="doc-open" data-id="${escapeHtml(d.id)}">
          <span class="doc-cover">${cover ? `<img src="${cover}" alt="">` : icon('fileText', 26)}</span>
          <span class="doc-info">
            <span class="doc-name">${escapeHtml(d.title || t('editorTitleDefault'))}</span>
            <span class="doc-sub">${escapeHtml(t('pageCount', { n }))} · ${escapeHtml(formatDateTime(d.updatedAt || d.createdAt || Date.now(), lang))}</span>
          </span>
          <span class="doc-chev">${icon('chevronRight', 20)}</span>
        </button>
        <button class="icon-btn doc-del" data-act="doc-del" data-id="${escapeHtml(d.id)}" aria-label="${escapeHtml(t('delete'))}">${icon('trash', 19)}</button>
      </div>`;
  }).join('');

  return `
    <section class="view view-home">
      <header class="home-top">
        <div class="brand">
          <div class="brand-logo">${icon('scanLine', 26)}</div>
          <div class="brand-text">
            <h1>${escapeHtml(t('appName'))}</h1>
            <p>${escapeHtml(t('tagline'))}</p>
          </div>
        </div>
        <div class="home-top-actions">
          <button class="lang-switch" data-act="home-lang" role="switch" aria-checked="${lang === 'en'}" aria-label="${escapeHtml(t('langSwitchTip'))}" title="${escapeHtml(t('langSwitchTip'))}">
            <span class="lang-opt ${lang === 'zh' ? 'on' : ''}" lang="zh-CN">中</span>
            <span class="lang-opt ${lang === 'en' ? 'on' : ''}" lang="en">EN</span>
          </button>
          <button class="icon-btn" data-act="home-settings" aria-label="${escapeHtml(t('settings'))}" title="${escapeHtml(t('settings'))}">${icon('settings', 22)}</button>
        </div>
      </header>
      <main class="home-main">
        <section class="hero-card">
          <div class="hero-glow" aria-hidden="true"></div>
          <div class="hero-ic">${icon('scanLine', 34)}</div>
          <h2>${escapeHtml(t('homeScanTitle'))}</h2>
          <p>${escapeHtml(t('homeScanSub'))}</p>
          <div class="hero-actions">
            <button class="btn btn-primary btn-lg btn-block" data-act="home-scan">${icon('camera', 22)}<span>${escapeHtml(t('startScan'))}</span></button>
            <button class="btn btn-secondary btn-lg btn-block" data-act="home-import">${icon('image', 22)}<span>${escapeHtml(t('importImages'))}</span></button>
          </div>
        </section>

        <section class="recent">
          <div class="section-head">
            <h3>${escapeHtml(t('recent'))}</h3>
            ${docs.length ? `<span class="section-count">${docs.length}</span>` : ''}
          </div>
          ${docs.length ? `<div class="doc-list">${items}</div>` : `
          <div class="empty-state">
            <div class="empty-ic">${icon('folder', 34)}</div>
            <p class="empty-title">${escapeHtml(t('recentEmpty'))}</p>
            <p class="empty-sub">${escapeHtml(t('recentEmptySub'))}</p>
          </div>`}
        </section>

        ${showInstall ? `
        <section class="install-card">
          <div class="install-ic">${icon('download', 22)}</div>
          <div class="install-text"><b>${escapeHtml(t('installApp'))}</b><small>${escapeHtml(t('installHint'))}</small></div>
          <button class="btn btn-primary btn-sm" data-act="home-install">${escapeHtml(t('installApp'))}</button>
        </section>` : ''}

        <p class="offline-note">${icon('shield', 15)}<span>${escapeHtml(t('offlineBadge'))}</span></p>
      </main>
    </section>`;
}

async function renderHome(seq = state.routeSeq) {
  let docs = [];
  try { docs = await store.listDocs(); } catch (e) { console.warn('[home] listDocs', e); }
  if (seq !== state.routeSeq) return;
  state.docs = docs;
  appRoot().innerHTML = homeHtml(docs);
}

/* ------------------------------------------------------------ import flow */

/** Import image files into an existing doc (or a new one). Returns the doc or null. */
async function importFiles(doc, files) {
  let target = doc;
  if (!target) target = newDoc();
  let added = 0;
  showBusy(t('loading'));
  for (let i = 0; i < files.length; i++) {
    setBusyText(t('importing', { i: i + 1, n: files.length }));
    await nextFrame();
    try {
      await addPhotoToDoc(target, files[i]);
      added++;
    } catch (e) { console.warn('[import] failed', e); }
  }
  hideBusy();
  if (!added) {
    if (!doc) { /* nothing stored for a brand new doc */ }
    toast(t('errDecode'));
    return null;
  }
  return target;
}

/* ----------------------------------------------------------------- camera */

async function renderScan(seq = state.routeSeq) {
  const root = appRoot();
  root.innerHTML = `<div class="camera-host"><section class="view view-camera"><div class="view-loading"><span class="spinner"></span></div></section></div>`;
  let doc = null;
  if (state.scanCtx && state.scanCtx.docId) {
    try { doc = await store.getDoc(state.scanCtx.docId); } catch { doc = null; }
  }
  if (seq !== state.routeSeq) return;
  if (!doc) doc = newDoc();
  state.scanDoc = doc;
  const host = root.querySelector('.camera-host');

  const finish = (viaDone) => {
    const d = state.scanDoc;
    state.scanCtx = null;
    state.scanDoc = null;
    if (d && d.pages.length > 0) {
      replaceRouteToEditor(d.id);
    } else {
      if (viaDone) toast(t('camNoPages'));
      goHome();
    }
  };

  // The camera only offers the three everyday presets; other filters stay
  // available in the editor. Keep the default filter in sync with the chip.
  const CAM_FILTERS = ['original', 'auto', 'bw'];
  if (!CAM_FILTERS.includes(state.settings.defaultFilter)) {
    state.settings.defaultFilter = 'auto';
    saveSettings();
  }

  const scanner = new CameraScanner(host, {
    onCapture: async (blob, hint) => {
      const d = state.scanDoc;
      try {
        const page = await addPhotoToDoc(d, blob, hint);
        scanner.updateCount(d.pages.length, page.thumb);
      } catch (e) {
        console.warn('[scan] capture failed', e);
        toast(t('errDecode'));
      }
    },
    onClose: () => finish(false),
    onDone: () => finish(true),
    onPrefsChange: (patch) => {
      if (patch.filter) state.settings.defaultFilter = patch.filter;
      if ('autoCrop' in patch) state.settings.camAutoCrop = !!patch.autoCrop;
      if ('autoCapture' in patch) state.settings.camAutoCapture = !!patch.autoCapture;
      saveSettings();
    },
  }, {
    filter: state.settings.defaultFilter,
    autoCrop: state.settings.camAutoCrop !== false,
    autoCapture: !!state.settings.camAutoCapture,
  });
  state.camera = scanner;
  scanner.updateCount(doc.pages.length, doc.pages.length ? doc.pages[doc.pages.length - 1].thumb : '');
  await scanner.start();
}

/* ----------------------------------------------------------------- editor */

function editorHtml(doc, idx) {
  const page = doc.pages[idx];
  const n = doc.pages.length;
  const thumbs = doc.pages.map((p, i) => `
    <button class="thumb ${i === idx ? 'on' : ''}" data-act="editor-select" data-index="${i}">
      <img src="${p.thumb || ''}" alt="">
      <span class="thumb-num">${i + 1}</span>
    </button>`).join('');
  const filters = FILTERS.map((f) => `
    <button class="filter-chip ${f === page.filter ? 'on' : ''}" data-act="editor-filter" data-filter="${f}" role="tab" aria-selected="${f === page.filter}">
      ${icon(FILTER_ICONS[f] || 'sparkles', 16)}<span>${escapeHtml(filterName(f))}</span>
    </button>`).join('');
  const deskewOn = page.autoDeskew !== false;
  const borderOn = page.trimBorder !== false;
  const autoCropOn = page.autoCrop !== false;
  const textCropOn = page.textCrop !== false;
  const cropReview = autoCropOn && page.cropSuspect;
  const hasQuad = page.corners && page.corners.length === 4;
  const cropReviewText = hasQuad ? t('editorCropSuspect') : t('editorCropMissing');
  return `
    <section class="view view-editor">
      <header class="topbar">
        <button class="icon-btn" data-act="editor-back" aria-label="${escapeHtml(t('back'))}">${icon('chevronLeft', 24)}</button>
        <button class="doc-title" data-act="editor-rename" title="${escapeHtml(t('rename'))}">
          <span class="doc-title-text">${escapeHtml(doc.title || t('editorTitleDefault'))}</span>${icon('edit', 14)}
        </button>
        <button class="btn btn-primary btn-sm" data-act="editor-export">${icon('download', 16)}<span>${escapeHtml(t('editorExport'))}</span></button>
      </header>
      <div class="editor-body">
        <div class="editor-meta">
          <span class="pill">${escapeHtml(t('editorPages', { i: idx + 1, n }))}</span>
          ${page.outW ? `<span class="meta-text">${escapeHtml(metaLine(page))}</span>` : ''}
        </div>
        ${cropReview ? `
        <button class="crop-review-bar" data-act="editor-crop" type="button">
          <span class="crop-review-ic">${icon('crop', 18)}</span>
          <span class="crop-review-text"><b>${escapeHtml(t('editorCropReviewTitle'))}</b><small>${escapeHtml(cropReviewText)}</small></span>
          ${icon('chevronRight', 20)}
        </button>` : ''}
        <div class="preview-wrap" title="${escapeHtml(t('zoomHint'))}">
          <canvas class="preview-img" role="img"></canvas>
          <button class="zoom-badge" data-act="zoom-reset" type="button" hidden aria-label="${escapeHtml(t('zoomReset'))}"><span class="zoom-val"></span><span>${escapeHtml(t('zoomReset'))}</span></button>
          <div class="preview-progress" role="progressbar" aria-hidden="true"><i></i></div>
        </div>
        <div class="filter-strip" role="tablist">${filters}</div>
        <p class="filter-desc">${escapeHtml(filterDesc(page.filter))}</p>
        <div class="action-row">
          <button class="act-chip ${cropReview ? 'needs-review' : ''}" data-act="editor-crop">${icon('crop', 18)}<span>${escapeHtml(t('editorAdjust'))}</span></button>
          <button class="act-chip toggle ${autoCropOn ? 'on' : ''}" data-act="editor-autocrop" aria-pressed="${autoCropOn}">${icon('scanLine', 18)}<span>${escapeHtml(t('editorAutoCrop'))}</span></button>
          <button class="act-chip ${paperLocked(page) ? 'on' : ''}" data-act="editor-paper" title="${escapeHtml(t('editorPaperHint'))}">${icon('fileText', 18)}<span>${escapeHtml(t('editorPaper'))} · ${escapeHtml(paperChipLabel(page))}</span></button>
          <button class="act-chip toggle ${textCropOn && !paperLocked(page) ? 'on' : ''} ${paperLocked(page) ? 'is-locked' : ''}" data-act="editor-textcrop" aria-pressed="${textCropOn && !paperLocked(page)}" aria-disabled="${paperLocked(page)}" title="${escapeHtml(t('editorTextCropHint'))}">${icon('fileText', 18)}<span>${escapeHtml(t('editorTextCrop'))}</span></button>
          <button class="act-chip" data-act="editor-rotate">${icon('rotateCw', 18)}<span>${escapeHtml(t('editorRotate'))}</span></button>
          <button class="act-chip toggle ${deskewOn ? 'on' : ''}" data-act="editor-deskew" aria-pressed="${deskewOn}">${icon('auto', 18)}<span>${escapeHtml(t('editorDeskew'))}</span></button>
          <button class="act-chip toggle ${borderOn ? 'on' : ''}" data-act="editor-border" aria-pressed="${borderOn}">${icon('layers', 18)}<span>${escapeHtml(t('editorBorder'))}</span></button>
          <button class="act-chip danger" data-act="editor-delete">${icon('trash', 18)}<span>${escapeHtml(t('editorDeletePage'))}</span></button>
        </div>
      </div>
      <footer class="thumbs-bar">
        <div class="thumbs-scroll">
          ${thumbs}
          <button class="thumb thumb-add" data-act="editor-add" aria-label="${escapeHtml(t('editorAddPage'))}">${icon('plus', 22)}</button>
        </div>
      </footer>
    </section>`;
}

/** Draw a freshly processed raster straight into the preview canvas. */
function drawRasterToPreview(raster) {
  const cv = document.querySelector('#app .preview-img');
  if (!cv || !raster) return;
  if (previewZoomReset) previewZoomReset();
  const k = Math.min(1, 1600 / Math.max(raster.width, raster.height));
  const w = Math.max(1, Math.round(raster.width * k));
  const h = Math.max(1, Math.round(raster.height * k));
  const full = rasterToCanvas(raster);
  cv.width = w; cv.height = h;
  const ctx = cv.getContext('2d');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(full, 0, 0, w, h);
  cv.dataset.ready = '1';
  full.width = 0; full.height = 0;
}

/**
 * Paint the page's thumbnail while no processed bitmap exists yet.
 * The editor opens on the first frame instead of an empty frame with a spinner.
 */
function drawPageThumb(cv, page) {
  if (!cv || !page || !page.thumb) return;
  const img = new Image();
  img.onload = () => {
    const cur = document.querySelector('#app .preview-img');
    if (!cur || cur !== cv || cur.dataset.ready === '1') return;
    if (state.doc?.pages[state.pageIndex] !== page) return;
    cur.width = img.naturalWidth || 148;
    cur.height = img.naturalHeight || 148;
    const ctx = cur.getContext('2d');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0);
  };
  img.src = page.thumb;
}

/* Preview zoom & pan: double-tap (or double-click) toggles 2.5× around the
   tapped point, two fingers pinch continuously (1×–6×), one finger drags to
   pan while zoomed, and the corner badge snaps back to fit. The preview is a
   canvas with fixed pixel size, so a CSS transform keeps text crisp while the
   user inspects whether small print / crop edges came out right. */
let previewZoomReset = null;

function wirePreviewZoom(root) {
  const wrap = root.querySelector('.preview-wrap');
  const cv = root.querySelector('.preview-img');
  const badge = root.querySelector('.zoom-badge');
  if (!wrap || !cv || !badge) return;
  const MIN_S = 1, MAX_S = 6, DBL_S = 2.5;
  const z = { s: 1, tx: 0, ty: 0, w0: 0, h0: 0 };   // scale, translate, layout size at 1×
  const pts = new Map();
  let mode = null;            // 'pan' | 'pinch' | null
  let panStart = null;        // {x, y, tx, ty}
  let pinchStart = null;      // {dist, s, mid:{x,y}, c0:{x,y}, tx, ty}
  let moved = false, downTime = 0;
  let lastTap = 0, lastTapX = 0, lastTapY = 0;

  const clampS = (v) => Math.max(MIN_S, Math.min(MAX_S, v));
  // Layout centre of the canvas in client coordinates (constant under transform).
  const centre0 = () => {
    const r = cv.getBoundingClientRect();
    return { x: r.left + r.width / 2 - z.tx, y: r.top + r.height / 2 - z.ty };
  };
  const clampT = () => {
    const maxTx = Math.max(0, (z.w0 * z.s - wrap.clientWidth) / 2);
    const maxTy = Math.max(0, (z.h0 * z.s - wrap.clientHeight) / 2);
    z.tx = Math.max(-maxTx, Math.min(maxTx, z.tx));
    z.ty = Math.max(-maxTy, Math.min(maxTy, z.ty));
  };
  const apply = () => {
    if (z.s < 1.02) { z.s = 1; z.tx = 0; z.ty = 0; }
    if (z.s === 1) {
      cv.style.transform = '';
      wrap.classList.remove('is-zoomed');
      badge.hidden = true;
      return;
    }
    clampT();
    cv.style.transform = `translate(${z.tx.toFixed(1)}px, ${z.ty.toFixed(1)}px) scale(${z.s.toFixed(3)})`;
    wrap.classList.add('is-zoomed');
    badge.hidden = false;
    const val = badge.querySelector('.zoom-val');
    if (val) val.textContent = `${z.s.toFixed(1)}×`;
  };
  const recordLayout = () => {
    if (z.s !== 1) return;
    const r = cv.getBoundingClientRect();
    if (r.width > 0) { z.w0 = r.width; z.h0 = r.height; }
  };
  const reset = () => {
    pts.clear(); mode = null; panStart = null; pinchStart = null; lastTap = 0;
    z.s = 1; z.tx = 0; z.ty = 0;
    if (!cv.isConnected) return;
    cv.style.transform = '';
    wrap.classList.remove('is-zoomed');
    badge.hidden = true;
    recordLayout();
  };
  const zoomAt = (clientX, clientY, s2) => {
    recordLayout();
    s2 = clampS(s2);
    if (s2 <= 1.02) { z.s = 1; z.tx = 0; z.ty = 0; apply(); return; }
    const c0 = centre0();
    const k = s2 / z.s;
    // Keep the content point under the tap fixed on screen.
    z.tx = (clientX - c0.x) * (1 - k) + z.tx * k;
    z.ty = (clientY - c0.y) * (1 - k) + z.ty * k;
    z.s = s2;
    apply();
  };
  const twoPts = () => [...pts.values()];
  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

  wrap.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    try { wrap.setPointerCapture(e.pointerId); } catch { /* synthetic events */ }
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pts.size === 1) {
      mode = 'pan';
      moved = false; downTime = performance.now();
      panStart = { x: e.clientX, y: e.clientY, tx: z.tx, ty: z.ty };
    } else if (pts.size === 2) {
      recordLayout();
      const [a, b] = twoPts();
      mode = 'pinch';
      moved = true;
      pinchStart = { dist: Math.max(1, dist(a, b)), s: z.s, mid: mid(a, b), c0: centre0(), tx: z.tx, ty: z.ty };
    }
  });

  wrap.addEventListener('pointermove', (e) => {
    if (!pts.has(e.pointerId)) return;
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (mode === 'pinch' && pts.size >= 2 && pinchStart) {
      const [a, b] = twoPts();
      const s2 = clampS(pinchStart.s * dist(a, b) / pinchStart.dist);
      const m = mid(a, b);
      const pc = {
        x: (pinchStart.mid.x - pinchStart.c0.x - pinchStart.tx) / pinchStart.s,
        y: (pinchStart.mid.y - pinchStart.c0.y - pinchStart.ty) / pinchStart.s,
      };
      z.s = s2;
      z.tx = m.x - pinchStart.c0.x - pc.x * s2;
      z.ty = m.y - pinchStart.c0.y - pc.y * s2;
      apply();
    } else if (mode === 'pan' && pts.size === 1 && panStart) {
      const dx = e.clientX - panStart.x, dy = e.clientY - panStart.y;
      if (Math.abs(dx) + Math.abs(dy) > 8) moved = true;
      if (z.s > 1.02) { z.tx = panStart.tx + dx; z.ty = panStart.ty + dy; apply(); }
    }
  });

  const onUp = (e) => {
    if (!pts.has(e.pointerId)) return;
    pts.delete(e.pointerId);
    try { wrap.releasePointerCapture(e.pointerId); } catch { /* synthetic events */ }
    if (pts.size === 1) {
      // One finger lifted after a pinch: continue panning with the other one.
      const [rem] = twoPts();
      mode = 'pan'; moved = true;
      panStart = { x: rem.x, y: rem.y, tx: z.tx, ty: z.ty };
      return;
    }
    if (pts.size > 0) return;
    const wasMode = mode;
    mode = null; panStart = null; pinchStart = null;
    if (wasMode === 'pinch') { moved = false; apply(); return; }
    if (!moved && performance.now() - downTime < 400) {
      const now = performance.now();
      const tapX = e.clientX, tapY = e.clientY;
      if (now - lastTap < 340 && Math.hypot(tapX - lastTapX, tapY - lastTapY) < 44) {
        lastTap = 0;
        if (z.s > 1.02) { z.s = 1; z.tx = 0; z.ty = 0; apply(); }
        else zoomAt(tapX, tapY, DBL_S);
        return;
      }
      lastTap = now; lastTapX = tapX; lastTapY = tapY;
      return;
    }
    apply();
  };
  wrap.addEventListener('pointerup', onUp);
  wrap.addEventListener('pointercancel', onUp);

  // Desktop / trackpad: ctrl+wheel (or pinch gesture) zooms around the cursor.
  wrap.addEventListener('wheel', (e) => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    zoomAt(e.clientX, e.clientY, z.s * Math.exp(-e.deltaY * 0.0015));
  }, { passive: false });

  // The badge is a button, not a surface to pan on.
  ['pointerdown', 'pointermove', 'pointerup'].forEach((ev) => {
    badge.addEventListener(ev, (e) => e.stopPropagation());
  });
  wrap.addEventListener('contextmenu', (e) => e.preventDefault());
  cv.draggable = false;

  previewZoomReset = reset;
  recordLayout();
}

/**
 * Load the stored page bitmap into the preview.
 *
 * The image is decoded before being drawn, so the preview never blanks out
 * between filter changes (that white flash made the editor feel slow).
 */
async function setPreview(doc, page) {
  const cv = document.querySelector('#app .preview-img');
  if (!cv) return;
  let blob = null;
  try { blob = await store.getBlob(store.blobKey(doc.id, page.id, 'proc')); } catch { blob = null; }
  if (!blob) { drawPageThumb(cv, page); return; }
  let bmp = null;
  try { bmp = await decodeImage(blob); } catch { return; }
  const cur = document.querySelector('#app .preview-img');
  if (!cur || state.doc !== doc || doc.pages[state.pageIndex] !== page) {
    if (bmp.close) bmp.close();
    return;
  }
  const k = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
  const w = Math.max(1, Math.round(bmp.width * k));
  const h = Math.max(1, Math.round(bmp.height * k));
  cur.width = w; cur.height = h;
  const ctx = cur.getContext('2d');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bmp, 0, 0, w, h);
  cur.dataset.ready = '1';
  if (bmp.close) bmp.close();
}

function refreshEditor() {
  const doc = state.doc;
  if (!doc || !doc.pages.length) return;
  state.pageIndex = Math.max(0, Math.min(doc.pages.length - 1, state.pageIndex));
  appRoot().innerHTML = editorHtml(doc, state.pageIndex);
  wireEdgeFades(appRoot());
  wirePreviewZoom(appRoot());
  setPreview(doc, doc.pages[state.pageIndex]);
}

/* Horizontally scrolling strips (filters, page actions, filmstrip) fade their
   outer edge while there is more content off-screen, so a chip cut off by the
   viewport reads as "scroll for more" instead of "broken layout". */
function wireEdgeFades(root) {
  root.querySelectorAll('.filter-strip, .action-row, .thumbs-scroll').forEach((el) => {
    if (el._updFade) { el._updFade(); return; }
    const upd = () => {
      const max = el.scrollWidth - el.clientWidth;
      el.classList.toggle('fade-l', max > 2 && el.scrollLeft > 2);
      el.classList.toggle('fade-r', max > 2 && max - el.scrollLeft > 2);
    };
    el.addEventListener('scroll', upd, { passive: true });
    el._updFade = upd;
    upd();
  });
}

/**
 * Reflect the current page state in the already-rendered editor without
 * rebuilding it: chip states, description, size line and the crop prompt all
 * update immediately, so a tap feels acknowledged even before the bitmap is
 * re-rendered.
 */
function syncEditorControls(page) {
  if (!page || !state.doc) return;
  const root = appRoot();
  const chips = root.querySelectorAll('.filter-chip');
  chips.forEach((chip) => {
    const on = chip.dataset.filter === page.filter;
    chip.classList.toggle('on', on);
    chip.setAttribute('aria-selected', String(on));
  });
  const desc = root.querySelector('.filter-desc');
  if (desc) desc.textContent = filterDesc(page.filter);

  const toggle = (act, on) => {
    const el = root.querySelector(`.act-chip[data-act="${act}"]`);
    if (el) { el.classList.toggle('on', !!on); el.setAttribute('aria-pressed', String(!!on)); }
  };
  const locked = paperLocked(page);
  toggle('editor-autocrop', page.autoCrop !== false);
  toggle('editor-textcrop', page.textCrop !== false && !locked);
  toggle('editor-deskew', page.autoDeskew !== false);
  toggle('editor-border', page.trimBorder !== false);
  const tcChip = root.querySelector('.act-chip[data-act="editor-textcrop"]');
  if (tcChip) {
    tcChip.classList.toggle('is-locked', locked);
    tcChip.setAttribute('aria-disabled', String(locked));
  }
  const pChip = root.querySelector('.act-chip[data-act="editor-paper"]');
  if (pChip) {
    pChip.classList.toggle('on', locked);
    const lbl = pChip.querySelector('span');
    if (lbl) lbl.textContent = `${t('editorPaper')} · ${paperChipLabel(page)}`;
  }

  const metaRow = root.querySelector('.editor-meta');
  let meta = root.querySelector('.editor-meta .meta-text');
  if (metaRow && !meta && page.outW) {
    // The editor is first mounted before the page has finished processing, so
    // the size line was skipped; add it as soon as dimensions exist.
    meta = document.createElement('span');
    meta.className = 'meta-text';
    metaRow.appendChild(meta);
  }
  if (meta) {
    meta.textContent = page.outW ? metaLine(page) : '';
    meta.hidden = !page.outW;
  }

  // The filmstrip <img> is painted once at mount; reprocessing rewrites
  // page.thumb, so push the fresh bitmap into the strip instead of leaving
  // the stale thumbnail behind (filter / rotate / paper changes).
  root.querySelectorAll('.thumbs-scroll .thumb[data-index]').forEach((el) => {
    const p = state.doc.pages[Number(el.dataset.index)];
    const img = el.querySelector('img');
    if (p && img && p.thumb && img.getAttribute('src') !== p.thumb) img.src = p.thumb;
  });

  // Chip labels / locked states change widths: refresh the scroll-edge fades.
  root.querySelectorAll('.filter-strip, .action-row, .thumbs-scroll').forEach((el) => { if (el._updFade) el._updFade(); });

  const needsReview = page.autoCrop !== false && !!page.cropSuspect;
  const cropChip = root.querySelector('.act-chip[data-act="editor-crop"]');
  if (cropChip) cropChip.classList.toggle('needs-review', needsReview);
  const bar = root.querySelector('.crop-review-bar');
  if (needsReview && !bar) {
    const wrap = root.querySelector('.preview-wrap');
    if (wrap) {
      const b = document.createElement('button');
      b.className = 'crop-review-bar';
      b.type = 'button';
      b.dataset.act = 'editor-crop';
      const hasQuad = page.corners && page.corners.length === 4;
      b.innerHTML = `<span class="crop-review-ic">${icon('crop', 18)}</span>`
        + `<span class="crop-review-text"><b>${escapeHtml(t('editorCropReviewTitle'))}</b>`
        + `<small>${escapeHtml(hasQuad ? t('editorCropSuspect') : t('editorCropMissing'))}</small></span>`
        + icon('chevronRight', 20);
      wrap.parentNode.insertBefore(b, wrap);
    }
  } else if (!needsReview && bar) {
    bar.remove();
  }
}

/* Reprocessing queue: taps are coalesced per page instead of being dropped,
   and the whole editor is never blocked while a bitmap is being rebuilt. */
const reprocessQueue = new Map();
let reprocessRunning = false;

function scheduleReprocess(doc, page) {
  if (!doc || !page) return;
  reprocessQueue.set(`${doc.id}:${page.id}`, { doc, page });
  if (!reprocessRunning) runReprocessQueue();
}

async function runReprocessQueue() {
  if (reprocessRunning) return;
  reprocessRunning = true;
  setReprocessing(true);
  try {
    while (reprocessQueue.size) {
      const [key, job] = reprocessQueue.entries().next().value;
      reprocessQueue.delete(key);
      try {
        const paint = (raster) => {
          if (state.view === 'editor' && state.doc === job.doc && job.doc.pages[state.pageIndex] === job.page) {
            drawRasterToPreview(raster);
          }
        };
        // Two passes: a small one paints the preview immediately (~1/5 of the
        // pixels), then the full-resolution render replaces it and is stored.
        const snap = {};
        for (const k of ['outW', 'outH', 'dpi', 'skew', 'textTrimmed', 'bilevel', 'cropped',
          'cropSource', 'thumb', 'processedAt', 'bytes', '_type', 'paperSize', 'ocrLangs']) snap[k] = job.page[k];
        await processStoredPage(job.doc, job.page, { maxSide: 820, store: false, onRaster: paint });
        Object.assign(job.page, snap);
        if (reprocessQueue.has(key)) continue; // a newer tap landed: skip the slow pass
        await processStoredPage(job.doc, job.page, { onRaster: paint });
        syncDocCover(job.doc);
        await store.putDoc(job.doc);
      } catch (e) {
        console.warn('[reprocess]', e);
        toast(t('errProcessing', { msg: (e && e.message) || String(e) }));
      }
      if (state.view === 'editor' && state.doc === job.doc) syncEditorControls(job.page);
    }
  } finally {
    reprocessRunning = false;
    setReprocessing(false);
  }
}

function setReprocessing(on) {
  const el = document.querySelector('#app .preview-progress');
  if (el) el.classList.toggle('on', !!on);
  const wrap = document.querySelector('#app .preview-wrap');
  if (wrap) wrap.classList.toggle('is-busy', !!on);
}

/** Apply a page edit and refresh the preview without blocking the UI. */
function reprocessCurrent() {
  const doc = state.doc;
  if (!doc) return;
  const page = doc.pages[state.pageIndex];
  if (!page) return;
  syncEditorControls(page);
  scheduleReprocess(doc, page);
}

/**
 * Render any page that has not been processed yet.
 *
 * Never blocks the editor behind an overlay: the page thumbnail is already on
 * screen, then a small preview pass (<= 760 px) paints the real result within
 * a few hundred milliseconds, and the full-resolution pass replaces it and is
 * persisted. Only the slim progress bar at the top of the preview is shown.
 */
async function processPending(doc) {
  const pending = doc.pages.filter((p) => !p.processedAt || !p.outW);
  if (!pending.length) return false;
  setReprocessing(true);
  await nextFrame();
  try {
    for (let k = 0; k < pending.length; k++) {
      if (state.doc !== doc || state.view !== 'editor') break;
      const page = pending[k];
      const paint = (raster) => {
        if (state.view === 'editor' && state.doc === doc && doc.pages[state.pageIndex] === page) {
          drawRasterToPreview(raster);
        }
      };
      try {
        // Pass 1 — decode already downscaled and render a 760 px preview, so
        // something real is on screen almost at once without ever allocating
        // the full-resolution pixel buffer on the main thread.
        await processStoredPageQuick(doc, page, { maxSide: 760, onRaster: paint });
        await nextFrame();
        if (state.doc !== doc || state.view !== 'editor') break;
        // Pass 2 — full-resolution render, persisted.
        await processStoredPage(doc, page, { onRaster: paint });
      } catch (e) {
        console.warn('[process]', e);
        toast(t('errProcessing', { msg: (e && e.message) || String(e) }));
      }
      syncDocCover(doc);
      try { await store.putDoc(doc); } catch (e) { console.warn('[save]', e); }
      if (state.view === 'editor' && state.doc === doc) syncEditorControls(doc.pages[state.pageIndex]);
    }
  } finally {
    setReprocessing(false);
  }
  return true;
}

/**
 * After pages finished processing, make sure the visible page shows its
 * result: controls (size line, crop prompt) are synced, and the preview is
 * redrawn from the stored bitmap only if the streaming paint did not already
 * target the page the user is looking at.
 */
async function finishPendingUI(doc) {
  if (state.view !== 'editor' || state.doc !== doc) return;
  const page = doc.pages[state.pageIndex];
  if (!page) return;
  syncEditorControls(page);
  const cv = document.querySelector('#app .preview-img');
  if (!cv || cv.dataset.ready !== '1' || !page.processedAt) await setPreview(doc, page);
}

async function renderEditorRoute(docId, seq = state.routeSeq) {
  const root = appRoot();
  root.innerHTML = `<div class="view-loading"><span class="spinner"></span></div>`;
  let doc = null;
  try { doc = await store.getDoc(docId); } catch (e) { console.warn(e); }
  if (seq !== state.routeSeq) return;
  if (!doc || !doc.pages.length) { goHome(); return; }
  state.doc = doc;
  state.pageIndex = Math.max(0, Math.min(doc.pages.length - 1, state.pageIndex));
  const migrated = migrateDoc(doc);
  if (migrated) { try { await store.putDoc(doc); } catch (e) { console.warn('[migrate]', e); } }
  if (seq !== state.routeSeq) return;
  refreshEditor();
  const processed = await processPending(doc);
  if (seq !== state.routeSeq) return;
  if (processed) await finishPendingUI(doc);
}

/**
 * Bring older documents up to the current data model: retired filters map to
 * `auto`, and a page that asked for auto-crop but has no corners is flagged so
 * the editor offers to fix it instead of pretending everything is fine.
 */
function migrateDoc(doc) {
  let changed = false;
  for (const p of doc.pages) {
    if (p.filter === 'archival' || p.filter === 'archival_bw') { p.filter = 'auto'; p.processedAt = 0; changed = true; }
    if (p.autoCrop !== false && p.outW && p.processedAt && !p.corners) {
      if (!p.cropSuspect) { p.cropSuspect = true; changed = true; }
      if (!p.cropGuardReasons || !p.cropGuardReasons.length) { p.cropGuardReasons = ['no-usable-quad']; changed = true; }
    }
  }
  return changed;
}

async function deleteCurrentPage() {
  const doc = state.doc;
  if (!doc) return;
  const page = doc.pages[state.pageIndex];
  if (!page) return;
  const body = t('editorDeleteConfirm') + (doc.pages.length === 1 ? ' ' + t('editorDeleteLast') : '');
  const ok = await confirmDialog({
    title: `${t('editorDeletePage')}?`, body, confirmLabel: t('delete'), cancelLabel: t('cancel'), danger: true,
  });
  if (!ok) return;
  doc.pages.splice(state.pageIndex, 1);
  try { await store.deleteBlobsByPrefix(`${doc.id}:${page.id}:`); } catch (e) { console.warn(e); }
  if (!doc.pages.length) {
    try { await store.deleteDoc(doc.id); } catch (e) { console.warn(e); }
    state.doc = null;
    goHome();
    return;
  }
  doc.cover = doc.pages[0].thumb || '';
  state.pageIndex = Math.min(state.pageIndex, doc.pages.length - 1);
  try { await store.putDoc(doc); } catch (e) { console.warn(e); }
  refreshEditor();
}

function openAddPageSheet() {
  if (!state.doc) return;
  openSheet({
    title: t('editorAddPage'),
    html: `
      <div class="option-list">
        <button class="option-row" data-opt="scan">
          <span class="option-ic">${icon('camera', 22)}</span>
          <span class="option-text"><b>${escapeHtml(t('editorAddScan'))}</b><small>${escapeHtml(t('homeScanSub'))}</small></span>
          ${icon('chevronRight', 20, 'muted')}
        </button>
        <button class="option-row" data-opt="import">
          <span class="option-ic">${icon('image', 22)}</span>
          <span class="option-text"><b>${escapeHtml(t('editorAddImport'))}</b><small>${escapeHtml(t('importImages'))}</small></span>
          ${icon('chevronRight', 20, 'muted')}
        </button>
      </div>`,
    mount: (sheetEl, close) => {
      sheetEl.querySelector('[data-opt=scan]').addEventListener('click', () => {
        close();
        if (!state.doc) return;
        state.scanCtx = { docId: state.doc.id, fromEditor: true };
        navTo('#/scan');
      });
      sheetEl.querySelector('[data-opt=import]').addEventListener('click', async () => {
        close();
        const files = await pickImages(true);
        if (!files.length || !state.doc) return;
        const doc = state.doc;
        const before = doc.pages.length;
        const res = await importFiles(doc, files);
        if (!res || state.doc !== doc) return;
        state.pageIndex = Math.min(before, doc.pages.length - 1);
        refreshEditor();
        const processed = await processPending(doc);
        if (processed) await finishPendingUI(doc);
      });
    },
  });
}

/** Bottom sheet to pick the paper format (auto / original ratio / A4 …). */
function openPaperSheet() {
  const doc = state.doc;
  if (!doc) return;
  const page = doc.pages[state.pageIndex];
  if (!page) return;
  const cur = page.paper ?? 'auto';
  const check = icon('check', 20);
  const row = (id, title, sub) => `
    <button class="option-row ${cur === id ? 'on' : ''}" data-paper="${id}">
      <span class="option-text"><b>${escapeHtml(title)}</b><small>${escapeHtml(sub)}</small></span>
      ${cur === id ? check : icon('chevronRight', 20, 'muted')}
    </button>`;
  const rows = [
    row('auto', t('paperAuto'), t('paperAutoSub')),
    row('none', t('paperNone'), t('paperNoneSub')),
    ...PAPER_ORDER.map((id) => row(id, paperName(id), t('paperPickedSub', { w: PAPER_SIZES[id].short, h: PAPER_SIZES[id].long }))),
  ].join('');
  openSheet({
    title: t('paperSheetTitle'),
    html: `<div class="option-list paper-list">${rows}</div>`,
    mount: (sheetEl, close) => {
      sheetEl.querySelectorAll('[data-paper]').forEach((b) => b.addEventListener('click', () => {
        close();
        if (state.doc !== doc || doc.pages[state.pageIndex] !== page) return;
        const v = b.dataset.paper;
        if ((page.paper ?? 'auto') === v) return;
        page.paper = v;
        reprocessCurrent();
      }));
    },
  });
}

/* ------------------------------------------------------------------- crop */

async function renderCropRoute(docId, index, seq = state.routeSeq) {
  const root = appRoot();
  root.innerHTML = `<div class="view-loading"><span class="spinner"></span></div>`;
  let doc = null;
  try { doc = await store.getDoc(docId); } catch { doc = null; }
  if (seq !== state.routeSeq) return;
  if (!doc || !doc.pages[index]) { goHome(); return; }
  state.doc = doc;
  state.pageIndex = index;
  const page = doc.pages[index];
  let canvas = null;
  try {
    const orig = await store.getBlob(store.blobKey(doc.id, page.id, 'orig'));
    if (!orig) throw new Error('missing original');
    const bmp = await decodeImage(orig);
    canvas = drawToCanvas(bmp, page.srcW, page.srcH, 0);
    if (bmp.close) bmp.close();
  } catch (e) {
    console.warn('[crop] load failed', e);
    if (seq === state.routeSeq) { location.replace(`#/doc/${encodeURIComponent(docId)}`); }
    return;
  }
  if (seq !== state.routeSeq) { canvas.width = 0; canvas.height = 0; return; }
  state.cropSrcCanvas = canvas;
  root.innerHTML = `<div class="camera-host crop-host"></div>`;
  const host = root.querySelector('.crop-host');
  const leave = () => {
    if (history.state && history.state.fromEditor) history.back();
    else { location.replace(`#/doc/${encodeURIComponent(docId)}`); }
  };
  state.crop = new CropEditor(host, {
    sourceCanvas: canvas,
    corners: page.corners && page.corners.length === 4 ? page.corners : fullQuad(page.srcW, page.srcH),
    autoDetected: !!page.detected,
    onCancel: () => leave(),
    onApply: async (corners) => {
      page.corners = corners.map((p) => ({ x: Math.round(p.x), y: Math.round(p.y) }));
      page.detected = true;
      page.autoCrop = true;
      page.cornersManual = true;
      page.cropSuspect = false;
      page.cropGuardReasons = [];
      try { await store.putDoc(doc); } catch (e) { console.warn(e); }
      await nextFrame();
      try {
        await processStoredPage(doc, page);
        syncDocCover(doc);
        await store.putDoc(doc);
      } catch (e) {
        console.warn('[crop apply]', e);
        toast(t('errProcessing', { msg: (e && e.message) || String(e) }));
      }
      if (state.crop) state.crop.busy = false;
      leave();
    },
  });
}

/* ----------------------------------------------------------- export sheet */

function exportSheetHtml(doc, base) {
  const ex = state.settings.export || EXPORT_DEFAULTS;
  const scope = doc.pages.length > 1 ? ex.scope : 'current';
  const on = (cond) => (cond ? 'on' : '');
  return `
    <div id="exp-form">
      <div class="seg seg-lg" id="exp-tabs" role="tablist">
        <button class="seg-btn on" data-val="pdf">${icon('fileText', 16)}<span>${escapeHtml(t('exportPdf'))}</span></button>
        <button class="seg-btn" data-val="images">${icon('image', 16)}<span>${escapeHtml(t('exportImages'))}</span></button>
      </div>
      <div class="exp-pane" data-pane="pdf">
        <label class="switch-row">
          <span class="switch-text"><b>${escapeHtml(t('exportOcrToggle'))}</b><small>${escapeHtml(t('exportOcrSub'))}</small></span>
          <input type="checkbox" class="switch" id="exp-ocr" ${ex.ocr ? 'checked' : ''}>
        </label>
        <div class="field" id="exp-ocr-lang-field" ${ex.ocr ? '' : 'hidden'}>
          <label class="field-label" for="exp-ocr-lang">${escapeHtml(t('exportOcrLang'))}</label>
          <select class="select" id="exp-ocr-lang">
            <option value="both" ${ex.ocrLang === 'both' ? 'selected' : ''}>${escapeHtml(t('ocrLangBoth'))}</option>
            <option value="en" ${ex.ocrLang === 'en' ? 'selected' : ''}>${escapeHtml(t('ocrLangEn'))}</option>
            <option value="zh" ${ex.ocrLang === 'zh' ? 'selected' : ''}>${escapeHtml(t('ocrLangZh'))}</option>
          </select>
        </div>
        <div class="field">
          <span class="field-label">${escapeHtml(t('exportPageSize'))}</span>
          <div class="seg seg-sm" id="exp-size">
            <button class="seg-btn ${on(ex.pageSize === 'fit')}" data-val="fit">${escapeHtml(t('sizeFit'))}</button>
            <button class="seg-btn ${on(ex.pageSize === 'a4')}" data-val="a4">A4</button>
            <button class="seg-btn ${on(ex.pageSize === 'letter')}" data-val="letter">Letter</button>
          </div>
        </div>
        <div class="field">
          <span class="field-label">${escapeHtml(t('exportQuality'))}</span>
          <div class="seg seg-sm" id="exp-quality">
            <button class="seg-btn ${on(ex.quality === 'std')}" data-val="std">${escapeHtml(t('qualityStd'))}</button>
            <button class="seg-btn ${on(ex.quality === 'high')}" data-val="high">${escapeHtml(t('qualityHigh'))}</button>
          </div>
        </div>
        <p class="hint" id="exp-ocr-note" ${ex.ocr ? '' : 'hidden'}>${escapeHtml(t('exportOcrNote'))}</p>
      </div>
      <div class="exp-pane" data-pane="images" hidden>
        <div class="field">
          <span class="field-label">${escapeHtml(t('exportImageFormat'))}</span>
          <div class="seg seg-sm" id="exp-format">
            <button class="seg-btn ${on(ex.format === 'jpeg')}" data-val="jpeg">JPG</button>
            <button class="seg-btn ${on(ex.format === 'png')}" data-val="png">PNG</button>
          </div>
        </div>
        <div class="field">
          <span class="field-label">${escapeHtml(t('exportScope'))}</span>
          <div class="seg seg-sm" id="exp-scope">
            <button class="seg-btn ${on(scope === 'all')}" data-val="all">${escapeHtml(t('scopeAll'))}</button>
            <button class="seg-btn ${on(scope === 'current')}" data-val="current">${escapeHtml(t('scopeCurrent'))}</button>
          </div>
        </div>
        <div class="field">
          <span class="field-label">${escapeHtml(t('exportQuality'))}</span>
          <div class="seg seg-sm" id="exp-img-quality">
            <button class="seg-btn ${on(ex.imgQuality === 'std')}" data-val="std">${escapeHtml(t('qualityStd'))}</button>
            <button class="seg-btn ${on(ex.imgQuality === 'high')}" data-val="high">${escapeHtml(t('qualityHigh'))}</button>
          </div>
        </div>
      </div>
      <div class="field">
        <label class="field-label" for="exp-name">${escapeHtml(t('exportFilename'))}</label>
        <input class="input" id="exp-name" type="text" maxlength="80" value="${escapeHtml(base)}" autocomplete="off">
      </div>
      <button class="btn btn-primary btn-lg btn-block" id="exp-go">${icon('download', 20)}<span>${escapeHtml(t('exportBtnPdf'))}</span></button>
    </div>
    <div class="exp-progress" id="exp-progress" hidden>
      <div class="progress"><div class="progress-bar" id="exp-bar"></div></div>
      <p class="exp-progress-text" id="exp-progress-text"></p>
    </div>
    <div class="exp-result" id="exp-result" hidden>
      <div class="exp-done-ic">${icon('checkCircle', 46)}</div>
      <h3 class="exp-done-title">${escapeHtml(t('exportDone'))}</h3>
      <p class="exp-done-sub" id="exp-done-sub"></p>
      <div class="exp-result-actions">
        <button class="btn btn-primary btn-lg btn-block" id="exp-save">${icon('download', 20)}<span>${escapeHtml(t('save'))}</span></button>
        <button class="btn btn-secondary btn-lg btn-block" id="exp-share" hidden>${icon('share', 20)}<span>${escapeHtml(t('exportShare'))}</span></button>
        <button class="btn btn-ghost btn-block" id="exp-again">${escapeHtml(t('exportNew'))}</button>
      </div>
    </div>`;
}

function openExportSheet() {
  const doc = state.doc;
  if (!doc || !doc.pages.length) return;
  const base = sanitizeFilename(doc.title || 'scan', 'scan');
  let tab = 'pdf';
  let working = false;
  let result = null;

  openSheet({
    title: t('exportTitle'),
    className: 'sheet-export',
    html: exportSheetHtml(doc, base),
    mount: (sheetEl) => {
      const $ = (s) => sheetEl.querySelector(s);
      const segVal = (id) => { const b = $(`#${id} .seg-btn.on`); return b ? b.dataset.val : null; };
      const setupSeg = (id) => {
        const c = $(`#${id}`);
        if (!c) return;
        c.addEventListener('click', (e) => {
          const b = e.target.closest('.seg-btn');
          if (!b || working) return;
          c.querySelectorAll('.seg-btn').forEach((x) => x.classList.toggle('on', x === b));
        });
      };
      ['exp-size', 'exp-quality', 'exp-format', 'exp-scope', 'exp-img-quality'].forEach(setupSeg);
      const tabs = $('#exp-tabs');
      tabs.addEventListener('click', (e) => {
        const b = e.target.closest('.seg-btn');
        if (!b || working) return;
        tabs.querySelectorAll('.seg-btn').forEach((x) => x.classList.toggle('on', x === b));
        tab = b.dataset.val;
        sheetEl.querySelectorAll('.exp-pane').forEach((p) => { p.hidden = p.dataset.pane !== tab; });
        $('#exp-go span').textContent = tab === 'pdf' ? t('exportBtnPdf') : t('exportBtnImages');
        $('#exp-form').hidden = false;
        $('#exp-result').hidden = true;
        result = null;
      });
      $('#exp-ocr').addEventListener('change', () => {
        const on = $('#exp-ocr').checked;
        $('#exp-ocr-lang-field').hidden = !on;
        $('#exp-ocr-note').hidden = !on;
      });

      const setBar = (f) => { $('#exp-bar').style.width = `${Math.round(Math.max(0, Math.min(1, f)) * 100)}%`; };
      const setTxt = (s) => { $('#exp-progress-text').textContent = s; };

      $('#exp-go').addEventListener('click', async () => {
        if (working) return;
        working = true;
        const goBtn = $('#exp-go');
        goBtn.disabled = true;
        $('#exp-result').hidden = true;
        $('#exp-progress').hidden = false;
        setBar(0);
        setTxt(t('exporting'));
        // Remember the chosen options for the next export.
        state.settings.export = normalizeExportSettings({
          ocr: $('#exp-ocr').checked,
          ocrLang: $('#exp-ocr-lang').value,
          pageSize: segVal('exp-size'),
          quality: segVal('exp-quality'),
          format: segVal('exp-format'),
          scope: doc.pages.length > 1 ? segVal('exp-scope') : ((state.settings.export && state.settings.export.scope) || 'all'),
          imgQuality: segVal('exp-img-quality'),
        });
        saveSettings();
        try {
          // Never build a PDF from a page that is still being re-rendered in
          // the background: let the reprocess queue settle first.
          while (reprocessRunning) await new Promise((r) => setTimeout(r, 100));
          const all = doc.pages.map((_, i) => i);
          let res;
          if (tab === 'pdf') {
            const options = {
              ocr: $('#exp-ocr').checked,
              ocrLang: $('#exp-ocr-lang').value,
              pageSize: segVal('exp-size') || 'fit',
              quality: segVal('exp-quality') || 'high',
            };
            res = await exportPdf({
              doc, pageIndices: all, options,
              onProgress: (info) => {
                if (info.type === 'prepare') {
                  setTxt(t('stepPrepare', { i: info.i, n: info.n }));
                  setBar((info.i - 1) / info.n);
                } else if (info.type === 'ocr') {
                  const p = Math.max(0, Math.min(1, info.progress || 0));
                  setTxt(t('stepOcr', { i: info.i, n: info.n, p: Math.round(p * 100) }));
                  setBar((info.i - 1 + p * 0.9) / info.n);
                } else if (info.type === 'build') {
                  setTxt(t('stepBuild'));
                  setBar(0.97);
                }
              },
            });
          } else {
            const indices = segVal('exp-scope') === 'current' ? [state.pageIndex] : all;
            res = await exportImages({
              doc, pageIndices: indices,
              options: { format: segVal('exp-format') || 'jpeg', quality: segVal('exp-img-quality') || 'high' },
              onProgress: (info) => {
                if (info.type === 'prepare') {
                  setTxt(t('stepPrepare', { i: info.i, n: info.n }));
                  setBar((info.i - 1) / info.n);
                } else if (info.type === 'zip') {
                  setTxt(t('stepZip'));
                  setBar(0.95);
                }
              },
            });
          }
          // apply the (possibly edited) file name, keeping the real extension
          const custom = sanitizeFilename($('#exp-name').value, base);
          const m = res.filename.match(/\.[a-z0-9]+$/i);
          const ext = m ? m[0] : '';
          res.filename = `${custom || base}${ext}`;
          result = res;
          state.lastExport = res;
          window.__lastExport = res;
          setBar(1);
          $('#exp-progress').hidden = true;
          $('#exp-form').hidden = true;
          $('#exp-result').hidden = false;
          $('#exp-done-sub').textContent = t('exportDoneSub', { pages: res.pages, size: fmtBytes(res.blob.size) });
          const shareBtn = $('#exp-share');
          shareBtn.hidden = !canShare();
        } catch (e) {
          console.error('[export]', e);
          $('#exp-progress').hidden = true;
          toast(t('exportFailed', { msg: (e && e.message) || String(e) }));
        } finally {
          working = false;
          goBtn.disabled = false;
        }
      });

      $('#exp-save').addEventListener('click', async () => {
        if (!result) return;
        try {
          await saveFile(result.blob, result.filename);
          toast(t('exportSavedTo'));
        } catch (e) {
          console.warn('[save]', e);
          toast(t('exportFailed', { msg: (e && e.message) || String(e) }));
        }
      });

      $('#exp-share').addEventListener('click', async () => {
        if (!result) return;
        try {
          const r = await shareFile(result.blob, result.filename);
          if (r && r.via !== 'cancelled') toast(t('shareOpened'));
        } catch (e) {
          console.warn('[share]', e);
          toast(t('exportFailed', { msg: (e && e.message) || String(e) }));
        }
      });

      $('#exp-again').addEventListener('click', () => {
        result = null;
        $('#exp-result').hidden = true;
        $('#exp-form').hidden = false;
        $('#exp-progress').hidden = true;
      });
    },
  });
}

/* --------------------------------------------------------- settings sheet */

function openSettingsSheet() {
  openSheet({
    title: t('settings'),
    html: `
      <div class="field">
        <span class="field-label">${escapeHtml(t('setLanguage'))}</span>
        <div class="seg seg-sm" id="set-lang">
          <button class="seg-btn ${state.settings.lang === 'auto' ? 'on' : ''}" data-val="auto">${escapeHtml(t('langAuto'))}</button>
          <button class="seg-btn ${state.settings.lang === 'zh' ? 'on' : ''}" data-val="zh">${escapeHtml(t('langZh'))}</button>
          <button class="seg-btn ${state.settings.lang === 'en' ? 'on' : ''}" data-val="en">${escapeHtml(t('langEn'))}</button>
        </div>
      </div>
      <div class="field">
        <label class="field-label" for="set-filter">${escapeHtml(t('setDefaultFilter'))}</label>
        <select class="select" id="set-filter">
          ${FILTERS.map((f) => `<option value="${f}" ${f === state.settings.defaultFilter ? 'selected' : ''}>${escapeHtml(filterName(f))}</option>`).join('')}
        </select>
      </div>
      <div class="field">
        <span class="field-label">${escapeHtml(t('setStorage'))}</span>
        <p class="hint" id="set-usage">${escapeHtml(t('loading'))}</p>
        <button class="btn btn-danger-ghost btn-block" id="set-clear">${icon('trash', 18)}<span>${escapeHtml(t('setClearAll'))}</span></button>
      </div>
      <div class="field about">
        <span class="field-label">${escapeHtml(t('setAbout'))}</span>
        <p class="hint">${escapeHtml(t('setAboutText'))}</p>
        <p class="hint version">${escapeHtml(t('appName'))} · v${APP_VERSION}</p>
      </div>`,
    mount: (sheetEl, close) => {
      const $ = (s) => sheetEl.querySelector(s);
      $('#set-lang').addEventListener('click', (e) => {
        const b = e.target.closest('.seg-btn');
        if (!b) return;
        state.settings.lang = b.dataset.val;
        saveSettings();
        applyLanguage();
        close();
        setTimeout(() => { handleRoute(); }, 30);
      });
      $('#set-filter').addEventListener('change', (e) => {
        state.settings.defaultFilter = e.target.value;
        saveSettings();
      });
      $('#set-clear').addEventListener('click', async () => {
        const ok = await confirmDialog({
          title: t('setClearConfirm'), body: t('setClearBody'), confirmLabel: t('delete'), danger: true,
        });
        if (!ok) return;
        try {
          const docs = await store.listDocs();
          for (const d of docs) await store.deleteDoc(d.id);
        } catch (e) { console.warn(e); }
        toast(t('cleared'));
        close();
        state.doc = null;
        goHome();
      });
      (async () => {
        const el = $('#set-usage');
        if (!el) return;
        try {
          if (navigator.storage && navigator.storage.estimate) {
            const est = await navigator.storage.estimate();
            if (el.isConnected) {
              el.textContent = t('setStorageUsage', { used: fmtBytes(est.usage || 0), quota: fmtBytes(est.quota || 0) });
            }
          } else if (el.isConnected) {
            el.textContent = '—';
          }
        } catch { if (el.isConnected) el.textContent = '—'; }
      })();
    },
  });
}

/* -------------------------------------------------------------- file input */

let importResolver = null;
function pickImages(multiple = true) {
  const input = document.getElementById('global-import');
  if (!input) return Promise.resolve([]);
  return new Promise((resolve) => {
    importResolver = resolve;
    input.multiple = !!multiple;
    input.value = '';
    input.click();
  });
}

function bindGlobalInput() {
  const input = document.getElementById('global-import');
  if (!input) return;
  input.addEventListener('change', () => {
    const files = Array.from(input.files || []);
    input.value = '';
    const r = importResolver;
    importResolver = null;
    if (r) r(files);
  });
}

/* ------------------------------------------------------- delegated actions */

async function onAppClick(e) {
  const el = e.target.closest('[data-act]');
  if (!el) return;
  const act = el.dataset.act;

  // ---- home
  if (act === 'home-scan') {
    state.scanCtx = null;
    state.pageIndex = 0;
    navTo('#/scan');
    return;
  }
  if (act === 'home-import') {
    const files = await pickImages(true);
    if (!files.length) return;
    state.pageIndex = 0;
    const doc = await importFiles(null, files);
    if (!doc) return;
    replaceRouteToEditor(doc.id);
    return;
  }
  if (act === 'home-lang') {
    state.settings.lang = getLang() === 'zh' ? 'en' : 'zh';
    saveSettings();
    applyLanguage();
    handleRoute();
    return;
  }
  if (act === 'home-settings') { openSettingsSheet(); return; }
  if (act === 'home-install') {
    if (deferredPrompt) {
      try { deferredPrompt.prompt(); await deferredPrompt.userChoice; } catch { /* ignore */ }
      deferredPrompt = null;
      handleRoute();
    } else {
      toast(t('installHint'));
    }
    return;
  }
  if (act === 'doc-open') {
    state.pageIndex = 0;
    state.doc = null;
    navTo(`#/doc/${encodeURIComponent(el.dataset.id)}`);
    return;
  }
  if (act === 'doc-del') {
    const id = el.dataset.id;
    const doc = state.docs.find((d) => d.id === id);
    const ok = await confirmDialog({
      title: t('deleteDocTitle'),
      body: t('deleteDocBody', { title: (doc && doc.title) || t('editorTitleDefault') }),
      confirmLabel: t('delete'), danger: true,
    });
    if (!ok) return;
    try { await store.deleteDoc(id); } catch (e2) { console.warn(e2); }
    handleRoute();
    return;
  }

  // ---- editor (all guarded while a reprocess is running)
  if (state.view === 'editor') {
    const doc = state.doc;
    if (!doc) return;
    const page = doc.pages[state.pageIndex];
    if (act === 'editor-back') { state.doc = null; goHome(); return; }
    if (act === 'editor-export') { if (state.busy) return; openExportSheet(); return; }
    if (act === 'zoom-reset') { if (previewZoomReset) previewZoomReset(); return; }
    if (act === 'editor-rename') {
      const v = await promptDialog({ title: t('rename'), value: doc.title || '', placeholder: t('editorTitleDefault'), confirmLabel: t('save') });
      if (v && v !== doc.title) {
        doc.title = v;
        try { await store.putDoc(doc); } catch (e2) { console.warn(e2); }
        refreshEditor();
      }
      return;
    }
    if (act === 'editor-select') {
      const i = parseInt(el.dataset.index, 10);
      if (Number.isFinite(i) && i !== state.pageIndex && doc.pages[i]) {
        state.pageIndex = i;
        refreshEditor();
      }
      return;
    }
    if (act === 'editor-add') { openAddPageSheet(); return; }
    if (!page) return;
    if (act === 'editor-filter') {
      const f = el.dataset.filter;
      if (!f || f === page.filter) return;
      page.filter = f;
      reprocessCurrent();
      return;
    }
    if (act === 'editor-rotate') {
      page.rotation = ((page.rotation || 0) + 1) % 4;
      reprocessCurrent();
      return;
    }
    if (act === 'editor-autocrop') {
      const turnOn = !(page.autoCrop !== false);
      if (turnOn && (!page.corners || page.corners.length !== 4)) {
        // No corners stored yet: look for the page edges on the original now.
        setReprocessing(true);
        await nextFrame();
        let det = null;
        try {
          const orig = await store.getBlob(store.blobKey(doc.id, page.id, 'orig'));
          if (orig) det = await detectPageCorners(page, orig);
        } catch (e) { console.warn('[detect]', e); }
        setReprocessing(false);
        if (det && det.confidence > 0.25 && det.source && det.source !== 'full') {
          page.corners = det.quad.map((p) => ({ x: Math.round(p.x), y: Math.round(p.y) }));
          page.detected = true;
          page.autoCrop = true;
          page.cornersManual = false;
          page.cropSource = 'still';
          page.cropSuspect = !!det.marginal;
          page.cropGuardReasons = [];
        } else {
          toast(t('editorNoDetect'));
          return;
        }
      } else {
        page.autoCrop = turnOn;
      }
      reprocessCurrent();
      return;
    }
    if (act === 'editor-textcrop') {
      if (paperLocked(page)) {
        toast(t('paperIgnoresTextCrop', { name: paperName(page.paperSize) }));
        return;
      }
      page.textCrop = !(page.textCrop !== false);
      reprocessCurrent();
      return;
    }
    if (act === 'editor-paper') { openPaperSheet(); return; }
    if (act === 'editor-deskew') {
      page.autoDeskew = !(page.autoDeskew !== false);
      reprocessCurrent();
      return;
    }
    if (act === 'editor-border') {
      page.trimBorder = !(page.trimBorder !== false);
      reprocessCurrent();
      return;
    }
    if (act === 'editor-delete') { await deleteCurrentPage(); return; }
    if (act === 'editor-crop') {
      try { history.pushState({ fromEditor: true }, '', `#/doc/${encodeURIComponent(doc.id)}/crop/${state.pageIndex}`); } catch { /* ignore */ }
      handleRoute();
      return;
    }
  }
}

/* ---------------------------------------------------------------- PWA glue */

function isStandalone() {
  try {
    return (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || window.navigator.standalone === true;
  } catch { return false; }
}
function isIOS() {
  return /iphone|ipad|ipod/i.test(navigator.userAgent || '');
}

function showUpdateBanner() {
  if (document.getElementById('update-banner')) return;
  const b = document.createElement('button');
  b.id = 'update-banner';
  b.className = 'update-banner';
  b.type = 'button';
  b.textContent = t('updateReady');
  b.addEventListener('click', () => location.reload());
  document.body.appendChild(b);
}

function setupPwa() {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredPrompt = e;
    if (state.view === 'home') handleRoute();
  });
  window.addEventListener('appinstalled', () => {
    deferredPrompt = null;
    if (state.view === 'home') handleRoute();
  });
  const secure = location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1' || location.hostname === 'appassets.androidplatform.net';
  // The Android app serves bundled assets locally — no service worker needed there.
  if ('serviceWorker' in navigator && secure && !androidBridge()) {
    const hadController = !!(navigator.serviceWorker && navigator.serviceWorker.controller);
    let updateShown = false;
    // A new service worker took over: refresh on the home screen (nothing to
    // lose), otherwise show a one-tap banner so an in-progress scan is safe.
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController || updateShown) return;
      updateShown = true;
      if (state.view === 'home' && !(state.scanDoc && state.scanDoc.pages && state.scanDoc.pages.length)) location.reload();
      else showUpdateBanner();
    });
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').then((reg) => {
        const check = () => { try { reg.update(); } catch { /* ignore */ } };
        check();
        document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); });
      }).catch((e) => console.warn('[sw]', e));
    });
    window.addEventListener('online', () => {
      navigator.serviceWorker.getRegistration && navigator.serviceWorker.getRegistration()
        .then((reg) => { if (reg) { try { reg.update(); } catch { /* ignore */ } } }).catch(() => {});
    });
  }
}

/* ------------------------------------------------------------- Android back */

function handleBack() {
  const modalRoot = document.getElementById('modal-root');
  if (modalRoot) {
    const dialogs = modalRoot.querySelectorAll('.dialog-backdrop');
    if (dialogs.length) {
      const d = dialogs[dialogs.length - 1];
      const cancel = d.querySelector('[data-act=cancel]');
      if (cancel) cancel.click(); else d.remove();
      return true;
    }
    const sheets = modalRoot.querySelectorAll('.sheet-backdrop');
    if (sheets.length) {
      const s = sheets[sheets.length - 1];
      const btn = s.querySelector('.sheet-close');
      if (btn) btn.click(); else s.click();
      return true;
    }
  }
  const route = parseHash();
  if (route.name === 'home') return false;
  if (route.name === 'scan') {
    // keep already captured pages: behaves like the close button
    const d = state.scanDoc;
    state.scanCtx = null;
    state.scanDoc = null;
    if (d && d.pages.length > 0) replaceRouteToEditor(d.id);
    else goHome();
    return true;
  }
  if (route.name === 'crop' && history.state && history.state.fromEditor) { history.back(); return true; }
  if (history.length > 1) {
    history.back();
    // If the hash did not change (e.g. duplicate entry), fall back to home.
    setTimeout(() => { if (parseHash().name !== 'home' && state.view !== 'scan') { /* stay */ } }, 120);
    return true;
  }
  goHome();
  return true;
}

/* --------------------------------------------------------------------- init */

function init() {
  loadSettings();
  applyLanguage();
  bindGlobalInput();
  const root = appRoot();
  root.addEventListener('click', onAppClick);
  window.addEventListener('hashchange', () => { handleRoute(); });
  window.addEventListener('popstate', () => {
    // Android WebView / browsers fire popstate on back; hashchange covers hash
    // changes, popstate handles duplicate-entry cases where the hash is equal.
  });
  window.__handleBack = handleBack;
  setupPwa();
  handleRoute();
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
else init();

// Expose a few internals for automated tests / debugging (non-breaking).
window.__ds = {
  state,
  version: APP_VERSION,
  getLang,
};