/**
 * Camera zoom stop planning — pure helpers so the rules can be unit-tested.
 *
 * Rule set:
 *  - Hardware zoom capability `{min, max, step}` (MediaTrackCapabilities.zoom):
 *      candidates 0.5 / 1 / 2 / 3 / 5 clipped to [min, max]; a sub-1× minimum
 *      (e.g. 0.5× ultra-wide reported by the camera HAL) is always offered as
 *      its own stop; 1× is always present when in range; pinch may exceed the
 *      last stop up to MAX_ZOOM.
 *  - No hardware zoom → digital stops 1 / 2 / 3 / 5.
 *  - A separately discovered ultra-wide lens adds a 0.5× stop to either list.
 */
export const MAX_ZOOM = 5;
export const DIGITAL_STOPS = [1, 2, 3, 5];
export const CANDIDATE_STOPS = [0.5, 1, 2, 3, 5];

/**
 * @param {{min:number,max:number,step?:number}|null} zr hardware zoom range
 * @param {boolean} hasWide whether a separate ultra-wide rear lens was found
 */
export function buildZoomStops(zr, hasWide = false) {
  const wideStop = hasWide ? [0.5] : [];
  if (zr && typeof zr.min === 'number' && typeof zr.max === 'number' && zr.max >= 1.15) {
    let stops = CANDIDATE_STOPS.filter((v) => v >= zr.min - 0.01 && v <= zr.max + 0.01);
    if (zr.min < 0.95) {
      const m = Math.round(zr.min * 10) / 10;
      if (m > 0.2 && !stops.some((v) => Math.abs(v - m) < 0.08)) stops.push(m);
    }
    if (zr.min <= 1.01 && zr.max >= 0.99 && !stops.some((v) => Math.abs(v - 1) < 0.06)) stops.push(1);
    if (stops.length < 2) {
      stops = [
        Math.max(zr.min, Math.min(1, zr.max)),
        Number(Math.min(MAX_ZOOM, Math.max(1, zr.max)).toFixed(1)),
      ];
    }
    if (wideStop.length && !stops.some((v) => v < 0.6)) stops.push(0.5);
    return {
      mode: 'hw',
      stops: Array.from(new Set(stops.map((v) => +v.toFixed(2)))).sort((a, b) => a - b),
      zoomMax: Math.min(MAX_ZOOM, Math.max(1, zr.max)),
      zoomMin: Math.min(1, zr.min),
      hwZoom: { min: zr.min, max: zr.max, step: zr.step || 0.1 },
    };
  }
  return {
    mode: 'digital',
    stops: wideStop.concat(DIGITAL_STOPS),
    zoomMax: MAX_ZOOM,
    zoomMin: 1,
    hwZoom: null,
  };
}
