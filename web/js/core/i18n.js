/**
 * Tiny i18n helper — Chinese (zh) / English (en), switchable at runtime.
 * Language preference is stored in localStorage ("ds.lang": "zh" | "en" | "auto").
 */
export const STRINGS = {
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
  editorAutoOrient: ['自动方向', 'Auto orient'],
  editorAutoOrientHint: ['自动判断页面方向（横置 / 倒置）并旋转到正向', 'Detect sideways or upside-down pages and turn them upright'],
  autoOrientApplied: ['已自动摆正页面方向', 'Page turned upright'],
  autoOrientUpright: ['页面方向已正，无需旋转', 'Orientation looks correct — no turn needed'],
  autoOrientUncertain: ['未能确定页面方向，请手动点「旋转」调整', 'Could not determine the orientation — rotate manually'],
  autoOrientOff: ['已恢复原始方向', 'Original orientation restored'],
  origRemovedOrient: ['原图已清理，无法重新检测页面方向', 'Original was cleaned, so orientation cannot be re-detected'],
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
  cropRatio: ['比例', 'Ratio'],
  cropRatioFree: ['自由', 'Free'],
  cropRatioHint: ['已锁定比例，拖动角点等比缩放', 'Ratio locked: drag corners to scale'],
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
  exportOcrNote: ['引擎会在后台预热，每页约 3–10 秒；短文档也可选“仅英文”提速', 'Engine warms up in the background, then ~3–10 s per page; English-only is faster for Latin text'],
  shareOpened: ['已打开系统分享', 'Share sheet opened'],

  // Settings
  settings: ['设置', 'Settings'],
  setLanguage: ['界面语言', 'Interface language'],
  setDefaultFilter: ['默认滤镜', 'Default filter'],
  setAutoOrient: ['自动判断页面方向', 'Auto-detect page orientation'],
  setAutoOrientSub: ['扫描或导入时自动识别横置、倒置的页面并旋转到正向；也可在编辑页对单页开关。', 'Turn sideways or upside-down pages upright automatically on scan / import; can also be toggled per page in the editor.'],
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

  // Search, undo, batch, pages organisation
  searchPlaceholder: ['搜索文档标题或 OCR 文字…', 'Search titles or OCR text…'],
  searchClear: ['清除搜索', 'Clear search'],
  searchNoMatch: ['没有匹配的文档', 'No matching documents'],
  searchNoMatchSub: ['换个关键词试试；导出过 OCR 的文档可按正文内容搜索', 'Try another keyword. Text is searchable after an OCR export.'],
  matchOcr: ['正文命中', 'OCR match'],
  undo: ['撤销', 'Undo'],
  deletedPageToast: ['已删除 {n} 页', 'Deleted {n} page|Deleted {n} pages'],
  deletedDocToast: ['已删除文档', 'Document deleted'],
  pagesMovedToast: ['已移动 {n} 页', 'Moved {n} pages'],
  lowDpiWarn: ['分辨率偏低', 'Low resolution'],
  dpiBoostActive: ['已放大标准尺寸', 'Boosted size'],
  dpiBoostTitle: ['放大到标准打印尺寸？', 'Upscale to standard print size?'],
  dpiBoostBody: ['将该页插值放大到 200 DPI 标准网格（A4 长边 2339 像素）并轻度锐化，便于打印。插值不会增加原图没有的真实细节。', 'Upscales this page to the 200 DPI grid (2339 px A4 long edge) with light sharpening for printing. Interpolation does not add new detail.'],
  editorMoreBatch: ['批量处理', 'Batch'],
  selectPages: ['选择/排序', 'Select'],
  exitSelect: ['完成', 'Done'],
  selectAll: ['全选', 'All'],
  selectedCount: ['已选 {n} 页', '{n} selected'],
  moveEarly: ['前移', 'Earlier'],
  moveLate: ['后移', 'Later'],
  moveToDoc: ['移到文档…', 'Move to doc…'],
  moveToDocTitle: ['移动所选页面到…', 'Move selected pages to'],
  moveToNewDoc: ['新建文档', 'New document'],
  sortDragHint: ['拖动可排序', 'Drag to sort'],
  deleteMultiBody: ['删除选中的 {n} 页？删除后可在底部提示条中撤销。', 'Delete the {n} selected pages? You can undo from the toast.'],
  ocrOfflineCachedShort: ['离线组件已缓存', 'Offline models cached'],
  batchTitle: ['批量应用到全部页面', 'Apply to all pages'],
  batchRotateAll: ['全部顺时针旋转 90°', 'Rotate all 90° clockwise'],
  batchFilterAll: ['全部应用当前滤镜（{name}）', 'Apply current filter to all ({name})'],
  batchPaperAll: ['全部应用当前纸张（{name}）', 'Apply current paper to all ({name})'],
  batchRunning: ['正在批量处理第 {i}/{n} 页…', 'Processing page {i}/{n} in batch…'],
  batchDone: ['已批量更新 {n} 页', 'Updated {n} pages'],
  selectHint: ['点按选择 · 长按拖动排序 · 左右滑动浏览', 'Tap to select · long-press to drag-sort · swipe to scroll'],
  deselectAll: ['取消全选', 'Select none'],
  batchMore: ['批量…', 'Batch…'],
  batchConfirmTitle: ['批量操作', 'Batch action'],
  batchConfirmBody: ['将对{scope}应用「{op}」，处理可能需要一点时间。', 'Apply “{op}” to {scope}? Processing may take a moment.'],
  batchScopeLabel: ['应用范围', 'Apply to'],
  batchScopeSelected: ['所选的 {n} 页', '{n} selected'],
  batchScopeAll: ['全部 {n} 页', 'all {n} pages'],
  batchSectionRotate: ['旋转', 'Rotate'],
  batchRotateCw: ['顺时针旋转 90°', 'Rotate 90° clockwise'],
  batchRotateCcw: ['逆时针旋转 90°', 'Rotate 90° counter-clockwise'],
  batchSectionCrop: ['裁边与裁切', 'Crop & trim'],
  batchAutoCropOff: ['关闭自动裁边', 'Turn auto crop off'],
  batchAutoCropOffSub: ['保留完整照片，不再按纸张边缘裁剪', 'Keep the full photo without paper-edge cropping'],
  batchAutoCropOn: ['开启自动裁边', 'Turn auto crop on'],
  batchAutoCropOnSub: ['按纸张边缘重新裁剪（无裁剪框的页会重新检测边缘）', 'Crop to paper edges again (pages without corners are re-detected)'],
  batchTextCropOff: ['关闭文本裁切', 'Turn text crop off'],
  batchTextCropOffSub: ['保留整页空白边距，不再按文字块裁边', 'Keep the full sheet with its margins'],
  batchTextCropOn: ['开启文本裁切', 'Turn text crop on'],
  batchTextCropOnSub: ['按文字内容裁去四周空白边距', 'Trim blank margins around the text'],
  batchSectionOther: ['处理与增强', 'Processing & enhance'],
  batchOrientRedetect: ['重新检测页面方向', 'Re-detect page orientation'],
  batchOrientRedetectSub: ['自动摆正横置或倒置的页面（需保留原图）', 'Turn sideways / upside-down pages upright (needs originals)'],
  batchOrientDone: ['已检测 {n} 页方向，摆正 {m} 页', 'Checked {n} pages, turned {m} upright'],
  batchOrientUnsure: ['其中 {n} 页无法判断方向，可手动旋转', '{n} page(s) could not be judged — rotate manually'],
  batchDeskewOff: ['关闭自动纠偏', 'Turn auto-straighten off'],
  batchDeskewOn: ['开启自动纠偏', 'Turn auto-straighten on'],
  batchBorderOff: ['关闭黑边处理', 'Turn edge cleanup off'],
  batchBorderOn: ['开启黑边处理', 'Turn edge cleanup on'],
  batchFilterRow: ['应用当前页滤镜（{name}）', 'Apply current page filter ({name})'],
  batchPaperRow: ['应用当前页纸张（{name}）', 'Apply current page paper ({name})'],
  batchNoChange: ['所选页面无需改动', 'Nothing to change on the selected pages'],
  batchSkippedNoOrig: ['已跳过 {n} 页（原图已清理）', 'Skipped {n} pages (originals cleaned)'],
  bgWorking: ['后台处理页面 {d}/{n}', 'Processing in background {d}/{n}'],
  wpProcess: ['正在处理页面 {d}/{n}', 'Processing page {d}/{n}'],
  wpBatch: ['正在批量处理 {d}/{n} 页', 'Batch processing {d}/{n} pages'],
  wpOrient: ['正在检测页面方向 {d}/{n}', 'Checking page orientation {d}/{n}'],
  wpElapsed: ['已用 {t}', '{t} elapsed'],
  wpEta: ['预计还需约 {t}', 'about {t} left'],
  wpEtaEstimating: ['正在估算剩余时间…', 'Estimating time left…'],
  wpAlmost: ['即将完成', 'Almost done'],
  wpSecs: ['{s} 秒', '{s}s'],
  wpMins: ['{m} 分 {s} 秒', '{m}m {s}s'],
  origRemovedCrop: ['原图已清理以节省空间，无法再调整裁剪框（查看、导出、OCR 不受影响）', 'Original cleaned to save space — re-cropping unavailable (view, export and OCR still work)'],
  origRemovedAutoCrop: ['原图已清理，无法重新识别纸张边缘', 'Original was cleaned, so paper edges cannot be re-detected'],
  noMoveTargets: ['暂无其他文档可移入', 'No other documents to move into'],

  // Storage management & offline OCR & memory warning
  docStorageTitle: ['各文档空间占用', 'Storage per document'],
  docOrigCleaned: ['原图已清理', 'Originals cleaned'],
  cleanOrigBtn: ['清原图', 'Clean orig'],
  cleanOrigDone: ['已释放 {size}', 'Freed {size}'],
  cleanOrigTitle: ['清理《{title}》的原图？', 'Clean originals of “{title}”?'],
  cleanOrigBody: ['将删除已处理页面的原图，释放约 {size}。扫描结果仍保留用于查看、导出 PDF、OCR 和改滤镜；但不能重新裁剪或自动找边，已转灰度/黑白的页也无法恢复彩色滤镜。', 'Removes stored originals and frees about {size}. Scanned pages remain for viewing, PDF export, OCR and filter changes, but re-cropping is disabled and colour lost to B&W/gray cannot be restored.'],
  cleanOrigConfirm: ['确认清理', 'Clean originals'],
  setOcrOffline: ['离线 OCR 识别组件', 'Offline OCR engine'],
  setOcrOfflineSub: ['网页版首次使用 OCR 后自动缓存模型，后续换版本不再重下（约 11.7 MB）。也可提前点下面按钮下载。安卓安装包已内置。', 'Web app caches OCR models after first use and keeps them across updates (~11.7 MB). You can also pre-download below. Bundled inside the Android APK.'],
  ocrOfflineBtn: ['下载离线识别组件', 'Download offline OCR models'],
  ocrOfflineProgress: ['下载离线组件 {p}%', 'Downloading OCR models {p}%'],
  ocrOfflineDone: ['离线识别组件已就绪，断网也能 OCR', 'Offline OCR models ready — works offline'],
  memoryStoreWarn: ['当前浏览器无法使用 IndexedDB（可能是隐私模式），扫描只存在内存里，刷新即丢失，请及时导出！', 'IndexedDB is unavailable (private mode?): scans are kept in memory only and will be lost on refresh. Export promptly!'],
  exportWaitProcess: ['正在完成剩余页面的处理…', 'Finishing remaining pages before export…'],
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