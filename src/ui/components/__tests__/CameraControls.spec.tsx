import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, fireEvent, cleanup, within, act } from '@testing-library/react';
import { ApeironSettingsPanel } from '../ApeironSettingsPanel';
import { ApeironHUD } from '../ApeironHUD';
import { ApeironViewport } from '../ApeironViewport';
import { viewportStore } from '../../stores/viewportStore';
import { renderStore } from '../../stores/renderStore';
import { engineBridge } from '../../../engine/engineBridge';
import * as imageEncode from '../../../util/imageEncode';
import { FLOAT_EXP_ZERO, floatExpFromNumber } from '../../../util/floatExp';

const { exportStillMock, initEngineMock } = vi.hoisted(() => {
  const exportStillMock = vi.fn().mockResolvedValue({
    pixels: new Uint8ClampedArray(16),
    width: 2,
    height: 2,
    tilesRendered: 1,
  });
  return {
    exportStillMock,
    initEngineMock: vi.fn().mockImplementation(async () => ({
      device: {
        limits: {
          maxStorageBufferBindingSize: 128 * 1024 * 1024,
          maxTextureArrayLayers: 256,
        },
      },
      renderFrame: vi.fn(),
      setDeepZoomOrbits: vi.fn(),
      exportStill: exportStillMock,
      resize: vi.fn(),
      getCacheLayers: vi.fn(() => 1),
      setCacheLayers: vi.fn(),
      destroy: vi.fn(),
      getMathPassMs: vi.fn().mockReturnValue(10),
      getMathPassTiming: vi.fn().mockReturnValue({
        sampleId: 1,
        gpuMs: 10,
        stepLimit: 1000,
        isFirstSlice: false,
      }),
      isIterationTargetMet: vi.fn().mockReturnValue(true),
      didLastFrameDispatch: vi.fn().mockReturnValue(true),
      isComputeInFlight: vi.fn().mockReturnValue(false),
    })),
  };
});

vi.mock('../../../engine/initEngine', () => ({
  initEngine: initEngineMock,
}));

function resetStores() {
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
    refOffsetX: FLOAT_EXP_ZERO,
    refOffsetY: FLOAT_EXP_ZERO,
    orbitVersion: 0,
    hasDeepOrbit: false,
    zoom: 1.5,
    zoomExp: floatExpFromNumber(1.5),
    sliceAngle: 0,
    exponent: 2.0,
    roll: 0,
    projectionMode: 'planar',
    paletteMaxIter: 150,
    interactionState: 'STATIC',
    interactionTool: 'pan',
    isHudHidden: false,
    isWorkerBusy: false,
    lastLandmarkResult: null,
    engineError: null,
    isTelemetryOpen: false,
  });
  renderStore.setState({
    renderMode: 'auto',
    liveCacheMode: 'auto',
    resolvedLiveCacheLayers: 1,
  });
}

describe('Settings Drawer Camera Controls', () => {
  beforeEach(() => {
    resetStores();
  });

  afterEach(() => {
    cleanup();
  });

  it('toggles Planar / Exp Map projection, resets interactionTool, and shows contextual hint only in Exp Map', () => {
    viewportStore.setState({ interactionTool: 'box-zoom' });
    const { getByRole, queryByTestId, getByTestId } = render(
      <ApeironSettingsPanel initialTab="view" />,
    );

    const projGroup = within(getByRole('group', { name: 'Projection' }));
    const planarBtn = projGroup.getByRole('button', { name: 'Planar' });
    const expMapBtn = projGroup.getByRole('button', { name: 'Exp Map' });

    expect(planarBtn.getAttribute('aria-pressed')).toBe('true');
    expect(expMapBtn.getAttribute('aria-pressed')).toBe('false');
    expect(queryByTestId('camera-expmap-hint')).toBeNull();

    fireEvent.click(expMapBtn);
    expect(viewportStore.getState().projectionMode).toBe('expmap');
    expect(viewportStore.getState().interactionTool).toBe('pan');
    expect(planarBtn.getAttribute('aria-pressed')).toBe('false');
    expect(expMapBtn.getAttribute('aria-pressed')).toBe('true');
    expect(getByTestId('camera-expmap-hint').textContent).toContain('Drag horizontally to dive');

    fireEvent.click(planarBtn);
    expect(viewportStore.getState().projectionMode).toBe('planar');
    expect(planarBtn.getAttribute('aria-pressed')).toBe('true');
    expect(expMapBtn.getAttribute('aria-pressed')).toBe('false');
    expect(queryByTestId('camera-expmap-hint')).toBeNull();
  });

  it('edits Roll (°) in degrees, stores radians, and resets roll via Reset button', () => {
    const { getByText, getByRole } = render(<ApeironSettingsPanel initialTab="view" />);
    const rollRow = getByText('Roll (°)').parentElement!;
    const rollScrubber = rollRow.querySelector('[title*="Drag to adjust"]')!;
    const resetBtn = getByRole('button', { name: 'Reset' }) as HTMLButtonElement;

    expect(resetBtn.disabled).toBe(true);

    // Inline double-click edit to 90 degrees
    fireEvent.doubleClick(rollScrubber);
    const rollInput = rollRow.querySelector('input')!;
    fireEvent.change(rollInput, { target: { value: '90' } });
    fireEvent.keyDown(rollInput, { key: 'Enter' });

    expect(viewportStore.getState().roll).toBeCloseTo(Math.PI / 2, 6);
    expect(resetBtn.disabled).toBe(false);

    // Clicking Reset restores roll to 0
    fireEvent.click(resetBtn);
    expect(viewportStore.getState().roll).toBe(0);
    expect(resetBtn.disabled).toBe(true);
  });
});

