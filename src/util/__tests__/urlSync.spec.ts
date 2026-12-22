import { describe, it, expect, beforeEach, vi } from 'vitest';
import { viewportStore } from '../../ui/stores/viewportStore';
import { renderStore, THEMES } from '../../ui/stores/renderStore';
import {
  applySerializedState,
  buildSerializedState,
  deserializeState,
  initUrlSync,
  serializeState,
  type SerializedState,
} from '../urlSync';
import { floatExpFromPowerOf10, floatExpLog10 } from '../floatExp';

describe('urlSync', () => {
  beforeEach(() => {
    // Reset stores to a known baseline
    viewportStore
      .getState()
      .setAnchorsAndDeltas('0.0', '0.0', '-0.8', '0.156', 0, 0, 0, 0, 1.5, 0, 2.0, 0, 'planar');
    viewportStore.getState().resetHistoryToCurrent();
    const rs = renderStore.getState();
    rs.setPalette(
      THEMES.watermelon.a,
      THEMES.watermelon.b,
      THEMES.watermelon.c,
      THEMES.watermelon.d,
      'watermelon',
    );
    rs.setRenderMode('ds');
    rs.setColoringMode('iteration');
    rs.setSurfaceMode('3d-topography');
    rs.setColorSpace('srgb');
    rs.setAoStrength(0.35);
    rs.setRimIntensity(0.25);
  });

  it('compresses and returns a valid base64 string', () => {
    const hash = serializeState();
    expect(hash).toBeTruthy();
    expect(hash).not.toContain('{'); // Should be base64 encoded
    expect(() => atob(hash)).not.toThrow();
  });

  it('can reliably deserialize a base64 string and restore zustand state perfectly', () => {
    // Modify state drastically to something else
    viewportStore
      .getState()
      .setAnchorsAndDeltas('1.123', '2.345', '0.1', '0.2', 0.5, 0.5, 0.5, 0.5, 1e-45, 0.785, 3.5);

    const rs = renderStore.getState();
    rs.setPalette(
      THEMES.cyberpunk.a,
      THEMES.cyberpunk.b,
      THEMES.cyberpunk.c,
      THEMES.cyberpunk.d,
      'cyberpunk',
    );
    rs.setRenderMode('f32');
    rs.setColoringMode('stripe');
    rs.setSurfaceMode('soft-glow');
    rs.setGlowFalloff(99.0);

    const hash = serializeState();

    // Now reset UI state back to default
    viewportStore
      .getState()
      .setAnchorsAndDeltas('0.0', '0.0', '0.0', '0.0', 0, 0, 0, 0, 1.0, 0.0, 2.0);
    rs.setPalette(
      THEMES.monochrome.a,
      THEMES.monochrome.b,
      THEMES.monochrome.c,
      THEMES.monochrome.d,
      'monochrome',
    );
    rs.setRenderMode('auto');
    rs.setGlowFalloff(20.0);

    // Call deserialize
    const success = deserializeState(hash);
    expect(success).toBe(true);

    // Assert that the state matches the drastic modification
    const v = viewportStore.getState();
    expect(v.anchorZr).toBe('1.123');
    expect(v.anchorZi).toBe('2.345');
    expect(v.zoom).toBe(1e-45);
    expect(v.exponent).toBe(3.5);

    const r = renderStore.getState();
    expect(r.paletteName).toBe('cyberpunk');
    // We expect the array actually loaded from THEMES
    expect(r.paletteA).toEqual(THEMES.cyberpunk.a);
    expect(r.renderMode).toBe('f32');
    expect(r.coloringMode).toBe('stripe');
    expect(r.surfaceMode).toBe('soft-glow');
    expect(r.glowFalloff).toBe(99.0);
  });

  it('gracefully handles garbage or missing base64 hashes', () => {
    // deserializeState logs the parse failure via console.error — that is the
    // intended behaviour.  Spy here so it doesn't pollute test stderr output.
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const success = deserializeState('#NOT_A_VALID_BASE64!!!!');
    expect(success).toBe(false);

    // The error must have been reported internally
    expect(errorSpy).toHaveBeenCalledOnce();
    errorSpy.mockRestore();

    // State must be untouched
    expect(viewportStore.getState().zoom).toBe(1.5);
  });

  it('preserves arbitrarily deep FloatExp zoom (1e-500) across URL serialization', () => {
    const deepZoom = floatExpFromPowerOf10(-500);
    viewportStore
      .getState()
      .setAnchorsAndDeltas('0.0', '0.0', '-0.75', '0.1', 0, 0, 0, 0, deepZoom, 0, 2.0);

    const hash = serializeState();
    viewportStore
      .getState()
      .setAnchorsAndDeltas('0.0', '0.0', '0.0', '0.0', 0, 0, 0, 0, 1.0, 0, 2.0);

    expect(deserializeState(hash)).toBe(true);
    const v = viewportStore.getState();
    expect(v.zoom).toBe(0); // underflows f64 as expected
    expect(floatExpLog10(v.zoomExp)).toBeCloseTo(-500, 9);
    expect(v.paletteMaxIter).toBe(50000);
  });

  it('updates viewport state when window hashchange fires', () => {
    initUrlSync();
    viewportStore
      .getState()
      .setAnchorsAndDeltas(
        '0.0',
        '0.0',
        '-2.0',
        '0.0',
        0,
        0,
        0,
        0,
        floatExpFromPowerOf10(-50),
        0,
        2.0,
      );
    const targetHash = '#' + serializeState();

    // Move somewhere else first
    viewportStore
      .getState()
      .setAnchorsAndDeltas('0.0', '0.0', '-0.8', '0.156', 0, 0, 0, 0, 1.5, 0, 2.0);
    expect(viewportStore.getState().anchorCr).toBe('-0.8');

    // Simulate pasting a new URL hash and pressing Enter
    window.location.hash = targetHash;
    window.dispatchEvent(new HashChangeEvent('hashchange'));

    expect(viewportStore.getState().anchorCr).toBe('-2.0');
    expect(floatExpLog10(viewportStore.getState().zoomExp)).toBeCloseTo(-50, 8);
  });

  it('round-trips histogram coloring mode cleanly through URL serialization', () => {
    renderStore.getState().setColoringMode('histogram');
    const hash = serializeState();

    renderStore.getState().setColoringMode('iteration');
    expect(renderStore.getState().coloringMode).toBe('iteration');

    expect(deserializeState(hash)).toBe(true);
    expect(renderStore.getState().coloringMode).toBe('histogram');
  });

  it('round-trips log-de, oklch colorSpace, aoStrength, rimIntensity, and custom palette vectors', () => {
    const rs = renderStore.getState();
    const customA: [number, number, number] = [0.61, 0.55, 0.42];
    const customB: [number, number, number] = [0.28, 0.21, 0.45];
    const customC: [number, number, number] = [1.0, 2.0, 1.0];
    const customD: [number, number, number] = [0.12, 0.48, 0.83];

    rs.setColoringMode('log-de');
    rs.setColorSpace('oklch');
    rs.setAoStrength(0.75);
    rs.setRimIntensity(0.6);
    rs.setPalette(customA, customB, customC, customD, 'custom');

    const hash = serializeState();
    const parsed = JSON.parse(atob(hash));
    expect(parsed.r.pa).toEqual(customA);
    expect(parsed.r.pb).toEqual(customB);
    expect(parsed.r.pc).toEqual(customC);
    expect(parsed.r.pd).toEqual(customD);

    // Reset to different values
    rs.setColoringMode('iteration');
    rs.setColorSpace('srgb');
    rs.setAoStrength(0.1);
    rs.setRimIntensity(0.05);
    rs.setPalette(
      THEMES.midnight.a,
      THEMES.midnight.b,
      THEMES.midnight.c,
      THEMES.midnight.d,
      'midnight',
    );

    expect(deserializeState(hash)).toBe(true);
    const restored = renderStore.getState();
    expect(restored.coloringMode).toBe('log-de');
    expect(restored.colorSpace).toBe('oklch');
    expect(restored.aoStrength).toBe(0.75);
    expect(restored.rimIntensity).toBe(0.6);
    expect(restored.paletteName).toBe('custom');
    expect(restored.paletteA).toEqual(customA);
    expect(restored.paletteB).toEqual(customB);
    expect(restored.paletteC).toEqual(customC);
    expect(restored.paletteD).toEqual(customD);
  });

  it('omits custom palette vectors when serializing a preset palette', () => {
    const hash = serializeState();
    const parsed = JSON.parse(atob(hash));
    expect(parsed.r.pn).toBe('watermelon');
    expect(parsed.r.pa).toBeUndefined();
    expect(parsed.r.pb).toBeUndefined();
    expect(parsed.r.pc).toBeUndefined();
    expect(parsed.r.pd).toBeUndefined();
  });

  it('rejects malformed custom palette tuples without corrupting active palette', () => {
    const basePayload = JSON.parse(atob(serializeState()));

    const malformedCases = [
      { ...basePayload, r: { ...basePayload.r, pn: 'custom', pa: [0.5, 0.5] } }, // short tuple + missing pb/pc/pd
      {
        ...basePayload,
        r: {
          ...basePayload.r,
          pn: 'custom',
          pa: [0.5, null, 0.5],
          pb: [0.5, 0.5, 0.5],
          pc: [1, 1, 1],
          pd: [0, 0.3, 0.6],
        },
      },
      {
        ...basePayload,
        r: {
          ...basePayload.r,
          pn: 'custom',
          pa: ['0.5', 0.5, 0.5],
          pb: [0.5, 0.5, 0.5],
          pc: [1, 1, 1],
          pd: [0, 0.3, 0.6],
        },
      },
    ];

    for (const payload of malformedCases) {
      const hash = btoa(JSON.stringify(payload));
      expect(deserializeState(hash)).toBe(true);
      const r = renderStore.getState();
      expect(r.paletteName).toBe('watermelon');
      expect(r.paletteA).toEqual(THEMES.watermelon.a);
    }
  });

  it('remains backward compatible with legacy hashes lacking cs, ao, rim, and custom tuples', () => {
    const rs = renderStore.getState();
    rs.setColorSpace('oklch');
    rs.setAoStrength(0.8);
    rs.setRimIntensity(0.7);

    const legacyPayload = {
      v: {
        azr: '0.0',
        azi: '0.0',
        acr: '-0.75',
        aci: '0.1',
        dzr: 0,
        dzi: 0,
        dcr: 0,
        dci: 0,
        z: 0.5,
        sa: 0,
        e: 2,
      },
      r: {
        pn: 'fiery',
        rm: 'auto',
        cm: 'banded',
        sm: '3d-topography',
        gf: 20,
        gs: 1,
        cf: 20,
        ct: 0.8,
        cd: 3,
        cp: 0.25,
        la: 45,
        le: 45,
        d: 1,
        s: 32,
        hs: 0.1,
        a: 0.2,
      },
    };

    expect(deserializeState(btoa(JSON.stringify(legacyPayload)))).toBe(true);
    const restored = renderStore.getState();
    expect(restored.paletteName).toBe('fiery');
    expect(restored.coloringMode).toBe('banded');
    // Unspecified fields in legacy hash are left untouched rather than crashing or turning undefined
    expect(restored.colorSpace).toBe('oklch');
    expect(restored.aoStrength).toBe(0.8);
    expect(restored.rimIntensity).toBe(0.7);
  });

  it('round-trips non-zero roll and expmap projectionMode, and omits defaults', () => {
    // Default roll=0 and projectionMode='planar' are omitted from serialized payload
    const defaultParsed = JSON.parse(atob(serializeState()));
    expect(defaultParsed.v.rl).toBeUndefined();
    expect(defaultParsed.v.pm).toBeUndefined();

    // Set non-zero roll and expmap projection
    viewportStore.getState().setRoll(Math.PI / 3);
    viewportStore.getState().setProjectionMode('expmap');

    const hash = serializeState();
    const parsed = JSON.parse(atob(hash));
    expect(parsed.v.rl).toBeCloseTo(Math.PI / 3, 12);
    expect(parsed.v.pm).toBe('expmap');

    // Reset to planar + 0 roll
    viewportStore.getState().setRoll(0);
    viewportStore.getState().setProjectionMode('planar');
    expect(viewportStore.getState().roll).toBe(0);
    expect(viewportStore.getState().projectionMode).toBe('planar');

    // Deserialize restores both roll and projectionMode
    expect(deserializeState(hash)).toBe(true);
    expect(viewportStore.getState().roll).toBeCloseTo(Math.PI / 3, 12);
    expect(viewportStore.getState().projectionMode).toBe('expmap');
  });

  it('resets roll to 0 and projectionMode to planar when deserializing a legacy URL without rl/pm', () => {
    viewportStore.getState().setRoll(-1.2);
    viewportStore.getState().setProjectionMode('expmap');

    const legacyPayload = {
      v: {
        azr: '0.0',
        azi: '0.0',
        acr: '-0.75',
        aci: '0.1',
        dzr: 0,
        dzi: 0,
        dcr: 0,
        dci: 0,
        z: 0.5,
        sa: 0,
        e: 2,
      },
    };

    expect(deserializeState(btoa(JSON.stringify(legacyPayload)))).toBe(true);
    expect(viewportStore.getState().roll).toBe(0);
    expect(viewportStore.getState().projectionMode).toBe('planar');
  });

  it('builds a pure SerializedState snapshot and applies it without mutating on invalid payloads', () => {
    viewportStore.getState().setRoll(0.5);
    viewportStore.getState().setProjectionMode('expmap');
    const snapshot = buildSerializedState(viewportStore.getState(), renderStore.getState());

    expect(snapshot.v.acr).toBe('-0.8');
    expect(snapshot.v.rl).toBeCloseTo(0.5, 12);
    expect(snapshot.v.pm).toBe('expmap');
    expect(snapshot.r?.pn).toBe('watermelon');

    // Reset stores to different baseline
    viewportStore
      .getState()
      .setAnchorsAndDeltas('0.0', '0.0', '0.25', '0.5', 0, 0, 0, 0, 2.0, 0, 2.0, 0, 'planar');
    renderStore
      .getState()
      .setPalette(THEMES.fiery.a, THEMES.fiery.b, THEMES.fiery.c, THEMES.fiery.d, 'fiery');

    // Tampered/malformed payloads must return false without mutating stores
    const invalidPayloads: unknown[] = [
      null,
      'not-an-object',
      {},
      { v: null },
      { v: { ...snapshot.v, acr: '' } },
      { v: { ...snapshot.v, azi: '   ' } },
      { v: { ...snapshot.v, acr: 123 } },
      { v: { ...snapshot.v, z: Number.NaN } },
      { v: { ...snapshot.v, dzr: Number.POSITIVE_INFINITY } },
      { v: { ...snapshot.v, sa: '0' } },
      { v: { ...snapshot.v, e: undefined } },
      { v: { ...snapshot.v, ze: [1.0] } },
      { v: { ...snapshot.v, ze: [Number.NaN, -10] } },
      { v: snapshot.v, r: null },
      { v: snapshot.v, r: [] },
    ];

    for (const bad of invalidPayloads) {
      expect(applySerializedState(bad as SerializedState)).toBe(false);
      expect(viewportStore.getState().anchorCr).toBe('0.25');
      expect(viewportStore.getState().roll).toBe(0);
      expect(viewportStore.getState().projectionMode).toBe('planar');
      expect(renderStore.getState().paletteName).toBe('fiery');
    }

    // Valid snapshot applies cleanly
    expect(applySerializedState(snapshot)).toBe(true);
    expect(viewportStore.getState().anchorCr).toBe('-0.8');
    expect(viewportStore.getState().roll).toBeCloseTo(0.5, 12);
    expect(viewportStore.getState().projectionMode).toBe('expmap');
    expect(renderStore.getState().paletteName).toBe('watermelon');
  });

  it('triggers debounced URL hash sync on direct applySerializedState but suppresses it on deserializeState', () => {
    vi.useFakeTimers();
    const replaceStateSpy = vi.spyOn(window.history, 'replaceState').mockImplementation(() => {});

    initUrlSync();
    replaceStateSpy.mockClear();

    const targetState = buildSerializedState(
      { ...viewportStore.getState(), anchorCr: '-1.25', roll: 0.25, projectionMode: 'expmap' },
      renderStore.getState(),
    );

    // deserializeState suppresses URL sync via isInitializing
    expect(deserializeState(btoa(JSON.stringify(targetState)))).toBe(true);
    vi.advanceTimersByTime(600);
    expect(replaceStateSpy).not.toHaveBeenCalled();

    // Direct applySerializedState (used by PNG drop imports) DOES trigger debounced URL sync
    const nextState = buildSerializedState(
      { ...viewportStore.getState(), anchorCr: '-0.5', roll: -0.25, projectionMode: 'planar' },
      renderStore.getState(),
    );
    expect(applySerializedState(nextState)).toBe(true);
    vi.advanceTimersByTime(600);
    expect(replaceStateSpy).toHaveBeenCalledTimes(1);

    replaceStateSpy.mockRestore();
    vi.useRealTimers();
  });

  it('resets navigation history on initial hash load and records a snapshot on mid-session hashchange', () => {
    // Prepare two distinct URL hashes
    viewportStore
      .getState()
      .setAnchorsAndDeltas('0.0', '0.0', '-1.25', '0.05', 0, 0, 0, 0, 0.25, 0, 2.0, 0, 'planar');
    const startupHash = '#' + serializeState();

    viewportStore
      .getState()
      .setAnchorsAndDeltas('0.0', '0.0', '-0.5', '0.5', 0, 0, 0, 0, 0.1, 0, 2.0, 0, 'planar');
    const secondHash = '#' + serializeState();

    // Seed an earlier history entry (distinct from beforeEach root '-0.8') to verify initUrlSync clears it
    viewportStore.getState().recordNavigationSnapshot();
    expect(viewportStore.getState().canGoBack).toBe(true);

    // Startup with shared URL hash: URL location becomes the history root (canGoBack === false)
    window.location.hash = startupHash;
    initUrlSync();

    expect(viewportStore.getState().anchorCr).toBe('-1.25');
    expect(viewportStore.getState().canGoBack).toBe(false);
    expect(viewportStore.getState().canGoForward).toBe(false);

    // Mid-session hashchange records a new history snapshot so Back returns to startupHash
    window.location.hash = secondHash;
    window.dispatchEvent(new HashChangeEvent('hashchange'));

    expect(viewportStore.getState().anchorCr).toBe('-0.5');
    expect(viewportStore.getState().canGoBack).toBe(true);

    expect(viewportStore.getState().navigateBack()).toBe(true);
    expect(viewportStore.getState().anchorCr).toBe('-1.25');
    expect(viewportStore.getState().canGoBack).toBe(false);
    expect(viewportStore.getState().canGoForward).toBe(true);

    window.location.hash = '';
  });

  it('round-trips sub-f64 FloatExp panOffsetX/Y (1e-400) via optional px/py fields and omits them when zero', () => {
    // Zero panOffset omits px/py
    const zeroParsed = JSON.parse(atob(serializeState()));
    expect(zeroParsed.v.px).toBeUndefined();
    expect(zeroParsed.v.py).toBeUndefined();

    // Deep zoom at 1e-400 with sub-f64 residual pan
    const z400 = floatExpFromPowerOf10(-400);
    viewportStore
      .getState()
      .setAnchorsAndDeltas('0.0', '0.0', '-2.0', '0.0', 0, 0, 0, 0, z400, 0, 2.0);
    viewportStore.getState().panAndZoom(0.5, -0.25, 1.0, 0.0);

    const hash = serializeState();
    const parsed = JSON.parse(atob(hash));
    expect(parsed.v.px).toBeDefined();
    expect(parsed.v.py).toBeDefined();

    // Reset and deserialize
    viewportStore
      .getState()
      .setAnchorsAndDeltas('0.0', '0.0', '0.0', '0.0', 0, 0, 0, 0, 1.0, 0, 2.0);
    expect(deserializeState(hash)).toBe(true);

    const restored = viewportStore.getState();
    expect(floatExpLog10(restored.zoomExp)).toBeCloseTo(-400, 8);
    expect(restored.panOffsetX.mantissa).toBeGreaterThan(0);
    expect(restored.panOffsetY.mantissa).toBeLessThan(0);
    expect(floatExpLog10(restored.panOffsetX)).toBeCloseTo(-400 + Math.log10(0.5), 6);
    expect(
      floatExpLog10({
        mantissa: Math.abs(restored.panOffsetY.mantissa),
        exp: restored.panOffsetY.exp,
      }),
    ).toBeCloseTo(-400 + Math.log10(0.25), 6);

    // Malformed px/py tuples are rejected without mutating store
    expect(
      applySerializedState({
        v: { ...parsed.v, px: [1.0] },
      } as unknown as SerializedState),
    ).toBe(false);
    expect(
      applySerializedState({
        v: { ...parsed.v, py: [Number.NaN, -10] },
      } as unknown as SerializedState),
    ).toBe(false);
  });

  it('promotes manual f32/ds renderMode to auto when applying a viewport-only deep-zoom SerializedState', () => {
    renderStore.getState().setRenderMode('f32');
    const deepZoom = floatExpFromPowerOf10(-25);

    const viewportOnlyPayload: SerializedState = {
      v: {
        azr: '0.0',
        azi: '0.0',
        acr: '-1.75',
        aci: '0.0',
        dzr: 0,
        dzi: 0,
        dcr: 0,
        dci: 0,
        z: 1e-25,
        ze: [deepZoom.mantissa, deepZoom.exp],
        sa: 0,
        e: 2,
      },
    };

    expect(applySerializedState(viewportOnlyPayload)).toBe(true);
    expect(renderStore.getState().renderMode).toBe('auto');
  });
});
