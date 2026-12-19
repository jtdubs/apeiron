import { describe, it, expect, beforeEach } from 'vitest';
import { renderStore } from '../renderStore';

describe('renderStore', () => {
  beforeEach(() => {
    localStorage.clear();
    const rs = renderStore.getState();
    rs.setColorSpace('srgb');
    rs.setAoStrength(0.35);
    rs.setRimIntensity(0.25);
    rs.setColorCycleEnabled(false);
    rs.setColorCycleSpeed(0.15);
    rs.setAaSamples(16);
  });

  it('persists colorSpace, aoStrength, rimIntensity, aaSamples, and colorCycleSpeed while excluding colorCycleEnabled', () => {
    const rs = renderStore.getState();
    rs.setColorSpace('oklch');
    rs.setAoStrength(0.65);
    rs.setRimIntensity(0.45);
    rs.setColorCycleSpeed(0.4);
    rs.setColorCycleEnabled(true);
    rs.setAaSamples(32);

    const raw = localStorage.getItem('apeiron-render-store');
    expect(raw).toBeTruthy();

    const parsed = JSON.parse(raw!);
    expect(parsed.state.colorSpace).toBe('oklch');
    expect(parsed.state.aoStrength).toBe(0.65);
    expect(parsed.state.rimIntensity).toBe(0.45);
    expect(parsed.state.colorCycleSpeed).toBe(0.4);
    expect(parsed.state.aaSamples).toBe(32);
    expect(parsed.state.colorCycleEnabled).toBeUndefined();
  });

  it('bumps themeVersion on visual setters and skips bumping on colorCycle and aaSamples setters', () => {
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
    expect(renderStore.getState().aaSamples).toBe(8);
    expect(renderStore.getState().themeVersion).toBe(startVersion + 4);
  });
});
