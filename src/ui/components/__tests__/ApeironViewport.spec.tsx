import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, act, fireEvent, cleanup } from '@testing-library/react';
import { ApeironViewport } from '../ApeironViewport';
import App from '../../App';
import { viewportStore } from '../../stores/viewportStore';
import { renderStore } from '../../stores/renderStore';
import { engineBridge } from '../../../engine/engineBridge';
import type { InitEngineOptions } from '../../../engine/initEngine';
import { WebGPUInitError, createWebGPUErrorInfo } from '../../../engine/webgpuSupport';
import type { RenderFrameDescriptor } from '../../../engine/RenderFrameDescriptor';
import * as imageEncode from '../../../util/imageEncode';
import {
  FLOAT_EXP_ZERO,
  floatExpFromNumber,
  floatExpFromPowerOf10,
  floatExpLog10,
} from '../../../util/floatExp';

// Mock the WebGPU engine initialization since it crashes in JSDOM (no virtual GPU adapter)
const { renderFrameMock, exportStillMock, setCacheLayersMock, initEngineMock } = vi.hoisted(() => {
  const renderFrameMock = vi.fn();
  const exportStillMock = vi.fn().mockResolvedValue({
    pixels: new Uint8ClampedArray(16),
    width: 2,
    height: 2,
    tilesRendered: 1,
  });
  let currentCacheLayers = 1;
  const setCacheLayersMock = vi.fn((layers: number) => {
    currentCacheLayers = layers;
  });
  return {
    renderFrameMock,
    exportStillMock,
    setCacheLayersMock,
    initEngineMock: vi.fn().mockImplementation(async () => {
      currentCacheLayers = 1;
      return {
        device: {
          limits: {
            maxStorageBufferBindingSize: 128 * 1024 * 1024,
            maxTextureArrayLayers: 256,
          },
        },
        renderFrame: renderFrameMock,
        setDeepZoomOrbits: vi.fn(),
        exportStill: exportStillMock,
        resize: vi.fn((layers?: number) => {
          if (layers !== undefined) currentCacheLayers = layers;
        }),
        getCacheLayers: vi.fn(() => currentCacheLayers),
        setCacheLayers: setCacheLayersMock,
        destroy: vi.fn(),
        getMathPassMs: vi.fn().mockReturnValue(14),
        getMathPassTiming: vi.fn().mockReturnValue({
          sampleId: 1,
          gpuMs: 14,
          stepLimit: 1000,
          isFirstSlice: false,
        }),
        isIterationTargetMet: vi.fn().mockReturnValue(true),
        didLastFrameDispatch: vi.fn().mockReturnValue(true),
        isComputeInFlight: vi.fn().mockReturnValue(false),
        setOnGlitchesDetected: vi.fn(),
      };
    }),
  };
});

vi.mock('../../../engine/initEngine', () => ({
  initEngine: initEngineMock,
}));

// Mock the global Worker constructor so the Rust WASM worker never actually
// loads rust_math.js in JSDOM. Without this mock the worker's async import
// fires AFTER the test environment is torn down, producing an
// EnvironmentTeardownError unhandled error in the Vitest pool.
class MockWorker {
  onmessage: ((e: MessageEvent) => void) | null = null;
  onerror: ((e: ErrorEvent) => void) | null = null;
  postMessage = vi.fn();
  terminate = vi.fn();
}
vi.stubGlobal('Worker', MockWorker);

