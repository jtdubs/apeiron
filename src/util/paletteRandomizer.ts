import type { ColorSpace } from '../ui/stores/renderStore';

export type Vec3 = [number, number, number];

export interface CosinePalette {
  a: Vec3;
  b: Vec3;
  c: Vec3;
  d: Vec3;
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function randRange(rng: () => number, min: number, max: number): number {
  return min + rng() * (max - min);
}

function pickFreq(rng: () => number): number {
  return rng() < 0.7 ? 1.0 : 2.0;
}

/**
 * Generates a balanced, non-muddy IQ cosine palette `(a, b, c, d)` for either
 * `oklch` or `srgb` evaluation. Uses integer frequencies (`1.0` or `2.0`) so
 * `colorPhase` wraps seamlessly at period 1.0 during color cycling.
 */
export function generateRandomPalette(
  colorSpace: ColorSpace,
  rng: () => number = Math.random,
): CosinePalette {
  if (colorSpace === 'oklch') {
    // Channel 0 = Lightness L in [0, 1], kept away from crushed black / clipped white
    const lMid = randRange(rng, 0.52, 0.7);
    const maxLAmp = Math.min(lMid - 0.15, 0.94 - lMid);
    const lAmp = randRange(rng, Math.min(0.22, maxLAmp), Math.min(0.36, maxLAmp));

    // Channel 1 = Normalized chroma C in [0, 1] (scaled to sRGB-safe envelope in shader)
    const cMid = randRange(rng, 0.48, 0.72);
    const maxCAmp = Math.min(cMid - 0.18, 0.98 - cMid);
    const cAmp = randRange(rng, Math.min(0.14, maxCAmp), Math.min(0.3, maxCAmp));

    // Channel 2 = Hue H in full turns (0..1 -> 0..2pi)
    const hBase = rng();
    const hSweep = randRange(rng, 0.25, 0.65);

    const a: Vec3 = [round3(lMid), round3(cMid), round3(hBase)];
    const b: Vec3 = [round3(lAmp), round3(cAmp), round3(hSweep)];
    const c: Vec3 = [pickFreq(rng), pickFreq(rng), pickFreq(rng)];
    const d: Vec3 = [round3(rng()), round3(rng()), round3(rng())];

    return { a, b, c, d };
  }

  // sRGB mode: keep midpoints centered, amplitudes strong, and RGB phases well-separated
  // so channels stay out of phase and avoid muddy grays or browns.
  const a: Vec3 = [
    round3(randRange(rng, 0.38, 0.62)),
    round3(randRange(rng, 0.38, 0.62)),
    round3(randRange(rng, 0.38, 0.62)),
  ];
  const b: Vec3 = [
    round3(randRange(rng, 0.36, 0.52)),
    round3(randRange(rng, 0.36, 0.52)),
    round3(randRange(rng, 0.36, 0.52)),
  ];
  const c: Vec3 = [pickFreq(rng), pickFreq(rng), pickFreq(rng)];

  const basePhase = rng();
  const rawPhases = [
    basePhase,
    (basePhase + randRange(rng, 0.18, 0.42)) % 1.0,
    (basePhase + randRange(rng, 0.54, 0.82)) % 1.0,
  ];
  // Fisher-Yates shuffle over the 3 RGB channels so hue ordering varies
  for (let i = rawPhases.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = rawPhases[i];
    rawPhases[i] = rawPhases[j];
    rawPhases[j] = tmp;
  }
  const d: Vec3 = [round3(rawPhases[0]), round3(rawPhases[1]), round3(rawPhases[2])];

  return { a, b, c, d };
}