describe('ApeironHUD Camera Projection Integration', () => {
  beforeEach(() => {
    resetStores();
  });

  afterEach(() => {
    cleanup();
  });

  it('updates HUDMathTierBadge when toggling projectionMode to expmap', () => {
    // At zoom = 1e-3: Planar -> F32 (0), Exp Map -> DS (1)
    viewportStore.setState({
      zoom: 1e-3,
      zoomExp: floatExpFromNumber(1e-3),
      projectionMode: 'planar',
      hasDeepOrbit: false,
    });
    const { getByTestId } = render(<ApeironHUD />);
    expect(getByTestId('hud-math-tier-dot').getAttribute('data-math-mode')).toBe('0');
    fireEvent.click(getByTestId('hud-location-pill'));
    expect(getByTestId('hud-math-tier-badge').textContent).toContain('F32');

    act(() => {
      viewportStore.getState().setProjectionMode('expmap');
    });
    expect(getByTestId('hud-math-tier-dot').getAttribute('data-math-mode')).toBe('1');
    expect(getByTestId('hud-math-tier-badge').textContent).toContain('DS');

    // At zoom = 1e-12 with deep orbit: Planar -> Perturb F32 (3), Exp Map -> Perturb Exp (2)
    act(() => {
      viewportStore.setState({
        zoom: 1e-12,
        zoomExp: floatExpFromNumber(1e-12),
        projectionMode: 'planar',
        hasDeepOrbit: true,
      });
    });
    expect(getByTestId('hud-math-tier-dot').getAttribute('data-math-mode')).toBe('3');
    expect(getByTestId('hud-math-tier-badge').textContent).toContain('Perturb F32');

    act(() => {
      viewportStore.setState({
        projectionMode: 'expmap',
        hasDeepOrbit: true,
      });
    });
    expect(getByTestId('hud-math-tier-dot').getAttribute('data-math-mode')).toBe('2');
    expect(getByTestId('hud-math-tier-badge').textContent).toContain('Perturb Exp');
  });

  it('disables Box-Zoom toolbar button and ignores B shortcut while in expmap mode', () => {
    const { getByTestId } = render(<ApeironHUD />);
    const boxZoomBtn = getByTestId('hud-box-zoom-btn') as HTMLButtonElement;

    expect(boxZoomBtn.disabled).toBe(false);
    fireEvent.keyDown(window, { key: 'b' });
    expect(viewportStore.getState().interactionTool).toBe('box-zoom');

    // Switching to expmap resets interactionTool to 'pan' and disables the button
    act(() => {
      viewportStore.getState().setProjectionMode('expmap');
    });
    expect(viewportStore.getState().interactionTool).toBe('pan');
    expect(boxZoomBtn.disabled).toBe(true);
    expect(boxZoomBtn.title).toContain('Exponential Map');

    // Pressing B in expmap mode does not enable box-zoom
    fireEvent.keyDown(window, { key: 'b' });
    expect(viewportStore.getState().interactionTool).toBe('pan');

    // Switching back to planar re-enables B shortcut and button
    act(() => {
      viewportStore.getState().setProjectionMode('planar');
    });
    expect(boxZoomBtn.disabled).toBe(false);
    fireEvent.keyDown(window, { key: 'b' });
    expect(viewportStore.getState().interactionTool).toBe('box-zoom');
  });
});

