import { describe, it, expect } from 'vitest';
import {
  OrbitLruCache,
  computeMaxDcExpmap,
  computeMaxDcForOffset,
  fracLimbsForZoom,
  normalizeDecimalAnchor,
  type OrbitCacheInsert,
  type OrbitCacheLookup,
} from '../math-workers/OrbitLruCache';
import {
  FLOAT_EXP_ZERO,
  floatExpFromNumber,
  floatExpFromPowerOf10,
  floatExpLog10,
  type FloatExp,
} from '../../util/floatExp';

function makeInsert(overrides: Partial<OrbitCacheInsert> = {}): OrbitCacheInsert {
  return {
    anchorCr: '-0.75',
    anchorCi: '0.1',
    anchorZr: '0',
    anchorZi: '0',
    zoomExp: floatExpFromPowerOf10(-20),
    maxIter: 1000,
    isJulia: false,
    aspect: 1.5,
    refOffsetX: FLOAT_EXP_ZERO,
    refOffsetY: FLOAT_EXP_ZERO,
    primaryOrbit: new Uint32Array([1, 2, 3, 4]),
    primaryLen: 1,
    primaryBla: new Uint32Array(12),
    primaryBlaOffsets: new Uint32Array([0]),
    criticalOrbit: new Uint32Array(0),
    criticalLen: 0,
    criticalBla: new Uint32Array(0),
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
    blaMaxDcM: 0,
    blaMaxDcExp: 0,
    escapedIter: 1000,
    escaped: false,
    ...overrides,
  };
}

function makeLookup(overrides: Partial<OrbitCacheLookup> = {}): OrbitCacheLookup {
  return {
    anchorCr: '-0.75',
    anchorCi: '0.1',
    anchorZr: '0',
    anchorZi: '0',
    zoomExp: floatExpFromPowerOf10(-20),
    maxIter: 1000,
    isJulia: false,
    aspect: 1.5,
    ...overrides,
  };
}

describe('normalizeDecimalAnchor', () => {
  it('canonicalizes signs, whitespace, leading/trailing zeros, and negative zero', () => {
    expect(normalizeDecimalAnchor('  -0.75000  ')).toBe('-0.75');
    expect(normalizeDecimalAnchor('+0.5')).toBe('0.5');
    expect(normalizeDecimalAnchor('+000.500')).toBe('0.5');
    expect(normalizeDecimalAnchor('-0.0')).toBe('0');
    expect(normalizeDecimalAnchor('-0')).toBe('0');
    expect(normalizeDecimalAnchor('+0.000')).toBe('0');
    expect(normalizeDecimalAnchor('000')).toBe('0');
    expect(normalizeDecimalAnchor('000.000')).toBe('0');
    expect(normalizeDecimalAnchor('1.000')).toBe('1');
    expect(normalizeDecimalAnchor('-0012.3400')).toBe('-12.34');
    expect(normalizeDecimalAnchor('.500')).toBe('0.5');
    expect(normalizeDecimalAnchor('-.250')).toBe('-0.25');
  });

  it('normalizes scientific notation cleanly', () => {
    expect(normalizeDecimalAnchor('+01.500E-05')).toBe('1.5e-5');
    expect(normalizeDecimalAnchor('-0.0e-10')).toBe('0');
    expect(normalizeDecimalAnchor('1.50e+00')).toBe('1.5');
    expect(normalizeDecimalAnchor('2.0e+10')).toBe('2e10');
  });
});

