// SPDX-License-Identifier: AGPL-3.0-only
//
// The sums two fingers on a map share (#1813): how far apart they are, where
// their middle is, and the scale that distance asks for. Topography.svelte
// (zones) and City.svelte each keep their own camera and use these.

export interface PinchPoint {
  x: number
  y: number
}

/** How far apart two fingers are, in client pixels. */
export function pinchDistance(a: PinchPoint, b: PinchPoint): number {
  return Math.hypot(a.x - b.x, a.y - b.y)
}

/** The point halfway between two fingers. */
export function pinchMiddle(a: PinchPoint, b: PinchPoint): PinchPoint {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
}

/**
 * The scale a pinch asks for: `start` times the ratio of the fingers' distance
 * now (`d`) to their distance when the second one landed (`d0`), held within
 * [min, max]. `limited` says the limit cut it. Two fingers that landed on the
 * same spot (d0 of zero) have no ratio to scale by, so they leave the scale
 * alone rather than divide by zero; fingers that meet later bottom out at the
 * lower limit.
 */
export function pinchScale(start: number, d0: number, d: number, min: number, max: number): { scale: number; limited: boolean } {
  const ratio = d0 > 0 && Number.isFinite(d0) && Number.isFinite(d) ? Math.max(d, 0) / d0 : 1
  const raw = start * ratio
  const scale = Math.min(max, Math.max(min, raw))
  return { scale, limited: scale !== raw }
}
