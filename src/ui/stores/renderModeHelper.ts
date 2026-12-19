import { floatExpCompare, type FloatExp } from '../../util/floatExp';
import {
  DEEP_ZOOM_PERTURB_THRESHOLD,
  EXPMAP_PERTURB_THRESHOLD,
  type ProjectionMode,
} from './viewportStore';
import { renderStore } from './renderStore';

/**
 * Resets manual `f32`/`ds` render modes back to `'auto'` when jumping to a
 * deep-zoom location that requires perturbation math (respecting the stricter
 * threshold in Exponential Map mode).
 */
export function promoteRenderModeForDeepZoom(
  zoomExp: FloatExp,
  projectionMode: ProjectionMode = 'planar',
): void {
  const threshold =
    projectionMode === 'expmap' ? EXPMAP_PERTURB_THRESHOLD : DEEP_ZOOM_PERTURB_THRESHOLD;
  if (floatExpCompare(zoomExp, threshold) < 0) {
    const renderState = renderStore.getState();
    if (renderState.renderMode === 'f32' || renderState.renderMode === 'ds') {
      renderState.setRenderMode('auto');
    }
  }
}