describe('fracLimbsForZoom & computeMaxDcForOffset', () => {
  it('matches rust-math frac_limbs_for_zoom across zoom scales', () => {
    // zoom = 0 -> negLog2 = 64 -> bits = 128 -> 4 limbs
    expect(fracLimbsForZoom(FLOAT_EXP_ZERO)).toBe(4);
    // zoom = 1.0 -> negLog2 = 0 -> bits = 64 -> 2 limbs
    expect(fracLimbsForZoom(floatExpFromNumber(1.0))).toBe(2);
    // zoom = 1e-20 -> -log2(1e-20) ≈ 66.44 -> ceil = 67 -> +64 = 131 -> ceil(131/32) = 5
    expect(fracLimbsForZoom(floatExpFromPowerOf10(-20))).toBe(5);
    // zoom = 1e-100 -> -log2(1e-100) ≈ 332.19 -> ceil = 333 -> +64 = 397 -> ceil(397/32) = 13
    expect(fracLimbsForZoom(floatExpFromPowerOf10(-100))).toBe(13);
    // zoom = 1e-500 -> -log2(1e-500) ≈ 1660.96 -> ceil = 1661 -> +64 = 1725 -> ceil(1725/32) = 54
    expect(fracLimbsForZoom(floatExpFromPowerOf10(-500))).toBe(54);
  });

  it('computes rotation-safe computeMaxDcForOffset accurately at 1e-500 without f64 underflow', () => {
    const zoom = floatExpFromPowerOf10(-500);
    const refOffsetX = floatExpFromPowerOf10(-500, 0.5);
    const refOffsetY = floatExpFromPowerOf10(-500, -0.25);
    const aspect = 1.5;

    // Rotation-safe bound: |ref_offset| + hypot(aspect * zoom, zoom)
    const expectedCoeff = Math.hypot(0.5, 0.25) + Math.hypot(1.5, 1.0);
    const maxDc = computeMaxDcForOffset(zoom, aspect, refOffsetX, refOffsetY);

    expect(maxDc.mantissa).toBeGreaterThan(0);
    expect(floatExpLog10(maxDc)).toBeCloseTo(-500 + Math.log10(expectedCoeff), 10);
  });

  it('computes computeMaxDcExpmap accurately at 1e-15 and 1e-500 without f64 underflow', () => {
    const aspect = 16 / 9;
    const expFactorLog10 = (Math.PI * aspect) / Math.LN10;

    const dc15 = computeMaxDcExpmap(floatExpFromPowerOf10(-15), aspect);
    expect(dc15.mantissa).toBeGreaterThan(0);
    expect(floatExpLog10(dc15)).toBeCloseTo(-15 + expFactorLog10, 10);

    const dc500 = computeMaxDcExpmap(floatExpFromPowerOf10(-500), aspect);
    expect(dc500.mantissa).toBeGreaterThan(0);
    expect(floatExpLog10(dc500)).toBeCloseTo(-500 + expFactorLog10, 10);

    expect(computeMaxDcExpmap(FLOAT_EXP_ZERO, aspect)).toEqual(FLOAT_EXP_ZERO);
  });
});

