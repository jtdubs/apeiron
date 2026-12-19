import { describe, it, expect } from 'vitest';
import { generateRandomPalette } from '../paletteRandomizer';

/** Simple deterministic Mulberry32 PRNG for reproducible tests. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('paletteRandomizer', () => {
  it('is strictly deterministic with a seeded RNG for both srgb and oklch', () => {
    const srgb1 = generateRandomPalette('srgb', mulberry32(42));
    const srgb2 = generateRandomPalette('srgb', mulberry32(42));
    expect(srgb1).toEqual(srgb2);

    const oklch1 = generateRandomPalette('oklch', mulberry32(1337));
    const oklch2 = generateRandomPalette('oklch', mulberry32(1337));
    expect(oklch1).toEqual(oklch2);
  });

  it('produces valid finite 3-tuples within expected bounds for oklch', () => {
    const rng = mulberry32(7);
    for (let i = 0; i < 50; i++) {
      const p = generateRandomPalette('oklch', rng);
      for (const vec of [p.a, p.b, p.c, p.d]) {
        expect(vec).toHaveLength(3);
        for (const v of vec) {
          expect(Number.isFinite(v)).toBe(true);
        }
      }
      // Lightness stays within readable non-clipping envelope
      expect(p.a[0] - p.b[0]).toBeGreaterThanOrEqual(0.14);
      expect(p.a[0] + p.b[0]).toBeLessThanOrEqual(0.95);
      // Chroma stays vibrant and within [0, 1]
      expect(p.a[1] - p.b[1]).toBeGreaterThanOrEqual(0.17);
      expect(p.a[1] + p.b[1]).toBeLessThanOrEqual(0.99);
      // Hue base in [0, 1] and sweep in [0.25, 0.65]
      expect(p.a[2]).toBeGreaterThanOrEqual(0);
      expect(p.a[2]).toBeLessThanOrEqual(1);
      expect(p.b[2]).toBeGreaterThanOrEqual(0.25);
      expect(p.b[2]).toBeLessThanOrEqual(0.65);
      // Integer frequencies for seamless period-1 cycling
      for (const freq of p.c) {
        expect(freq === 1.0 || freq === 2.0).toBe(true);
      }
      for (const phase of p.d) {
        expect(phase).toBeGreaterThanOrEqual(0);
        expect(phase).toBeLessThanOrEqual(1);
      }
    }
  });

  it('produces valid finite 3-tuples with well-separated channel phases for srgb', () => {
    const rng = mulberry32(99);
    for (let i = 0; i < 50; i++) {
      const p = generateRandomPalette('srgb', rng);
      for (const vec of [p.a, p.b, p.c, p.d]) {
        expect(vec).toHaveLength(3);
        for (const v of vec) {
          expect(Number.isFinite(v)).toBe(true);
        }
      }
      for (const mid of p.a) {
        expect(mid).toBeGreaterThanOrEqual(0.38);
        expect(mid).toBeLessThanOrEqual(0.62);
      }
      for (const amp of p.b) {
        expect(amp).toBeGreaterThanOrEqual(0.36);
        expect(amp).toBeLessThanOrEqual(0.52);
      }
      for (const freq of p.c) {
        expect(freq === 1.0 || freq === 2.0).toBe(true);
      }
      // Channels should not all collapse to identical phase (avoids grayscale mud)
      const circularDist = (x: number, y: number) => {
        const diff = Math.abs(x - y);
        return Math.min(diff, 1 - diff);
      };
      expect(circularDist(p.d[0], p.d[1])).toBeGreaterThanOrEqual(0.11);
      expect(circularDist(p.d[1], p.d[2])).toBeGreaterThanOrEqual(0.11);
      expect(circularDist(p.d[0], p.d[2])).toBeGreaterThanOrEqual(0.11);
    }
  });

  it('produces distinct palettes across sequential calls', () => {
    const rng = mulberry32(2026);
    const p1 = generateRandomPalette('oklch', rng);
    const p2 = generateRandomPalette('oklch', rng);
    const p3 = generateRandomPalette('srgb', rng);
    const p4 = generateRandomPalette('srgb', rng);

    expect(p1).not.toEqual(p2);
    expect(p3).not.toEqual(p4);
  });
});
