import {
  DEEP_ZOOM_PERTURB_THRESHOLD,
  isPurePlane,
  type ViewportState,
} from '../ui/stores/viewportStore';
import { floatExpCompare, floatExpFromNumber } from '../util/floatExp';
import type { RenderState } from '../ui/stores/renderStore';

export type EffectiveMathMode = 0 | 1 | 2 | 3;

export type MathTierViewportInput = Pick<
  ViewportState,
  'exponent' | 'sliceAngle' | 'hasDeepOrbit' | 'zoom'
> & {
  zoomExp?: ViewportState['zoomExp'];
};

export type MathTierRenderInput = Pick<RenderState, 'renderMode'>;

/**
 * Single source of truth for selecting the active WebGPU compute math tier:
 * - 0: F32 (native single precision)
 * - 1: DS (double-single emulated ~48-bit precision)
 * - 2: Perturb Exp (ComplexExp arbitrary-depth perturbation + BLA, 1e-28 .. 1e-1000+)
 * - 3: Perturb F32 (native f32 perturbation + BLA, 1e-11 .. 1e-28)
 */
export function resolveEffectiveMathMode(
  viewport: MathTierViewportInput,
  render: MathTierRenderInput,
): EffectiveMathMode {
  const canPerturb =
    viewport.exponent === 2.0 && isPurePlane(viewport.sliceAngle) && viewport.hasDeepOrbit;
  const zoomExp = viewport.zoomExp ?? floatExpFromNumber(viewport.zoom);
  const wantsDeepPerturb = floatExpCompare(zoomExp, DEEP_ZOOM_PERTURB_THRESHOLD) < 0;
  // Tier 2 native hardware f32 perturbation covers 1e-11 .. 1e-28 (exp >= -93);
  // Tier 3 ComplexExp perturbation covers 1e-28 .. 1e-1000+.
  const canUseF32Perturb = zoomExp.exp >= -93;

  if (render.renderMode === 'auto') {
    if (wantsDeepPerturb && canPerturb) {
      return canUseF32Perturb ? 3 : 2;
    }
    if (viewport.zoom < 1e-5 && viewport.exponent === 2.0) {
      return 1; // DS
    }
    return 0; // f32
  }

  if (render.renderMode === 'perturbation') {
    return canPerturb ? (canUseF32Perturb ? 3 : 2) : viewport.exponent === 2.0 ? 1 : 0;
  }

  return render.renderMode === 'ds' && viewport.exponent === 2.0 ? 1 : 0;
}

export function isPerturbationMathMode(mode: EffectiveMathMode): boolean {
  return mode === 2 || mode === 3;
}

export function formatMathTierLabel(mode: EffectiveMathMode): string {
  switch (mode) {
    case 0:
      return 'F32';
    case 1:
      return 'DS';
    case 2:
      return 'Perturb Exp';
    case 3:
      return 'Perturb F32';
  }
}
