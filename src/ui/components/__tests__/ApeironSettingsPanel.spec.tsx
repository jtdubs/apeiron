import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { render, fireEvent, cleanup, within } from '@testing-library/react';
import { ApeironSettingsPanel } from '../ApeironSettingsPanel';
import { renderStore, THEMES } from '../../stores/renderStore';

describe('ApeironSettingsPanel Visual Craft Controls', () => {
  beforeEach(() => {
    renderStore.setState({
      paletteA: THEMES.watermelon.a,
      paletteB: THEMES.watermelon.b,
      paletteC: THEMES.watermelon.c,
      paletteD: THEMES.watermelon.d,
      paletteName: 'watermelon',
      colorSpace: 'srgb',
      coloringMode: 'iteration',
      surfaceMode: '3d-topography',
      aoStrength: 0.35,
      rimIntensity: 0.25,
      colorCycleEnabled: false,
      colorCycleSpeed: 0.15,
      colorPhase: 0.0,
      aaSamples: 16,
      liveCacheMode: 'auto',
      resolvedLiveCacheLayers: 4,
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('switches cleanly across Color, Surface, View, and Export tabs and renders expected sections', () => {
    const { getByRole, getByText, queryByText, getByLabelText, getByTestId } = render(
      <ApeironSettingsPanel />,
    );

    const colorTab = getByRole('tab', { name: 'Color' });
    const surfaceTab = getByRole('tab', { name: 'Surface' });
    const viewTab = getByRole('tab', { name: 'View' });
    const exportTab = getByRole('tab', { name: 'Export' });

    // Default tab is Color
    expect(colorTab.getAttribute('aria-selected')).toBe('true');
    expect(getByLabelText('Color Palette')).not.toBeNull();
    expect(getByLabelText('Mapping Mode')).not.toBeNull();
    expect(queryByText('Surface Mode')).toBeNull();
    expect(queryByText('Render Mode')).toBeNull();

    // Switch to Surface
    fireEvent.click(surfaceTab);
    expect(surfaceTab.getAttribute('aria-selected')).toBe('true');
    expect(colorTab.getAttribute('aria-selected')).toBe('false');
    expect(getByText('Surface Mode')).not.toBeNull();
    expect(getByText('Surface Lighting')).not.toBeNull();
    expect(queryByText('Color Palette')).toBeNull();

    // Switch to View
    fireEvent.click(viewTab);
    expect(viewTab.getAttribute('aria-selected')).toBe('true');
    expect(getByText('Camera')).not.toBeNull();
    expect(getByText('Render Mode')).not.toBeNull();
    expect(getByTestId('settings-math-tier-badge')).not.toBeNull();
    expect(getByRole('group', { name: 'Projection' })).not.toBeNull();
    expect(getByRole('group', { name: 'Anti-Aliasing' })).not.toBeNull();
    expect(getByRole('group', { name: 'Live Preview AA' })).not.toBeNull();
    expect(getByRole('button', { name: /Open Telemetry/i })).not.toBeNull();
    expect(queryByText('Surface Mode')).toBeNull();

    // Switch to Export
    fireEvent.click(exportTab);
    expect(exportTab.getAttribute('aria-selected')).toBe('true');
    expect(getByTestId('export-panel')).not.toBeNull();
    expect(queryByText('Render Mode')).toBeNull();
  });

  it('selects Log Distance Estimate (DE) in Mapping Mode', () => {
    const { getByLabelText } = render(<ApeironSettingsPanel />);
    const mappingSelect = getByLabelText('Mapping Mode') as HTMLSelectElement;

    expect(mappingSelect.value).toBe('iteration');
    fireEvent.change(mappingSelect, { target: { value: 'log-de' } });

    expect(renderStore.getState().coloringMode).toBe('log-de');
    expect(mappingSelect.value).toBe('log-de');
  });

  it('toggles sRGB / OKLCH color space with aria-pressed state', () => {
    const { getByRole } = render(<ApeironSettingsPanel />);
    const srgbBtn = getByRole('button', { name: 'sRGB' });
    const oklchBtn = getByRole('button', { name: 'OKLCH' });

    expect(srgbBtn.getAttribute('aria-pressed')).toBe('true');
    expect(oklchBtn.getAttribute('aria-pressed')).toBe('false');

    fireEvent.click(oklchBtn);
    expect(renderStore.getState().colorSpace).toBe('oklch');
    expect(srgbBtn.getAttribute('aria-pressed')).toBe('false');
    expect(oklchBtn.getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(srgbBtn);
    expect(renderStore.getState().colorSpace).toBe('srgb');
    expect(srgbBtn.getAttribute('aria-pressed')).toBe('true');
    expect(oklchBtn.getAttribute('aria-pressed')).toBe('false');
  });

  it('randomizes the palette into Custom (Randomized) and updates (a, b, c, d)', () => {
    const { getByRole, getByLabelText } = render(<ApeironSettingsPanel />);
    const paletteSelect = getByLabelText('Color Palette') as HTMLSelectElement;
    const randomizeBtn = getByRole('button', { name: 'Randomize' });

    expect(paletteSelect.value).toBe('watermelon');
    expect(paletteSelect.querySelector('option[value="custom"]')).toBeNull();

    const prevD = [...renderStore.getState().paletteD];
    fireEvent.click(randomizeBtn);

    const next = renderStore.getState();
    expect(next.paletteName).toBe('custom');
    expect(paletteSelect.value).toBe('custom');
    expect(paletteSelect.querySelector('option[value="custom"]')?.textContent).toBe(
      'Custom (Randomized)',
    );
    expect(next.paletteA).toHaveLength(3);
    expect(next.paletteB).toHaveLength(3);
    expect(next.paletteC).toHaveLength(3);
    expect(next.paletteD).toHaveLength(3);
    // At least one channel vector should differ from the initial watermelon preset
    const unchanged =
      next.paletteA.every((v, i) => v === THEMES.watermelon.a[i]) &&
      next.paletteB.every((v, i) => v === THEMES.watermelon.b[i]) &&
      next.paletteD.every((v, i) => v === prevD[i]);
    expect(unchanged).toBe(false);
  });

  it('renders and updates Crevice AO and Rim Light controls in 3D Topography mode', () => {
    const { getByText, queryByText } = render(<ApeironSettingsPanel initialTab="surface" />);

    const aoRow = getByText('Crevice AO').parentElement!;
    const rimRow = getByText('Rim Light').parentElement!;
    const aoScrubber = aoRow.querySelector('[title*="Drag to adjust"]')!;
    const rimScrubber = rimRow.querySelector('[title*="Drag to adjust"]')!;

    // Double-click inline edit to verify exact min/max clamping and store updates
    fireEvent.doubleClick(aoScrubber);
    const aoInput = aoRow.querySelector('input')!;
    fireEvent.change(aoInput, { target: { value: '0.75' } });
    fireEvent.keyDown(aoInput, { key: 'Enter' });
    expect(renderStore.getState().aoStrength).toBeCloseTo(0.75, 5);

    fireEvent.doubleClick(rimScrubber);
    const rimInput = rimRow.querySelector('input')!;
    fireEvent.change(rimInput, { target: { value: '0.8' } });
    fireEvent.keyDown(rimInput, { key: 'Enter' });
    expect(renderStore.getState().rimIntensity).toBeCloseTo(0.8, 5);

    // Switching surface mode away from 3d-topography hides Crevice AO and Rim Light
    fireEvent.change(getByText('Surface Mode').nextElementSibling as HTMLSelectElement, {
      target: { value: 'off' },
    });
    expect(queryByText('Crevice AO')).toBeNull();
    expect(queryByText('Rim Light')).toBeNull();
  });

  it('toggles Color Cycling and adjusts Cycle Speed within [-2.0, 2.0]', () => {
    const { getByRole, getByText } = render(<ApeironSettingsPanel />);

    const cycleBtn = getByRole('button', { name: 'Cycle Colors (C)' });
    expect(cycleBtn.getAttribute('aria-pressed')).toBe('false');

    fireEvent.click(cycleBtn);
    expect(renderStore.getState().colorCycleEnabled).toBe(true);
    const pauseBtn = getByRole('button', { name: 'Pause Cycle (C)' });
    expect(pauseBtn.getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(pauseBtn);
    expect(renderStore.getState().colorCycleEnabled).toBe(false);

    // Edit Cycle Speed via inline text entry, including negative reverse speed
    const speedRow = getByText('Cycle Speed').parentElement!;
    const speedScrubber = speedRow.querySelector('[title*="Drag to adjust"]')!;
    fireEvent.doubleClick(speedScrubber);
    const speedInput = speedRow.querySelector('input')!;
    fireEvent.change(speedInput, { target: { value: '-0.5' } });
    fireEvent.keyDown(speedInput, { key: 'Enter' });
    expect(renderStore.getState().colorCycleSpeed).toBeCloseTo(-0.5, 5);

    // Clamps above max 2.0
    const speedScrubber2 = speedRow.querySelector('[title*="Drag to adjust"]')!;
    fireEvent.doubleClick(speedScrubber2);
    const speedInput2 = speedRow.querySelector('input')!;
    fireEvent.change(speedInput2, { target: { value: '5.0' } });
    fireEvent.keyDown(speedInput2, { key: 'Enter' });
    expect(renderStore.getState().colorCycleSpeed).toBeCloseTo(2.0, 5);
  });

  it('selects live Anti-Aliasing sample count (4x / 8x / 16x / 32x) without bumping themeVersion', () => {
    const { getByRole } = render(<ApeironSettingsPanel initialTab="view" />);
    const aaGroup = within(getByRole('group', { name: 'Anti-Aliasing' }));
    const btn4 = aaGroup.getByRole('button', { name: '4×' });
    const btn8 = aaGroup.getByRole('button', { name: '8×' });
    const btn16 = aaGroup.getByRole('button', { name: '16×' });
    const btn32 = aaGroup.getByRole('button', { name: '32×' });

    expect(btn16.getAttribute('aria-pressed')).toBe('true');
    expect(btn32.getAttribute('aria-pressed')).toBe('false');

    const startThemeVersion = renderStore.getState().themeVersion;

    fireEvent.click(btn32);
    expect(renderStore.getState().aaSamples).toBe(32);
    expect(btn32.getAttribute('aria-pressed')).toBe('true');
    expect(btn16.getAttribute('aria-pressed')).toBe('false');
    expect(renderStore.getState().themeVersion).toBe(startThemeVersion);

    fireEvent.click(btn4);
    expect(renderStore.getState().aaSamples).toBe(4);
    expect(btn4.getAttribute('aria-pressed')).toBe('true');
    expect(btn8.getAttribute('aria-pressed')).toBe('false');
    expect(renderStore.getState().themeVersion).toBe(startThemeVersion);
  });

  it('selects Live Preview AA mode (Auto / 1x / 4x / 8x) without bumping themeVersion', () => {
    const { getByRole } = render(<ApeironSettingsPanel initialTab="view" />);
    const cacheGroup = within(getByRole('group', { name: 'Live Preview AA' }));
    const btnAuto = cacheGroup.getByRole('button', { name: 'Auto (4×)' });
    const btn1 = cacheGroup.getByRole('button', { name: '1×' });
    const btn4 = cacheGroup.getByRole('button', { name: '4×' });
    const btn8 = cacheGroup.getByRole('button', { name: '8×' });

    expect(btnAuto.getAttribute('aria-pressed')).toBe('true');
    expect(btn8.getAttribute('aria-pressed')).toBe('false');

    const startThemeVersion = renderStore.getState().themeVersion;

    fireEvent.click(btn8);
    expect(renderStore.getState().liveCacheMode).toBe(8);
    expect(btn8.getAttribute('aria-pressed')).toBe('true');
    expect(btnAuto.getAttribute('aria-pressed')).toBe('false');
    expect(renderStore.getState().themeVersion).toBe(startThemeVersion);

    fireEvent.click(btn1);
    expect(renderStore.getState().liveCacheMode).toBe(1);
    expect(btn1.getAttribute('aria-pressed')).toBe('true');
    expect(btn4.getAttribute('aria-pressed')).toBe('false');
    expect(renderStore.getState().themeVersion).toBe(startThemeVersion);
  });
});
