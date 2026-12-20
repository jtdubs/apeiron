import type { ViewportState } from './viewportStore';
import type { RenderState } from './renderStore';
import type { MathContext } from '../../engine/RenderFrameDescriptor';
import { FLOAT_EXP_ZERO, floatExpSub } from '../../util/floatExp';

export function buildMathContext(
  state: ViewportState,
  theme: RenderState,
  effectiveMathMode: number = 0,
): MathContext {
  const zr = parseFloat(state.anchorZr) + state.deltaZr;
  const zi = parseFloat(state.anchorZi) + state.deltaZi;
  const cr = parseFloat(state.anchorCr) + state.deltaCr;
  const ci = parseFloat(state.anchorCi) + state.deltaCi;

  // Series approximation / skip iter are disabled for the MVP, or we can just leave skipIter as 0.
  const skipIter = 0;

  // Keep computeMaxIter aligned with paletteMaxIter in both STATIC and INTERACT states so
  // interactive panning never cuts below a region's escape floor; ADRS sheds load via renderScale.
  return {
    zr,
    zi,
    cr,
    ci,
    computeMaxIter: state.paletteMaxIter,
    paletteMaxIter: state.paletteMaxIter,
    zoom: state.zoom,
    zoomExp: state.zoomExp,
    panOffsetX: floatExpSub(state.panOffsetX ?? FLOAT_EXP_ZERO, state.refOffsetX ?? FLOAT_EXP_ZERO),
    panOffsetY: floatExpSub(state.panOffsetY ?? FLOAT_EXP_ZERO, state.refOffsetY ?? FLOAT_EXP_ZERO),
    orbitVersion: state.orbitVersion,
    sliceAngle: state.sliceAngle,
    exponent: state.exponent,
    roll: state.roll,
    projectionMode: state.projectionMode,
    effectiveMathMode,
    computeColoringMode: theme.coloringMode === 'stripe' ? 1 : 0,
    skipIter,
    debugViewMode: state.debugViewMode,
  };
}
