import { describe, it, expect, beforeEach, vi } from 'vitest';
import { viewportStore } from '../viewportStore';
import { renderStore } from '../renderStore';
import { DeepZoomOrchestrator, type WorkerLike } from '../../../engine/DeepZoomOrchestrator';
import {
  FLOAT_EXP_ZERO,
  floatExpFromNumber,
  floatExpFromPowerOf10,
  floatExpToNumber,
} from '../../../util/floatExp';

function createMockWorker() {
  const posted: Array<Record<string, unknown>> = [];
  const worker: WorkerLike = {
    postMessage: vi.fn((msg) => posted.push(msg as Record<string, unknown>)),
    terminate: vi.fn(),
    onmessage: null,
    onerror: null,
  };
  return { worker, posted };
}

function makeOrbitReply(
  requestId: number,
  newAnchorCr: string,
  newAnchorCi: string,
  newAnchorZr: string,
  newAnchorZi: string,
  appliedPanX = FLOAT_EXP_ZERO,
  appliedPanY = FLOAT_EXP_ZERO,
) {
  return {
    data: {
      type: 'deep-zoom',
      requestId,
      newAnchorCr,
      newAnchorCi,
      newAnchorZr,
      newAnchorZi,
      appliedPanX,
      appliedPanY,
      refOffsetX: FLOAT_EXP_ZERO,
      refOffsetY: FLOAT_EXP_ZERO,
      primaryOrbit: new Uint32Array(4),
      primaryLen: 1,
      primaryBla: new Uint32Array(12),
      primaryBlaOffsets: new Uint32Array([0]),
      criticalOrbit: new Uint32Array(0),
      criticalLen: 0,
      criticalBla: new Uint32Array(0),
      criticalBlaOffsets: new Uint32Array(0),
      primaryCycleStart: 0,
      primaryCyclePeriod: 0,
      primaryTrapRSqM: 0,
      primaryTrapRSqExp: 0,
      primaryTrapDcSqM: 0,
      primaryTrapDcSqExp: 0,
      criticalCycleStart: 0,
      criticalCyclePeriod: 0,
      primaryCycleBlaOffset: 0,
      primaryCycleBlaLevels: 0,
      criticalCycleBlaOffset: 0,
      criticalCycleBlaLevels: 0,
      escapedIter: 2000,
      escaped: false,
    },
  } as MessageEvent;
}

