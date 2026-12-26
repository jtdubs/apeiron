import { useEffect } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, fireEvent, cleanup, act } from '@testing-library/react';
import { ApeironHUD } from '../ApeironHUD';
import { viewportStore } from '../../stores/viewportStore';
import { renderStore } from '../../stores/renderStore';
import { userBookmarkStore } from '../../stores/userBookmarkStore';
import { engineBridge } from '../../../engine/engineBridge';
import { DEEP_ZOOM_PRESETS, applyDeepZoomPreset } from '../../presets/deepZoomPresets';
import { floatExpFromNumber, floatExpFromPowerOf10, floatExpLog10 } from '../../../util/floatExp';

describe('ApeironHUD Deep-Zoom Controls & Bookmarks', () => {
  let writeTextMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    writeTextMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: writeTextMock },
      configurable: true,
    });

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
      isHudHidden: false,
      isWorkerBusy: false,
      interactionTool: 'pan',
      lastLandmarkResult: null,
      roll: 0,
      projectionMode: 'planar',
    });
    viewportStore.getState().resetHistoryToCurrent();
    renderStore.getState().setRenderMode('auto');
    renderStore.getState().setColorCycleEnabled(false);
  });

  afterEach(() => {
    engineBridge.unregister();
    userBookmarkStore.getState().resetForTests();
    cleanup();
    vi.restoreAllMocks();
  });

  it('renders location pill with math-tier status dot, worker-busy indicator, and inspector tier badge across precision tiers', () => {
    const { getByTestId, queryByTestId } = render(<ApeironHUD />);

    const pill = getByTestId('hud-location-pill');
    expect(pill.textContent).toContain('Mandelbrot');
    expect(pill.textContent).not.toContain('1.50');
    expect(getByTestId('hud-topbar-zoom').textContent).toContain('Zoom');
    expect(getByTestId('hud-topbar-zoom').textContent).toContain('1.50');
    expect(getByTestId('hud-math-tier-dot').getAttribute('data-math-mode')).toBe('0');
    expect(pill.title).toContain('F32');
    expect(queryByTestId('hud-worker-busy')).toBeNull();
    expect(queryByTestId('hud-share-url-btn')).toBeNull();

    // Open Math & Coordinates Inspector to verify full tier badge
    fireEvent.click(pill);
    expect(getByTestId('hud-math-inspector')).not.toBeNull();
    expect(getByTestId('hud-math-tier-badge').textContent).toBe('F32');

    act(() => {
      viewportStore.setState({
        zoom: 5e-6,
        zoomExp: floatExpFromNumber(5e-6),
      });
    });
    expect(getByTestId('hud-math-tier-dot').getAttribute('data-math-mode')).toBe('1');
    expect(getByTestId('hud-math-tier-badge').textContent).toBe('DS');

    act(() => {
      viewportStore.setState({
        zoom: 1e-20,
        zoomExp: floatExpFromPowerOf10(-20),
        hasDeepOrbit: true,
        isWorkerBusy: true,
      });
    });
    expect(getByTestId('hud-math-tier-dot').getAttribute('data-math-mode')).toBe('3');
    expect(getByTestId('hud-math-tier-dot').classList.contains('is-busy')).toBe(true);
    expect(getByTestId('hud-math-tier-badge').textContent).toBe('Perturb F32');
    expect(getByTestId('hud-worker-busy')).not.toBeNull();
    // Already has a deep orbit (panning/rebasing), so the full-screen loading overlay must stay hidden
    expect(queryByTestId('hud-orbit-loading-overlay')).toBeNull();

    // Jumping to a new deep bookmark (hasDeepOrbit=false, isWorkerBusy=true) shows immediate loading feedback
    act(() => {
      viewportStore.setState({
        zoom: 5e-14,
        zoomExp: floatExpFromPowerOf10(-14, 5),
        hasDeepOrbit: false,
        isWorkerBusy: true,
      });
    });
    expect(getByTestId('hud-orbit-loading-overlay')).not.toBeNull();

    act(() => {
      viewportStore.setState({
        zoom: 0,
        zoomExp: floatExpFromPowerOf10(-100),
        hasDeepOrbit: true,
        isWorkerBusy: false,
      });
    });
    expect(getByTestId('hud-math-tier-dot').getAttribute('data-math-mode')).toBe('2');
    expect(getByTestId('hud-math-tier-dot').classList.contains('is-busy')).toBe(false);
    expect(getByTestId('hud-math-tier-badge').textContent).toBe('Perturb Exp');
    expect(queryByTestId('hud-worker-busy')).toBeNull();
    expect(queryByTestId('hud-orbit-loading-overlay')).toBeNull();

    // Plane label updates for Julia, Multibrot, and 4D Slice
    act(() => {
      viewportStore.setState({ sliceAngle: Math.PI / 2, exponent: 2.0 });
    });
    expect(pill.textContent).toContain('Julia');

    act(() => {
      viewportStore.setState({ sliceAngle: 0, exponent: 3.0 });
    });
    expect(pill.textContent).toContain('Multibrot');

    act(() => {
      viewportStore.setState({ sliceAngle: 0.5, exponent: 2.0 });
    });
    expect(pill.textContent).toContain('4D Slice');
  });

  it('locks fixed focus coordinate and text entry below 1e-12 while keeping active focus and zoom scrubbable', () => {
    const { container, getByTestId, queryByTestId } = render(<ApeironHUD />);

    // Open Math & Coordinates Inspector
    fireEvent.click(getByTestId('hud-location-pill'));

    // At shallow zoom: no lock notes, no full-precision toggle, double-click text edit enabled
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

    // Deep Julia locks fixed Focus C, while keeping Focus Z and Zoom scrubbable without text edit
    expect(getByTestId('hud-focus-c-locked')).not.toBeNull();
    expect(queryByTestId('hud-focus-z-locked')).toBeNull();
    const coordsEl = container.querySelector('.hud-coordinates')!;
    expect(
      coordsEl.querySelectorAll('[title="Drag to adjust, scroll to adjust, double-click to edit"]')
        .length,
    ).toBe(0);
    // Focus Z (Re + Im) and Zoom = 3 scrub-only controls
    const deepScrubbers = coordsEl.querySelectorAll('[title="Drag to adjust, scroll to adjust"]');
    expect(deepScrubbers.length).toBe(3);

    // Double-clicking a deep-zoom scrubber does not open an f64 text input
    fireEvent.doubleClick(deepScrubbers[0]);
    expect(coordsEl.querySelector('input')).toBeNull();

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

  it('scales focus scrubbing proportionally to viewport zoom across shallow and deep zooms', () => {
    const { getByTestId, queryByTestId } = render(<ApeironHUD />);
    fireEvent.click(getByTestId('hud-location-pill'));

    // 1) Shallow Mandelbrot (zoom = 1.5): 1 wheel tick up = +0.025 NDC => +0.0375 in C
    const focusCRow = getByTestId('hud-focus-c');
    const cReScrubber = focusCRow.querySelectorAll('[title*="Drag to adjust"]')[0];
    fireEvent.wheel(cReScrubber, { deltaY: -100 });
    expect(viewportStore.getState().deltaCr).toBeCloseTo(1.5 * 0.025, 10);

    // 2) Intermediate Mandelbrot (zoom = 1e-6): same wheel tick = +0.025 NDC => +2.5e-8 in C
    act(() => {
      viewportStore
        .getState()
        .setAnchorsAndDeltas('0.0', '0.0', '-0.75', '0.1', 0, 0, 0, 0, 1e-6, 0, 2.0);
    });
    fireEvent.wheel(cReScrubber, { deltaY: -100 });
    expect(viewportStore.getState().deltaCr).toBeCloseTo(1e-6 * 0.025, 14);

    // 3) Shallow orthogonal coordinate (Focus Z in Mandelbrot at zoom = 1e-3) also scales with zoom
    act(() => {
      viewportStore
        .getState()
        .setAnchorsAndDeltas('0.0', '0.0', '-0.75', '0.1', 0, 0, 0, 0, 1e-3, 0, 2.0);
    });
    const focusZRow = getByTestId('hud-focus-z');
    const zReScrubber = focusZRow.querySelectorAll('[title*="Drag to adjust"]')[0];
    fireEvent.wheel(zReScrubber, { deltaY: -100 });
    expect(viewportStore.getState().deltaZr).toBeCloseTo(1e-3 * 0.025, 12);
    expect(viewportStore.getState().deltaCr).toBe(0);

    // 4) Deep Mandelbrot (zoom = 1e-100): Focus Z is locked, Focus C scrubs in FloatExp
    const longCr = '-0.7436438870371587047521915061147740000000000000000012345';
    const longCi = '0.1318259042053119704931320563851390000000000000000067890';
    act(() => {
      viewportStore
        .getState()
        .setAnchorsAndDeltas(
          '0.0',
          '0.0',
          longCr,
          longCi,
          0,
          0,
          0,
          0,
          floatExpFromPowerOf10(-100),
          0,
          2.0,
        );
    });

    expect(getByTestId('hud-focus-z-locked')).not.toBeNull();
    expect(queryByTestId('hud-focus-c-locked')).toBeNull();

    const deepCRe = getByTestId('hud-focus-c').querySelectorAll(
      '[title="Drag to adjust, scroll to adjust"]',
    )[0];
    fireEvent.wheel(deepCRe, { deltaY: -100 });

    const s = viewportStore.getState();
    // Arbitrary-precision anchor strings must remain untouched
    expect(s.anchorCr).toBe(longCr);
    expect(s.anchorCi).toBe(longCi);
    // panOffsetX should be 1e-100 * 0.025 = 2.5e-102
    expect(floatExpLog10(s.panOffsetX)).toBeCloseTo(Math.log10(2.5) - 102, 5);
  });

  it('scrubs zoom multiplicatively via FloatExp even below f64 underflow (1e-400)', () => {
    const abyssal = DEEP_ZOOM_PRESETS.find((p) => p.id === 'misiurewicz-antenna-400')!;
    applyDeepZoomPreset(abyssal);

    const { getByTestId } = render(<ApeironHUD />);
    // Inline top-bar zoom scrubber works directly without opening the Math Inspector
    const topBarZoomScrubber = getByTestId('hud-topbar-zoom').querySelector(
      '[title="Drag to adjust, scroll to adjust"]',
    )!;
    expect(topBarZoomScrubber).not.toBeNull();
    const initialLog10 = floatExpLog10(viewportStore.getState().zoomExp);
    fireEvent.wheel(topBarZoomScrubber, { deltaY: -100 });
    expect(floatExpLog10(viewportStore.getState().zoomExp)).toBeCloseTo(initialLog10 + 0.1, 5);

    fireEvent.click(getByTestId('hud-location-pill'));
    const zoomScrubber = getByTestId('hud-zoom').querySelector(
      '[title="Drag to adjust, scroll to adjust"]',
    )!;
    expect(zoomScrubber).not.toBeNull();

    const afterTopBarLog10 = floatExpLog10(viewportStore.getState().zoomExp);

    // Wheel up 1 tick => +0.1 in log10(zoom)
    fireEvent.wheel(zoomScrubber, { deltaY: -100 });
    expect(floatExpLog10(viewportStore.getState().zoomExp)).toBeCloseTo(afterTopBarLog10 + 0.1, 5);
    expect(viewportStore.getState().anchorCr).toBe(abyssal.anchorCr);

    // Pointer drag -50px => -0.5 in log10(zoom) from current
    const beforeDragLog10 = floatExpLog10(viewportStore.getState().zoomExp);
    (zoomScrubber as HTMLElement).setPointerCapture = vi.fn();
    (zoomScrubber as HTMLElement).releasePointerCapture = vi.fn();
    fireEvent.pointerDown(zoomScrubber, { clientX: 200, pointerId: 1 });
    expect(viewportStore.getState().interactionState).toBe('INTERACT_SAFE');
    fireEvent.pointerMove(window, { clientX: 150, pointerId: 1 });
    fireEvent.pointerUp(window, { clientX: 150, pointerId: 1 });
    expect(viewportStore.getState().interactionState).toBe('STATIC');
    expect(floatExpLog10(viewportStore.getState().zoomExp)).toBeCloseTo(beforeDragLog10 - 0.5, 5);
    expect(viewportStore.getState().anchorCr).toBe(abyssal.anchorCr);
  });

  it('manages Math Inspector, Mobile Dock, and mutual popover exclusivity cleanly', () => {
    const { getByTestId, queryByTestId, queryByRole } = render(<ApeironHUD />);

    expect(getByTestId('hud-mobile-dock')).not.toBeNull();
    expect(queryByTestId('hud-math-inspector')).toBeNull();

    // Open Math Inspector via mobile dock button
    fireEvent.click(getByTestId('hud-mobile-math-btn'));
    expect(getByTestId('hud-math-inspector')).not.toBeNull();

    // Opening Controls via mobile dock closes Math Inspector
    fireEvent.click(getByTestId('hud-mobile-settings-btn'));
    expect(queryByTestId('hud-math-inspector')).toBeNull();
    expect(queryByRole('tab', { name: 'Color' })).not.toBeNull();

    // Opening Landmark via mobile dock closes Controls
    fireEvent.click(getByTestId('hud-mobile-landmark-btn'));
    expect(queryByRole('tab', { name: 'Color' })).toBeNull();
    expect(getByTestId('hud-landmark-popover')).not.toBeNull();

    // Opening Atlas via mobile dock closes Landmark
    fireEvent.click(getByTestId('hud-mobile-bookmarks-btn'));
    expect(queryByTestId('hud-landmark-popover')).toBeNull();
    expect(getByTestId('bookmarks-navigator')).not.toBeNull();

    // Dismissing Math Inspector via Escape and outside pointerdown
    fireEvent.click(getByTestId('hud-location-pill'));
    expect(queryByTestId('bookmarks-navigator')).toBeNull();
    expect(getByTestId('hud-math-inspector')).not.toBeNull();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(queryByTestId('hud-math-inspector')).toBeNull();

    fireEvent.click(getByTestId('hud-location-pill'));
    expect(getByTestId('hud-math-inspector')).not.toBeNull();
    fireEvent.pointerDown(document.body);
    expect(queryByTestId('hud-math-inspector')).toBeNull();

    // Mobile Landmark button disables outside pure Mandelbrot planar mode
    const mobileLandmarkBtn = getByTestId('hud-mobile-landmark-btn') as HTMLButtonElement;
    expect(mobileLandmarkBtn.disabled).toBe(false);
    act(() => {
      viewportStore.setState({ sliceAngle: Math.PI / 2 });
    });
    expect(mobileLandmarkBtn.disabled).toBe(true);
  });

  it('opens the full-screen BookmarksNavigator via HUD button, closes mutually with Settings, and applies a selected preset', () => {
    const { getByTestId, queryByTestId, queryByRole, getByText } = render(<ApeironHUD />);

    expect(queryByTestId('bookmarks-navigator')).toBeNull();

    // Open BookmarksNavigator
    fireEvent.click(getByTestId('hud-bookmarks-btn'));
    expect(getByTestId('bookmarks-navigator')).not.toBeNull();

    // Opening Settings closes BookmarksNavigator, and Settings has Color, Surface, View & Export tabs
    fireEvent.click(getByTestId('hud-settings-btn'));
    expect(queryByTestId('bookmarks-navigator')).toBeNull();
    expect(queryByRole('tab', { name: 'Color' })).not.toBeNull();
    expect(queryByRole('tab', { name: 'Surface' })).not.toBeNull();
    expect(queryByRole('tab', { name: 'View' })).not.toBeNull();
    expect(queryByRole('tab', { name: 'Export' })).not.toBeNull();
    expect(queryByRole('tab', { name: 'Bookmarks' })).toBeNull();

    // Opening BookmarksNavigator closes Settings popover
    fireEvent.click(getByTestId('hud-bookmarks-btn'));
    expect(getByTestId('bookmarks-navigator')).not.toBeNull();
    expect(queryByRole('tab', { name: 'Color' })).toBeNull();

    // Selecting a preset updates viewportStore and dismisses the overlay
    const seahorseCard = getByText('Seahorse Valley');
    fireEvent.click(seahorseCard);

    expect(queryByTestId('bookmarks-navigator')).toBeNull();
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

  it('opens the Find Landmark popover only on pure Mandelbrot planar mode and invokes engineBridge', () => {
    const findNucleusSpy = vi.fn().mockResolvedValue(undefined);
    const findMisiurewiczSpy = vi.fn().mockResolvedValue(undefined);
    engineBridge.register({
      findNucleus: findNucleusSpy,
      findMisiurewicz: findMisiurewiczSpy,
      diveToMinibrot: vi.fn().mockResolvedValue(undefined),
      exportStill: vi.fn().mockResolvedValue({ filename: 'test.png' }),
      captureThumbnail: vi.fn().mockResolvedValue({
        blob: new Blob(['thumb'], { type: 'image/webp' }),
        width: 320,
        height: 200,
      }),
      rebaseAnchor: vi.fn().mockResolvedValue({ cr: '0', ci: '0', zr: '0', zi: '0' }),
      getViewportResolution: vi.fn().mockReturnValue({ width: 1920, height: 1080 }),
    });

    const { getByTestId, queryByTestId, queryByRole } = render(<ApeironHUD />);
    const btn = getByTestId('hud-landmark-btn') as HTMLButtonElement;

    // Default: exponent=2.0, sliceAngle=0, projectionMode=planar -> enabled
    expect(btn.disabled).toBe(false);
    expect(queryByTestId('hud-landmark-popover')).toBeNull();

    // Opening Find Landmark closes Settings drawer if open
    fireEvent.click(getByTestId('hud-settings-btn'));
    expect(queryByRole('tab', { name: 'Color' })).not.toBeNull();

    fireEvent.click(btn);
    expect(queryByRole('tab', { name: 'Color' })).toBeNull();
    const popover = getByTestId('hud-landmark-popover');
    expect(popover).not.toBeNull();
    expect(popover.textContent).toContain('Find Minibrot Nucleus');
    expect(popover.textContent).toContain('Find Spiral Center (Misiurewicz)');

    // Clicking Find Minibrot Nucleus closes popover & calls engineBridge.findNucleus()
    fireEvent.click(getByTestId('hud-find-nucleus-item'));
    expect(queryByTestId('hud-landmark-popover')).toBeNull();
    expect(findNucleusSpy).toHaveBeenCalledTimes(1);

    // Reopen and click Find Spiral Center (Misiurewicz)
    fireEvent.click(btn);
    fireEvent.click(getByTestId('hud-find-misiurewicz-item'));
    expect(queryByTestId('hud-landmark-popover')).toBeNull();
    expect(findMisiurewiczSpy).toHaveBeenCalledTimes(1);

    // Reopen and dismiss via Escape
    fireEvent.click(btn);
    expect(getByTestId('hud-landmark-popover')).not.toBeNull();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(queryByTestId('hud-landmark-popover')).toBeNull();

    // Reopen and dismiss via outside pointerdown
    fireEvent.click(btn);
    expect(getByTestId('hud-landmark-popover')).not.toBeNull();
    fireEvent.pointerDown(document.body);
    expect(queryByTestId('hud-landmark-popover')).toBeNull();

    // Julia mode (sliceAngle = pi/2) -> disabled with clear tooltip
    act(() => {
      viewportStore.setState({ sliceAngle: Math.PI / 2 });
    });
    expect(btn.disabled).toBe(true);
    expect(btn.title).toContain('Mandelbrot');

    // Oblique 4D slice -> disabled
    act(() => {
      viewportStore.setState({ sliceAngle: 0.5 });
    });
    expect(btn.disabled).toBe(true);

    // Non-quadratic exponent (d = 3.0) on C-plane -> disabled
    act(() => {
      viewportStore.setState({ sliceAngle: 0, exponent: 3.0 });
    });
    expect(btn.disabled).toBe(true);

    // Exponential Map mode -> disabled
    act(() => {
      viewportStore.setState({ sliceAngle: 0, exponent: 2.0, projectionMode: 'expmap' });
    });
    expect(btn.disabled).toBe(true);

    // Back to Mandelbrot d=2 planar C-plane -> enabled again
    act(() => {
      viewportStore.setState({ sliceAngle: 0, exponent: 2.0, projectionMode: 'planar' });
    });
    expect(btn.disabled).toBe(false);
  });

  it('triggers center landmark searches via N and M shortcuts with editable, modifier, and mode guards', () => {
    const findNucleusSpy = vi.fn().mockResolvedValue(undefined);
    const findMisiurewiczSpy = vi.fn().mockResolvedValue(undefined);
    engineBridge.register({
      findNucleus: findNucleusSpy,
      findMisiurewicz: findMisiurewiczSpy,
      diveToMinibrot: vi.fn().mockResolvedValue(undefined),
      exportStill: vi.fn().mockResolvedValue({ filename: 'test.png' }),
      captureThumbnail: vi.fn().mockResolvedValue({
        blob: new Blob(['thumb'], { type: 'image/webp' }),
        width: 320,
        height: 200,
      }),
      rebaseAnchor: vi.fn().mockResolvedValue({ cr: '0', ci: '0', zr: '0', zi: '0' }),
      getViewportResolution: vi.fn().mockReturnValue({ width: 1920, height: 1080 }),
    });

    render(<ApeironHUD />);

    fireEvent.keyDown(window, { key: 'n' });
    expect(findNucleusSpy).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(window, { key: 'M' });
    expect(findMisiurewiczSpy).toHaveBeenCalledTimes(1);

    // Modifier combos must be ignored
    fireEvent.keyDown(window, { key: 'n', ctrlKey: true });
    fireEvent.keyDown(window, { key: 'n', metaKey: true });
    fireEvent.keyDown(window, { key: 'm', altKey: true });
    expect(findNucleusSpy).toHaveBeenCalledTimes(1);
    expect(findMisiurewiczSpy).toHaveBeenCalledTimes(1);

    // Editable inputs must be ignored
    const input = document.createElement('input');
    document.body.appendChild(input);
    try {
      fireEvent.keyDown(input, { key: 'n' });
      fireEvent.keyDown(input, { key: 'm' });
      expect(findNucleusSpy).toHaveBeenCalledTimes(1);
      expect(findMisiurewiczSpy).toHaveBeenCalledTimes(1);
    } finally {
      document.body.removeChild(input);
    }

    // Non-Mandelbrot or expmap mode must be ignored
    act(() => {
      viewportStore.setState({ projectionMode: 'expmap' });
    });
    fireEvent.keyDown(window, { key: 'n' });
    fireEvent.keyDown(window, { key: 'm' });
    expect(findNucleusSpy).toHaveBeenCalledTimes(1);
    expect(findMisiurewiczSpy).toHaveBeenCalledTimes(1);

    // Zen Mode in pure Mandelbrot planar mode still works
    act(() => {
      viewportStore.setState({ projectionMode: 'planar', isHudHidden: true });
    });
    fireEvent.keyDown(window, { key: 'N' });
    fireEvent.keyDown(window, { key: 'm' });
    expect(findNucleusSpy).toHaveBeenCalledTimes(2);
    expect(findMisiurewiczSpy).toHaveBeenCalledTimes(2);
  });

  it('displays nucleus size, conditional Dive button, Misiurewicz spiral status, and not-found pills', () => {
    const diveSpy = vi.fn().mockResolvedValue(undefined);
    engineBridge.register({
      findNucleus: vi.fn().mockResolvedValue(undefined),
      findMisiurewicz: vi.fn().mockResolvedValue(undefined),
      diveToMinibrot: diveSpy,
      exportStill: vi.fn().mockResolvedValue({ filename: 'test.png' }),
      captureThumbnail: vi.fn().mockResolvedValue({
        blob: new Blob(['thumb'], { type: 'image/webp' }),
        width: 320,
        height: 200,
      }),
      rebaseAnchor: vi.fn().mockResolvedValue({ cr: '0', ci: '0', zr: '0', zi: '0' }),
      getViewportResolution: vi.fn().mockReturnValue({ width: 1920, height: 1080 }),
    });

    const { getByTestId, queryByTestId } = render(<ApeironHUD />);
    expect(queryByTestId('hud-nucleus-status')).toBeNull();

    // Converged nucleus smaller than viewport framing (zoom=1.5, size=0.001 => diveTarget=0.004 < 1.5)
    act(() => {
      viewportStore.getState().snapToLandmark('-1.75487766624669276', '0.0', {
        kind: 'nucleus',
        period: 37,
        preperiod: 0,
        sizeExp: floatExpFromNumber(0.001),
      });
    });
    const status = getByTestId('hud-nucleus-status');
    expect(status.textContent).toContain('Nucleus P=37');
    expect(status.textContent).toContain('~1.0e-3');
    expect(status.classList.contains('is-found')).toBe(true);

    const diveBtn = getByTestId('hud-landmark-dive-btn');
    fireEvent.click(diveBtn);
    expect(diveSpy).toHaveBeenCalledTimes(1);

    // When current zoom is already deeper than 4 * sizeExp (zoom=0.002 <= 0.004), Dive button hides
    act(() => {
      viewportStore.setState({
        zoom: 0.002,
        zoomExp: floatExpFromNumber(0.002),
      });
    });
    expect(queryByTestId('hud-landmark-dive-btn')).toBeNull();

    // Dismiss button clears the pill
    fireEvent.click(getByTestId('hud-nucleus-status-dismiss'));
    expect(queryByTestId('hud-nucleus-status')).toBeNull();

    // Converged Misiurewicz spiral center (no Dive button)
    act(() => {
      viewportStore.getState().snapToLandmark('-1.543689012692076', '0.0', {
        kind: 'misiurewicz',
        period: 1,
        preperiod: 3,
        sizeExp: null,
      });
    });
    const spiralStatus = getByTestId('hud-nucleus-status');
    expect(spiralStatus.textContent).toContain('Spiral q=3, p=1');
    expect(spiralStatus.classList.contains('is-found')).toBe(true);
    expect(queryByTestId('hud-landmark-dive-btn')).toBeNull();

    // Non-converged nucleus result
    act(() => {
      viewportStore.getState().setLastLandmarkResult({
        kind: 'nucleus',
        period: 0,
        preperiod: 0,
        sizeExp: null,
        converged: false,
        cr: null,
        ci: null,
      });
    });
    const notFound = getByTestId('hud-nucleus-status');
    expect(notFound.textContent).toContain('No nucleus in view');
    expect(notFound.classList.contains('is-not-found')).toBe(true);

    // Non-converged Misiurewicz result
    act(() => {
      viewportStore.getState().setLastLandmarkResult({
        kind: 'misiurewicz',
        period: 0,
        preperiod: 0,
        sizeExp: null,
        converged: false,
        cr: null,
        ci: null,
      });
    });
    expect(getByTestId('hud-nucleus-status').textContent).toContain('No spiral center in view');
  });

  it('toggles clean fullscreen (Zen mode) via button, H key, and Escape while preserving slotted viewport children', () => {
    const onMount = vi.fn();
    const TrackedChild = () => {
      useEffect(() => {
        onMount();
      }, []);
      return <div data-testid="slotted-viewport" />;
    };
    const { container, getByTestId, queryByTestId } = render(
      <ApeironHUD>
        <TrackedChild />
      </ApeironHUD>,
    );

    // Default: docked top bar and mobile dock visible, Zen exit button absent
    expect(container.querySelector('.hud-panel')).not.toBeNull();
    expect(getByTestId('hud-mobile-dock')).not.toBeNull();
    expect(getByTestId('slotted-viewport')).not.toBeNull();
    expect(queryByTestId('hud-zen-exit-btn')).toBeNull();
    expect(onMount).toHaveBeenCalledTimes(1);

    // Open settings drawer, then enter Zen mode via top-bar button
    fireEvent.click(getByTestId('hud-settings-btn'));
    expect(container.querySelector('.hud-settings-panel')).not.toBeNull();

    fireEvent.click(getByTestId('hud-zen-toggle-btn'));
    expect(viewportStore.getState().isHudHidden).toBe(true);
    expect(container.querySelector('.hud-panel')).toBeNull();
    expect(queryByTestId('hud-mobile-dock')).toBeNull();
    expect(container.querySelector('.hud-settings-panel')).toBeNull();
    expect(getByTestId('slotted-viewport')).not.toBeNull();
    expect(getByTestId('hud-zen-exit-btn')).not.toBeNull();

    // Clicking the floating Zen exit button restores both docked bars without remounting children
    fireEvent.click(getByTestId('hud-zen-exit-btn'));
    expect(viewportStore.getState().isHudHidden).toBe(false);
    expect(container.querySelector('.hud-panel')).not.toBeNull();
    expect(getByTestId('hud-mobile-dock')).not.toBeNull();
    expect(queryByTestId('hud-zen-exit-btn')).toBeNull();
    expect(onMount).toHaveBeenCalledTimes(1);

    // Pressing H toggles Zen mode on, Escape exits it
    fireEvent.keyDown(window, { key: 'h' });
    expect(viewportStore.getState().isHudHidden).toBe(true);
    expect(getByTestId('hud-zen-exit-btn')).not.toBeNull();

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(viewportStore.getState().isHudHidden).toBe(false);
    expect(container.querySelector('.hud-panel')).not.toBeNull();

    // Pressing H while focused on an input does not hide the HUD
    const input = document.createElement('input');
    document.body.appendChild(input);
    try {
      fireEvent.keyDown(input, { key: 'h' });
      expect(viewportStore.getState().isHudHidden).toBe(false);
    } finally {
      document.body.removeChild(input);
    }
  });

  it('toggles Color Cycling via C shortcut while ignoring inputs and modifier combos', () => {
    render(<ApeironHUD />);

    expect(renderStore.getState().colorCycleEnabled).toBe(false);

    fireEvent.keyDown(window, { key: 'c' });
    expect(renderStore.getState().colorCycleEnabled).toBe(true);

    // Modifier combos (Ctrl+C, Meta+C, Alt+C) must not toggle
    fireEvent.keyDown(window, { key: 'c', ctrlKey: true });
    fireEvent.keyDown(window, { key: 'c', metaKey: true });
    fireEvent.keyDown(window, { key: 'c', altKey: true });
    expect(renderStore.getState().colorCycleEnabled).toBe(true);

    // Typing 'c' inside an <input> must not toggle
    const input = document.createElement('input');
    document.body.appendChild(input);
    try {
      fireEvent.keyDown(input, { key: 'c' });
      expect(renderStore.getState().colorCycleEnabled).toBe(true);
    } finally {
      document.body.removeChild(input);
    }

    // Uppercase C toggles back off
    fireEvent.keyDown(window, { key: 'C' });
    expect(renderStore.getState().colorCycleEnabled).toBe(false);
  });

  it('supports keyboard and mouse side-button navigation history shortcuts, Zen Mode, editable guards, and renderMode promotion', () => {
    render(<ApeironHUD />);

    // Push a deep-zoom preset onto navigation history
    const seahorse = DEEP_ZOOM_PRESETS.find((p) => p.id === 'seahorse-valley')!;
    act(() => {
      applyDeepZoomPreset(seahorse);
    });
    expect(viewportStore.getState().anchorCr).toBe(seahorse.anchorCr);
    expect(viewportStore.getState().canGoBack).toBe(true);
    expect(viewportStore.getState().canGoForward).toBe(false);

    // 1) Alt+ArrowLeft steps Back; Alt+ArrowRight steps Forward
    fireEvent.keyDown(window, { key: 'ArrowLeft', altKey: true });
    expect(viewportStore.getState().anchorCr).toBe('-0.8');
    expect(viewportStore.getState().canGoBack).toBe(false);
    expect(viewportStore.getState().canGoForward).toBe(true);

    // Manually force f32 before stepping Forward into deep zoom -> must promote to 'auto'
    renderStore.getState().setRenderMode('f32');
    fireEvent.keyDown(window, { key: 'ArrowRight', altKey: true });
    expect(viewportStore.getState().anchorCr).toBe(seahorse.anchorCr);
    expect(renderStore.getState().renderMode).toBe('auto');

    // 2) Meta+[ / Meta+] and Cmd/Ctrl+Z / Cmd/Ctrl+Shift+Z / Ctrl+Y
    fireEvent.keyDown(window, { key: '[', metaKey: true });
    expect(viewportStore.getState().anchorCr).toBe('-0.8');

    fireEvent.keyDown(window, { key: ']', metaKey: true });
    expect(viewportStore.getState().anchorCr).toBe(seahorse.anchorCr);

    fireEvent.keyDown(window, { key: 'z', ctrlKey: true });
    expect(viewportStore.getState().anchorCr).toBe('-0.8');

    fireEvent.keyDown(window, { key: 'z', ctrlKey: true, shiftKey: true });
    expect(viewportStore.getState().anchorCr).toBe(seahorse.anchorCr);

    fireEvent.keyDown(window, { key: 'z', metaKey: true });
    expect(viewportStore.getState().anchorCr).toBe('-0.8');

    fireEvent.keyDown(window, { key: 'y', ctrlKey: true });
    expect(viewportStore.getState().anchorCr).toBe(seahorse.anchorCr);

    // 3) Mouse side buttons 3 (Back) and 4 (Forward)
    fireEvent.mouseUp(window, { button: 3 });
    expect(viewportStore.getState().anchorCr).toBe('-0.8');
    fireEvent.mouseUp(window, { button: 4 });
    expect(viewportStore.getState().anchorCr).toBe(seahorse.anchorCr);

    // 4) Editable targets must NEVER be hijacked by Cmd/Ctrl+Z, Alt+ArrowLeft, or side buttons
    const input = document.createElement('input');
    document.body.appendChild(input);
    try {
      fireEvent.keyDown(input, { key: 'z', metaKey: true });
      fireEvent.keyDown(input, { key: 'z', ctrlKey: true });
      fireEvent.keyDown(input, { key: 'ArrowLeft', altKey: true });
      fireEvent.mouseUp(input, { button: 3 });
      expect(viewportStore.getState().anchorCr).toBe(seahorse.anchorCr);
    } finally {
      document.body.removeChild(input);
    }

    // 5) Shortcuts remain active in Zen Mode (isHudHidden === true)
    act(() => {
      viewportStore.getState().setIsHudHidden(true);
    });
    fireEvent.keyDown(window, { key: 'ArrowLeft', altKey: true });
    expect(viewportStore.getState().anchorCr).toBe('-0.8');
    fireEvent.keyDown(window, { key: 'ArrowRight', altKey: true });
    expect(viewportStore.getState().anchorCr).toBe(seahorse.anchorCr);
  });

  it('records navigation history on ScrubbableNumber double-click text edit commit', () => {
    const { getByTestId } = render(<ApeironHUD />);
    fireEvent.click(getByTestId('hud-location-pill'));
    const focusCRow = getByTestId('hud-focus-c');
    const cReScrubber = focusCRow.querySelectorAll('[title*="double-click to edit"]')[0];

    expect(viewportStore.getState().canGoBack).toBe(false);

    fireEvent.doubleClick(cReScrubber);
    const input = focusCRow.querySelector('input')!;
    expect(input).not.toBeNull();
    fireEvent.change(input, { target: { value: '-0.25' } });
    fireEvent.blur(input);

    expect(viewportStore.getState().anchorCr).toBe('-0.25');
    expect(viewportStore.getState().canGoBack).toBe(true);

    // Stepping back restores the prior Focus C
    fireEvent.keyDown(window, { key: 'ArrowLeft', altKey: true });
    expect(viewportStore.getState().anchorCr).toBe('-0.8');
  });

  it('opens BookmarkEditorDialog via S shortcut in normal and Zen modes with guards and Escape isolation', () => {
    const captureSpy = vi.fn().mockResolvedValue({
      blob: new Blob(['thumb'], { type: 'image/webp' }),
      width: 320,
      height: 200,
    });
    engineBridge.register({
      findNucleus: vi.fn().mockResolvedValue(undefined),
      findMisiurewicz: vi.fn().mockResolvedValue(undefined),
      diveToMinibrot: vi.fn().mockResolvedValue(undefined),
      exportStill: vi.fn().mockResolvedValue({ filename: 'test.png' }),
      captureThumbnail: captureSpy,
      rebaseAnchor: vi.fn().mockResolvedValue({ cr: '-0.8', ci: '0.156', zr: '0.0', zi: '0.0' }),
      getViewportResolution: vi.fn().mockReturnValue({ width: 1920, height: 1080 }),
    });

    const { getByTestId, queryByTestId } = render(<ApeironHUD />);
    expect(queryByTestId('bookmark-editor-dialog')).toBeNull();

    // Modifier combos must be ignored
    fireEvent.keyDown(window, { key: 's', ctrlKey: true });
    fireEvent.keyDown(window, { key: 's', metaKey: true });
    fireEvent.keyDown(window, { key: 's', altKey: true });
    expect(queryByTestId('bookmark-editor-dialog')).toBeNull();

    // Editable targets must be ignored
    const input = document.createElement('input');
    document.body.appendChild(input);
    try {
      fireEvent.keyDown(input, { key: 's' });
      expect(queryByTestId('bookmark-editor-dialog')).toBeNull();
    } finally {
      document.body.removeChild(input);
    }

    // Pressing S opens the dialog in create mode
    fireEvent.keyDown(window, { key: 's' });
    expect(getByTestId('bookmark-editor-dialog')).not.toBeNull();
    expect(captureSpy).toHaveBeenCalledTimes(1);

    // Pressing S again while open is a no-op
    fireEvent.keyDown(window, { key: 'S' });
    expect(captureSpy).toHaveBeenCalledTimes(1);

    // Dismiss via Escape
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(queryByTestId('bookmark-editor-dialog')).toBeNull();

    // Enter Zen Mode, press S -> dialog opens; press Escape -> closes ONLY dialog, stays in Zen Mode
    act(() => {
      viewportStore.getState().setIsHudHidden(true);
    });
    fireEvent.keyDown(window, { key: 'S' });
    expect(getByTestId('bookmark-editor-dialog')).not.toBeNull();

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(queryByTestId('bookmark-editor-dialog')).toBeNull();
    expect(viewportStore.getState().isHudHidden).toBe(true);
  });
});
