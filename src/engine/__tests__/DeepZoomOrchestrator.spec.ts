import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  DeepZoomOrchestrator,
  type DeepZoomRequestInput,
  type WorkerLike,
} from '../DeepZoomOrchestrator';
import { viewportStore, isDeepZoomLocked } from '../../ui/stores/viewportStore';
import { renderStore } from '../../ui/stores/renderStore';
import { buildMathContext } from '../../ui/stores/mathContextAdapter';
import {
  FLOAT_EXP_ZERO,
  floatExpFromNumber,
  floatExpFromPowerOf10,
  floatExpLog10,
  floatExpToNumber,
} from '../../util/floatExp';

function createMockWorker() {
  const posted: unknown[] = [];
  const worker: WorkerLike = {
    postMessage: vi.fn((msg) => posted.push(msg)),
    terminate: vi.fn(),
    onmessage: null,
    onerror: null,
  };
  return { worker, posted };
}

describe('DeepZoomOrchestrator (Latest-Only Dispatch)', () => {
  it('coalesces rapid notifications while busy and reads fresh state after onPayloadReady', () => {
    const { worker, posted } = createMockWorker();
    const received: number[] = [];
    let currentMaxIter = 1000;
    let shouldDispatch = true;

    const getLatest = (): DeepZoomRequestInput | null => {
      if (!shouldDispatch) return null;
      return {
        anchorCr: '-0.75',
        anchorCi: '0.1',
        anchorZr: '0',
        anchorZi: '0',
        panOffsetX: FLOAT_EXP_ZERO,
        panOffsetY: FLOAT_EXP_ZERO,
        zoomExp: floatExpFromPowerOf10(-50),
        maxIter: currentMaxIter,
        isJulia: false,
        aspect: 1.5,
      };
    };

    const orch = new DeepZoomOrchestrator(
      (res) => received.push(res.requestId),
      getLatest,
      undefined,
      () => worker,
    );

    // Request 1 dispatches immediately
    orch.notifyStateChanged();
    expect(posted.length).toBe(1);
    expect(orch.busy).toBe(true);

    // State changes repeatedly while busy — only latest (maxIter: 4000) will be read on completion
    currentMaxIter = 2000;
    orch.notifyStateChanged();
    currentMaxIter = 3000;
    orch.notifyStateChanged();
    currentMaxIter = 4000;
    orch.notifyStateChanged();
    expect(posted.length).toBe(1);

    // Worker finishes #1 -> immediately queries getLatest() and dispatches #2 with maxIter=4000
    worker.onmessage!({
      data: {
        requestId: 1,
        newAnchorCr: '-0.75',
        newAnchorCi: '0.1',
        newAnchorZr: '0',
        newAnchorZi: '0',
        appliedPanX: FLOAT_EXP_ZERO,
        appliedPanY: FLOAT_EXP_ZERO,
        primaryOrbit: new Uint32Array(4),
        primaryLen: 1,
        primaryBla: new Uint32Array(12),
        primaryBlaOffsets: new Uint32Array([0]),
        criticalOrbit: new Uint32Array(0),
        criticalLen: 0,
        criticalBla: new Uint32Array(0),
        criticalBlaOffsets: new Uint32Array(0),
        escapedIter: 1000,
        escaped: false,
      },
    } as MessageEvent);

    expect(received).toEqual([1]);
    expect(posted.length).toBe(2);
    expect((posted[1] as { maxIter: number }).maxIter).toBe(4000);
    expect(orch.busy).toBe(true);

    // Once state settles (shouldDispatch = false), completing #2 must NOT re-dispatch
    shouldDispatch = false;
    worker.onmessage!({
      data: {
        requestId: 2,
        newAnchorCr: '-0.75',
        newAnchorCi: '0.1',
        newAnchorZr: '0',
        newAnchorZi: '0',
        appliedPanX: FLOAT_EXP_ZERO,
        appliedPanY: FLOAT_EXP_ZERO,
        primaryOrbit: new Uint32Array(4),
        primaryLen: 1,
        primaryBla: new Uint32Array(12),
        primaryBlaOffsets: new Uint32Array([0]),
        criticalOrbit: new Uint32Array(0),
        criticalLen: 0,
        criticalBla: new Uint32Array(0),
        criticalBlaOffsets: new Uint32Array(0),
        escapedIter: 4000,
        escaped: false,
      },
    } as MessageEvent);
    expect(posted.length).toBe(2);
    expect(orch.busy).toBe(false);

    orch.destroy();
    expect(worker.terminate).toHaveBeenCalledOnce();
  });

  it('never oscillates panOffset when store subscribers fire on worker completion', () => {
    const { worker, posted } = createMockWorker();
    viewportStore
      .getState()
      .setAnchorsAndDeltas(
        '0.0',
        '0.0',
        '-0.8',
        '0.156',
        0,
        0,
        0.7879523490082696,
        0.8493251923083626,
        1e-12,
        0,
        2.0,
      );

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
            isJulia: false,
            aspect: 1.5,
          };
        }
        return null;
      },
      (busy) => viewportStore.getState().setIsWorkerBusy(busy),
      () => worker,
    );

    const unsub = viewportStore.subscribe(() => orch.notifyStateChanged());
    orch.notifyStateChanged();
    expect(posted.length).toBe(1);

    const req1 = posted[0] as DeepZoomRequestInput;
    worker.onmessage!({
      data: {
        requestId: 1,
        newAnchorCr: '-0.0120476509917304',
        newAnchorCi: '1.0053251923083626',
        newAnchorZr: '0.0',
        newAnchorZi: '0.0',
        appliedPanX: req1.panOffsetX,
        appliedPanY: req1.panOffsetY,
        primaryOrbit: new Uint32Array(4),
        primaryLen: 1,
        primaryBla: new Uint32Array(12),
        primaryBlaOffsets: new Uint32Array([0]),
        criticalOrbit: new Uint32Array(0),
        criticalLen: 0,
        criticalBla: new Uint32Array(0),
        criticalBlaOffsets: new Uint32Array(0),
        escapedIter: 1000,
        escaped: false,
      },
    } as MessageEvent);

    // Must settle cleanly with zero residual pan and zero follow-up dispatches!
    expect(posted.length).toBe(1);
    expect(viewportStore.getState().panOffsetX.mantissa).toBe(0);
    expect(viewportStore.getState().panOffsetY.mantissa).toBe(0);
    expect(viewportStore.getState().anchorCr).toBe('-0.0120476509917304');

    unsub();
    orch.destroy();
  });
});

