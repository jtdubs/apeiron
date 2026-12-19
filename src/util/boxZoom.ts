import { rotateScreenNdcToWorld } from './projection';

export const BOX_ZOOM_MIN_PX_MOUSE = 8;
export const BOX_ZOOM_MIN_PX_TOUCH = 12;

export interface BoxZoomRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface BoxZoomTransform {
  ndcDx: number;
  ndcDy: number;
  zoomFactor: number;
}

export function getBoxZoomMinPx(pointerType: string): number {
  return pointerType === 'touch' ? BOX_ZOOM_MIN_PX_TOUCH : BOX_ZOOM_MIN_PX_MOUSE;
}

export function meetsBoxZoomThreshold(
  startX: number,
  startY: number,
  currentX: number,
  currentY: number,
  minPx: number,
): boolean {
  return Math.hypot(currentX - startX, currentY - startY) >= minPx;
}

/**
 * Computes an aspect-locked selection rectangle anchored at `(startX, startY)`
 * and extending toward `(currentX, currentY)` within a viewport of size
 * `(viewWidth, viewHeight)`.
 *
 * The resulting rectangle is guaranteed to:
 * - Stay strictly inside `[0, viewWidth] × [0, viewHeight]`
 * - Preserve the exact viewport aspect ratio (`width / height === viewWidth / viewHeight`)
 */
export function computeAspectLockedBox(
  startX: number,
  startY: number,
  currentX: number,
  currentY: number,
  viewWidth: number,
  viewHeight: number,
): BoxZoomRect {
  if (viewWidth <= 0 || viewHeight <= 0) {
    return { left: 0, top: 0, width: 0, height: 0 };
  }

  const sx = Math.max(0, Math.min(viewWidth, startX));
  const sy = Math.max(0, Math.min(viewHeight, startY));
  const cx = Math.max(0, Math.min(viewWidth, currentX));
  const cy = Math.max(0, Math.min(viewHeight, currentY));

  const dx = cx - sx;
  const dy = cy - sy;

  const normX = Math.abs(dx) / viewWidth;
  const normY = Math.abs(dy) / viewHeight;
  const desiredFrac = Math.max(normX, normY);

  if (desiredFrac === 0) {
    return { left: sx, top: sy, width: 0, height: 0 };
  }

  // Choose drag direction along each axis; if an axis has zero delta, pick the
  // side with more available viewport room so clamping doesn't collapse the box.
  const dirX = dx === 0 ? (viewWidth - sx >= sx ? 1 : -1) : dx > 0 ? 1 : -1;
  const dirY = dy === 0 ? (viewHeight - sy >= sy ? 1 : -1) : dy > 0 ? 1 : -1;

  const availW = dirX > 0 ? viewWidth - sx : sx;
  const availH = dirY > 0 ? viewHeight - sy : sy;
  const maxFrac = Math.min(availW / viewWidth, availH / viewHeight);
  const frac = Math.max(0, Math.min(desiredFrac, maxFrac));

  const width = frac * viewWidth;
  const height = frac * viewHeight;

  const rawLeft = dirX > 0 ? sx : sx - width;
  const rawTop = dirY > 0 ? sy : sy - height;

  const left = Math.max(0, Math.min(viewWidth - width, rawLeft));
  const top = Math.max(0, Math.min(viewHeight - height, rawTop));

  return { left, top, width, height };
}

/**
 * Converts a screen-space aspect-locked box rectangle and viewport dimensions
 * into `(ndcDx, ndcDy, zoomFactor)` parameters for `viewportStore.panAndZoom`.
 * When `roll` is non-zero, rotates the center offset into world-space NDC.
 */
export function boxRectToViewportTransform(
  box: BoxZoomRect,
  viewWidth: number,
  viewHeight: number,
  roll: number = 0,
): BoxZoomTransform {
  if (viewWidth <= 0 || viewHeight <= 0 || box.width <= 0 || box.height <= 0) {
    return { ndcDx: 0, ndcDy: 0, zoomFactor: 1 };
  }

  const centerX = box.left + box.width * 0.5;
  const centerY = box.top + box.height * 0.5;

  const ndcCx = (centerX / viewWidth) * 2.0 - 1.0;
  const ndcCy = -((centerY / viewHeight) * 2.0 - 1.0);
  const aspect = viewWidth / viewHeight;
  const { dx, dy } = rotateScreenNdcToWorld(ndcCx * aspect, ndcCy, roll);

  return {
    ndcDx: dx,
    ndcDy: dy,
    zoomFactor: box.height / viewHeight,
  };
}
