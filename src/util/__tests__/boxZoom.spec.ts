import { describe, it, expect } from 'vitest';
import {
  BOX_ZOOM_MIN_PX_MOUSE,
  BOX_ZOOM_MIN_PX_TOUCH,
  boxRectToViewportTransform,
  computeAspectLockedBox,
  getBoxZoomMinPx,
  meetsBoxZoomThreshold,
} from '../boxZoom';

describe('boxZoom geometry and coordinate mapping', () => {
  const VIEW_W = 1600;
  const VIEW_H = 900;
  const ASPECT = VIEW_W / VIEW_H;

  it('preserves viewport aspect ratio across all 4 drag quadrants', () => {
    const startX = 800;
    const startY = 450;

    // Bottom-right (+dx, +dy)
    const br = computeAspectLockedBox(startX, startY, 1120, 500, VIEW_W, VIEW_H);
    expect(br.left).toBeCloseTo(800, 6);
    expect(br.top).toBeCloseTo(450, 6);
    expect(br.width).toBeCloseTo(320, 6);
    expect(br.height).toBeCloseTo(180, 6);
    expect(br.width / br.height).toBeCloseTo(ASPECT, 6);

    // Bottom-left (-dx, +dy)
    const bl = computeAspectLockedBox(startX, startY, 700, 630, VIEW_W, VIEW_H);
    expect(bl.left + bl.width).toBeCloseTo(800, 6);
    expect(bl.top).toBeCloseTo(450, 6);
    expect(bl.width).toBeCloseTo(320, 6);
    expect(bl.height).toBeCloseTo(180, 6);
    expect(bl.width / bl.height).toBeCloseTo(ASPECT, 6);

    // Top-right (+dx, -dy)
    const tr = computeAspectLockedBox(startX, startY, 1120, 400, VIEW_W, VIEW_H);
    expect(tr.left).toBeCloseTo(800, 6);
    expect(tr.top + tr.height).toBeCloseTo(450, 6);
    expect(tr.width).toBeCloseTo(320, 6);
    expect(tr.height).toBeCloseTo(180, 6);
    expect(tr.width / tr.height).toBeCloseTo(ASPECT, 6);

    // Top-left (-dx, -dy)
    const tl = computeAspectLockedBox(startX, startY, 750, 270, VIEW_W, VIEW_H);
    expect(tl.left + tl.width).toBeCloseTo(800, 6);
    expect(tl.top + tl.height).toBeCloseTo(450, 6);
    expect(tl.width).toBeCloseTo(320, 6);
    expect(tl.height).toBeCloseTo(180, 6);
    expect(tl.width / tl.height).toBeCloseTo(ASPECT, 6);
  });

  it('clamps cleanly to viewport edges without breaking aspect ratio', () => {
    // Near bottom-right corner, dragging past viewport edge
    const nearEdge = computeAspectLockedBox(1400, 810, 2000, 1200, VIEW_W, VIEW_H);
    expect(nearEdge.left).toBeGreaterThanOrEqual(0);
    expect(nearEdge.top).toBeGreaterThanOrEqual(0);
    expect(nearEdge.left + nearEdge.width).toBeLessThanOrEqual(VIEW_W + 1e-9);
    expect(nearEdge.top + nearEdge.height).toBeLessThanOrEqual(VIEW_H + 1e-9);
    // Available room: availW=200 (frac 0.125), availH=90 (frac 0.1) -> limited by height (frac=0.1)
    expect(nearEdge.height).toBeCloseTo(90, 6);
    expect(nearEdge.width).toBeCloseTo(160, 6);
    expect(nearEdge.width / nearEdge.height).toBeCloseTo(ASPECT, 6);

    // Dragging toward top-left past (0, 0)
    const topLeftEdge = computeAspectLockedBox(160, 200, -500, -500, VIEW_W, VIEW_H);
    expect(topLeftEdge.left).toBeCloseTo(0, 6);
    expect(topLeftEdge.top).toBeGreaterThanOrEqual(0);
    // Available room: availW=160 (frac 0.1), availH=200 (frac 0.222) -> limited by width (frac=0.1)
    expect(topLeftEdge.width).toBeCloseTo(160, 6);
    expect(topLeftEdge.height).toBeCloseTo(90, 6);
    expect(topLeftEdge.width / topLeftEdge.height).toBeCloseTo(ASPECT, 6);
  });

  it('handles zero-delta single-axis drags at viewport borders without collapsing', () => {
    // Starting at right edge and dragging straight down (dx === 0)
    const rightBorder = computeAspectLockedBox(VIEW_W, 100, VIEW_W, 280, VIEW_W, VIEW_H);
    expect(rightBorder.height).toBeCloseTo(180, 6);
    expect(rightBorder.width).toBeCloseTo(320, 6);
    expect(rightBorder.left).toBeCloseTo(VIEW_W - 320, 6);
    expect(rightBorder.top).toBeCloseTo(100, 6);
  });

  it('handles zero drag and invalid viewport dimensions safely', () => {
    expect(computeAspectLockedBox(100, 100, 100, 100, VIEW_W, VIEW_H)).toEqual({
      left: 100,
      top: 100,
      width: 0,
      height: 0,
    });
    expect(computeAspectLockedBox(10, 10, 50, 50, 0, 900)).toEqual({
      left: 0,
      top: 0,
      width: 0,
      height: 0,
    });
  });

  it('enforces distinct mouse and touch minimum drag thresholds', () => {
    expect(getBoxZoomMinPx('mouse')).toBe(BOX_ZOOM_MIN_PX_MOUSE);
    expect(getBoxZoomMinPx('pen')).toBe(BOX_ZOOM_MIN_PX_MOUSE);
    expect(getBoxZoomMinPx('touch')).toBe(BOX_ZOOM_MIN_PX_TOUCH);

    // 7px drag fails mouse threshold (8px); 8px passes
    expect(meetsBoxZoomThreshold(100, 100, 107, 100, BOX_ZOOM_MIN_PX_MOUSE)).toBe(false);
    expect(meetsBoxZoomThreshold(100, 100, 108, 100, BOX_ZOOM_MIN_PX_MOUSE)).toBe(true);

    // 10px diagonal drag passes mouse (8px) but fails touch (12px)
    expect(meetsBoxZoomThreshold(0, 0, 6, 8, BOX_ZOOM_MIN_PX_MOUSE)).toBe(true);
    expect(meetsBoxZoomThreshold(0, 0, 6, 8, BOX_ZOOM_MIN_PX_TOUCH)).toBe(false);
    expect(meetsBoxZoomThreshold(0, 0, 9, 12, BOX_ZOOM_MIN_PX_TOUCH)).toBe(true);
  });

  it('maps screen-space box to exact NDC offset and zoomFactor', () => {
    // Centered half-size box: center at viewport center -> ndcDx=0, ndcDy=0, zoomFactor=0.5
    const centered = boxRectToViewportTransform(
      { left: 400, top: 225, width: 800, height: 450 },
      VIEW_W,
      VIEW_H,
    );
    expect(centered.ndcDx).toBeCloseTo(0, 8);
    expect(centered.ndcDy).toBeCloseTo(0, 8);
    expect(centered.zoomFactor).toBeCloseTo(0.5, 8);

    // Top-right quarter box: left=800..1600, top=0..450 -> center=(1200, 225)
    // ndcCx = (1200/1600)*2 - 1 = +0.5
    // ndcCy = -((225/900)*2 - 1) = +0.5
    // ndcDx = +0.5 * (1600/900), ndcDy = +0.5, zoomFactor = 0.5
    const topRight = boxRectToViewportTransform(
      { left: 800, top: 0, width: 800, height: 450 },
      VIEW_W,
      VIEW_H,
    );
    expect(topRight.ndcDx).toBeCloseTo(0.5 * ASPECT, 8);
    expect(topRight.ndcDy).toBeCloseTo(0.5, 8);
    expect(topRight.zoomFactor).toBeCloseTo(0.5, 8);

    // Bottom-left quarter box: left=0..800, top=450..900 -> center=(400, 675)
    // ndcCx = -0.5, ndcCy = -0.5
    const bottomLeft = boxRectToViewportTransform(
      { left: 0, top: 450, width: 800, height: 450 },
      VIEW_W,
      VIEW_H,
    );
    expect(bottomLeft.ndcDx).toBeCloseTo(-0.5 * ASPECT, 8);
    expect(bottomLeft.ndcDy).toBeCloseTo(-0.5, 8);
    expect(bottomLeft.zoomFactor).toBeCloseTo(0.5, 8);
  });

  it('rotates box center offset into world-space NDC when viewport roll is non-zero', () => {
    // Top-right quarter box: screen offset = (+0.5 * ASPECT, +0.5)
    const box = { left: 800, top: 0, width: 800, height: 450 };

    // +90° roll: (x, y) -> (-y, x)
    const rolled90 = boxRectToViewportTransform(box, VIEW_W, VIEW_H, Math.PI / 2);
    expect(rolled90.ndcDx).toBeCloseTo(-0.5, 8);
    expect(rolled90.ndcDy).toBeCloseTo(0.5 * ASPECT, 8);
    expect(rolled90.zoomFactor).toBeCloseTo(0.5, 8);

    // 180° roll: (x, y) -> (-x, -y)
    const rolled180 = boxRectToViewportTransform(box, VIEW_W, VIEW_H, Math.PI);
    expect(rolled180.ndcDx).toBeCloseTo(-0.5 * ASPECT, 8);
    expect(rolled180.ndcDy).toBeCloseTo(-0.5, 8);
    expect(rolled180.zoomFactor).toBeCloseTo(0.5, 8);

    // Arbitrary roll angle preserves offset length and matches exact rotation
    const angle = 0.6;
    const sx = 0.5 * ASPECT;
    const sy = 0.5;
    const rolled = boxRectToViewportTransform(box, VIEW_W, VIEW_H, angle);
    expect(rolled.ndcDx).toBeCloseTo(sx * Math.cos(angle) - sy * Math.sin(angle), 8);
    expect(rolled.ndcDy).toBeCloseTo(sx * Math.sin(angle) + sy * Math.cos(angle), 8);
    expect(rolled.zoomFactor).toBeCloseTo(0.5, 8);
  });

  it('returns identity transform for degenerate box or viewport', () => {
    expect(
      boxRectToViewportTransform({ left: 0, top: 0, width: 0, height: 0 }, VIEW_W, VIEW_H),
    ).toEqual({
      ndcDx: 0,
      ndcDy: 0,
      zoomFactor: 1,
    });
    expect(
      boxRectToViewportTransform({ left: 0, top: 0, width: 100, height: 100 }, 0, VIEW_H),
    ).toEqual({
      ndcDx: 0,
      ndcDy: 0,
      zoomFactor: 1,
    });
  });
});
