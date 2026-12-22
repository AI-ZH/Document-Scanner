/**
 * Tiny i18n helper — Chinese (zh) / English (en), switchable at runtime.
 * Language preference is stored in localStorage ("ds.lang": "zh" | "en" | "auto").
 */
const STRINGS = {
  // App / general
  appName: ['Document Scanner', 'Document Scanner'],
  tagline: ['本地处理 · 离线 · 双层 PDF', 'On-device · searchable PDF'],
  langSwitchTip: ['切换界面语言（中文 / English）', 'Switch interface language (中文 / English)'],
  ok: ['确定', 'OK'],
  cancel: ['取消', 'Cancel'],
  close: ['关闭', 'Close'],
  done: ['完成', 'Done'],
  back: ['返回', 'Back'],
  delete: ['删除', 'Delete'],
  rename: ['重命名', 'Rename'],
  save: ['保存', 'Save'],
  retry: ['重试', 'Retry'],
  loading: ['加载中…', 'Loading…'],
  language: ['语言', 'Language'],
  langZh: ['简体中文', '简体中文'],
  langEn: ['English', 'English'],
  langAuto: ['跟随系统', 'System default'],

  // Home
  homeScanTitle: ['扫描文档', 'Scan a document'],
  homeScanSub: ['自动识别边缘 · 自动纠偏 · 多页合并 · OCR 双层 PDF', 'Auto edge detection · straighten · multi-page · searchable PDF'],
  startScan: ['开始扫描', 'Start scanning'],
  importImages: ['导入图片', 'Import images'],
  recent: ['最近文档', 'Recent documents'],
  recentEmpty: ['还没有文档', 'No documents yet'],
  recentEmptySub: ['点一下“开始扫描”，或从相册导入图片开始', 'Tap “Start scanning” or import images from your gallery'],
  pageCount: ['{n} 页', '{n} page|{n} pages'],
  installApp: ['安装到手机桌面', 'Install app'],
  installHint: ['像原生应用一样全屏使用，离线可用', 'Use it full-screen like a native app, works offline'],
  offlineBadge: ['所有处理均在本机完成，不上传任何图片', 'Everything is processed on your device — nothing is uploaded'],
  deleteDocTitle: ['删除文档？', 'Delete document?'],
  deleteDocBody: ['“{title}”及其所有页面将从本机删除，无法恢复。', '“{title}” and all of its pages will be removed from this device.'],

  // Camera
  camTitle: ['扫描', 'Scan'],
  camPointHint: ['将文档放入取景框', 'Point the camera at a document'],
  camSearching: ['正在寻找文档边缘…', 'Looking for document edges…'],
  camDetected: ['已识别文档边缘', 'Document detected'],
  camEdgeUnstable: ['边缘不稳定，正在重试…', 'Unstable edges, retrying…'],
  camHoldStill: ['保持稳定，自动拍摄…', 'Hold still, capturing…'],
  camAutoOn: ['自动拍摄：开', 'Auto-capture: on'],
  camAutoOff: ['自动拍摄：关', 'Auto-capture: off'],
  camFlash: ['闪光灯', 'Flash'],
  camDoneN: ['完成（{n}）', 'Done ({n})'],
  camProcessing: ['处理中…', 'Processing…'],
  camPermission: ['无法使用相机', 'Camera unavailable'],
  camPermissionSub: ['请在浏览器设置中允许使用相机，或改用系统相机/相册导入。', 'Allow camera access in your browser settings, or use the system camera / gallery instead.'],
  camSystemCamera: ['调用系统相机拍照', 'Take photo with system camera'],
  camSystemShort: ['系统相机', 'System cam'],
  camChooseGallery: ['从相册选择', 'Choose from gallery'],
  camNoPages: ['至少扫描 1 页', 'Scan at least one page'],
  camBatchHint: ['连续拍摄多页后点“完成”，自动合并为一个文档', 'Capture several pages, then tap Done to combine them into one document'],
  camAutoCrop: ['自动裁边', 'Auto crop'],
  camAutoCropOff: ['自动裁边已关闭 · 整页拍摄', 'Auto crop off · full frame'],
  camFilterOriginal: ['原图', 'Original'],
  camFilterAuto: ['增强', 'Enhance'],
  camFilterBw: ['黑白', 'B&W'],
  camZoom: ['变焦', 'Zoom'],
  camZoomSlider: ['无级变焦滑杆', 'Continuous zoom slider'],
  updateReady: ['新版本已就绪，点击刷新', 'New version ready — tap to refresh'],

  // Editor
  editorTitleDefault: ['未命名扫描', 'Untitled scan'],
  editorPages: ['第 {i} / {n} 页', 'Page {i} of {n}'],
  editorAdjust: ['调整', 'Adjust'],
  editorRotate: ['旋转', 'Rotate'],
  zoomReset: ['复原', 'Fit'],
  zoomHint: ['双击或双指放大查看', 'Double-tap or pinch to zoom'],
  editorDeletePage: ['删页', 'Remove'],
  editorDeskew: ['自动纠偏', 'Auto-straighten'],
  editorBorder: ['黑边处理', 'Edge cleanup'],
  editorAutoCrop: ['自动裁边', 'Auto crop'],
  editorTextCrop: ['文本裁切', 'Text crop'],
  editorTextCropHint: ['按文字内容裁去四周空白边距', 'Trim blank margins around the text content'],
  editorPaper: ['纸张', 'Paper'],
  editorPaperHint: ['按标准纸张尺寸输出整页（自动识别或手动指定）', 'Output the full sheet at a standard paper size (auto-detected or picked manually)'],
  paperSheetTitle: ['纸张尺寸', 'Paper size'],
  paperAuto: ['自动识别', 'Auto detect'],
  paperAutoSub: ['根据检测到的纸张比例匹配 A4 / Letter / Legal', 'Match A4 / Letter / Legal from the detected page shape'],
  paperNone: ['原始比例', 'Original ratio'],
  paperNoneSub: ['保留裁剪后的实际宽高比，不做纸张吸附', 'Keep the cropped aspect ratio — no paper snapping'],
  paperPickedSub: ['{w}×{h} mm · 整页输出，DPI 取整', '{w}×{h} mm · full sheet, round DPI'],
  paperIgnoresTextCrop: ['已按 {name} 整页输出，文本裁切不生效；要按文字裁边请选择「原始比例」', 'Output is a full {name} sheet, so text crop is off — pick “Original ratio” to trim to text'],
  importing: ['正在导入第 {i}/{n} 张…', 'Importing image {i} of {n}…'],
  editorAddPage: ['添加', 'Add'],
  editorAddScan: ['继续扫描', 'Scan more pages'],
  editorAddImport: ['导入图片', 'Import images'],
  editorDeleteConfirm: ['删除这一页？', 'Remove this page?'],
  editorDeleteLast: ['这是最后一页，删除后整个文档将被移除。', 'This is the only page left — the whole document will be removed.'],
  editorExport: ['导出', 'Export'],
  editorFilter: ['滤镜', 'Filter'],
  editorReprocess: ['重新处理', 'Reprocess'],
  editorNoPage: ['暂无页面', 'No pages'],
  editorSaving: ['保存中…', 'Saving…'],
  editorAnalyzing: ['智能识别边缘…', 'Detecting edges…'],
  editorDetectedCorners: ['已自动识别边缘，可拖动四角微调', 'Edges detected — drag the corners to fine-tune'],
  editorNoDetect: ['未识别到明显边缘，请手动拖动四角', 'No clear edges found — drag the corners manually'],
  editorCropReviewTitle: ['建议手动确认裁边', 'Review crop edges'],
  editorCropSuspect: ['自动边缘可能偏移，点此拖动四角校正', 'The auto border may be off. Tap to adjust the corners.'],
  editorCropMissing: ['未可靠识别纸张边缘，当前保留完整照片；点此手动裁边', 'No reliable border found, so the full photo was kept. Tap to crop manually.'],

  // Filters
  filters: {
    original: ['原图', 'Original'],
    auto: ['智能增强', 'Auto'],
    color: ['鲜艳色彩', 'Color'],
    gray: ['灰度', 'Grayscale'],
    bw: ['黑白', 'B&W'],
  },
  filterDescs: {
    original: ['仅透视校正，不做增强', 'Perspective fix only, no enhancement'],
    auto: ['去阴影、白底增亮，适合大多数纸张', 'Removes shadows, whitens paper — best all-rounder'],
    color: ['增强色彩与饱和度，适合印章、彩色图表', 'Richer colours for stamps, charts and photos'],
    gray: ['去除色彩，文字更清晰，体积更小', 'Clean grayscale text, smaller files'],
    bw: ['自适应二值化并去噪点，锐利如印刷', 'Adaptive binarization with despeckling'],
  },
  stageWarp: ['透视校正…', 'Correcting perspective…'],
  stageTrim: ['去除黑边…', 'Cleaning borders…'],
  stageEnhance: ['增强画质…', 'Enhancing image…'],
  stageDeskew: ['自动纠偏…', 'Straightening…'],
  stageBinarize: ['二值化…', 'Binarizing…'],
  stageScale: ['缩放至 300 DPI…', 'Scaling to 300 DPI…'],
  stageContent: ['裁去空白边距…', 'Trimming blank margins…'],

  // Crop editor
  cropTitle: ['调整边缘', 'Adjust edges'],
  cropAuto: ['自动识别', 'Auto detect'],
  cropReset: ['全图', 'Reset'],
  cropApply: ['应用', 'Apply'],
  cropRotate: ['旋转', 'Rotate'],
  cropHint: ['拖动四个角点对齐纸张边缘', 'Drag the four corners to the paper edges'],
  cropApplying: ['正在应用…', 'Applying…'],

  // Export
  exportTitle: ['导出', 'Export'],
  exportPdf: ['PDF', 'PDF'],
  exportImages: ['图片', 'Images'],
  exportOcrToggle: ['OCR 文字层（双层 PDF）', 'OCR text layer (searchable PDF)'],
  exportOcrSub: ['在页面图片上叠加不可见文字层，可搜索、可复制、可选中', 'Adds an invisible text layer above the page image — searchable, selectable, copyable'],
  exportOcrLang: ['识别语言', 'OCR language'],
  ocrLangBoth: ['中文 + English', 'Chinese + English'],
  ocrLangEn: ['English', 'English'],
  ocrLangZh: ['简体中文', '简体中文'],
  exportPageSize: ['页面尺寸', 'Page size'],
  sizeFit: ['适应图片', 'Fit to image'],
  sizeA4: ['A4', 'A4'],
  sizeLetter: ['Letter', 'Letter'],
  exportQuality: ['输出质量', 'Quality'],
  qualityStd: ['标准', 'Standard'],
  qualityHigh: ['高清', 'High'],
  exportImageFormat: ['图片格式', 'Image format'],
  exportScope: ['导出范围', 'Pages'],
  scopeAll: ['全部页面（ZIP）', 'All pages (ZIP)'],
  scopeCurrent: ['仅当前页', 'Current page only'],
  exportFilename: ['文件名', 'File name'],
  exportBtnPdf: ['导出 PDF', 'Export PDF'],
  exportBtnImages: ['导出图片', 'Export images'],
  exporting: ['导出中…', 'Exporting…'],
  stepPrepare: ['准备页面 {i}/{n}…', 'Preparing page {i}/{n}…'],
  stepOcr: ['正在识别第 {i}/{n} 页 · {p}%', 'Recognizing page {i}/{n} · {p}%'],
  stepBuild: ['正在生成 PDF…', 'Building PDF…'],
  stepZip: ['正在打包图片…', 'Packaging images…'],
  exportDone: ['导出完成', 'Export complete'],
  exportDoneSub: ['{pages} 页 · {size}', '{pages} pages · {size}'],
  exportSavedTo: ['已保存到“下载”文件夹', 'Saved to your Downloads folder'],
  exportSaveAgain: ['再次保存', 'Save again'],
  exportShare: ['分享', 'Share'],
  exportNew: ['继续导出', 'Export more'],
  exportFailed: ['导出失败：{msg}', 'Export failed: {msg}'],
  exportOcrNote: ['首次识别需要加载约 2–4 秒引擎，之后每页约 3–10 秒', 'First run loads the OCR engine (2–4 s), then about 3–10 s per page'],
  shareOpened: ['已打开系统分享', 'Share sheet opened'],

  // Settings
  settings: ['设置', 'Settings'],
  setLanguage: ['界面语言', 'Interface language'],
  setDefaultFilter: ['默认滤镜', 'Default filter'],
  setStorage: ['本地存储', 'Local storage'],
  setStorageUsage: ['已用 {used}（可用约 {quota}）', 'Using {used} of about {quota}'],
  setClearAll: ['清空全部文档', 'Delete all documents'],
  setClearConfirm: ['清空全部文档？', 'Delete all documents?'],
  setClearBody: ['所有已保存的扫描文档都会从本机删除。', 'Every saved scan will be removed from this device.'],
  setAbout: ['关于', 'About'],
  setAboutText: ['Document Scanner 是一款本地优先的文档扫描工具：边缘检测、透视校正、自动纠偏、自动增强、OCR 双层 PDF，全部在浏览器/手机本地完成，无需服务器。', 'Document Scanner is a local-first scanning tool: edge detection, perspective correction, auto-straightening, automatic enhancement and searchable OCR PDFs — all on your device, no server involved.'],
  setAppearance: ['外观', 'Appearance'],
  cleared: ['已清空', 'All data cleared'],

  // Misc
  fileTooLarge: ['图片过大，已自动压缩到 3600 像素以内', 'Large image was downscaled to 3600 px'],
  errDecode: ['无法读取这张图片', 'Could not read this image'],
  errNoCamera: ['没有可用的相机', 'No camera available'],
  errProcessing: ['处理失败：{msg}', 'Processing failed: {msg}'],
  page: ['页', 'page'],
  pages: ['页', 'pages'],
  dpiLabel: ['{w}×{h} · {dpi} DPI', '{w}×{h} · {dpi} DPI'],
};

