import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, fireEvent, cleanup, act } from '@testing-library/react';
import { ApeironViewport } from '../ApeironViewport';
import { ApeironHUD } from '../ApeironHUD';
import { viewportStore } from '../../stores/viewportStore';
import { renderStore } from '../../stores/renderStore';
import { engineBridge } from '../../../engine/engineBridge';
import { FLOAT_EXP_ZERO, floatExpFromNumber } from '../../../util/floatExp';

vi.mock('../../../engine/initEngine', () => ({
  initEngine: vi.fn().mockImplementation(async () => ({
    device: {
      limits: {
        maxStorageBufferBindingSize: 128 * 1024 * 1024,
        maxTextureArrayLayers: 256,
      },
    },
    renderFrame: vi.fn(),
    setDeepZoomOrbits: vi.fn(),
    exportStill: vi.fn(),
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
    setOnGlitchesDetected: vi.fn(),
  })),
}));

class MockWorker {
  onmessage: ((e: MessageEvent) => void) | null = null;
  onerror: ((e: ErrorEvent) => void) | null = null;
  postMessage = vi.fn();
  terminate = vi.fn();
}
vi.stubGlobal('Worker', MockWorker);

describe('CanvasContextMenu & Right-Click Landmark Targeting', () => {
  let setPointerCaptureMock: ReturnType<typeof vi.fn<(pointerId: number) => void>>;
  let releasePointerCaptureMock: ReturnType<typeof vi.fn<(pointerId: number) => void>>;

  beforeEach(() => {
    setPointerCaptureMock = vi.fn<(pointerId: number) => void>();
    releasePointerCaptureMock = vi.fn<(pointerId: number) => void>();
    window.HTMLElement.prototype.setPointerCapture = setPointerCaptureMock;
    window.HTMLElement.prototype.releasePointerCapture = releasePointerCaptureMock;

    Object.defineProperty(window, 'innerWidth', { value: 1000, configurable: true });
    Object.defineProperty(window, 'innerHeight', { value: 600, configurable: true });

    viewportStore.setState({
      anchorZr: '0.0',
      anchorZi: '0.0',
      anchorCr: '-0.5',
      anchorCi: '0.0',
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
      roll: 0,
      projectionMode: 'planar',
      interactionState: 'STATIC',
      interactionTool: 'pan',
      hasDeepOrbit: false,
      isHudHidden: false,
      lastLandmarkResult: null,
    });
    renderStore.getState().setRenderMode('auto');
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  const mockCanvasRect = (canvas: HTMLCanvasElement) => {
    vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue({
      left: 100,
      top: 50,
      width: 800,
      height: 400,
      right: 900,
      bottom: 450,
      x: 100,
      y: 50,
      toJSON: () => {},
    });
  };

  it('opens on canvas right-click with canonical NDC coordinates and invokes findNucleus / findMisiurewicz', () => {
    const findNucleusSpy = vi.spyOn(engineBridge, 'findNucleus').mockResolvedValue(undefined);
    const findMisiurewiczSpy = vi
      .spyOn(engineBridge, 'findMisiurewicz')
      .mockResolvedValue(undefined);

    const { container, getByTestId, queryByTestId } = render(<ApeironViewport />);
    const canvas = container.querySelector('canvas')!;
    mockCanvasRect(canvas);

    expect(queryByTestId('canvas-context-menu')).toBeNull();

    // Right-click at (700, 150) inside rect {left: 100, top: 50, width: 800, height: 400}:
    // ndcX = ((700 - 100) / 800) * 2 - 1 = 0.5
    // ndcY = -(((150 - 50) / 400) * 2 - 1) = 0.5
    const ctxEvent = new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      clientX: 700,
      clientY: 150,
    });
    fireEvent(canvas, ctxEvent);
    expect(ctxEvent.defaultPrevented).toBe(true);

    const menu = getByTestId('canvas-context-menu');
    expect(menu).not.toBeNull();

    fireEvent.click(getByTestId('ctx-snap-nucleus'));
    expect(queryByTestId('canvas-context-menu')).toBeNull();
    expect(findNucleusSpy).toHaveBeenCalledTimes(1);
    expect(findNucleusSpy).toHaveBeenCalledWith({ x: 0.5, y: 0.5 });

    // Right-click at (300, 350):
    // ndcX = ((300 - 100) / 800) * 2 - 1 = -0.5
    // ndcY = -(((350 - 50) / 400) * 2 - 1) = -0.5
    fireEvent.contextMenu(canvas, { clientX: 300, clientY: 350 });
    expect(getByTestId('canvas-context-menu')).not.toBeNull();

    fireEvent.click(getByTestId('ctx-snap-misiurewicz'));
    expect(queryByTestId('canvas-context-menu')).toBeNull();
    expect(findMisiurewiczSpy).toHaveBeenCalledTimes(1);
    expect(findMisiurewiczSpy).toHaveBeenCalledWith({ x: -0.5, y: -0.5 });
  });

  it('ignores secondary mouse button (button === 2) in onPointerDown so right-click never pans or enters INTERACT_SAFE', () => {
    const { container } = render(<ApeironViewport />);
    const canvas = container.querySelector('canvas')!;
    mockCanvasRect(canvas);

    fireEvent.pointerDown(canvas, {
      pointerId: 1,
      pointerType: 'mouse',
      button: 2,
      clientX: 400,
      clientY: 200,
    });
    expect(viewportStore.getState().interactionState).toBe('STATIC');
    expect(setPointerCaptureMock).not.toHaveBeenCalled();

    fireEvent.pointerMove(canvas, {
      pointerId: 1,
      pointerType: 'mouse',
      clientX: 500,
      clientY: 250,
    });
    expect(viewportStore.getState().deltaCr).toBe(0);
    expect(viewportStore.getState().deltaCi).toBe(0);
  });

  it('suppresses the context menu outside pure Mandelbrot planar mode (Julia, multibrot, expmap)', () => {
    const { container, queryByTestId } = render(<ApeironViewport />);
    const canvas = container.querySelector('canvas')!;
    mockCanvasRect(canvas);

    const checkSuppressed = () => {
      const ev = new MouseEvent('contextmenu', {
        bubbles: true,
        cancelable: true,
        clientX: 400,
        clientY: 200,
      });
      fireEvent(canvas, ev);
      expect(ev.defaultPrevented).toBe(false);
      expect(queryByTestId('canvas-context-menu')).toBeNull();
    };

    // Julia mode
    act(() => {
      viewportStore.setState({ sliceAngle: Math.PI / 2 });
    });
    checkSuppressed();

    // Non-quadratic exponent
    act(() => {
      viewportStore.setState({ sliceAngle: 0, exponent: 3.0 });
    });
    checkSuppressed();

    // Exponential Map mode
    act(() => {
      viewportStore.setState({ sliceAngle: 0, exponent: 2.0, projectionMode: 'expmap' });
    });
    checkSuppressed();
  });

  it('clamps menu position inside viewport bounds when right-clicking near edges', () => {
    const { container, getByTestId } = render(<ApeironViewport />);
    const canvas = container.querySelector('canvas')!;
    mockCanvasRect(canvas);

    fireEvent.contextMenu(canvas, { clientX: 995, clientY: 595 });
    const menu = getByTestId('canvas-context-menu');
    const left = parseFloat(menu.style.left);
    const top = parseFloat(menu.style.top);

    expect(left).toBeLessThanOrEqual(1000 - 256 - 8);
    expect(top).toBeLessThanOrEqual(600 - 96 - 8);
    expect(left).toBeGreaterThanOrEqual(8);
    expect(top).toBeGreaterThanOrEqual(8);
  });

  it('dismisses on Escape, outside click, canvas wheel, and non-right-click pointerdown', () => {
    const { container, getByTestId, queryByTestId } = render(<ApeironViewport />);
    const canvas = container.querySelector('canvas')!;
    mockCanvasRect(canvas);

    // Dismiss on Escape
    fireEvent.contextMenu(canvas, { clientX: 300, clientY: 200 });
    expect(getByTestId('canvas-context-menu')).not.toBeNull();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(queryByTestId('canvas-context-menu')).toBeNull();

    // Dismiss on outside pointerdown
    fireEvent.contextMenu(canvas, { clientX: 300, clientY: 200 });
    expect(getByTestId('canvas-context-menu')).not.toBeNull();
    fireEvent.pointerDown(document.body);
    expect(queryByTestId('canvas-context-menu')).toBeNull();

    // Dismiss on wheel
    fireEvent.contextMenu(canvas, { clientX: 300, clientY: 200 });
    expect(getByTestId('canvas-context-menu')).not.toBeNull();
    fireEvent.wheel(canvas, { deltaY: -100, clientX: 300, clientY: 200 });
    expect(queryByTestId('canvas-context-menu')).toBeNull();

    // Dismiss on left-click pointerdown on canvas
    fireEvent.contextMenu(canvas, { clientX: 300, clientY: 200 });
    expect(getByTestId('canvas-context-menu')).not.toBeNull();
    fireEvent.pointerDown(canvas, {
      pointerId: 2,
      pointerType: 'mouse',
      button: 0,
      clientX: 300,
      clientY: 200,
    });
    expect(queryByTestId('canvas-context-menu')).toBeNull();
  });

  it('works seamlessly in Zen Mode (HUD hidden) and Escape dismisses the menu without exiting Zen Mode', () => {
    act(() => {
      viewportStore.setState({ isHudHidden: true });
    });

    const { container, getByTestId, queryByTestId } = render(
      <>
        <ApeironHUD />
        <ApeironViewport />
      </>,
    );
    const canvas = container.querySelector('canvas')!;
    mockCanvasRect(canvas);

    expect(getByTestId('hud-zen-exit-btn')).not.toBeNull();

    fireEvent.contextMenu(canvas, { clientX: 300, clientY: 200 });
    expect(getByTestId('canvas-context-menu')).not.toBeNull();

    // First Escape closes context menu without exiting Zen Mode
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(queryByTestId('canvas-context-menu')).toBeNull();
    expect(viewportStore.getState().isHudHidden).toBe(true);

    // Second Escape exits Zen Mode
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(viewportStore.getState().isHudHidden).toBe(false);
  });

  it('opens on single-finger touch long-press in pure Mandelbrot planar mode and cancels on drag or pinch', () => {
    vi.useFakeTimers();
    try {
      const findNucleusSpy = vi.spyOn(engineBridge, 'findNucleus').mockResolvedValue(undefined);
      const { container, getByTestId, queryByTestId } = render(<ApeironViewport />);
      const canvas = container.querySelector('canvas')!;
      mockCanvasRect(canvas);

      // 1) Long-press at (700, 150) with sub-8px capacitive jitter => ndc (0.5, 0.5) without panning
      fireEvent.pointerDown(canvas, {
        pointerId: 10,
        pointerType: 'touch',
        clientX: 700,
        clientY: 150,
      });
      fireEvent.pointerMove(canvas, {
        pointerId: 10,
        pointerType: 'touch',
        clientX: 704,
        clientY: 152,
      });
      expect(viewportStore.getState().deltaCr).toBe(0);
      expect(viewportStore.getState().deltaCi).toBe(0);
      act(() => {
        vi.advanceTimersByTime(449);
      });
      expect(queryByTestId('canvas-context-menu')).toBeNull();

      act(() => {
        vi.advanceTimersByTime(1);
      });
      expect(getByTestId('canvas-context-menu')).not.toBeNull();
      expect(viewportStore.getState().interactionState).toBe('STATIC');
      expect(viewportStore.getState().deltaCr).toBe(0);
      expect(viewportStore.getState().deltaCi).toBe(0);

      // Subsequent pointerUp does not record a spurious pan or reopen
      fireEvent.pointerUp(canvas, {
        pointerId: 10,
        pointerType: 'touch',
        clientX: 700,
        clientY: 150,
      });
      fireEvent.click(getByTestId('ctx-snap-nucleus'));
      expect(findNucleusSpy).toHaveBeenCalledTimes(1);
      expect(findNucleusSpy).toHaveBeenCalledWith({ x: 0.5, y: 0.5 });

      // 2) Dragging > 8px cancels long-press
      fireEvent.pointerDown(canvas, {
        pointerId: 11,
        pointerType: 'touch',
        clientX: 400,
        clientY: 200,
      });
      fireEvent.pointerMove(canvas, {
        pointerId: 11,
        pointerType: 'touch',
        clientX: 420,
        clientY: 200,
      });
      act(() => {
        vi.advanceTimersByTime(500);
      });
      expect(queryByTestId('canvas-context-menu')).toBeNull();
      fireEvent.pointerUp(canvas, {
        pointerId: 11,
        pointerType: 'touch',
        clientX: 420,
        clientY: 200,
      });

      // 3) Adding a second finger (pinch) cancels long-press
      fireEvent.pointerDown(canvas, {
        pointerId: 12,
        pointerType: 'touch',
        clientX: 400,
        clientY: 200,
      });
      fireEvent.pointerDown(canvas, {
        pointerId: 13,
        pointerType: 'touch',
        clientX: 460,
        clientY: 200,
      });
      act(() => {
        vi.advanceTimersByTime(500);
      });
      expect(queryByTestId('canvas-context-menu')).toBeNull();
      fireEvent.pointerUp(canvas, {
        pointerId: 12,
        pointerType: 'touch',
        clientX: 400,
        clientY: 200,
      });
      fireEvent.pointerUp(canvas, {
        pointerId: 13,
        pointerType: 'touch',
        clientX: 460,
        clientY: 200,
      });

      // 4) Suppressed in Julia mode
      act(() => {
        viewportStore.setState({ sliceAngle: Math.PI / 2 });
      });
      fireEvent.pointerDown(canvas, {
        pointerId: 14,
        pointerType: 'touch',
        clientX: 400,
        clientY: 200,
      });
      act(() => {
        vi.advanceTimersByTime(500);
      });
      expect(queryByTestId('canvas-context-menu')).toBeNull();
      fireEvent.pointerUp(canvas, {
        pointerId: 14,
        pointerType: 'touch',
        clientX: 400,
        clientY: 200,
      });
    } finally {
      vi.useRealTimers();
    }
  });
});