describe('ApeironViewport Orchestration', () => {
  let workerPostMessage: ReturnType<typeof vi.fn>;
  let createdWorker: {
    postMessage: ReturnType<typeof vi.fn>;
    terminate: ReturnType<typeof vi.fn>;
    onmessage: ((ev: MessageEvent) => void) | null;
    onerror: ((ev: ErrorEvent) => void) | null;
  } | null;

  beforeEach(() => {
    window.HTMLElement.prototype.setPointerCapture = vi.fn();
    window.HTMLElement.prototype.releasePointerCapture = vi.fn();
    vi.useFakeTimers();

    workerPostMessage = vi.fn();
    createdWorker = null;
    window.Worker = vi.fn().mockImplementation(function () {
      const mockWorker = {
        postMessage: workerPostMessage,
        terminate: vi.fn(),
        onmessage: null as ((ev: MessageEvent) => void) | null,
        onerror: null as ((ev: ErrorEvent) => void) | null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      };
      createdWorker = mockWorker;
      return mockWorker;
    }) as unknown as typeof Worker;

    // Reset our zustand store
    viewportStore.setState({
      anchorZr: '0.0',
      anchorZi: '0.0',
      anchorCr: '-0.8',
      anchorCi: '0.156',
      deltaZr: 0,
      deltaZi: 0,
      deltaCr: 0,
      deltaCi: 0,
      panOffsetX: FLOAT_EXP_ZERO,
      panOffsetY: FLOAT_EXP_ZERO,
      zoom: 1.5,
      zoomExp: floatExpFromNumber(1.5),
      sliceAngle: 0,
      exponent: 2.0,
      paletteMaxIter: 150,
      interactionState: 'STATIC',
      interactionTool: 'pan',
      lastLandmarkResult: null,
      engineError: null,
      isTelemetryOpen: false,
      roll: 0,
      projectionMode: 'planar',
    });
    viewportStore.getState().resetHistoryToCurrent();
    renderStore.setState({
      liveCacheMode: 'auto',
      resolvedLiveCacheLayers: 1,
    });
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it('updates sliceAngle constraints during middle-mouse 4D dragging', async () => {
    const { container } = render(<ApeironViewport />);
    const canvas = container.querySelector('canvas')!;

    canvas.getBoundingClientRect = vi
      .fn()
      .mockReturnValue({ left: 0, top: 0, width: 1000, height: 1000 });

    expect(viewportStore.getState().sliceAngle).toBe(0);

    // Simulate middle mouse down
    fireEvent.pointerDown(canvas, {
      pointerId: 1,
      pointerType: 'mouse',
      button: 1,
      clientX: 100,
      clientY: 100,
    });

    act(() => {
      fireEvent.pointerMove(canvas, {
        pointerId: 1,
        pointerType: 'mouse',
        button: 1,
        clientX: 200,
        clientY: 100,
      });
    });

    // Angle should have increased
    const updatedAngle = viewportStore.getState().sliceAngle;
    expect(updatedAngle).toBeGreaterThan(0);

    fireEvent.pointerUp(canvas, { pointerId: 1, pointerType: 'mouse', button: 1 });
  });

  it('handles pinch-to-zoom multi-touch centroid math', async () => {
    const { container } = render(<ApeironViewport />);
    const canvas = container.querySelector('canvas')!;

    // Mock rect
    canvas.getBoundingClientRect = vi
      .fn()
      .mockReturnValue({ left: 0, top: 0, width: 1000, height: 1000 });

    fireEvent.pointerDown(canvas, { pointerId: 1, clientX: 400, clientY: 500 });
    fireEvent.pointerDown(canvas, { pointerId: 2, clientX: 600, clientY: 500 });

    const initialZoom = viewportStore.getState().zoom;

    act(() => {
      // Move pointers further apart (pinch out to zoom in)
      fireEvent.pointerMove(canvas, { pointerId: 1, clientX: 300, clientY: 500 });
      fireEvent.pointerMove(canvas, { pointerId: 2, clientX: 700, clientY: 500 });
    });

    const newZoom = viewportStore.getState().zoom;
    expect(newZoom).toBeLessThan(initialZoom); // Zoomed in

    fireEvent.pointerUp(canvas, { pointerId: 1 });
    fireEvent.pointerUp(canvas, { pointerId: 2 });
  });

  it('forces f32 precision override even while possessing orbits', async () => {
    act(() => {
      viewportStore.setState({
        zoom: 1e-5,
      });
      renderStore.setState({
        renderMode: 'f32',
      });
    });

    render(<ApeironViewport />);

    // Flush microtasks to allow abstract initEngine Promise to resolve
    await act(async () => {
      await Promise.resolve();
    });

    // Wait for the renderFrame loop to be called
    act(() => {
      vi.advanceTimersByTime(50); // multiple frames
    });

    expect(renderFrameMock).toHaveBeenCalled();
    // renderFrame now receives a single RenderFrameDescriptor object
    const desc: RenderFrameDescriptor = renderFrameMock.mock.calls[0][0];

    // If 'f32', it combines anchors with deltas directly instead of treating them as purely delta passes.
    // Cr anchor is -0.8, delta is 0.
    expect(desc.context.cr).toBeCloseTo(-0.8);
  });

  it('resets accumulation (Sample 0 on g_buffer_0) strictly on geometry change', async () => {
    act(() => {
      viewportStore.setState({ zoom: 1.0, interactionState: 'STATIC', anchorCr: '-0.8' });
    });

    render(<ApeironViewport />);

    await act(async () => {
      await Promise.resolve();
    });

    // Advance 1 frame
    act(() => {
      vi.advanceTimersByTime(16);
    });

    // First frame: Sample 0 DEEPENING on g_buffer_0 (loadCheckpoint=false, writeToScratch=false).
    expect(renderFrameMock).toHaveBeenCalled();
    let desc: RenderFrameDescriptor = renderFrameMock.mock.calls[0][0];
    expect(desc.command.loadCheckpoint).toBe(false);
    expect(desc.command.writeToScratch).toBe(false);
    expect(desc.command.presentAccum).toBe(false);

    renderFrameMock.mockClear();

    // Second frame: Sample 0 completed -> commits Sample 0 and starts Sample 1 on g_buffer_scratch.
    act(() => {
      vi.advanceTimersByTime(16);
    });
    desc = renderFrameMock.mock.calls[0][0];
    expect(desc.command.writeToScratch).toBe(true);
    expect(desc.command.commitAccumSample).toBe(true);
    expect(desc.command.clearAccum).toBe(true);
    expect(desc.command.presentAccum).toBe(true);

    renderFrameMock.mockClear();

    // Now change geometry abruptly while STATIC
    act(() => {
      viewportStore.setState({ anchorCr: '-0.5' });
    });

    // Advance 1 frame
    act(() => {
      vi.advanceTimersByTime(16);
    });

    // Geometry change resets to fresh Sample 0 on g_buffer_0
    desc = renderFrameMock.mock.calls[0][0];
    expect(desc.command.loadCheckpoint).toBe(false);
    expect(desc.command.writeToScratch).toBe(false);
    expect(desc.command.commitAccumSample).toBe(false);
    expect(desc.command.presentAccum).toBe(false);
  });

  it('commits aspect-locked Shift+drag box-zoom while keeping interactionState STATIC', () => {
    const { container, getByTestId } = render(<ApeironViewport />);
    const canvas = container.querySelector('canvas')!;
    const overlay = getByTestId('box-zoom-overlay');

    canvas.getBoundingClientRect = vi
      .fn()
      .mockReturnValue({ left: 0, top: 0, width: 1000, height: 500 });

    expect(overlay.style.display).toBe('none');

    // Drag a box covering the top-right quarter: (500, 0) -> (1000, 250)
    fireEvent.pointerDown(canvas, {
      pointerId: 1,
      pointerType: 'mouse',
      button: 0,
      shiftKey: true,
      clientX: 500,
      clientY: 0,
    });
    expect(viewportStore.getState().interactionState).toBe('STATIC');

    fireEvent.pointerMove(canvas, {
      pointerId: 1,
      pointerType: 'mouse',
      shiftKey: true,
      clientX: 1000,
      clientY: 250,
    });

    // Overlay is updated directly via DOM ref style without React state
    expect(overlay.style.display).toBe('block');
    expect(overlay.style.left).toBe('500px');
    expect(overlay.style.top).toBe('0px');
    expect(overlay.style.width).toBe('500px');
    expect(overlay.style.height).toBe('250px');
    expect(viewportStore.getState().interactionState).toBe('STATIC');

    fireEvent.pointerUp(canvas, { pointerId: 1, pointerType: 'mouse', button: 0 });

    expect(overlay.style.display).toBe('none');
    const state = viewportStore.getState();
    // Zoom halved from 1.5 -> 0.75
    expect(state.zoom).toBeCloseTo(0.75, 6);
    // Top-right quarter center is ndc (+0.5, +0.5), aspect = 2 -> ndcDx = +1.0, ndcDy = +0.5
    // Multiplied by oldZoom (1.5): deltaCr = +1.5, deltaCi = +0.75
    expect(state.deltaCr).toBeCloseTo(1.5, 6);
    expect(state.deltaCi).toBeCloseTo(0.75, 6);
    expect(state.interactionTool).toBe('pan');
  });

  it('keeps Alt+drag for 4D slice rotation rather than box-zoom', () => {
    const { container, getByTestId } = render(<ApeironViewport />);
    const canvas = container.querySelector('canvas')!;
    const overlay = getByTestId('box-zoom-overlay');

    canvas.getBoundingClientRect = vi
      .fn()
      .mockReturnValue({ left: 0, top: 0, width: 1000, height: 1000 });

    fireEvent.pointerDown(canvas, {
      pointerId: 1,
      pointerType: 'mouse',
      button: 0,
      altKey: true,
      clientX: 100,
      clientY: 100,
    });
    fireEvent.pointerMove(canvas, {
      pointerId: 1,
      pointerType: 'mouse',
      altKey: true,
      clientX: 250,
      clientY: 100,
    });

    expect(overlay.style.display).toBe('none');
    expect(viewportStore.getState().sliceAngle).toBeGreaterThan(0);

    fireEvent.pointerUp(canvas, { pointerId: 1, pointerType: 'mouse', button: 0 });
  });

  it('cancels active box-zoom on Escape without modifying viewport state', () => {
    const { container, getByTestId } = render(<ApeironViewport />);
    const canvas = container.querySelector('canvas')!;
    const overlay = getByTestId('box-zoom-overlay');

    canvas.getBoundingClientRect = vi
      .fn()
      .mockReturnValue({ left: 0, top: 0, width: 1000, height: 1000 });

    fireEvent.pointerDown(canvas, {
      pointerId: 1,
      pointerType: 'mouse',
      button: 0,
      shiftKey: true,
      clientX: 200,
      clientY: 200,
    });
    fireEvent.pointerMove(canvas, {
      pointerId: 1,
      pointerType: 'mouse',
      clientX: 600,
      clientY: 600,
    });
    expect(overlay.style.display).toBe('block');

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(overlay.style.display).toBe('none');

    // Subsequent move + release after Escape must not pan or commit zoom
    fireEvent.pointerMove(canvas, {
      pointerId: 1,
      pointerType: 'mouse',
      clientX: 700,
      clientY: 700,
    });
    fireEvent.pointerUp(canvas, { pointerId: 1, pointerType: 'mouse', button: 0 });

    expect(viewportStore.getState().zoom).toBeCloseTo(1.5, 6);
    expect(viewportStore.getState().deltaCr).toBe(0);
    expect(viewportStore.getState().deltaCi).toBe(0);
  });

  it('ignores drags below the minimum pixel threshold', () => {
    const { container } = render(<ApeironViewport />);
    const canvas = container.querySelector('canvas')!;
    canvas.getBoundingClientRect = vi
      .fn()
      .mockReturnValue({ left: 0, top: 0, width: 1000, height: 1000 });

    fireEvent.pointerDown(canvas, {
      pointerId: 1,
      pointerType: 'mouse',
      button: 0,
      shiftKey: true,
      clientX: 500,
      clientY: 500,
    });
    fireEvent.pointerMove(canvas, {
      pointerId: 1,
      pointerType: 'mouse',
      clientX: 505,
      clientY: 503,
    });
    fireEvent.pointerUp(canvas, { pointerId: 1, pointerType: 'mouse', button: 0 });

    expect(viewportStore.getState().zoom).toBeCloseTo(1.5, 6);
    expect(viewportStore.getState().deltaCr).toBe(0);
  });

  it('handles touch box-zoom one-shot reset, desktop sticky toggle, and 2-finger pinch handoff', () => {
    const { container, getByTestId } = render(<ApeironViewport />);
    const canvas = container.querySelector('canvas')!;
    const overlay = getByTestId('box-zoom-overlay');

    canvas.getBoundingClientRect = vi
      .fn()
      .mockReturnValue({ left: 0, top: 0, width: 1000, height: 1000 });

    // Enable toolbar box-zoom tool -> crosshair cursor
    viewportStore.getState().setInteractionTool('box-zoom');
    expect(canvas.style.cursor).toBe('crosshair');

    // 1) Desktop mouse drag keeps toolbar tool sticky
    fireEvent.pointerDown(canvas, {
      pointerId: 1,
      pointerType: 'mouse',
      button: 0,
      clientX: 250,
      clientY: 250,
    });
    fireEvent.pointerMove(canvas, {
      pointerId: 1,
      pointerType: 'mouse',
      clientX: 750,
      clientY: 750,
    });
    fireEvent.pointerUp(canvas, { pointerId: 1, pointerType: 'mouse', button: 0 });
    expect(viewportStore.getState().zoom).toBeCloseTo(0.75, 6);
    expect(viewportStore.getState().interactionTool).toBe('box-zoom');

    // 2) Touch drag with 2nd finger arriving mid-drag cancels box and hands off to pinch-zoom
    fireEvent.pointerDown(canvas, {
      pointerId: 10,
      pointerType: 'touch',
      clientX: 400,
      clientY: 500,
    });
    fireEvent.pointerMove(canvas, {
      pointerId: 10,
      pointerType: 'touch',
      clientX: 450,
      clientY: 550,
    });
    expect(overlay.style.display).toBe('block');

    // Second finger arrives -> cancels box-zoom immediately
    fireEvent.pointerDown(canvas, {
      pointerId: 11,
      pointerType: 'touch',
      clientX: 600,
      clientY: 500,
    });
    expect(overlay.style.display).toBe('none');
    expect(viewportStore.getState().interactionState).toBe('INTERACT_SAFE');

    const zoomBeforePinch = viewportStore.getState().zoom;
    fireEvent.pointerMove(canvas, {
      pointerId: 10,
      pointerType: 'touch',
      clientX: 300,
      clientY: 500,
    });
    fireEvent.pointerMove(canvas, {
      pointerId: 11,
      pointerType: 'touch',
      clientX: 700,
      clientY: 500,
    });
    expect(viewportStore.getState().zoom).toBeLessThan(zoomBeforePinch);

    fireEvent.pointerUp(canvas, { pointerId: 10, pointerType: 'touch' });
    fireEvent.pointerUp(canvas, { pointerId: 11, pointerType: 'touch' });
    expect(viewportStore.getState().interactionTool).toBe('box-zoom');

    // 3) Completed single-finger touch box-zoom auto-resets interactionTool to 'pan'
    const zoomBeforeTouchBox = viewportStore.getState().zoom;
    fireEvent.pointerDown(canvas, {
      pointerId: 20,
      pointerType: 'touch',
      clientX: 250,
      clientY: 250,
    });
    fireEvent.pointerMove(canvas, {
      pointerId: 20,
      pointerType: 'touch',
      clientX: 750,
      clientY: 750,
    });
    fireEvent.pointerUp(canvas, { pointerId: 20, pointerType: 'touch' });

    expect(viewportStore.getState().zoom).toBeCloseTo(zoomBeforeTouchBox * 0.5, 6);
    expect(viewportStore.getState().interactionTool).toBe('pan');
    expect(canvas.style.cursor).toBe('');
  });

  it('preserves FloatExp deep-zoom precision at 1e-400 during box-zoom', () => {
    viewportStore.setState({
      zoom: 0,
      zoomExp: floatExpFromPowerOf10(-400),
    });

    const { container } = render(<ApeironViewport />);
    const canvas = container.querySelector('canvas')!;
    canvas.getBoundingClientRect = vi
      .fn()
      .mockReturnValue({ left: 0, top: 0, width: 1000, height: 1000 });

    fireEvent.pointerDown(canvas, {
      pointerId: 1,
      pointerType: 'mouse',
      button: 0,
      shiftKey: true,
      clientX: 450,
      clientY: 450,
    });
    fireEvent.pointerMove(canvas, {
      pointerId: 1,
      pointerType: 'mouse',
      clientX: 550,
      clientY: 550,
    });
    fireEvent.pointerUp(canvas, { pointerId: 1, pointerType: 'mouse', button: 0 });

    // 100px box on 1000px viewport -> 0.1x zoom -> 1e-401
    expect(floatExpLog10(viewportStore.getState().zoomExp)).toBeCloseTo(-401, 4);
  });

  it('wires engineBridge.findNucleus to snap on convergence and discard stale snaps after panning', async () => {
    render(<ApeironViewport />);

    // 1) Trigger nucleus search via engineBridge
    const searchPromise = engineBridge.findNucleus();
    expect(workerPostMessage).toHaveBeenCalledTimes(1);
    const req1 = workerPostMessage.mock.calls[0][0] as { type: string; requestId: number };
    expect(req1.type).toBe('find-nucleus');

    // Worker replies with converged period-3 nucleus
    const sizeExp3 = floatExpFromNumber(0.019);
    await act(async () => {
      createdWorker!.onmessage!({
        data: {
          type: 'find-nucleus',
          requestId: req1.requestId,
          cr: '-1.75487766624669276',
          ci: '0.0',
          period: 3,
          sizeExp: sizeExp3,
          converged: true,
        },
      } as MessageEvent);
      await searchPromise;
    });

    expect(viewportStore.getState().anchorCr).toBe('-1.75487766624669276');
    expect(viewportStore.getState().anchorCi).toBe('0.0');
    expect(viewportStore.getState().lastLandmarkResult).toEqual({
      kind: 'nucleus',
      period: 3,
      preperiod: 0,
      sizeExp: sizeExp3,
      converged: true,
      cr: '-1.75487766624669276',
      ci: '0.0',
    });

    // 2) Start another search, then pan before worker replies -> stale reply must NOT snap back
    const search2 = engineBridge.findNucleus();
    expect(workerPostMessage).toHaveBeenCalledTimes(2);
    const req2 = workerPostMessage.mock.calls[1][0] as { type: string; requestId: number };

    act(() => {
      viewportStore.getState().panAndZoom(0.25, 0.0, 1.0, 0.0);
    });
    const deltaAfterPan = viewportStore.getState().deltaCr;
    expect(deltaAfterPan).not.toBe(0);

    await act(async () => {
      createdWorker!.onmessage!({
        data: {
          type: 'find-nucleus',
          requestId: req2.requestId,
          cr: '-1.0',
          ci: '0.0',
          period: 2,
          sizeExp: floatExpFromNumber(0.5),
          converged: true,
        },
      } as MessageEvent);
      await search2;
    });

    // Anchor must remain untouched at the panned position
    expect(viewportStore.getState().anchorCr).toBe('-1.75487766624669276');
    expect(viewportStore.getState().deltaCr).toBe(deltaAfterPan);
    expect(viewportStore.getState().lastLandmarkResult).toBeNull();
  });

  it('wires findNucleus(targetNdc), findMisiurewicz(targetNdc), and diveToMinibrot with async refineNucleus', async () => {
    render(<ApeironViewport />);

    // 1) Click-targeted findMisiurewicz sends targetOffset and searchRadiusScale=0.25
    const misPromise = engineBridge.findMisiurewicz({ x: 0.5, y: -0.25 });
    expect(workerPostMessage).toHaveBeenCalledTimes(1);
    const misReq = workerPostMessage.mock.calls[0][0] as {
      type: string;
      requestId: number;
      targetOffsetX?: { mantissa: number; exp: number };
      targetOffsetY?: { mantissa: number; exp: number };
      searchRadiusScale?: number;
    };
    expect(misReq.type).toBe('find-misiurewicz');
    expect(misReq.searchRadiusScale).toBe(0.25);
    expect(misReq.targetOffsetX?.mantissa).not.toBe(0);
    expect(misReq.targetOffsetY?.mantissa).not.toBe(0);

    await act(async () => {
      createdWorker!.onmessage!({
        data: {
          type: 'find-misiurewicz',
          requestId: misReq.requestId,
          cr: '-1.54368901269207636',
          ci: '0.0',
          preperiod: 3,
          period: 1,
          converged: true,
        },
      } as MessageEvent);
      await misPromise;
    });

    expect(viewportStore.getState().anchorCr).toBe('-1.54368901269207636');
    expect(viewportStore.getState().lastLandmarkResult).toEqual({
      kind: 'misiurewicz',
      period: 1,
      preperiod: 3,
      sizeExp: null,
      converged: true,
      cr: '-1.54368901269207636',
      ci: '0.0',
    });

    // 2) Snap to a deep minibrot nucleus, then dive -> dispatches refine-nucleus before jumping
    const deepSize = floatExpFromPowerOf10(-20);
    act(() => {
      viewportStore.getState().snapToLandmark('-1.75487766624669276', '0.0', {
        kind: 'nucleus',
        period: 3,
        preperiod: 0,
        sizeExp: deepSize,
      });
      viewportStore.getState().recordNavigationSnapshot();
    });

    const divePromise = engineBridge.diveToMinibrot();
    expect(workerPostMessage).toHaveBeenCalledTimes(2);
    const refineReq = workerPostMessage.mock.calls[1][0] as {
      type: string;
      requestId: number;
      period: number;
      targetZoomExp: { mantissa: number; exp: number };
    };
    expect(refineReq.type).toBe('refine-nucleus');
    expect(refineReq.period).toBe(3);

    await act(async () => {
      createdWorker!.onmessage!({
        data: {
          type: 'refine-nucleus',
          requestId: refineReq.requestId,
          cr: '-1.75487766624669276004950889',
          ci: '0.0',
          period: 3,
          sizeExp: deepSize,
          converged: true,
        },
      } as MessageEvent);
      await divePromise;
    });

    expect(viewportStore.getState().anchorCr).toBe('-1.75487766624669276004950889');
    expect(floatExpLog10(viewportStore.getState().zoomExp)).toBeCloseTo(-20 + Math.log10(4), 5);
    // Navigating back restores pre-dive zoom
    expect(viewportStore.getState().navigateBack()).toBe(true);
    expect(viewportStore.getState().zoom).toBeCloseTo(1.5, 5);
  });

  it('sets engineError in viewportStore when initEngine rejects', async () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    initEngineMock.mockRejectedValueOnce(
      new WebGPUInitError(createWebGPUErrorInfo('no-adapter', 'No GPU found')),
    );

    render(<ApeironViewport />);

    await act(async () => {
      await Promise.resolve();
    });

    const err = viewportStore.getState().engineError;
    expect(err).not.toBeNull();
    expect(err?.code).toBe('no-adapter');
    expect(err?.technicalDetails).toBe('No GPU found');
    consoleErrorSpy.mockRestore();
  });

  it('wires onDeviceLost to stop the render loop and record device-lost error', async () => {
    render(<ApeironViewport />);

    await act(async () => {
      await Promise.resolve();
    });

    const options = initEngineMock.mock.calls[0]?.[4] as InitEngineOptions | undefined;
    expect(options?.onDeviceLost).toBeTypeOf('function');

    renderFrameMock.mockClear();
    act(() => {
      options!.onDeviceLost!(createWebGPUErrorInfo('device-lost', 'GPU reset'));
    });

    expect(viewportStore.getState().engineError?.code).toBe('device-lost');

    // Advancing timers after device loss must not invoke renderFrame again
    act(() => {
      vi.advanceTimersByTime(64);
    });
    expect(renderFrameMock).not.toHaveBeenCalled();
  });

  it('preserves device-lost error and destroys engine when device.lost fires before initEngine resolves', async () => {
    const lostEngineDestroy = vi.fn();
    const lostEngineRenderFrame = vi.fn();

    initEngineMock.mockImplementationOnce(
      async (
        _canvas?: HTMLCanvasElement,
        _math?: string,
        _resolve?: string,
        _hist?: string,
        options?: InitEngineOptions,
      ) => {
        options?.onDeviceLost?.(createWebGPUErrorInfo('device-lost', 'Lost during init'));
        return {
          device: {
            limits: {
              maxStorageBufferBindingSize: 128 * 1024 * 1024,
              maxTextureArrayLayers: 256,
            },
          },
          renderFrame: lostEngineRenderFrame,
          setDeepZoomOrbits: vi.fn(),
          exportStill: vi.fn(),
          resize: vi.fn(),
          getCacheLayers: vi.fn().mockReturnValue(1),
          setCacheLayers: vi.fn(),
          destroy: lostEngineDestroy,
          getMathPassMs: vi.fn().mockReturnValue(14),
          getMathPassTiming: vi.fn().mockReturnValue({
            sampleId: 1,
            gpuMs: 14,
            stepLimit: 1000,
            isFirstSlice: false,
          }),
          isIterationTargetMet: vi.fn().mockReturnValue(true),
          didLastFrameDispatch: vi.fn().mockReturnValue(true),
          isComputeInFlight: vi.fn().mockReturnValue(false),
        };
      },
    );

    render(<ApeironViewport />);

    await act(async () => {
      await Promise.resolve();
    });

    expect(viewportStore.getState().engineError?.code).toBe('device-lost');
    expect(lostEngineDestroy).toHaveBeenCalledTimes(1);

    act(() => {
      vi.advanceTimersByTime(64);
    });
    expect(lostEngineRenderFrame).not.toHaveBeenCalled();
  });

  it('renders WebGPUFallback instead of HUD/Telemetry on init failure and retries cleanly', async () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    initEngineMock.mockRejectedValueOnce(
      new WebGPUInitError(createWebGPUErrorInfo('no-adapter', 'Adapter unavailable')),
    );

    const { getByTestId, queryByTestId, container } = render(<App />);

    await act(async () => {
      await Promise.resolve();
    });

    // Even if telemetry is enabled, it must stay suppressed while engineError is set
    act(() => {
      viewportStore.setState({ isTelemetryOpen: true });
    });

    // Fallback is shown; HUD and Telemetry are suppressed
    expect(getByTestId('webgpu-fallback')).toBeTruthy();
    expect(queryByTestId('hud-settings-btn')).toBeNull();
    expect(container.querySelector('.telemetry-dashboard')).toBeNull();

    // Disable telemetry before retry (JSDOM lacks 2D canvas context for TelemetryRenderer)
    act(() => {
      viewportStore.setState({ isTelemetryOpen: false });
    });

    // Clicking Retry clears engineError and remounts ApeironViewport to re-invoke initEngine
    const callsBeforeRetry = initEngineMock.mock.calls.length;
    await act(async () => {
      fireEvent.click(getByTestId('webgpu-fallback-retry'));
      await Promise.resolve();
    });

    expect(initEngineMock.mock.calls.length).toBe(callsBeforeRetry + 1);
    expect(viewportStore.getState().engineError).toBeNull();
    expect(queryByTestId('webgpu-fallback')).toBeNull();
    expect(getByTestId('hud-settings-btn')).toBeTruthy();

    consoleErrorSpy.mockRestore();
  });

  it('cancels active box-zoom on Escape in Zen Mode without exiting Zen Mode until a second Escape', () => {
    act(() => {
      viewportStore.setState({ isHudHidden: false, engineError: null, isTelemetryOpen: false });
    });

    const { container, getByTestId } = render(<App />);
    const canvas = container.querySelector('canvas')!;
    const overlay = getByTestId('box-zoom-overlay');
    vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      right: 1000,
      bottom: 800,
      width: 1000,
      height: 800,
      x: 0,
      y: 0,
      toJSON: () => {},
    });

    // Enter Zen Mode via top-bar button
    fireEvent.click(getByTestId('hud-zen-toggle-btn'));
    expect(viewportStore.getState().isHudHidden).toBe(true);

    // Start a Shift+Drag box-zoom gesture
    fireEvent.pointerDown(canvas, {
      pointerId: 1,
      pointerType: 'mouse',
      button: 0,
      shiftKey: true,
      clientX: 200,
      clientY: 200,
    });
    fireEvent.pointerMove(canvas, {
      pointerId: 1,
      pointerType: 'mouse',
      clientX: 400,
      clientY: 360,
    });
    expect(overlay.style.display).toBe('block');

    // First Escape cancels box-zoom only and preserves Zen Mode
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(overlay.style.display).toBe('none');
    expect(viewportStore.getState().isHudHidden).toBe(true);

    // Second Escape exits Zen Mode
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(viewportStore.getState().isHudHidden).toBe(false);
  });

  it('drives 60fps resolveOnly color cycling without store writes, freezes once on pause, and snapshots live phase on exportStill', async () => {
    const encodeSpy = vi
      .spyOn(imageEncode, 'encodeRgbaToBlob')
      .mockResolvedValue(new Blob(['png'], { type: 'image/png' }));
    const downloadSpy = vi.spyOn(imageEncode, 'triggerBlobDownload').mockImplementation(() => {});

    act(() => {
      viewportStore.setState({ zoom: 1.5, interactionState: 'STATIC', anchorCr: '-0.8' });
      renderStore.setState({
        colorPhase: 0.1,
        colorCycleEnabled: false,
        colorCycleSpeed: 0.5, // 0.5 cycles/sec -> +0.008 per 16ms frame
      });
    });

    render(<ApeironViewport />);

    await act(async () => {
      await Promise.resolve();
    });

    // Advance enough frames for accumulation to converge to IDLE (MAX_ACCUM_FRAMES = 32)
    act(() => {
      vi.advanceTimersByTime(640);
    });

    // Confirm scheduler is now IDLE (no further renderFrame calls while static and not cycling)
    renderFrameMock.mockClear();
    act(() => {
      vi.advanceTimersByTime(64);
    });
    expect(renderFrameMock).not.toHaveBeenCalled();

    // Enable color cycling and advance several rAF ticks
    const themeVersionBeforeCycle = renderStore.getState().themeVersion;
    act(() => {
      renderStore.getState().setColorCycleEnabled(true);
    });

    act(() => {
      vi.advanceTimersByTime(160); // ~10 frames
    });

    // Must have emitted resolveOnly frames with strictly advancing colorPhaseOverride
    expect(renderFrameMock.mock.calls.length).toBeGreaterThanOrEqual(3);
    const cyclingDescriptors = renderFrameMock.mock.calls.map(
      (call) => call[0] as RenderFrameDescriptor,
    );
    for (const desc of cyclingDescriptors) {
      expect(desc.command.resolveOnly).toBe(true);
      expect(desc.command.colorPhaseOverride).toBeTypeOf('number');
    }
    const firstPhase = cyclingDescriptors[0].command.colorPhaseOverride!;
    const lastPhase = cyclingDescriptors[cyclingDescriptors.length - 1].command.colorPhaseOverride!;
    expect(lastPhase).toBeGreaterThan(firstPhase);

    // Zero renderStore.colorPhase / themeVersion writes while actively cycling
    expect(renderStore.getState().colorPhase).toBeCloseTo(0.1, 6);
    expect(renderStore.getState().themeVersion).toBe(themeVersionBeforeCycle);

    // Snapshot live effective phase via engineBridge.exportStill while cycling
    exportStillMock.mockClear();
    encodeSpy.mockClear();
    await act(async () => {
      await engineBridge.exportStill({
        width: 2,
        height: 2,
        format: 'png',
        samplesPerPixel: 1,
      });
    });
    expect(exportStillMock).toHaveBeenCalledTimes(1);
    const exportedTheme = exportStillMock.mock.calls[0][3] as { colorPhase: number };
    expect(exportedTheme.colorPhase).toBeCloseTo(lastPhase, 5);
    expect(encodeSpy).toHaveBeenCalledTimes(1);
    const pngMetadataArg = encodeSpy.mock.calls[0][5];
    expect(pngMetadataArg).toBeDefined();
    expect(pngMetadataArg?.r?.cp).toBeCloseTo(lastPhase, 5);
    expect(pngMetadataArg?.v.acr).toBe('-0.8');

    // WebP export must pass undefined for pngMetadata
    encodeSpy.mockClear();
    await act(async () => {
      await engineBridge.exportStill({
        width: 2,
        height: 2,
        format: 'webp',
        quality: 0.9,
        samplesPerPixel: 1,
      });
    });
    expect(encodeSpy).toHaveBeenCalledTimes(1);
    expect(encodeSpy.mock.calls[0][5]).toBeUndefined();

    // Pause cycling -> commits frozen phase ONCE into renderStore.colorPhase
    act(() => {
      renderStore.getState().setColorCycleEnabled(false);
    });
    act(() => {
      vi.advanceTimersByTime(16);
    });

    const frozenPhase = renderStore.getState().colorPhase;
    expect(frozenPhase).toBeCloseTo(lastPhase, 5);
    expect(renderStore.getState().themeVersion).toBe(themeVersionBeforeCycle + 1);

    // Subsequent frames must not write to renderStore again
    act(() => {
      vi.advanceTimersByTime(64);
    });
    expect(renderStore.getState().colorPhase).toBe(frozenPhase);
    expect(renderStore.getState().themeVersion).toBe(themeVersionBeforeCycle + 1);

    encodeSpy.mockRestore();
    downloadSpy.mockRestore();
  });

  it('reallocates cache layers on liveCacheMode change and handles async OOM fallback via onCacheLayersChanged', async () => {
    render(<ApeironViewport />);

    await act(async () => {
      await Promise.resolve();
    });

    expect(renderStore.getState().resolvedLiveCacheLayers).toBe(1);

    // Switching liveCacheMode to 4 calls setCacheLayers(4) and updates resolvedLiveCacheLayers
    act(() => {
      renderStore.getState().setLiveCacheMode(4);
    });
    expect(setCacheLayersMock).toHaveBeenCalledWith(4);
    expect(renderStore.getState().resolvedLiveCacheLayers).toBe(4);

    // Next frame should restart Sample 0 on layer 0 due to canvasSizeVersion bump
    renderFrameMock.mockClear();
    act(() => {
      vi.advanceTimersByTime(16);
    });
    expect(renderFrameMock).toHaveBeenCalled();
    const firstCmd = (renderFrameMock.mock.calls[0][0] as RenderFrameDescriptor).command;
    expect(firstCmd.loadCheckpoint).toBe(false);
    expect(firstCmd.writeLayerIndex).toBe(0);

    // Async OOM callback downgrades resolvedLiveCacheLayers to 1
    const options = initEngineMock.mock.calls[0]?.[4] as InitEngineOptions | undefined;
    expect(options?.onCacheLayersChanged).toBeTypeOf('function');
    act(() => {
      options!.onCacheLayersChanged!(1);
    });
    expect(renderStore.getState().resolvedLiveCacheLayers).toBe(1);
  });

  it('records navigation history on pan settle, box-zoom commit, wheel/Shift+Wheel coalesce, roll key release, R reset, and nucleus snap', async () => {
    const { container } = render(<ApeironViewport />);
    const canvas = container.querySelector('canvas')!;
    canvas.getBoundingClientRect = vi
      .fn()
      .mockReturnValue({ left: 0, top: 0, width: 1000, height: 1000 });

    expect(viewportStore.getState().canGoBack).toBe(false);

    // 1) Pointer pan drag settles on pointerup
    fireEvent.pointerDown(canvas, {
      pointerId: 1,
      pointerType: 'mouse',
      button: 0,
      clientX: 500,
      clientY: 500,
    });
    fireEvent.pointerMove(canvas, {
      pointerId: 1,
      pointerType: 'mouse',
      clientX: 600,
      clientY: 500,
    });
    expect(viewportStore.getState().canGoBack).toBe(false);
    fireEvent.pointerUp(canvas, { pointerId: 1, pointerType: 'mouse', button: 0 });
    expect(viewportStore.getState().canGoBack).toBe(true);
    const pannedDeltaCr = viewportStore.getState().deltaCr;
    expect(pannedDeltaCr).not.toBe(0);

    // 2) Wheel zoom coalesces multiple ticks into a single history snapshot after 600ms
    fireEvent.wheel(canvas, { deltaY: -100, clientX: 500, clientY: 500 });
    fireEvent.wheel(canvas, { deltaY: -100, clientX: 500, clientY: 500 });
    act(() => {
      vi.advanceTimersByTime(600);
    });
    const zoomedValue = viewportStore.getState().zoom;
    expect(zoomedValue).toBeLessThan(1.5);

    // 3) Shift+Wheel roll coalesces after 600ms
    fireEvent.wheel(canvas, { deltaY: 100, shiftKey: true, clientX: 500, clientY: 500 });
    act(() => {
      vi.advanceTimersByTime(600);
    });
    const rolledValue = viewportStore.getState().roll;
    expect(rolledValue).not.toBe(0);

    // 4) R key resets roll and records immediately
    fireEvent.keyDown(window, { key: 'r' });
    expect(viewportStore.getState().roll).toBe(0);

    // Step back -> restores rolledValue
    expect(viewportStore.getState().navigateBack()).toBe(true);
    expect(viewportStore.getState().roll).toBeCloseTo(rolledValue, 6);

    // Step back -> restores zoomedValue with roll=0
    expect(viewportStore.getState().navigateBack()).toBe(true);
    expect(viewportStore.getState().roll).toBe(0);
    expect(viewportStore.getState().zoom).toBeCloseTo(zoomedValue, 6);

    // Step back -> restores panned position
    expect(viewportStore.getState().navigateBack()).toBe(true);
    expect(viewportStore.getState().deltaCr).toBeCloseTo(pannedDeltaCr, 6);

    // 5) Nucleus snap records a snapshot
    const searchPromise = engineBridge.findNucleus();
    const req = workerPostMessage.mock.calls[0][0] as { requestId: number };
    await act(async () => {
      createdWorker!.onmessage!({
        data: {
          type: 'find-nucleus',
          requestId: req.requestId,
          cr: '-1.75487766624669276',
          ci: '0.0',
          period: 3,
          sizeExp: floatExpFromNumber(0.019),
          converged: true,
        },
      } as MessageEvent);
      await searchPromise;
    });
    expect(viewportStore.getState().anchorCr).toBe('-1.75487766624669276');
    expect(viewportStore.getState().navigateBack()).toBe(true);
    expect(viewportStore.getState().deltaCr).toBeCloseTo(pannedDeltaCr, 6);
  });

  it('canonicalizes the current history head in-place on applyDeepOrbitAnchor only when pre-fold state matches', () => {
    const deepZoom = floatExpFromPowerOf10(-30);
    const panX = floatExpFromPowerOf10(-31, 2.5);
    const panY = floatExpFromPowerOf10(-31, -1.25);

    viewportStore.setState({
      anchorZr: '0.0',
      anchorZi: '0.0',
      anchorCr: '-0.75',
      anchorCi: '0.1',
      deltaZr: 0,
      deltaZi: 0,
      deltaCr: 0,
      deltaCi: 0,
      panOffsetX: FLOAT_EXP_ZERO,
      panOffsetY: FLOAT_EXP_ZERO,
      zoomExp: deepZoom,
      zoom: 1e-30,
      sliceAngle: 0,
      exponent: 2.0,
    });
    viewportStore.getState().resetHistoryToCurrent();

    // Simulate a deep pan and settle commit
    viewportStore.setState({ panOffsetX: panX, panOffsetY: panY });
    viewportStore.getState().recordNavigationSnapshot();
    expect(viewportStore.getState().canGoBack).toBe(true);

    // Orbit worker finishes and folds panOffset into canonical anchorCr/Ci
    viewportStore
      .getState()
      .applyDeepOrbitAnchor(
        '-0.74999999999999999999999999999975',
        '0.099999999999999999999999999999875',
        '0.0',
        '0.0',
        panX,
        panY,
      );

    // Navigate away, then Back -> must restore canonical anchor with zeroed panOffset
    viewportStore.setState({ anchorCr: '-2.0', anchorCi: '0.0' });
    viewportStore.getState().recordNavigationSnapshot();
    expect(viewportStore.getState().navigateBack()).toBe(true);
    expect(viewportStore.getState().anchorCr).toBe('-0.74999999999999999999999999999975');
    expect(viewportStore.getState().anchorCi).toBe('0.099999999999999999999999999999875');
    expect(viewportStore.getState().panOffsetX.mantissa).toBe(0);
    expect(viewportStore.getState().panOffsetY.mantissa).toBe(0);

    // Now simulate stale applyDeepOrbitAnchor when state diverged from recorded head
    viewportStore.setState({ panOffsetX: panX });
    viewportStore
      .getState()
      .applyDeepOrbitAnchor('-9.999', '9.999', '0.0', '0.0', panX, FLOAT_EXP_ZERO);
    // Navigate forward and back -> recorded head must NOT have been overwritten with '-9.999'
    expect(viewportStore.getState().navigateForward()).toBe(true);
    expect(viewportStore.getState().navigateBack()).toBe(true);
    expect(viewportStore.getState().anchorCr).toBe('-0.74999999999999999999999999999975');
  });
});
