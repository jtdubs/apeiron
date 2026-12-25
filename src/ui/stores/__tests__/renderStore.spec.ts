import { describe, it, expect, beforeEach } from 'vitest';
import { renderStore, THEMES } from '../renderStore';

describe('renderStore', () => {
  it('initializes new users with Midnight palette, Histogram mapping mode, and 1.5 frequency', () => {
    const rs = renderStore.getState();
    expect(rs.paletteName).toBe('midnight');
    expect(rs.paletteA).toEqual(THEMES.midnight.a);
    expect(rs.paletteB).toEqual(THEMES.midnight.b);
    expect(rs.paletteC).toEqual(THEMES.midnight.c);
    expect(rs.paletteD).toEqual(THEMES.midnight.d);
    expect(rs.coloringMode).toBe('histogram');
    expect(rs.colorDensity).toBe(1.5);
  });

  beforeEach(() => {
    localStorage.clear();
    const rs = renderStore.getState();
    rs.setColorSpace('srgb');
    rs.setAoStrength(0.35);
    rs.setRimIntensity(0.25);
    rs.setColorCycleEnabled(false);
    rs.setColorCycleSpeed(0.15);
    rs.setAaSamples(16);
    rs.setLiveCacheMode('auto');
    rs.setResolvedLiveCacheLayers(1);
  });

  it('persists colorSpace, aoStrength, rimIntensity, aaSamples, liveCacheMode, and colorCycleSpeed while excluding transient fields', () => {
    const rs = renderStore.getState();
    rs.setColorSpace('oklch');
    rs.setAoStrength(0.65);
    rs.setRimIntensity(0.45);
    rs.setColorCycleSpeed(0.4);
    rs.setColorCycleEnabled(true);
    rs.setAaSamples(32);
    rs.setLiveCacheMode(4);
    rs.setResolvedLiveCacheLayers(4);

    const raw = localStorage.getItem('apeiron-render-store');
    expect(raw).toBeTruthy();

    const parsed = JSON.parse(raw!);
    expect(parsed.state.colorSpace).toBe('oklch');
    expect(parsed.state.aoStrength).toBe(0.65);
    expect(parsed.state.rimIntensity).toBe(0.45);
    expect(parsed.state.colorCycleSpeed).toBe(0.4);
    expect(parsed.state.aaSamples).toBe(32);
    expect(parsed.state.liveCacheMode).toBe(4);
    expect(parsed.state.colorCycleEnabled).toBeUndefined();
    expect(parsed.state.resolvedLiveCacheLayers).toBeUndefined();
  });

  it('bumps themeVersion on visual setters and skips bumping on colorCycle, aaSamples, and liveCache setters', () => {
    const startVersion = renderStore.getState().themeVersion;

    renderStore.getState().setColorSpace('oklch');
    expect(renderStore.getState().themeVersion).toBe(startVersion + 1);

    renderStore.getState().setAoStrength(0.5);
    expect(renderStore.getState().themeVersion).toBe(startVersion + 2);

    renderStore.getState().setRimIntensity(0.5);
    expect(renderStore.getState().themeVersion).toBe(startVersion + 3);

    renderStore.getState().setColoringMode('log-de');
    expect(renderStore.getState().themeVersion).toBe(startVersion + 4);

    renderStore.getState().setColorCycleEnabled(true);
    renderStore.getState().setColorCycleSpeed(0.5);
    renderStore.getState().setAaSamples(8);
    renderStore.getState().setLiveCacheMode(8);
    renderStore.getState().setResolvedLiveCacheLayers(4);
    expect(renderStore.getState().aaSamples).toBe(8);
    expect(renderStore.getState().liveCacheMode).toBe(8);
    expect(renderStore.getState().resolvedLiveCacheLayers).toBe(4);
    expect(renderStore.getState().themeVersion).toBe(startVersion + 4);
  });

  it('cycles all built-in palettes by +0.6 phase offset so phase 0 matches prior phase 0.6', () => {
    const priorD: Record<keyof typeof THEMES, [number, number, number]> = {
      monochrome: [0.0, 0.0, 0.0],
      midnight: [0.0, 0.1, 0.2],
      neon: [0.3, 0.2, 0.2],
      fiery: [0.0, 0.15, 0.2],
      watermelon: [0.0, 0.33, 0.67],
      cyberpunk: [0.5, 0.2, 0.25],
    };

    const evalCosine = (
      t: number,
      a: [number, number, number],
      b: [number, number, number],
      c: [number, number, number],
      d: [number, number, number],
    ) => [0, 1, 2].map((i) => a[i] + b[i] * Math.cos(2 * Math.PI * (c[i] * t + d[i])));

    for (const [name, theme] of Object.entries(THEMES) as [
      keyof typeof THEMES,
      (typeof THEMES)[keyof typeof THEMES],
    ][]) {
      for (const t of [0.0, 0.17, 0.5, 0.83]) {
        const expected = evalCosine(t + 0.6, theme.a, theme.b, theme.c, priorD[name]);
        const actual = evalCosine(t, theme.a, theme.b, theme.c, theme.d);
        for (let ch = 0; ch < 3; ch++) {
          expect(actual[ch]).toBeCloseTo(expected[ch], 6);
        }
      }
    }
  });

  it('re-syncs built-in preset vectors from THEMES on rehydration while preserving custom palettes', async () => {
    localStorage.setItem(
      'apeiron-render-store',
      JSON.stringify({
        state: {
          paletteName: 'midnight',
          paletteA: [0.5, 0.5, 0.5],
          paletteB: [0.5, 0.5, 0.5],
          paletteC: [1.0, 1.0, 1.0],
          paletteD: [0.0, 0.1, 0.2],
        },
        version: 0,
      }),
    );

    await renderStore.persist.rehydrate();
    expect(renderStore.getState().paletteName).toBe('midnight');
    expect(renderStore.getState().paletteD).toEqual(THEMES.midnight.d);

    const customD: [number, number, number] = [0.11, 0.22, 0.33];
    localStorage.setItem(
      'apeiron-render-store',
      JSON.stringify({
        state: {
          paletteName: 'custom',
          paletteA: [0.4, 0.5, 0.6],
          paletteB: [0.3, 0.2, 0.1],
          paletteC: [1.0, 1.0, 1.0],
          paletteD: customD,
        },
        version: 0,
      }),
    );

    await renderStore.persist.rehydrate();
    expect(renderStore.getState().paletteName).toBe('custom');
    expect(renderStore.getState().paletteD).toEqual(customD);
  });
});