describe('Multi-step anchor, rebase, and history sequence invariants', () => {
  beforeEach(() => {
    viewportStore
      .getState()
      .setAnchorsAndDeltas(
        '0.0',
        '0.0',
        '-0.75',
        '0.1',
        0,
        0,
        0,
        0,
        floatExpFromPowerOf10(-12),
        0.0,
        2.0,
        0,
        'planar',
      );
    viewportStore.getState().resetHistoryToCurrent();
    renderStore.getState().setRenderMode('auto');
  });

  it('preserves exact complex center and history across pan -> in-flight rebase -> concurrent pan -> zoom out across 1e-11 -> sliceAngle flip -> discrete bookmark jump -> back/forward', () => {
    const { worker, posted } = createMockWorker();
    let prevResetVersion = viewportStore.getState().anchorResetVersion;

    const orch = new DeepZoomOrchestrator(
      (res) => {
        viewportStore
          .getState()
          .applyDeepOrbitAnchor(
            res.newAnchorCr,
            res.newAnchorCi,
            res.newAnchorZr,
            res.newAnchorZi,
            res.appliedPanX,
            res.appliedPanY,
            res.refOffsetX,
            res.refOffsetY,
          );
      },
      () => {
        const s = viewportStore.getState();
        const hasResidualPan = s.panOffsetX.mantissa !== 0 || s.panOffsetY.mantissa !== 0;
        if (!s.hasDeepOrbit || hasResidualPan) {
          return {
            anchorCr: s.anchorCr,
            anchorCi: s.anchorCi,
            anchorZr: s.anchorZr,
            anchorZi: s.anchorZi,
            panOffsetX: s.panOffsetX,
            panOffsetY: s.panOffsetY,
            zoomExp: s.zoomExp,
            maxIter: s.paletteMaxIter,
            isJulia: Math.abs(s.sliceAngle - Math.PI / 2) < 1e-4,
            aspect: 1.5,
          };
        }
        return null;
      },
      undefined,
      () => worker,
    );

    const unsub = viewportStore.subscribe(() => {
      const s = viewportStore.getState();
      if (s.anchorResetVersion !== prevResetVersion) {
        prevResetVersion = s.anchorResetVersion;
        orch.invalidateInFlightOrbit();
      }
      orch.notifyStateChanged();
    });

    // Step 1: Pan 1 at 1e-12 -> triggers Orbit #1
    viewportStore.getState().panAndZoom(0.5, -0.25, 1.0, 0.0);
    expect(posted.length).toBe(1);
    const req1PanX = viewportStore.getState().panOffsetX;
    const req1PanY = viewportStore.getState().panOffsetY;
    const resetBeforePan2 = viewportStore.getState().anchorResetVersion;

    // Step 2: Concurrent Pan 2 while Orbit #1 is still in flight
    viewportStore.getState().panAndZoom(0.25, 0.5, 1.0, 0.0);
    // Continuous pan must NOT invalidate in-flight orbit
    expect(viewportStore.getState().anchorResetVersion).toBe(resetBeforePan2);

    // Step 3: Orbit #1 finishes and folds Pan 1 into anchorCr/Ci
    const expectedFoldedCr = -0.75 + 0.5e-12;
    const expectedFoldedCi = 0.1 - 0.25e-12;
    worker.onmessage!(
      makeOrbitReply(
        1,
        String(expectedFoldedCr),
        String(expectedFoldedCi),
        '0.0',
        '0.0',
        req1PanX,
        req1PanY,
      ),
    );

    // Residual Pan 2 MUST remain in BOTH panOffsetX/Y AND deltaCr/Ci (zero teleportation!)
    const afterRebase = viewportStore.getState();
    expect(Number(afterRebase.anchorCr) + afterRebase.deltaCr).toBeCloseTo(-0.75 + 0.75e-12, 15);
    expect(Number(afterRebase.anchorCi) + afterRebase.deltaCi).toBeCloseTo(0.1 + 0.25e-12, 15);
    expect(afterRebase.deltaCr).toBeCloseTo(floatExpToNumber(afterRebase.panOffsetX), 20);
    expect(afterRebase.deltaCi).toBeCloseTo(floatExpToNumber(afterRebase.panOffsetY), 20);
    // Pending Orbit #2 was automatically dispatched for residual Pan 2
    expect(posted.length).toBe(2);

    // Step 4: Zoom out across 1e-11 boundary (Perturb -> DS/F32) while Orbit #2 is in flight
    viewportStore.getState().panAndZoom(0, 0, 100.0, 0.0); // zoom = 1e-10
    const afterZoomOut = viewportStore.getState();
    expect(afterZoomOut.zoom).toBeCloseTo(1e-10, 15);
    expect(Number(afterZoomOut.anchorCr) + afterZoomOut.deltaCr).toBeCloseTo(-0.75 + 0.75e-12, 15);
    expect(Number(afterZoomOut.anchorCi) + afterZoomOut.deltaCi).toBeCloseTo(0.1 + 0.25e-12, 15);
    viewportStore.getState().recordNavigationSnapshot();

    // Step 5: Flip sliceAngle from Mandelbrot (0) to Julia (PI/2) -> invalidates in-flight Orbit #2
    const resetBeforeFlip = viewportStore.getState().anchorResetVersion;
    viewportStore.getState().panAndZoom(0, 0, 1.0, Math.PI / 2);
    expect(viewportStore.getState().anchorResetVersion).toBe(resetBeforeFlip + 1);
    expect(viewportStore.getState().hasDeepOrbit).toBe(false);
    // panOffsetX/Y must now reflect Julia plane's deltaZr/Zi (0, 0), not Mandelbrot's deltaCr/Ci
    expect(viewportStore.getState().panOffsetX.mantissa).toBe(0);
    expect(viewportStore.getState().panOffsetY.mantissa).toBe(0);

    // Late Orbit #2 (from pre-flip Mandelbrot plane) arrives -> MUST be dropped!
    worker.onmessage!(
      makeOrbitReply(2, '-9.999', '9.999', '0.0', '0.0', FLOAT_EXP_ZERO, FLOAT_EXP_ZERO),
    );
    expect(viewportStore.getState().anchorCr).toBe(String(expectedFoldedCr));
    expect(viewportStore.getState().hasDeepOrbit).toBe(false);

    // Orbit #3 (for Julia plane) is now in flight
    expect(posted.length).toBe(3);

    // Step 6: Discrete bookmark jump to Location B while Orbit #3 is in flight
    viewportStore
      .getState()
      .setAnchorsAndDeltas(
        '0.0',
        '0.0',
        '-1.75487766624669276',
        '0.0',
        0,
        0,
        0,
        0,
        floatExpFromPowerOf10(-25),
        0.0,
        2.0,
        0,
        'planar',
      );
    viewportStore.getState().recordNavigationSnapshot();

    // Late Orbit #3 (for Julia plane) arrives -> MUST be dropped and never overwrite bookmark B!
    worker.onmessage!(
      makeOrbitReply(3, '-0.75', '0.1', '1.234', '-5.678', FLOAT_EXP_ZERO, FLOAT_EXP_ZERO),
    );
    expect(viewportStore.getState().anchorCr).toBe('-1.75487766624669276');
    expect(viewportStore.getState().anchorZr).toBe('0.0');
    expect(viewportStore.getState().hasDeepOrbit).toBe(false);

    // Orbit #4 (for bookmark B) dispatched cleanly
    expect(posted.length).toBe(4);
    expect(posted[3].anchorCr).toBe('-1.75487766624669276');

    // Step 7: History Back -> returns to Step 4 (zoom 1e-10, exact complex center),
    //         then Forward -> returns to Bookmark B and promotes manual f32 renderMode
    expect(viewportStore.getState().navigateBack()).toBe(true);
    const afterBack = viewportStore.getState();
    expect(afterBack.zoom).toBeCloseTo(1e-10, 15);
    expect(Number(afterBack.anchorCr) + afterBack.deltaCr).toBeCloseTo(-0.75 + 0.75e-12, 15);
    expect(Number(afterBack.anchorCi) + afterBack.deltaCi).toBeCloseTo(0.1 + 0.25e-12, 15);

    renderStore.getState().setRenderMode('f32');
    expect(viewportStore.getState().navigateForward()).toBe(true);
    expect(viewportStore.getState().anchorCr).toBe('-1.75487766624669276');
    expect(renderStore.getState().renderMode).toBe('auto');

    // Also verify updateViewport keeps exact FloatExp pan on pure plane and re-derives on flip
    viewportStore
      .getState()
      .setAnchorsAndDeltas(
        '0.0',
        '0.0',
        '-0.5',
        '0.0',
        0.2,
        -0.3,
        0.01,
        0.02,
        floatExpFromNumber(0.5),
        0.0,
        2.0,
      );
    viewportStore.getState().updateViewport(0.0, 0.0, 1.0, Math.PI / 2);
    expect(floatExpToNumber(viewportStore.getState().panOffsetX)).toBeCloseTo(0.2, 12);
    expect(floatExpToNumber(viewportStore.getState().panOffsetY)).toBeCloseTo(-0.3, 12);

    unsub();
    orch.destroy();
  });
});
