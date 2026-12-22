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
        type: 'deep-zoom',
        requestId: 1,
        newAnchorCr: '-0.75',
        newAnchorCi: '0.1',
        newAnchorZr: '0',
        newAnchorZi: '0',
        appliedPanX: FLOAT_EXP_ZERO,
        appliedPanY: FLOAT_EXP_ZERO,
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
        escapedIter: 1000,
        escaped: false,
      },
    } as MessageEvent);

    expect(received).toEqual([1]);
    expect(posted.length).toBe(2);
    expect((posted[0] as { type: string }).type).toBe('deep-zoom');
    expect((posted[1] as { type: string; maxIter: number }).type).toBe('deep-zoom');
    expect((posted[1] as { maxIter: number }).maxIter).toBe(4000);
    expect(orch.busy).toBe(true);

    // Once state settles (shouldDispatch = false), completing #2 must NOT re-dispatch
    shouldDispatch = false;
    worker.onmessage!({
      data: {
        type: 'deep-zoom',
        requestId: 2,
        newAnchorCr: '-0.75',
        newAnchorCi: '0.1',
        newAnchorZr: '0',
        newAnchorZi: '0',
        appliedPanX: FLOAT_EXP_ZERO,
        appliedPanY: FLOAT_EXP_ZERO,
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
        type: 'deep-zoom',
        requestId: 1,
        newAnchorCr: '-0.0120476509917304',
        newAnchorCi: '1.0053251923083626',
        newAnchorZr: '0.0',
        newAnchorZi: '0.0',
        appliedPanX: req1.panOffsetX,
        appliedPanY: req1.panOffsetY,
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

  it('multiplexes orbit and nucleus requests independently and transitions onBusyChange cleanly', async () => {
    const { worker, posted } = createMockWorker();
    const busyTransitions: boolean[] = [];
    const receivedOrbits: number[] = [];

    const orch = new DeepZoomOrchestrator(
      (res) => receivedOrbits.push(res.requestId),
      () => ({
        anchorCr: '-1.75',
        anchorCi: '0.0',
        anchorZr: '0',
        anchorZi: '0',
        panOffsetX: FLOAT_EXP_ZERO,
        panOffsetY: FLOAT_EXP_ZERO,
        zoomExp: floatExpFromPowerOf10(-20),
        maxIter: 2000,
        isJulia: false,
        aspect: 1.5,
      }),
      (busy) => busyTransitions.push(busy),
      () => worker,
    );

    // Start an orbit request
    orch.notifyStateChanged();
    expect(posted.length).toBe(1);
    expect(orch.busy).toBe(true);
    expect(busyTransitions).toEqual([true]);

    // While orbit is in flight, also dispatch a nucleus search
    const nucleusPromise = orch.findNucleus({
      anchorCr: '-1.75',
      anchorCi: '0.0',
      panOffsetX: FLOAT_EXP_ZERO,
      panOffsetY: FLOAT_EXP_ZERO,
      zoomExp: floatExpFromPowerOf10(-20),
      aspect: 1.5,
      maxIter: 2000,
    });
    expect(posted.length).toBe(2);
    expect((posted[1] as { type: string; requestId: number }).type).toBe('find-nucleus');
    expect(busyTransitions).toEqual([true]);

    // Orbit completes first -> still busy because nucleus is in flight
    worker.onmessage!({
      data: {
        type: 'deep-zoom',
        requestId: 1,
        newAnchorCr: '-1.75',
        newAnchorCi: '0.0',
        newAnchorZr: '0',
        newAnchorZi: '0',
        appliedPanX: FLOAT_EXP_ZERO,
        appliedPanY: FLOAT_EXP_ZERO,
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
        escapedIter: 2000,
        escaped: false,
      },
    } as MessageEvent);
    expect(receivedOrbits).toEqual([1]);
    expect(orch.busy).toBe(true);
    expect(busyTransitions).toEqual([true]);

    // Nucleus completes -> now transitions to idle
    const sizeExp = floatExpFromNumber(0.019);
    worker.onmessage!({
      data: {
        type: 'find-nucleus',
        requestId: 2,
        cr: '-1.75487766624669276',
        ci: '0.0',
        period: 3,
        sizeExp,
        converged: true,
      },
    } as MessageEvent);

    const res = await nucleusPromise;
    expect(res).toEqual({
      cr: '-1.75487766624669276',
      ci: '0.0',
      period: 3,
      sizeExp,
      converged: true,
    });
    expect(orch.busy).toBe(false);
    expect(busyTransitions).toEqual([true, false]);

    orch.destroy();
  });

  it('supersedes repeated findNucleus calls and ignores stale responses', async () => {
    const { worker, posted } = createMockWorker();
    const orch = new DeepZoomOrchestrator(
      () => {},
      () => null,
      undefined,
      () => worker,
    );

    const p1 = orch.findNucleus({
      anchorCr: '-1.0',
      anchorCi: '0.0',
      panOffsetX: FLOAT_EXP_ZERO,
      panOffsetY: FLOAT_EXP_ZERO,
      zoomExp: floatExpFromNumber(0.5),
      aspect: 1.0,
      maxIter: 500,
    });
    const p2 = orch.findNucleus({
      anchorCr: '-1.75',
      anchorCi: '0.0',
      panOffsetX: FLOAT_EXP_ZERO,
      panOffsetY: FLOAT_EXP_ZERO,
      zoomExp: floatExpFromNumber(0.1),
      aspect: 1.0,
      maxIter: 500,
    });

    expect(await p1).toBeNull();
    expect(posted.length).toBe(2);
    expect(orch.busy).toBe(true);

    // Late response for superseded request #1 must be ignored and keep busy=true
    worker.onmessage!({
      data: {
        type: 'find-nucleus',
        requestId: 1,
        cr: '-1.0',
        ci: '0.0',
        period: 2,
        sizeExp: floatExpFromNumber(0.5),
        converged: true,
      },
    } as MessageEvent);
    expect(orch.busy).toBe(true);

    // Response for active request #2 resolves p2
    const sizeExp3 = floatExpFromNumber(0.019);
    worker.onmessage!({
      data: {
        type: 'find-nucleus',
        requestId: 2,
        cr: '-1.75487766624669276',
        ci: '0.0',
        period: 3,
        sizeExp: sizeExp3,
        converged: true,
      },
    } as MessageEvent);

    expect(await p2).toEqual({
      cr: '-1.75487766624669276',
      ci: '0.0',
      period: 3,
      sizeExp: sizeExp3,
      converged: true,
    });
    expect(orch.busy).toBe(false);
    orch.destroy();
  });

  it('cancels pending nucleus searches on navigation and discards late replies', async () => {
    const { worker } = createMockWorker();
    const busyTransitions: boolean[] = [];
    const orch = new DeepZoomOrchestrator(
      () => {},
      () => null,
      (busy) => busyTransitions.push(busy),
      () => worker,
    );

    const p = orch.findNucleus({
      anchorCr: '-1.75',
      anchorCi: '0.0',
      panOffsetX: FLOAT_EXP_ZERO,
      panOffsetY: FLOAT_EXP_ZERO,
      zoomExp: floatExpFromNumber(0.1),
      aspect: 1.0,
      maxIter: 500,
    });
    expect(orch.busy).toBe(true);

    orch.cancelPendingLandmark();
    expect(await p).toBeNull();
    expect(orch.busy).toBe(false);
    expect(busyTransitions).toEqual([true, false]);

    // Late worker response after cancellation is safely ignored
    worker.onmessage!({
      data: {
        type: 'find-nucleus',
        requestId: 1,
        cr: '-1.75487766624669276',
        ci: '0.0',
        period: 3,
        sizeExp: floatExpFromNumber(0.019),
        converged: true,
      },
    } as MessageEvent);
    expect(orch.busy).toBe(false);
    orch.destroy();
  });

  it('multiplexes findMisiurewicz and refineNucleus over the shared landmark slot with cross-method superseding', async () => {
    const { worker, posted } = createMockWorker();
    const orch = new DeepZoomOrchestrator(
      () => {},
      () => null,
      undefined,
      () => worker,
    );

    // 1) Start a nucleus search, then supersede it with findMisiurewicz
    const pNucleus = orch.findNucleus({
      anchorCr: '-1.75',
      anchorCi: '0.0',
      panOffsetX: FLOAT_EXP_ZERO,
      panOffsetY: FLOAT_EXP_ZERO,
      zoomExp: floatExpFromNumber(0.1),
      aspect: 1.5,
      maxIter: 1000,
    });
    const pMis = orch.findMisiurewicz({
      anchorCr: '-1.543689',
      anchorCi: '0.0',
      panOffsetX: FLOAT_EXP_ZERO,
      panOffsetY: FLOAT_EXP_ZERO,
      targetOffsetX: floatExpFromNumber(0.01),
      targetOffsetY: FLOAT_EXP_ZERO,
      zoomExp: floatExpFromNumber(0.1),
      aspect: 1.5,
      maxIter: 1000,
      searchRadiusScale: 0.25,
    });

    expect(await pNucleus).toBeNull();
    expect(posted.length).toBe(2);
    expect((posted[1] as { type: string; searchRadiusScale?: number }).type).toBe(
      'find-misiurewicz',
    );
    expect((posted[1] as { searchRadiusScale?: number }).searchRadiusScale).toBe(0.25);

    worker.onmessage!({
      data: {
        type: 'find-misiurewicz',
        requestId: 2,
        cr: '-1.54368901269207636157',
        ci: '0.0',
        preperiod: 3,
        period: 1,
        converged: true,
      },
    } as MessageEvent);

    expect(await pMis).toEqual({
      cr: '-1.54368901269207636157',
      ci: '0.0',
      preperiod: 3,
      period: 1,
      converged: true,
    });
    expect(orch.busy).toBe(false);

    // 2) refineNucleus propagates targetZoomExp and returns refined sizeExp
    const targetZoomExp = floatExpFromPowerOf10(-35);
    const refinedSize = floatExpFromPowerOf10(-36, 2.5);
    const pRefine = orch.refineNucleus({
      cr: '-1.75487766624669276',
      ci: '0.0',
      period: 3,
      targetZoomExp,
    });
    expect(posted.length).toBe(3);
    expect((posted[2] as { type: string; period: number }).type).toBe('refine-nucleus');
    expect((posted[2] as { period: number }).period).toBe(3);
    expect(orch.busy).toBe(true);

    worker.onmessage!({
      data: {
        type: 'refine-nucleus',
        requestId: 3,
        cr: '-1.75487766624669276004950889635852869',
        ci: '0.0',
        period: 3,
        sizeExp: refinedSize,
        converged: true,
      },
    } as MessageEvent);

    expect(await pRefine).toEqual({
      cr: '-1.75487766624669276004950889635852869',
      ci: '0.0',
      period: 3,
      sizeExp: refinedSize,
      converged: true,
    });
    expect(orch.busy).toBe(false);

    orch.destroy();
  });

  it('rejects pending nucleus promise on worker error and resolves null on destroy', async () => {
    const { worker } = createMockWorker();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const orch = new DeepZoomOrchestrator(
      () => {},
      () => null,
      undefined,
      () => worker,
    );

    // 1) Payload error from worker
    const pErr = orch.findNucleus({
      anchorCr: 'bad',
      anchorCi: '0.0',
      panOffsetX: FLOAT_EXP_ZERO,
      panOffsetY: FLOAT_EXP_ZERO,
      zoomExp: floatExpFromNumber(0.1),
      aspect: 1.0,
      maxIter: 500,
    });
    worker.onmessage!({
      data: {
        type: 'find-nucleus',
        requestId: 1,
        cr: 'bad',
        ci: '0.0',
        period: 0,
        sizeExp: FLOAT_EXP_ZERO,
        converged: false,
        error: 'invalid decimal',
      },
    } as MessageEvent);
    await expect(pErr).rejects.toThrow('invalid decimal');
    expect(orch.busy).toBe(false);

    // 2) Fatal worker.onerror
    const pFatal = orch.findNucleus({
      anchorCr: '-1.0',
      anchorCi: '0.0',
      panOffsetX: FLOAT_EXP_ZERO,
      panOffsetY: FLOAT_EXP_ZERO,
      zoomExp: floatExpFromNumber(0.1),
      aspect: 1.0,
      maxIter: 500,
    });
    worker.onerror!({ message: 'wasm trap' } as ErrorEvent);
    await expect(pFatal).rejects.toThrow('wasm trap');
    expect(orch.busy).toBe(false);

    // 3) destroy() cleans up pending promise cleanly
    const pDestroy = orch.findNucleus({
      anchorCr: '-1.0',
      anchorCi: '0.0',
      panOffsetX: FLOAT_EXP_ZERO,
      panOffsetY: FLOAT_EXP_ZERO,
      zoomExp: floatExpFromNumber(0.1),
      aspect: 1.0,
      maxIter: 500,
    });
    orch.destroy();
    expect(await pDestroy).toBeNull();
    expect(orch.busy).toBe(false);

    errorSpy.mockRestore();
  });

  it('computes one-shot export orbits without invoking onPayloadReady and handles error/abort/destroy', async () => {
    const { worker, posted } = createMockWorker();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const onPayloadReady = vi.fn();

    const orch = new DeepZoomOrchestrator(
      onPayloadReady,
      () => null,
      undefined,
      () => worker,
    );

    const baseInput: DeepZoomRequestInput = {
      anchorCr: '-1.75',
      anchorCi: '0.0',
      anchorZr: '0.0',
      anchorZi: '0.0',
      panOffsetX: FLOAT_EXP_ZERO,
      panOffsetY: FLOAT_EXP_ZERO,
      zoomExp: floatExpFromPowerOf10(-30),
      maxIter: 4000,
      isJulia: false,
      aspect: 16 / 9,
    };

    // 1) Happy path: resolves response without touching onPayloadReady
    const pOk = orch.computeExportOrbit(baseInput);
    expect(posted.length).toBe(1);
    expect((posted[0] as { exportOnly?: boolean }).exportOnly).toBe(true);
    expect(orch.busy).toBe(true);

    worker.onmessage!({
      data: {
        type: 'deep-zoom',
        requestId: 1,
        exportOnly: true,
        newAnchorCr: '-1.75',
        newAnchorCi: '0.0',
        newAnchorZr: '0.0',
        newAnchorZi: '0.0',
        appliedPanX: FLOAT_EXP_ZERO,
        appliedPanY: FLOAT_EXP_ZERO,
        refOffsetX: FLOAT_EXP_ZERO,
        refOffsetY: FLOAT_EXP_ZERO,
        primaryOrbit: new Uint32Array([1, 2, 3, 4]),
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

    const res = await pOk;
    expect(res.primaryLen).toBe(1);
    expect(onPayloadReady).not.toHaveBeenCalled();
    expect(orch.busy).toBe(false);

    // 2) AbortSignal rejects cleanly and ignores late worker reply
    const controller = new AbortController();
    const pAbort = orch.computeExportOrbit(baseInput, controller.signal);
    controller.abort();
    await expect(pAbort).rejects.toMatchObject({ name: 'AbortError' });
    expect(orch.busy).toBe(false);

    worker.onmessage!({
      data: {
        type: 'deep-zoom',
        requestId: 2,
        exportOnly: true,
        newAnchorCr: '-1.75',
        newAnchorCi: '0.0',
        newAnchorZr: '0.0',
        newAnchorZi: '0.0',
        appliedPanX: FLOAT_EXP_ZERO,
        appliedPanY: FLOAT_EXP_ZERO,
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
        escapedIter: 4000,
        escaped: false,
      },
    } as MessageEvent);
    expect(onPayloadReady).not.toHaveBeenCalled();

    // 3) Worker error rejects pending export orbit
    const pWorkerErr = orch.computeExportOrbit(baseInput);
    worker.onerror!({ message: 'oom' } as ErrorEvent);
    await expect(pWorkerErr).rejects.toThrow('oom');
    expect(orch.busy).toBe(false);

    // 4) destroy() rejects pending export orbit
    const pDestroyExport = orch.computeExportOrbit(baseInput);
    orch.destroy();
    await expect(pDestroyExport).rejects.toThrow('DeepZoomOrchestrator destroyed');
    expect(orch.busy).toBe(false);

    errorSpy.mockRestore();
  });

  it('passes through cacheHit metadata on both live and export orbit responses', async () => {
    const { worker } = createMockWorker();
    const liveCacheHits: Array<boolean | undefined> = [];

    const orch = new DeepZoomOrchestrator(
      (res) => liveCacheHits.push(res.cacheHit),
      () => ({
        anchorCr: '-0.75',
        anchorCi: '0.1',
        anchorZr: '0',
        anchorZi: '0',
        panOffsetX: FLOAT_EXP_ZERO,
        panOffsetY: FLOAT_EXP_ZERO,
        zoomExp: floatExpFromPowerOf10(-30),
        maxIter: 2000,
        isJulia: false,
        aspect: 1.5,
      }),
      undefined,
      () => worker,
    );

    // 1) Live orbit cache miss -> cacheHit: false
    orch.notifyStateChanged();
    worker.onmessage!({
      data: {
        type: 'deep-zoom',
        requestId: 1,
        newAnchorCr: '-0.75',
        newAnchorCi: '0.1',
        newAnchorZr: '0',
        newAnchorZi: '0',
        appliedPanX: FLOAT_EXP_ZERO,
        appliedPanY: FLOAT_EXP_ZERO,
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
        escapedIter: 2000,
        escaped: false,
        cacheHit: false,
      },
    } as MessageEvent);

    // 2) Live orbit cache hit -> cacheHit: true
    orch.notifyStateChanged();
    worker.onmessage!({
      data: {
        type: 'deep-zoom',
        requestId: 2,
        newAnchorCr: '-0.75',
        newAnchorCi: '0.1',
        newAnchorZr: '0',
        newAnchorZi: '0',
        appliedPanX: FLOAT_EXP_ZERO,
        appliedPanY: FLOAT_EXP_ZERO,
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
        escapedIter: 2000,
        escaped: false,
        cacheHit: true,
      },
    } as MessageEvent);

    expect(liveCacheHits).toEqual([false, true]);

    // 3) Export orbit cache hit -> cacheHit: true
    const exportPromise = orch.computeExportOrbit({
      anchorCr: '-0.75',
      anchorCi: '0.1',
      anchorZr: '0',
      anchorZi: '0',
      panOffsetX: FLOAT_EXP_ZERO,
      panOffsetY: FLOAT_EXP_ZERO,
      zoomExp: floatExpFromPowerOf10(-30),
      maxIter: 2000,
      isJulia: false,
      aspect: 1.5,
    });
    worker.onmessage!({
      data: {
        type: 'deep-zoom',
        requestId: 3,
        exportOnly: true,
        newAnchorCr: '-0.75',
        newAnchorCi: '0.1',
        newAnchorZr: '0',
        newAnchorZi: '0',
        appliedPanX: FLOAT_EXP_ZERO,
        appliedPanY: FLOAT_EXP_ZERO,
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
        escapedIter: 2000,
        escaped: false,
        cacheHit: true,
      },
    } as MessageEvent);

    const exportRes = await exportPromise;
    expect(exportRes.cacheHit).toBe(true);
    expect(liveCacheHits).toEqual([false, true]);

    orch.destroy();
  });

  it('drops stale in-flight live orbit after invalidateInFlightOrbit and dispatches pending fresh orbit', () => {
    const { worker, posted } = createMockWorker();
    const received: number[] = [];
    const busyTransitions: boolean[] = [];
    let currentAnchor = '-0.75';

    const orch = new DeepZoomOrchestrator(
      (res) => received.push(res.requestId),
      () => ({
        anchorCr: currentAnchor,
        anchorCi: '0.1',
        anchorZr: '0',
        anchorZi: '0',
        panOffsetX: FLOAT_EXP_ZERO,
        panOffsetY: FLOAT_EXP_ZERO,
        zoomExp: floatExpFromPowerOf10(-30),
        maxIter: 2000,
        isJulia: false,
        aspect: 1.5,
      }),
      (busy) => busyTransitions.push(busy),
      () => worker,
    );

    // 1) Orbit #1 dispatched for Location A
    orch.notifyStateChanged();
    expect(posted.length).toBe(1);
    expect(orch.busy).toBe(true);

    // 2) Discrete jump to Location B while Orbit #1 is in flight
    currentAnchor = '-1.75';
    orch.invalidateInFlightOrbit();
    orch.notifyStateChanged();
    expect(posted.length).toBe(1); // still waiting on worker slot

    // 3) Stale reply for Orbit #1 arrives -> MUST be dropped before onPayloadReady,
    //    and pending Orbit #2 for Location B must immediately dispatch
    worker.onmessage!({
      data: {
        type: 'deep-zoom',
        requestId: 1,
        newAnchorCr: '-0.75',
        newAnchorCi: '0.1',
        newAnchorZr: '0',
        newAnchorZi: '0',
        appliedPanX: FLOAT_EXP_ZERO,
        appliedPanY: FLOAT_EXP_ZERO,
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
        escapedIter: 2000,
        escaped: false,
      },
    } as MessageEvent);

    expect(received).toEqual([]);
    expect(posted.length).toBe(2);
    expect((posted[1] as { anchorCr: string; requestId: number }).anchorCr).toBe('-1.75');
    expect((posted[1] as { requestId: number }).requestId).toBe(2);
    expect(orch.busy).toBe(true);

    // 4) Reply for Orbit #2 arrives -> accepted
    worker.onmessage!({
      data: {
        type: 'deep-zoom',
        requestId: 2,
        newAnchorCr: '-1.75',
        newAnchorCi: '0.1',
        newAnchorZr: '0',
        newAnchorZi: '0',
        appliedPanX: FLOAT_EXP_ZERO,
        appliedPanY: FLOAT_EXP_ZERO,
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
        escapedIter: 2000,
        escaped: false,
      },
    } as MessageEvent);

    expect(received).toEqual([2]);
    expect(orch.busy).toBe(false);
    expect(busyTransitions).toEqual([true, false]);

    orch.destroy();
  });

  it('multiplexes rebaseAnchor over the shared worker and handles error, onerror, and destroy cleanup', async () => {
    const { worker, posted } = createMockWorker();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const orch = new DeepZoomOrchestrator(
      () => {},
      () => null,
      undefined,
      () => worker,
    );

    const baseInput = {
      anchorCr: '-0.75',
      anchorCi: '0.1',
      anchorZr: '0.0',
      anchorZi: '0.0',
      panOffsetX: floatExpFromPowerOf10(-30, 1.5),
      panOffsetY: floatExpFromPowerOf10(-30, -2.5),
      zoomExp: floatExpFromPowerOf10(-30),
      isJulia: false,
    };

    // 1) Happy path
    const pOk = orch.rebaseAnchor(baseInput);
    expect(posted.length).toBe(1);
    expect((posted[0] as { type: string; requestId: number }).type).toBe('rebase-anchor');
    expect(orch.busy).toBe(true);

    worker.onmessage!({
      data: {
        type: 'rebase-anchor',
        requestId: 1,
        cr: '-0.7499999999999999999999999999985',
        ci: '0.0999999999999999999999999999975',
        zr: '0.0',
        zi: '0.0',
      },
    } as MessageEvent);

    expect(await pOk).toEqual({
      cr: '-0.7499999999999999999999999999985',
      ci: '0.0999999999999999999999999999975',
      zr: '0.0',
      zi: '0.0',
    });
    expect(orch.busy).toBe(false);

    // 2) Payload error
    const pPayloadErr = orch.rebaseAnchor(baseInput);
    worker.onmessage!({
      data: {
        type: 'rebase-anchor',
        requestId: 2,
        cr: '-0.75',
        ci: '0.1',
        zr: '0.0',
        zi: '0.0',
        error: 'bad decimal',
      },
    } as MessageEvent);
    await expect(pPayloadErr).rejects.toThrow('bad decimal');
    expect(orch.busy).toBe(false);

    // 3) Fatal worker.onerror
    const pFatal = orch.rebaseAnchor(baseInput);
    worker.onerror!({ message: 'worker crashed' } as ErrorEvent);
    await expect(pFatal).rejects.toThrow('worker crashed');
    expect(orch.busy).toBe(false);

    // 4) destroy() rejects pending rebase
    const pDestroy = orch.rebaseAnchor(baseInput);
    orch.destroy();
    await expect(pDestroy).rejects.toThrow('DeepZoomOrchestrator destroyed');
    expect(orch.busy).toBe(false);

    errorSpy.mockRestore();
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
    const ctx = buildMathContext(s, renderStore.getState(), 2);
    expect(ctx.panOffsetX!.mantissa).toBeCloseTo(-refOffsetX.mantissa, 6);
    expect(ctx.panOffsetX!.exp).toBe(refOffsetX.exp);
    expect(ctx.panOffsetY!.mantissa).toBeCloseTo(-refOffsetY.mantissa, 6);
    expect(ctx.panOffsetY!.exp).toBe(refOffsetY.exp);
  });

  it('snapToLandmark centers anchors, clears offsets, invalidates deep orbit, and clears status on navigation', () => {
    const zoom = floatExpFromPowerOf10(-40);
    const sizeExp = floatExpFromPowerOf10(-42, 1.9);
    viewportStore
      .getState()
      .setAnchorsAndDeltas('0.0', '0.0', '-1.75', '0.0', 0, 0, 0.01, -0.02, zoom, 0.0, 2.0);
    viewportStore
      .getState()
      .applyDeepOrbitAnchor(
        '-1.75',
        '0.0',
        '0.0',
        '0.0',
        FLOAT_EXP_ZERO,
        FLOAT_EXP_ZERO,
        floatExpFromPowerOf10(-40, 0.25),
        floatExpFromPowerOf10(-40, -0.25),
      );
    viewportStore.getState().panAndZoom(0.1, -0.1, 1.0, 0.0);

    viewportStore.getState().snapToLandmark('-1.75487766624669276', '0.0', {
      kind: 'nucleus',
      period: 3,
      preperiod: 0,
      sizeExp,
    });

    const s = viewportStore.getState();
    expect(s.anchorCr).toBe('-1.75487766624669276');
    expect(s.anchorCi).toBe('0.0');
    expect(s.deltaCr).toBe(0);
    expect(s.deltaCi).toBe(0);
    expect(s.panOffsetX.mantissa).toBe(0);
    expect(s.panOffsetY.mantissa).toBe(0);
    expect(s.refOffsetX.mantissa).toBe(0);
    expect(s.refOffsetY.mantissa).toBe(0);
    expect(s.hasDeepOrbit).toBe(false);
    expect(s.zoomExp).toEqual(zoom);
    expect(s.lastLandmarkResult).toEqual({
      kind: 'nucleus',
      period: 3,
      preperiod: 0,
      sizeExp,
      converged: true,
      cr: '-1.75487766624669276',
      ci: '0.0',
    });

    // Manual navigation clears transient landmark status
    viewportStore.getState().panAndZoom(0.05, 0, 1.0, 0);
    expect(viewportStore.getState().lastLandmarkResult).toBeNull();
  });
});