describe('ApeironViewport Camera Gestures & Worker Wiring', () => {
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

    resetStores();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it('handles smooth frame-rate-independent Q/E keyboard roll via rAF, R reset, blur cleanup, and modifier/editable guards', async () => {
    render(<ApeironViewport />);
    await act(async () => {
      await Promise.resolve();
    });

    // Holding E sets INTERACT_SAFE and integrates smoothly at +60°/s over rAF frames
    fireEvent.keyDown(window, { key: 'e' });
    expect(viewportStore.getState().interactionState).toBe('INTERACT_SAFE');
    expect(viewportStore.getState().roll).toBe(0);

    act(() => {
      vi.advanceTimersByTime(500);
    });
    const rollAfterNormalE = viewportStore.getState().roll;
    expect(rollAfterNormalE).toBeGreaterThan((25 * Math.PI) / 180);
    expect(rollAfterNormalE).toBeLessThan((35 * Math.PI) / 180);

    // Releasing E stops rotation and returns to STATIC
    fireEvent.keyUp(window, { key: 'e' });
    expect(viewportStore.getState().interactionState).toBe('STATIC');
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(viewportStore.getState().roll).toBeCloseTo(rollAfterNormalE, 6);

    // Holding Shift+Q rotates CCW at fine speed (-15°/s)
    fireEvent.keyDown(window, { key: 'Q', shiftKey: true });
    expect(viewportStore.getState().interactionState).toBe('INTERACT_SAFE');
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    const rollDeltaFineQ = viewportStore.getState().roll - rollAfterNormalE;
    expect(rollDeltaFineQ).toBeLessThan((-12 * Math.PI) / 180);
    expect(rollDeltaFineQ).toBeGreaterThan((-18 * Math.PI) / 180);

    // Window blur clears held keys and returns to STATIC
    fireEvent.blur(window);
    expect(viewportStore.getState().interactionState).toBe('STATIC');
    const rollAfterBlur = viewportStore.getState().roll;
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(viewportStore.getState().roll).toBeCloseTo(rollAfterBlur, 6);

    // Ctrl+R / Meta+R / Alt+R must NOT reset roll (preserves browser reload)
    const ctrlREvent = new KeyboardEvent('keydown', { key: 'r', ctrlKey: true, cancelable: true });
    window.dispatchEvent(ctrlREvent);
    expect(ctrlREvent.defaultPrevented).toBe(false);
    expect(viewportStore.getState().roll).toBeCloseTo(rollAfterBlur, 6);

    const metaREvent = new KeyboardEvent('keydown', { key: 'r', metaKey: true, cancelable: true });
    window.dispatchEvent(metaREvent);
    expect(metaREvent.defaultPrevented).toBe(false);
    expect(viewportStore.getState().roll).toBeCloseTo(rollAfterBlur, 6);

    // Keydowns inside an <input> must NOT adjust or reset roll
    const input = document.createElement('input');
    document.body.appendChild(input);
    fireEvent.keyDown(input, { key: 'e' });
    expect(viewportStore.getState().interactionState).toBe('STATIC');
    fireEvent.keyDown(input, { key: 'r' });
    expect(viewportStore.getState().roll).toBeCloseTo(rollAfterBlur, 6);
    document.body.removeChild(input);

    // Plain R resets roll to 0
    fireEvent.keyDown(window, { key: 'r' });
    expect(viewportStore.getState().roll).toBe(0);
  });

  it('handles Shift+Wheel roll (including macOS deltaX axis swap) without zooming', () => {
    const { container } = render(<ApeironViewport />);
    const canvas = container.querySelector('canvas')!;
    canvas.getBoundingClientRect = vi
      .fn()
      .mockReturnValue({ left: 0, top: 0, width: 1000, height: 1000 });

    const initialZoom = viewportStore.getState().zoom;

    // Standard deltaY Shift+Wheel
    fireEvent.wheel(canvas, { shiftKey: true, deltaY: 100, deltaX: 0 });
    expect(viewportStore.getState().roll).toBeCloseTo((5 * Math.PI) / 180, 6);
    expect(viewportStore.getState().zoom).toBe(initialZoom);
    expect(viewportStore.getState().interactionState).toBe('INTERACT_SAFE');

    // macOS Shift+Wheel axis swap (deltaY = 0, deltaX < 0)
    fireEvent.wheel(canvas, { shiftKey: true, deltaY: 0, deltaX: -120 });
    expect(viewportStore.getState().roll).toBeCloseTo(0, 6);
    expect(viewportStore.getState().zoom).toBe(initialZoom);

    act(() => {
      vi.advanceTimersByTime(160);
    });
    expect(viewportStore.getState().interactionState).toBe('STATIC');
  });

  it('rotates planar pan drag and box-zoom commit by roll', () => {
    viewportStore.setState({ roll: Math.PI / 2, zoom: 1.0, zoomExp: floatExpFromNumber(1.0) });
    const { container } = render(<ApeironViewport />);
    const canvas = container.querySelector('canvas')!;
    canvas.getBoundingClientRect = vi
      .fn()
      .mockReturnValue({ left: 0, top: 0, width: 1000, height: 1000 });

    // Drag right (+100px): rawNdcDx = -0.2, rawNdcDy = 0 -> rotated by +90° -> (0, -0.2)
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
    fireEvent.pointerUp(canvas, { pointerId: 1, pointerType: 'mouse', button: 0 });

    expect(viewportStore.getState().deltaCr).toBeCloseTo(0, 6);
    expect(viewportStore.getState().deltaCi).toBeCloseTo(-0.2, 6);

    // Reset deltas and verify Shift+Drag box-zoom commit is also rotated by roll (+90°)
    viewportStore.setState({
      deltaCr: 0,
      deltaCi: 0,
      panOffsetX: FLOAT_EXP_ZERO,
      panOffsetY: FLOAT_EXP_ZERO,
      zoom: 1.0,
      zoomExp: floatExpFromNumber(1.0),
    });

    // Box covering right half vertically centered: (500, 250) -> (1000, 750)
    // Screen center = (750, 500) -> screen NDC (+0.5, 0) -> rotated +90° -> world NDC (0, +0.5)
    fireEvent.pointerDown(canvas, {
      pointerId: 2,
      pointerType: 'mouse',
      button: 0,
      shiftKey: true,
      clientX: 500,
      clientY: 250,
    });
    fireEvent.pointerMove(canvas, {
      pointerId: 2,
      pointerType: 'mouse',
      shiftKey: true,
      clientX: 1000,
      clientY: 750,
    });
    fireEvent.pointerUp(canvas, { pointerId: 2, pointerType: 'mouse', button: 0 });

    expect(viewportStore.getState().zoom).toBeCloseTo(0.5, 6);
    expect(viewportStore.getState().deltaCr).toBeCloseTo(0, 6);
    expect(viewportStore.getState().deltaCi).toBeCloseTo(0.5, 6);
  });

  it('handles 2-finger twist to adjust roll alongside pinch-zoom', () => {
    const { container } = render(<ApeironViewport />);
    const canvas = container.querySelector('canvas')!;
    canvas.getBoundingClientRect = vi
      .fn()
      .mockReturnValue({ left: 0, top: 0, width: 1000, height: 1000 });

    // Initial fingers horizontally aligned: angle = 0
    fireEvent.pointerDown(canvas, { pointerId: 1, clientX: 400, clientY: 500 });
    fireEvent.pointerDown(canvas, { pointerId: 2, clientX: 600, clientY: 500 });

    // Rotate fingers 90° clockwise in screen space (y-down): p1=(500,400), p2=(500,600)
    fireEvent.pointerMove(canvas, { pointerId: 1, clientX: 500, clientY: 400 });
    fireEvent.pointerMove(canvas, { pointerId: 2, clientX: 500, clientY: 600 });

    expect(viewportStore.getState().roll).toBeCloseTo(Math.PI / 2, 5);

    fireEvent.pointerUp(canvas, { pointerId: 1 });
    fireEvent.pointerUp(canvas, { pointerId: 2 });
  });

  it('uses tunnel-scroll drag/wheel, locks pole on pinch, and disables Box-Zoom in expmap mode', () => {
    viewportStore.setState({
      projectionMode: 'expmap',
      zoom: 1.0,
      zoomExp: floatExpFromNumber(1.0),
    });
    const { container, getByTestId } = render(<ApeironViewport />);
    const canvas = container.querySelector('canvas')!;
    const overlay = getByTestId('box-zoom-overlay');
    canvas.getBoundingClientRect = vi
      .fn()
      .mockReturnValue({ left: 0, top: 0, width: 1000, height: 500 });

    // 1-pointer drag right (+50px) and down (+125px) -> zoomExp shrinks by exp(-2π*50/500), roll increases by +π/2, anchor stays locked
    fireEvent.pointerDown(canvas, {
      pointerId: 1,
      pointerType: 'mouse',
      button: 0,
      clientX: 400,
      clientY: 200,
    });
    fireEvent.pointerMove(canvas, {
      pointerId: 1,
      pointerType: 'mouse',
      clientX: 450,
      clientY: 325,
    });
    fireEvent.pointerUp(canvas, { pointerId: 1, pointerType: 'mouse', button: 0 });

    expect(viewportStore.getState().deltaCr).toBe(0);
    expect(viewportStore.getState().deltaCi).toBe(0);
    expect(viewportStore.getState().zoom).toBeCloseTo(Math.exp((-2 * Math.PI * 50) / 500), 5);
    expect(viewportStore.getState().roll).toBeCloseTo(Math.PI / 2, 5);

    // Wheel zoom keeps pole locked even off-center
    const zoomBeforeWheel = viewportStore.getState().zoom;
    fireEvent.wheel(canvas, { deltaY: -100, clientX: 900, clientY: 50 });
    expect(viewportStore.getState().deltaCr).toBe(0);
    expect(viewportStore.getState().deltaCi).toBe(0);
    expect(viewportStore.getState().zoom).toBeLessThan(zoomBeforeWheel);

    // Shift+Drag does NOT activate box-zoom in expmap mode
    fireEvent.pointerDown(canvas, {
      pointerId: 2,
      pointerType: 'mouse',
      button: 0,
      shiftKey: true,
      clientX: 100,
      clientY: 100,
    });
    fireEvent.pointerMove(canvas, {
      pointerId: 2,
      pointerType: 'mouse',
      shiftKey: true,
      clientX: 300,
      clientY: 300,
    });
    expect(overlay.style.display).toBe('none');
    fireEvent.pointerUp(canvas, { pointerId: 2, pointerType: 'mouse', button: 0 });
  });

  it('dispatches deep-zoom worker requests with isExpmap=true below aspect-aware ExpMap perturb threshold and cancels nucleus search on projection toggle', async () => {
    viewportStore.setState({
      projectionMode: 'expmap',
      zoom: 1e-9,
      zoomExp: floatExpFromNumber(1e-9),
      hasDeepOrbit: false,
    });

    render(<ApeironViewport />);
    await act(async () => {
      await Promise.resolve();
    });

    expect(workerPostMessage).toHaveBeenCalled();
    const orbitReq = workerPostMessage.mock.calls[0][0] as {
      type: string;
      isExpmap?: boolean;
    };
    expect(orbitReq.type).toBe('deep-zoom');
    expect(orbitReq.isExpmap).toBe(true);

    // Landmark search is gated out in expmap mode (no-op)
    await engineBridge.findNucleus();
    expect(workerPostMessage).toHaveBeenCalledTimes(1);

    // Switch to planar, start nucleus search, then toggle projectionMode -> stale reply must be ignored
    act(() => {
      viewportStore.getState().setProjectionMode('planar');
    });
    const callsBeforeSearch = workerPostMessage.mock.calls.length;
    const searchPromise = engineBridge.findNucleus();
    const nucleusReq = workerPostMessage.mock.calls[callsBeforeSearch][0] as {
      type: string;
      requestId: number;
    };
    expect(nucleusReq.type).toBe('find-nucleus');

    act(() => {
      viewportStore.getState().setProjectionMode('expmap');
    });

    await act(async () => {
      createdWorker!.onmessage!({
        data: {
          type: 'find-nucleus',
          requestId: nucleusReq.requestId,
          cr: '-1.75',
          ci: '0.0',
          period: 3,
          sizeExp: floatExpFromNumber(0.019),
          converged: true,
        },
      } as MessageEvent);
      await searchPromise;
    });

    // Anchor must remain untouched at -0.8
    expect(viewportStore.getState().anchorCr).toBe('-0.8');
  });

  it('passes isExpmap=true to computeExportOrbit during exportStill in expmap mode', async () => {
    vi.spyOn(imageEncode, 'encodeRgbaToBlob').mockResolvedValue(new Blob(['ok']));
    vi.spyOn(imageEncode, 'triggerBlobDownload').mockImplementation(() => {});

    viewportStore.setState({
      projectionMode: 'expmap',
      zoom: 1e-9,
      zoomExp: floatExpFromNumber(1e-9),
      hasDeepOrbit: false,
    });

    render(<ApeironViewport />);
    await act(async () => {
      await Promise.resolve();
    });

    workerPostMessage.mockClear();

    const exportPromise = engineBridge.exportStill({
      width: 1920,
      height: 1080,
      samplesPerPixel: 4,
      format: 'png',
      quality: 0.92,
    });

    expect(workerPostMessage).toHaveBeenCalledTimes(1);
    const exportOrbitReq = workerPostMessage.mock.calls[0][0] as {
      type: string;
      requestId: number;
      exportOnly?: boolean;
      isExpmap?: boolean;
    };
    expect(exportOrbitReq.type).toBe('deep-zoom');
    expect(exportOrbitReq.exportOnly).toBe(true);
    expect(exportOrbitReq.isExpmap).toBe(true);

    // Reply with minimal orbit payload so exportPromise resolves cleanly
    await act(async () => {
      createdWorker!.onmessage!({
        data: {
          type: 'deep-zoom',
          requestId: exportOrbitReq.requestId,
          exportOnly: true,
          primaryOrbit: new Float32Array(4),
          primaryLen: 1,
          criticalOrbit: new Float32Array(4),
          criticalLen: 1,
          primaryBla: new Float32Array(0),
          primaryBlaOffsets: new Uint32Array(0),
          criticalBla: new Float32Array(0),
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
          newAnchorCr: '-0.8',
          newAnchorCi: '0.156',
          newAnchorZr: '0.0',
          newAnchorZi: '0.0',
          appliedPanX: FLOAT_EXP_ZERO,
          appliedPanY: FLOAT_EXP_ZERO,
          refOffsetX: FLOAT_EXP_ZERO,
          refOffsetY: FLOAT_EXP_ZERO,
        },
      } as MessageEvent);
      await exportPromise;
    });

    expect(exportStillMock).toHaveBeenCalledTimes(1);
    const exportCtx = exportStillMock.mock.calls[0][2] as { projectionMode?: string };
    expect(exportCtx.projectionMode).toBe('expmap');
  });

  it('re-dispatches a fresh orbit with updated isExpmap when projectionMode toggles while an orbit is in flight', async () => {
    viewportStore.setState({
      projectionMode: 'planar',
      zoom: 1e-12,
      zoomExp: floatExpFromNumber(1e-12),
      hasDeepOrbit: false,
    });

    render(<ApeironViewport />);
    await act(async () => {
      await Promise.resolve();
    });

    // Initial planar orbit request is in flight
    expect(workerPostMessage).toHaveBeenCalledTimes(1);
    const req1 = workerPostMessage.mock.calls[0][0] as {
      type: string;
      requestId: number;
      isExpmap?: boolean;
    };
    expect(req1.type).toBe('deep-zoom');
    expect(req1.isExpmap).toBe(false);

    // User toggles to 'expmap' while planar orbit is still in flight
    act(() => {
      viewportStore.getState().setProjectionMode('expmap');
    });

    // Stale planar worker reply arrives -> calls applyDeepOrbitAnchor (setting hasDeepOrbit=true),
    // but liveOrbitIsExpmap (false) !== current isExpmap (true) must immediately trigger a fresh expmap orbit!
    await act(async () => {
      createdWorker!.onmessage!({
        data: {
          type: 'deep-zoom',
          requestId: req1.requestId,
          primaryOrbit: new Float32Array(4),
          primaryLen: 1,
          criticalOrbit: new Float32Array(4),
          criticalLen: 1,
          primaryBla: new Float32Array(0),
          primaryBlaOffsets: new Uint32Array(0),
          criticalBla: new Float32Array(0),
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
          newAnchorCr: '-0.8',
          newAnchorCi: '0.156',
          newAnchorZr: '0.0',
          newAnchorZi: '0.0',
          appliedPanX: FLOAT_EXP_ZERO,
          appliedPanY: FLOAT_EXP_ZERO,
          refOffsetX: FLOAT_EXP_ZERO,
          refOffsetY: FLOAT_EXP_ZERO,
        },
      } as MessageEvent);
    });

    expect(workerPostMessage).toHaveBeenCalledTimes(2);
    const req2 = workerPostMessage.mock.calls[1][0] as {
      type: string;
      isExpmap?: boolean;
    };
    expect(req2.type).toBe('deep-zoom');
    expect(req2.isExpmap).toBe(true);
  });
});
