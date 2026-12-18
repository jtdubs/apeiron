import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, fireEvent, cleanup, act } from '@testing-library/react';
import { ApeironHUD } from '../ApeironHUD';
import { viewportStore } from '../../stores/viewportStore';
import { renderStore } from '../../stores/renderStore';
import { DEEP_ZOOM_PRESETS, applyDeepZoomPreset } from '../../presets/deepZoomPresets';
import { deserializeState } from '../../../util/urlSync';
import { floatExpFromNumber, floatExpFromPowerOf10 } from '../../../util/floatExp';

describe('ApeironHUD Deep-Zoom Controls & Bookmarks', () => {
  let writeTextMock: ReturnType<typeof vi.fn>;
  let replaceStateSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    writeTextMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: writeTextMock },
      configurable: true,
    });
    replaceStateSpy = vi.spyOn(window.history, 'replaceState').mockImplementation(() => {});

    viewportStore.setState({
      anchorZr: '0.0',
      anchorZi: '0.0',
      anchorCr: '-0.8',
      anchorCi: '0.156',
      deltaZr: 0,
      deltaZi: 0,
      deltaCr: 0,
      deltaCi: 0,
      zoom: 1.5,
      zoomExp: floatExpFromNumber(1.5),
      sliceAngle: 0,
      exponent: 2.0,
      hasDeepOrbit: false,
      isWorkerBusy: false,
      interactionTool: 'pan',
    });
    renderStore.getState().setRenderMode('auto');
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('renders active math-tier badge and worker-busy indicator across precision tiers', () => {
    const { getByTestId, queryByTestId } = render(<ApeironHUD />);

    expect(getByTestId('hud-math-tier-badge').textContent).toBe('F32');
    expect(queryByTestId('hud-worker-busy')).toBeNull();

    act(() => {
      viewportStore.setState({
        zoom: 5e-6,
        zoomExp: floatExpFromNumber(5e-6),
      });
    });
    expect(getByTestId('hud-math-tier-badge').textContent).toBe('DS');

    act(() => {
      viewportStore.setState({
        zoom: 1e-20,
        zoomExp: floatExpFromPowerOf10(-20),
        hasDeepOrbit: true,
        isWorkerBusy: true,
      });
    });
    expect(getByTestId('hud-math-tier-badge').textContent).toBe('Perturb F32');
    expect(getByTestId('hud-worker-busy')).not.toBeNull();

    act(() => {
      viewportStore.setState({
        zoom: 0,
        zoomExp: floatExpFromPowerOf10(-100),
        hasDeepOrbit: true,
        isWorkerBusy: false,
      });
    });
    expect(getByTestId('hud-math-tier-badge').textContent).toBe('Perturb Exp');
    expect(queryByTestId('hud-worker-busy')).toBeNull();
  });

  it('guards 6-digit f64 scrubbers, shows full-precision readout, and displays lock notes below 1e-12', () => {
    const { container, getByTestId, queryByTestId } = render(<ApeironHUD />);

    // At shallow zoom: no lock notes, no full-precision toggle
    expect(queryByTestId('hud-full-precision-toggle')).toBeNull();
    expect(queryByTestId('hud-equation-lock-note')).toBeNull();
    expect(queryByTestId('hud-lens-lock-note')).toBeNull();

    // Jump to 1e-100 Julia spiral preset
    const julia100 = DEEP_ZOOM_PRESETS.find((p) => p.id === 'julia-spiral-100')!;
    act(() => {
      applyDeepZoomPreset(julia100);
    });

    // Lock notes appear on both HUDLens and HUDEquation
    expect(getByTestId('hud-equation-lock-note').textContent).toContain('1e-12');
    expect(getByTestId('hud-lens-lock-note').textContent).toContain('1e-12');
    expect(getByTestId('hud-lens-slider').getAttribute('aria-disabled')).toBe('true');

    // HUDCoordinates no longer renders interactive ScrubbableNumber elements
    const coordsEl = container.querySelector('.hud-coordinates')!;
    expect(
      coordsEl.querySelectorAll('[title="Drag to adjust, scroll to adjust, double-click to edit"]')
        .length,
    ).toBe(0);

    // Expand full-precision coordinates panel and verify exact 125-digit anchorZr & anchorZi
    fireEvent.click(getByTestId('hud-full-precision-toggle'));
    const panel = getByTestId('hud-full-precision-panel');
    expect(panel.textContent).toContain(julia100.anchorZr);
    expect(panel.textContent).toContain(julia100.anchorZi);
    expect(panel.textContent).toContain(julia100.anchorCr);
    expect(panel.textContent).toContain(julia100.anchorCi);

    // Copy coordinates button writes full anchors to clipboard
    fireEvent.click(getByTestId('hud-copy-coords-btn'));
    expect(writeTextMock).toHaveBeenCalledTimes(1);
    const copiedCoords = writeTextMock.mock.calls[0][0] as string;
    expect(copiedCoords).toContain(julia100.anchorZr);
    expect(copiedCoords).toContain(julia100.anchorZi);
  });

  it('synchronously serializes and copies share URL while updating history.replaceState', () => {
    const abyssal = DEEP_ZOOM_PRESETS.find((p) => p.id === 'misiurewicz-antenna-400')!;
    applyDeepZoomPreset(abyssal);

    const { getByTestId } = render(<ApeironHUD />);
    const shareBtn = getByTestId('hud-share-url-btn');
    fireEvent.click(shareBtn);

    expect(replaceStateSpy).toHaveBeenCalledTimes(1);
    const hashArg = replaceStateSpy.mock.calls[0][2] as string;
    expect(hashArg.startsWith('#')).toBe(true);

    expect(writeTextMock).toHaveBeenCalledTimes(1);
    const copiedUrl = writeTextMock.mock.calls[0][0] as string;
    expect(copiedUrl.endsWith(hashArg)).toBe(true);
    expect(shareBtn.textContent).toBe('✓');

    // Verify the copied hash deserializes back to 1e-400
    viewportStore.getState().setAnchorsAndDeltas('0', '0', '0', '0', 0, 0, 0, 0, 1.5, 0, 2.0);
    expect(deserializeState(hashArg)).toBe(true);
    expect(viewportStore.getState().anchorCr).toBe('-2.0');
    expect(viewportStore.getState().zoomExp.exp).toBe(abyssal.zoomExp.exp);
  });

  it('opens the bookmarks gallery and applies a selected deep-zoom preset', () => {
    const { getByTestId, getByText } = render(<ApeironHUD />);

    fireEvent.click(getByTestId('hud-bookmarks-btn'));
    const seahorseCard = getByText('Seahorse Valley');
    fireEvent.click(seahorseCard);

    const seahorse = DEEP_ZOOM_PRESETS.find((p) => p.id === 'seahorse-valley')!;
    expect(viewportStore.getState().anchorCr).toBe(seahorse.anchorCr);
    expect(viewportStore.getState().anchorCi).toBe(seahorse.anchorCi);
    expect(viewportStore.getState().zoomExp.exp).toBe(seahorse.zoomExp.exp);
  });

  it('toggles box-zoom tool via toolbar button and B shortcut while ignoring inputs and modifiers', () => {
    const { getByTestId } = render(<ApeironHUD />);
    const btn = getByTestId('hud-box-zoom-btn');

    expect(viewportStore.getState().interactionTool).toBe('pan');
    expect(btn.classList.contains('is-active')).toBe(false);
    expect(btn.getAttribute('aria-pressed')).toBe('false');

    // Click button -> activates box-zoom
    fireEvent.click(btn);
    expect(viewportStore.getState().interactionTool).toBe('box-zoom');
    expect(btn.classList.contains('is-active')).toBe(true);
    expect(btn.getAttribute('aria-pressed')).toBe('true');

    // Press B -> deactivates box-zoom
    fireEvent.keyDown(window, { key: 'b' });
    expect(viewportStore.getState().interactionTool).toBe('pan');
    expect(btn.classList.contains('is-active')).toBe(false);

    // Modifier combos (Ctrl+B, Meta+B, Alt+B) must not toggle
    fireEvent.keyDown(window, { key: 'b', ctrlKey: true });
    fireEvent.keyDown(window, { key: 'b', metaKey: true });
    fireEvent.keyDown(window, { key: 'b', altKey: true });
    expect(viewportStore.getState().interactionTool).toBe('pan');

    // Pressing B inside an input or select must not toggle
    const input = document.createElement('input');
    document.body.appendChild(input);
    fireEvent.keyDown(input, { key: 'b' });
    expect(viewportStore.getState().interactionTool).toBe('pan');
    document.body.removeChild(input);

    // Uppercase B toggles back on
    fireEvent.keyDown(window, { key: 'B' });
    expect(viewportStore.getState().interactionTool).toBe('box-zoom');
  });
});
