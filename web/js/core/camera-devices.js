/**
 * Camera device enumeration helpers. Browsers/WebViews differ widely in how
 * they label physical lenses; these helpers only apply conservative ordering
 * and filtering, never assume an unlabelled device is ultra-wide.
 */

const FRONT_RE = /front|user|selfie|前置|前摄/i;
const WIDE_RE = /ultra[\s-]?wide|wide[\s-]?angle|\buw\b|超广角|广角/i;

export function isLikelyFrontLabel(label = '') {
  return FRONT_RE.test(String(label || ''));
}

export function hasWideLabel(label = '') {
  return WIDE_RE.test(String(label || ''));
}

/**
 * Rank other video-input devices for ultra-wide probing.
 * Labelled rear/wide devices come first; labelled front cameras are excluded.
 * Unlabelled devices are retained because some Android WebViews expose no
 * labels at all and may still include an extra rear camera.
 * @param {Array<{kind?:string,deviceId?:string,label?:string}>} devices
 * @param {string} [currentId]
 * @returns {Array<object>}
 */
export function rankLensCandidates(devices, currentId = '') {
  if (!Array.isArray(devices)) return [];
  return devices
    .filter((d) => d && d.kind === 'videoinput' && d.deviceId && d.deviceId !== currentId)
    .filter((d) => {
      const label = String(d.label || '');
      // Empty labels cannot be classified; keep them for FOV probing.
      return !label || !isLikelyFrontLabel(label);
    })
    .map((d) => ({ d, wide: hasWideLabel(d.label) }))
    .sort((a, b) => Number(b.wide) - Number(a.wide))
    .map((x) => x.d);
}