describe('OrbitLruCache', () => {
  it('serves exact hits and matches normalized decimal anchor strings', () => {
    const cache = new OrbitLruCache();
    cache.put(
      makeInsert({
        anchorCr: '-0.75000',
        anchorCi: '+0.500',
        anchorZr: '-0.0',
        anchorZi: '000.00',
        primaryOrbit: new Uint32Array([10, 20, 30, 40]),
        primaryCycleStart: 3,
        primaryCyclePeriod: 5,
        primaryTrapRSqM: 0.75,
        primaryTrapRSqExp: -12,
      }),
    );

    const hit = cache.get(
      makeLookup({
        anchorCr: '-0.75',
        anchorCi: '0.5',
        anchorZr: '0',
        anchorZi: '0',
      }),
    );

    expect(hit).not.toBeNull();
    expect(Array.from(hit!.primaryOrbit)).toEqual([10, 20, 30, 40]);
    expect(hit!.primaryCycleStart).toBe(3);
    expect(hit!.primaryCyclePeriod).toBe(5);
    expect(hit!.primaryTrapRSqM).toBe(0.75);
    expect(hit!.primaryTrapRSqExp).toBe(-12);
  });

  it('rejects shallow fracLimbs entries on deeper zoom-in (precision guard)', () => {
    const cache = new OrbitLruCache();
    cache.put(
      makeInsert({
        zoomExp: floatExpFromPowerOf10(-20),
      }),
    );

    // Zooming in to 1e-100 requires 13 fracLimbs vs cached 5 -> MUST miss
    const miss = cache.get(
      makeLookup({
        zoomExp: floatExpFromPowerOf10(-100),
      }),
    );
    expect(miss).toBeNull();
  });

  it('preserves shallower fracLimbs entries when zooming in so zoom-out revisits hit', () => {
    const cache = new OrbitLruCache();
    const zoomShallow = floatExpFromPowerOf10(-20);
    const zoomDeep = floatExpFromPowerOf10(-100);

    cache.put(
      makeInsert({
        zoomExp: zoomShallow,
        primaryOrbit: new Uint32Array([11, 22, 33, 44]),
      }),
    );
    cache.put(
      makeInsert({
        zoomExp: zoomDeep,
        primaryOrbit: new Uint32Array([55, 66, 77, 88]),
      }),
    );

    // Both depths coexist in the cache without overwriting one another
    expect(cache.size).toBe(2);

    // Zooming back out to 1e-20 hits the shallow entry
    const shallowHit = cache.get(makeLookup({ zoomExp: zoomShallow }));
    expect(shallowHit).not.toBeNull();
    expect(Array.from(shallowHit!.primaryOrbit)).toEqual([11, 22, 33, 44]);

    // Revisiting 1e-100 hits the deep entry
    const deepHit = cache.get(makeLookup({ zoomExp: zoomDeep }));
    expect(deepHit).not.toBeNull();
    expect(Array.from(deepHit!.primaryOrbit)).toEqual([55, 66, 77, 88]);
  });

  it('enforces refOffset-aware maxDc and rejects out-of-viewport smart references', () => {
    const cache = new OrbitLruCache();
    const zoom = floatExpFromPowerOf10(-20);
    const refOffsetX: FloatExp = floatExpFromPowerOf10(-20, 0.75);
    const refOffsetY: FloatExp = FLOAT_EXP_ZERO;

    cache.put(
      makeInsert({
        zoomExp: zoom,
        aspect: 1.5,
        refOffsetX,
        refOffsetY,
      }),
    );

    // Same zoom & aspect -> exact maxDc match, refOffset inside halfW = 1.5e-20 -> hit
    expect(cache.get(makeLookup({ zoomExp: zoom, aspect: 1.5 }))).not.toBeNull();

    // Wider aspect increases reqMaxDc above cached.maxDc -> miss
    expect(cache.get(makeLookup({ zoomExp: zoom, aspect: 2.0 }))).toBeNull();

    // Tighter zoom (0.4 * 1e-20, same fracLimbs=5) puts refOffsetX (0.75e-20) outside halfW (0.6e-20) -> miss
    const tighterZoom = floatExpFromPowerOf10(-20, 0.4);
    expect(fracLimbsForZoom(tighterZoom)).toBe(fracLimbsForZoom(zoom));
    expect(cache.get(makeLookup({ zoomExp: tighterZoom, aspect: 1.5 }))).toBeNull();
  });

  it('allows Mandelbrot maxIter reuse when escaped or periodic, but rejects truncated bounded orbits', () => {
    const cache = new OrbitLruCache();

    // 1. Bounded, non-periodic orbit at maxIter = 500
    cache.put(
      makeInsert({
        anchorCr: '-0.5',
        maxIter: 500,
        escaped: false,
        primaryCyclePeriod: 0,
      }),
    );
    expect(cache.get(makeLookup({ anchorCr: '-0.5', maxIter: 500 }))).not.toBeNull();
    expect(cache.get(makeLookup({ anchorCr: '-0.5', maxIter: 400 }))).not.toBeNull();
    expect(cache.get(makeLookup({ anchorCr: '-0.5', maxIter: 2000 }))).toBeNull();

    // 2. Escaped orbit at maxIter = 500 -> safe for maxIter = 2000
    cache.put(
      makeInsert({
        anchorCr: '-2.1',
        maxIter: 500,
        escaped: true,
        escapedIter: 12,
        primaryCyclePeriod: 0,
      }),
    );
    expect(cache.get(makeLookup({ anchorCr: '-2.1', maxIter: 2000 }))).not.toBeNull();

    // 3. Periodic orbit at maxIter = 500 -> safe for maxIter = 2000
    cache.put(
      makeInsert({
        anchorCr: '-1.75487766624669276',
        maxIter: 500,
        escaped: false,
        primaryCycleStart: 0,
        primaryCyclePeriod: 3,
      }),
    );
    expect(
      cache.get(makeLookup({ anchorCr: '-1.75487766624669276', maxIter: 2000 })),
    ).not.toBeNull();
  });

  it('enforces Julia critical orbit truncation guard when primary escaped early', () => {
    const cache = new OrbitLruCache();

    // Case 1: primary escaped early at maxIter=500, critical hit maxIter=500 with no cycle -> REJECT for 2000
    cache.put(
      makeInsert({
        isJulia: true,
        anchorCr: '-0.75',
        anchorCi: '0.1',
        anchorZr: '0.2',
        anchorZi: '0.3',
        maxIter: 500,
        escaped: true,
        escapedIter: 25,
        criticalLen: 500,
        criticalCyclePeriod: 0,
      }),
    );
    expect(
      cache.get(
        makeLookup({
          isJulia: true,
          anchorCr: '-0.75',
          anchorCi: '0.1',
          anchorZr: '0.2',
          anchorZi: '0.3',
          maxIter: 2000,
        }),
      ),
    ).toBeNull();

    // Case 2: critical detected a limit cycle -> ACCEPT for 2000
    cache.put(
      makeInsert({
        isJulia: true,
        anchorCr: '-1.0',
        anchorCi: '0.0',
        anchorZr: '0.2',
        anchorZi: '0.3',
        maxIter: 500,
        escaped: true,
        escapedIter: 10,
        criticalLen: 2,
        criticalCyclePeriod: 2,
      }),
    );
    expect(
      cache.get(
        makeLookup({
          isJulia: true,
          anchorCr: '-1.0',
          anchorCi: '0.0',
          anchorZr: '0.2',
          anchorZi: '0.3',
          maxIter: 2000,
        }),
      ),
    ).not.toBeNull();

    // Case 3: critical escaped before maxIter (criticalLen < cached.maxIter) -> ACCEPT for 2000
    cache.put(
      makeInsert({
        isJulia: true,
        anchorCr: '0.5',
        anchorCi: '0.5',
        anchorZr: '0.2',
        anchorZi: '0.3',
        maxIter: 500,
        escaped: true,
        escapedIter: 10,
        criticalLen: 42,
        criticalCyclePeriod: 0,
      }),
    );
    expect(
      cache.get(
        makeLookup({
          isJulia: true,
          anchorCr: '0.5',
          anchorCi: '0.5',
          anchorZr: '0.2',
          anchorZi: '0.3',
          maxIter: 2000,
        }),
      ),
    ).not.toBeNull();
  });

  it('enforces LRU recency promotion, maxEntries eviction, maxBytes eviction, and oversized bypass', () => {
    // 1. maxEntries + LRU recency promotion
    const entryCache = new OrbitLruCache({ maxEntries: 2, maxBytes: 1024 * 1024 });
    entryCache.put(makeInsert({ anchorCr: '-0.1' }));
    entryCache.put(makeInsert({ anchorCr: '-0.2' }));
    // Touch -0.1 so -0.2 becomes LRU
    expect(entryCache.get(makeLookup({ anchorCr: '-0.1' }))).not.toBeNull();
    // Insert -0.3 -> should evict -0.2, keeping -0.1 and -0.3
    entryCache.put(makeInsert({ anchorCr: '-0.3' }));
    expect(entryCache.size).toBe(2);
    expect(entryCache.get(makeLookup({ anchorCr: '-0.2' }))).toBeNull();
    expect(entryCache.get(makeLookup({ anchorCr: '-0.1' }))).not.toBeNull();
    expect(entryCache.get(makeLookup({ anchorCr: '-0.3' }))).not.toBeNull();

    // 2. maxBytes eviction
    // Each default entry has: 4*4 + 12*4 + 1*4 = 68 bytes
    const byteCache = new OrbitLruCache({ maxEntries: 10, maxBytes: 150 });
    expect(byteCache.put(makeInsert({ anchorCr: '-0.1' }))).toBe(true);
    expect(byteCache.put(makeInsert({ anchorCr: '-0.2' }))).toBe(true);
    expect(byteCache.size).toBe(2);
    expect(byteCache.byteLength).toBe(136);

    // Inserting a 3rd 68-byte entry exceeds 150 bytes -> evicts oldest (-0.1)
    expect(byteCache.put(makeInsert({ anchorCr: '-0.3' }))).toBe(true);
    expect(byteCache.size).toBe(2);
    expect(byteCache.byteLength).toBe(136);
    expect(byteCache.get(makeLookup({ anchorCr: '-0.1' }))).toBeNull();

    // 3. Oversized entry bypasses cache without evicting existing entries
    const oversizedOrbit = new Uint32Array(100); // 400 bytes > 150 maxBytes
    expect(byteCache.put(makeInsert({ anchorCr: '-0.4', primaryOrbit: oversizedOrbit }))).toBe(
      false,
    );
    expect(byteCache.size).toBe(2);
    expect(byteCache.byteLength).toBe(136);
    expect(byteCache.get(makeLookup({ anchorCr: '-0.2' }))).not.toBeNull();
    expect(byteCache.get(makeLookup({ anchorCr: '-0.3' }))).not.toBeNull();
  });

  it('clones buffers on put and get so external mutation or transfer never corrupts cached entries', () => {
    const cache = new OrbitLruCache();
    const originalOrbit = new Uint32Array([1, 2, 3, 4]);
    const originalBla = new Uint32Array([5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);

    cache.put(
      makeInsert({
        primaryOrbit: originalOrbit,
        primaryBla: originalBla,
      }),
    );

    // Mutate caller's arrays after put()
    originalOrbit[0] = 999;
    originalBla[0] = 999;

    const hit1 = cache.get(makeLookup());
    expect(hit1).not.toBeNull();
    expect(Array.from(hit1!.primaryOrbit)).toEqual([1, 2, 3, 4]);
    expect(hit1!.primaryBla[0]).toBe(5);

    // Mutate returned arrays from hit1 (simulating consumer modification or buffer transfer)
    hit1!.primaryOrbit[1] = 888;
    hit1!.primaryBla[1] = 888;

    const hit2 = cache.get(makeLookup());
    expect(hit2).not.toBeNull();
    expect(hit2!.primaryOrbit.buffer).not.toBe(hit1!.primaryOrbit.buffer);
    expect(hit2!.primaryBla.buffer).not.toBe(hit1!.primaryBla.buffer);
    expect(Array.from(hit2!.primaryOrbit)).toEqual([1, 2, 3, 4]);
    expect(hit2!.primaryBla[1]).toBe(6);
  });

  it('isolates planar vs expmap entries and rejects under-sized expmap BLA entries when aspect or zoomExp widens', () => {
    const cache = new OrbitLruCache();
    const zoom = floatExpFromPowerOf10(-20);

    cache.put(
      makeInsert({
        zoomExp: zoom,
        aspect: 1.5,
        isExpmap: false,
        primaryOrbit: new Uint32Array([1, 1, 1, 1]),
      }),
    );
    cache.put(
      makeInsert({
        zoomExp: zoom,
        aspect: 1.5,
        isExpmap: true,
        primaryOrbit: new Uint32Array([2, 2, 2, 2]),
      }),
    );

    // Planar and Exp Map entries coexist without colliding
    expect(cache.size).toBe(2);
    const planarHit = cache.get(makeLookup({ zoomExp: zoom, aspect: 1.5, isExpmap: false }));
    const expmapHit = cache.get(makeLookup({ zoomExp: zoom, aspect: 1.5, isExpmap: true }));
    expect(planarHit).not.toBeNull();
    expect(expmapHit).not.toBeNull();
    expect(Array.from(planarHit!.primaryOrbit)).toEqual([1, 1, 1, 1]);
    expect(Array.from(expmapHit!.primaryOrbit)).toEqual([2, 2, 2, 2]);

    // Narrower aspect or tighter zoomExp (same fracLimbs) -> smaller expmap maxDc -> hit
    expect(cache.get(makeLookup({ zoomExp: zoom, aspect: 1.2, isExpmap: true }))).not.toBeNull();
    const tighterZoom = floatExpFromPowerOf10(-20, 0.5);
    expect(fracLimbsForZoom(tighterZoom)).toBe(fracLimbsForZoom(zoom));
    expect(
      cache.get(makeLookup({ zoomExp: tighterZoom, aspect: 1.5, isExpmap: true })),
    ).not.toBeNull();

    // Wider aspect increases expmap maxDc above cached entry -> miss
    expect(cache.get(makeLookup({ zoomExp: zoom, aspect: 1.8, isExpmap: true }))).toBeNull();

    // Wider zoomExp (same fracLimbs) increases expmap maxDc above cached entry -> miss
    const widerZoom = floatExpFromPowerOf10(-20, 2.0);
    expect(fracLimbsForZoom(widerZoom)).toBe(fracLimbsForZoom(zoom));
    expect(cache.get(makeLookup({ zoomExp: widerZoom, aspect: 1.5, isExpmap: true }))).toBeNull();
  });
});
