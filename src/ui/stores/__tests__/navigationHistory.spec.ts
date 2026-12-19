import { describe, it, expect } from 'vitest';
import {
  DEFAULT_HISTORY_LIMIT,
  NavigationHistory,
  type ViewportHistoryEntry,
} from '../navigationHistory';
import { FLOAT_EXP_ZERO, floatExpFromNumber, floatExpFromPowerOf10 } from '../../../util/floatExp';

function makeEntry(overrides: Partial<ViewportHistoryEntry> = {}): ViewportHistoryEntry {
  return {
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
    zoomExp: floatExpFromNumber(1.5),
    sliceAngle: 0,
    exponent: 2.0,
    roll: 0,
    projectionMode: 'planar',
    ...overrides,
  };
}

describe('NavigationHistory', () => {
  it('starts seeded with initial entry and cannot go back or forward', () => {
    const root = makeEntry();
    const history = new NavigationHistory(root);

    expect(DEFAULT_HISTORY_LIMIT).toBe(50);
    expect(history.canGoBack).toBe(false);
    expect(history.canGoForward).toBe(false);
    expect(history.length).toBe(1);
    expect(history.current()).toEqual(root);
    expect(history.back()).toBeNull();
    expect(history.forward()).toBeNull();
  });

  it('pushes entries, navigates back/forward, and truncates forward stack on branch', () => {
    const a = makeEntry({ anchorCr: '-0.8' });
    const b = makeEntry({ anchorCr: '-0.75', zoomExp: floatExpFromPowerOf10(-10) });
    const c = makeEntry({ anchorCr: '-1.25', roll: 0.5, projectionMode: 'expmap' });
    const d = makeEntry({ anchorCr: '-2.0', zoomExp: floatExpFromPowerOf10(-400) });

    const history = new NavigationHistory(a);
    expect(history.push(b)).toBe(true);
    expect(history.push(c)).toBe(true);

    expect(history.canGoBack).toBe(true);
    expect(history.canGoForward).toBe(false);
    expect(history.current()).toEqual(c);

    expect(history.back()).toEqual(b);
    expect(history.canGoBack).toBe(true);
    expect(history.canGoForward).toBe(true);

    expect(history.back()).toEqual(a);
    expect(history.canGoBack).toBe(false);
    expect(history.canGoForward).toBe(true);

    expect(history.forward()).toEqual(b);
    expect(history.canGoBack).toBe(true);
    expect(history.canGoForward).toBe(true);

    // Branching from b truncates c
    expect(history.push(d)).toBe(true);
    expect(history.canGoBack).toBe(true);
    expect(history.canGoForward).toBe(false);
    expect(history.length).toBe(3);
    expect(history.current()).toEqual(d);
    expect(history.back()).toEqual(b);
  });

  it('deduplicates consecutive identical snapshots across all fields including FloatExp', () => {
    const a = makeEntry({
      panOffsetX: floatExpFromPowerOf10(-50, 1.25),
      zoomExp: floatExpFromPowerOf10(-100),
    });
    const history = new NavigationHistory(a);

    // Identical clone must be ignored
    expect(history.push(makeEntry({ ...a }))).toBe(false);
    expect(history.length).toBe(1);
    expect(history.canGoBack).toBe(false);

    // Differing only by FloatExp panOffsetX is treated as distinct
    const b = makeEntry({
      ...a,
      panOffsetX: floatExpFromPowerOf10(-50, 1.5),
    });
    expect(history.push(b)).toBe(true);
    expect(history.length).toBe(2);

    // Differing only by roll or projectionMode is distinct
    const c = makeEntry({ ...b, roll: 0.25 });
    expect(history.push(c)).toBe(true);
    const d = makeEntry({ ...c, projectionMode: 'expmap' });
    expect(history.push(d)).toBe(true);
    expect(history.length).toBe(4);
  });

  it('evicts the oldest entry when exceeding maxEntries capacity', () => {
    const history = new NavigationHistory(makeEntry({ anchorCr: '0' }), 3);

    history.push(makeEntry({ anchorCr: '1' }));
    history.push(makeEntry({ anchorCr: '2' }));
    expect(history.length).toBe(3);

    history.push(makeEntry({ anchorCr: '3' }));
    expect(history.length).toBe(3);
    expect(history.current().anchorCr).toBe('3');

    expect(history.back()?.anchorCr).toBe('2');
    expect(history.back()?.anchorCr).toBe('1');
    expect(history.back()).toBeNull();
    expect(history.canGoBack).toBe(false);
  });

  it('resets stack to a new root entry and clears back/forward state', () => {
    const history = new NavigationHistory(makeEntry({ anchorCr: '0' }));
    history.push(makeEntry({ anchorCr: '1' }));
    history.push(makeEntry({ anchorCr: '2' }));
    history.back();

    const freshRoot = makeEntry({ anchorCr: '-1.5', zoomExp: floatExpFromPowerOf10(-25) });
    history.reset(freshRoot);

    expect(history.length).toBe(1);
    expect(history.canGoBack).toBe(false);
    expect(history.canGoForward).toBe(false);
    expect(history.current()).toEqual(freshRoot);
  });

  it('supports matchesCurrent and replaceCurrent for in-place anchor canonicalization', () => {
    const preFold = makeEntry({
      anchorCr: '-0.75',
      anchorCi: '0.1',
      panOffsetX: floatExpFromPowerOf10(-20, 2.5),
      panOffsetY: floatExpFromPowerOf10(-20, -1.0),
      zoomExp: floatExpFromPowerOf10(-20),
    });
    const history = new NavigationHistory(makeEntry());
    history.push(preFold);

    expect(history.matchesCurrent(preFold)).toBe(true);
    expect(history.matchesCurrent(makeEntry({ ...preFold, anchorCr: '-0.8' }))).toBe(false);

    const postFold = makeEntry({
      ...preFold,
      anchorCr: '-0.749999999999999999975',
      anchorCi: '0.099999999999999999990',
      panOffsetX: FLOAT_EXP_ZERO,
      panOffsetY: FLOAT_EXP_ZERO,
    });
    history.replaceCurrent(postFold);

    expect(history.length).toBe(2);
    expect(history.current()).toEqual(postFold);
    expect(history.matchesCurrent(preFold)).toBe(false);
    expect(history.matchesCurrent(postFold)).toBe(true);
  });
});