let current = 'en';

export function resolveLang(pref) {
  if (pref === 'zh' || pref === 'en') return pref;
  const nav = (typeof navigator !== 'undefined' && (navigator.language || 'en')).toLowerCase();
  return nav.startsWith('zh') ? 'zh' : 'en';
}

export function setLang(lang) {
  current = lang === 'zh' ? 'zh' : 'en';
  if (typeof document !== 'undefined') document.documentElement.lang = current === 'zh' ? 'zh-CN' : 'en';
}

export function getLang() {
  return current;
}

export function t(key, vars) {
  const entry = STRINGS[key];
  if (!entry) return key;
  const idx = current === 'zh' ? 0 : 1;
  let s = entry[idx];
  if (vars) {
    // Plural support for entries like "1 page|5 pages"
    if (s.includes('|')) {
      const parts = s.split('|');
      const n = vars.n ?? 0;
      s = n === 1 ? parts[0] : parts[parts.length - 1];
    }
    s = s.replace(/\{(\w+)\}/g, (_, k) => (vars[k] !== undefined ? String(vars[k]) : `{${k}}`));
  }
  return s;
}

export function filterName(f) {
  const e = STRINGS.filters[f];
  return e ? e[current === 'zh' ? 0 : 1] : f;
}
export function filterDesc(f) {
  const e = STRINGS.filterDescs[f];
  return e ? e[current === 'zh' ? 0 : 1] : '';
}