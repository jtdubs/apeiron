import { type FloatExp, floatExpMulScalar } from './floatExp';

const TWO_PI = 2 * Math.PI;

/**
 * Wraps an arbitrary angle in radians into the canonical interval `(-Math.PI, Math.PI]`,
 * normalizing `-0` to `0` and returning `0` for non-finite inputs.
 */
export function normalizeRoll(rad: number): number {
  if (!Number.isFinite(rad)) return 0;
  let wrapped = ((((rad + Math.PI) % TWO_PI) + TWO_PI) % TWO_PI) - Math.PI;
  if (wrapped <= -Math.PI) {
    wrapped = Math.PI;
  }
  return wrapped === 0 ? 0 : wrapped;
}

/**
 * Rotates an aspect-corrected screen-space NDC delta `(ndcDx, ndcDy)` by `+roll` radians
 * into world-space NDC delta, matching `projection.wgsl`'s planar camera transform.
 */
export function rotateScreenNdcToWorld(
  ndcDx: number,
  ndcDy: number,
  roll: number,
): { dx: number; dy: number } {
  if (roll === 0) {
    return { dx: ndcDx, dy: ndcDy };
  }
  const cos = Math.cos(roll);
  const sin = Math.sin(roll);
  return {
    dx: ndcDx * cos - ndcDy * sin,
    dy: ndcDx * sin + ndcDy * cos,
  };
}

/**
 * Maps a screen-space pixel drag `(dxPx, dyPx)` in Exponential Map (log-polar) mode
 * to an exact 1:1 multiplicative `zoomFactor` along `ln(r)` and additive `deltaRoll`
 * along `theta`.
 */
export function expMapDragToZoomAndRoll(
  dxPx: number,
  dyPx: number,
  viewHeight: number,
): { zoomFactor: number; deltaRoll: number } {
  if (!Number.isFinite(viewHeight) || viewHeight <= 0) {
    return { zoomFactor: 1, deltaRoll: 0 };
  }
  const scale = TWO_PI / viewHeight;
  return {
    zoomFactor: Math.exp(-scale * dxPx),
    deltaRoll: scale * dyPx,
  };
}

/**
 * Converts a screen-space NDC coordinate `(ndcX, ndcY)` (canonical Apeiron convention:
 * `ndcX` in `[-1, 1]` left->right, `ndcY` in `[-1, 1]` bottom->top) into a world-space
 * complex-plane `FloatExp` offset relative to the viewport center, accounting for viewport
 * `aspect`, 2D camera `roll`, and extended-exponent `zoomExp`.
 */
export function screenNdcToComplexOffset(
  ndcX: number,
  ndcY: number,
  aspect: number,
  roll: number,
  zoomExp: FloatExp,
): { offsetX: FloatExp; offsetY: FloatExp } {
  const safeAspect = Number.isFinite(aspect) && aspect > 0 ? aspect : 1;
  const { dx, dy } = rotateScreenNdcToWorld(ndcX * safeAspect, ndcY, roll);
  return {
    offsetX: floatExpMulScalar(zoomExp, dx),
    offsetY: floatExpMulScalar(zoomExp, dy),
  };
}