describe('viewportStore Deep Zoom & UX Locking', () => {
  beforeEach(() => {
    viewportStore
      .getState()
      .setAnchorsAndDeltas('0.0', '0.0', '-0.75', '0.1', 0, 0, 0, 0, 1.5, 0.5, 3.0);
  });

  it('locks exponent to 2.0 and snaps sliceAngle to nearest pure plane below 1e-12', () => {
    viewportStore
      .getState()
      .setAnchorsAndDeltas('0.0', '0.0', '-0.75', '0.1', 0, 0, 0, 0, 1e-11, 0.5, 3.0);
    expect(isDeepZoomLocked(viewportStore.getState().zoomExp)).toBe(false);

    viewportStore.getState().panAndZoom(0, 0, 0.01, 0.2);
    const s = viewportStore.getState();
    expect(isDeepZoomLocked(s.zoomExp)).toBe(true);
    expect(s.exponent).toBe(2.0);
    expect(s.sliceAngle).toBe(0.0);
  });

  it('supports FloatExp panning and residual anchor folding at 1e-400', () => {
    const z400 = floatExpFromPowerOf10(-400);
    viewportStore
      .getState()
      .setAnchorsAndDeltas('0.0', '0.0', '-2.0', '0.0', 0, 0, 0, 0, z400, 0.0, 2.0);

    viewportStore.getState().panAndZoom(0.5, 0.0, 1.0, 0.0);
    const s1 = viewportStore.getState();
    expect(s1.panOffsetX.mantissa).not.toBe(0);
    expect(floatExpLog10(s1.panOffsetX)).toBeCloseTo(-400 + Math.log10(0.5), 6);

    const appliedPanX = s1.panOffsetX;
    viewportStore.getState().panAndZoom(0.25, 0.0, 1.0, 0.0);

    const prevOrbitVersion = viewportStore.getState().orbitVersion;
    viewportStore
      .getState()
      .applyDeepOrbitAnchor('-2.0', '0.0', '0.0', '0.0', appliedPanX, FLOAT_EXP_ZERO);
    const s2 = viewportStore.getState();
    expect(s2.hasDeepOrbit).toBe(true);
    expect(s2.orbitVersion).toBe(prevOrbitVersion + 1);
    expect(floatExpLog10(s2.panOffsetX)).toBeCloseTo(-400 + Math.log10(0.25), 5);
  });

  it('initializes panOffsetX/Y from shallow deltaCr/deltaCi on setAnchorsAndDeltas', () => {
    viewportStore
      .getState()
      .setAnchorsAndDeltas(
        '0.0',
        '0.0',
        '-0.8',
        '0.156',
        0,
        0,
        0.7879523490082696,
        0.8493251923083626,
        floatExpFromNumber(3.7678296472643685e-11),
        0,
        2.0,
      );
    const s = viewportStore.getState();
    expect(floatExpToNumber(s.panOffsetX)).toBeCloseTo(0.7879523490082696, 15);
    expect(floatExpToNumber(s.panOffsetY)).toBeCloseTo(0.8493251923083626, 15);
    expect(s.refOffsetX.mantissa).toBe(0);
    expect(s.refOffsetY.mantissa).toBe(0);
  });

  it('keeps smart refOffset separate from panOffset and folds (panOffset - refOffset) into MathContext', () => {
    const zoom = floatExpFromPowerOf10(-50);
    viewportStore
      .getState()
      .setAnchorsAndDeltas('0.0', '0.0', '-1.75', '0.0', 0, 0, 0, 0, zoom, 0.0, 2.0);

    const refOffsetX = floatExpFromPowerOf10(-50, 0.375);
    const refOffsetY = floatExpFromPowerOf10(-50, -0.75);

    viewportStore
      .getState()
      .applyDeepOrbitAnchor(
        '-1.75',
        '0.0',
        '0.0',
        '0.0',
        FLOAT_EXP_ZERO,
        FLOAT_EXP_ZERO,
        refOffsetX,
        refOffsetY,
      );

    const s = viewportStore.getState();
    // Residual user pan MUST stay zero so worker re-dispatch does not loop.
    expect(s.panOffsetX.mantissa).toBe(0);
    expect(s.panOffsetY.mantissa).toBe(0);
    expect(s.refOffsetX).toEqual(refOffsetX);
    expect(s.refOffsetY).toEqual(refOffsetY);

    // MathContext folds (panOffset - refOffset) = -refOffset for the GPU shader.
    const ctx = buildMathContext(s, renderStore.getState(), null, 2);
    expect(ctx.panOffsetX!.mantissa).toBeCloseTo(-refOffsetX.mantissa, 6);
    expect(ctx.panOffsetX!.exp).toBe(refOffsetX.exp);
    expect(ctx.panOffsetY!.mantissa).toBeCloseTo(-refOffsetY.mantissa, 6);
    expect(ctx.panOffsetY!.exp).toBe(refOffsetY.exp);
  });
});
