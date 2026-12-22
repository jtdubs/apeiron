import { floatExpCompare, type FloatExp } from '../../util/floatExp';
import {
  DEEP_ZOOM_PERTURB_THRESHOLD,
  computeExpmapEffectiveZoom,
  type ProjectionMode,
} from './viewportStore';
import { renderStore } from './renderStore';

/**
 * Resets manual `f32`/`ds` render modes back to `'auto'` when jumping to a
 * deep-zoom location that requires perturbation math (accounting for the
 * aspect-dependent left-edge scale in Exponential Map mode).
 */
export function promoteRenderModeForDeepZoom(
  zoomExp: FloatExp,
  projectionMode: ProjectionMode = 'planar',
  aspect = 1.0,
): void {
  const effectiveZoom =
    projectionMode === 'expmap' ? computeExpmapEffectiveZoom(zoomExp, aspect) : zoomExp;
  if (floatExpCompare(effectiveZoom, DEEP_ZOOM_PERTURB_THRESHOLD) < 0) {
    const renderState = renderStore.getState();
    if (renderState.renderMode === 'f32' || renderState.renderMode === 'ds') {
      renderState.setRenderMode('auto');
    }
  }
}
