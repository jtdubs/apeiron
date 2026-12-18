/**
 * Extended-exponent floating-point representation: value = mantissa * 2^exp.
 *
 * Normalized invariant:
 * - Zero is represented canonically as { mantissa: 0, exp: 0 }.
 * - Any non-zero finite value satisfies 0.5 <= |mantissa| < 1.0 and exp is an integer.
 *
 * This eliminates both JS f64 underflow (~1e-308) and WGSL f32 underflow (~1e-38),
 * enabling arbitrarily deep fractal zoom coordinates (1e-1000+).
 */
export interface FloatExp {
  readonly mantissa: number;
  readonly exp: number;
}

export const FLOAT_EXP_ZERO: FloatExp = Object.freeze({ mantissa: 0, exp: 0 });
export const FLOAT_EXP_ONE: FloatExp = Object.freeze({ mantissa: 0.5, exp: 1 });

const LOG10_2 = Math.LN2 / Math.LN10; // ~0.3010299956639812
const LOG2_10 = Math.LN10 / Math.LN2; // ~3.321928094887362
const TWO_POW_54 = 18014398509481984; // 2^54

/**
 * Exact binary frexp: decomposes a finite non-zero JS number into [m, e]
 * such that x = m * 2^e and 0.5 <= |m| < 1.0.
 */
function frexp(x: number): [number, number] {
  if (x === 0 || !Number.isFinite(x)) {
    return [x, 0];
  }

  let abs = Math.abs(x);
  let expOffset = 0;

  // Lift subnormal numbers into normal range before computing log2.
  if (abs < 2.2250738585072014e-308) {
    abs *= TWO_POW_54;
    expOffset = -54;
  }

  let exp = Math.floor(Math.log2(abs)) + 1;
  // Split scaling if exp is near extremes so 2^-exp never overflows/underflows.
  let m: number;
  if (exp > 1023) {
    m = abs * Math.pow(2, -512) * Math.pow(2, -(exp - 512));
  } else if (exp < -1022) {
    m = abs * Math.pow(2, 512) * Math.pow(2, -(exp + 512));
  } else {
    m = abs * Math.pow(2, -exp);
  }

  // Guard against boundary rounding from log2.
  while (m >= 1.0) {
    m *= 0.5;
    exp += 1;
  }
  while (m < 0.5) {
    m *= 2.0;
    exp -= 1;
  }

  return [x < 0 ? -m : m, exp + expOffset];
}

export function normalizeFloatExp(mantissa: number, exp: number): FloatExp {
  if (mantissa === 0 || !Number.isFinite(mantissa) || !Number.isFinite(exp)) {
    return FLOAT_EXP_ZERO;
  }
  const [m, e] = frexp(mantissa);
  return { mantissa: m, exp: Math.trunc(exp) + e };
}

export function floatExpFromNumber(value: number): FloatExp {
  if (value === 0 || !Number.isFinite(value)) {
    return FLOAT_EXP_ZERO;
  }
  const [m, e] = frexp(value);
  return { mantissa: m, exp: e };
}

/**
 * Converts a FloatExp back to a JS f64 number.
 * Values below ~5e-324 underflow cleanly to 0; values above ~1.8e308 overflow to ±Infinity.
 */
export function floatExpToNumber(fe: FloatExp): number {
  if (fe.mantissa === 0) return 0;
  if (fe.exp < -1075) return 0;
  if (fe.exp > 1024) return fe.mantissa > 0 ? Infinity : -Infinity;

  // Two-step scaling avoids intermediate underflow/overflow near exponent limits.
  if (fe.exp < -1022) {
    return fe.mantissa * Math.pow(2, -512) * Math.pow(2, fe.exp + 512);
  }
  if (fe.exp > 1023) {
    return fe.mantissa * Math.pow(2, 512) * Math.pow(2, fe.exp - 512);
  }
  return fe.mantissa * Math.pow(2, fe.exp);
}

/**
 * Constructs coeff * 10^exp10 without passing through f64 underflow/overflow.
 * Supports arbitrary exponents (e.g., 1e-500, 1e-2000).
 */
export function floatExpFromPowerOf10(exp10: number, coeff = 1.0): FloatExp {
  if (coeff === 0 || !Number.isFinite(coeff) || !Number.isFinite(exp10)) {
    return FLOAT_EXP_ZERO;
  }
  const log2Val = exp10 * LOG2_10;
  const intPart = Math.floor(log2Val);
  const fracPart = log2Val - intPart;
  return normalizeFloatExp(coeff * Math.pow(2, fracPart), intPart);
}

export function floatExpMul(a: FloatExp, b: FloatExp): FloatExp {
  if (a.mantissa === 0 || b.mantissa === 0) return FLOAT_EXP_ZERO;
  return normalizeFloatExp(a.mantissa * b.mantissa, a.exp + b.exp);
}

export function floatExpMulScalar(a: FloatExp, scalar: number): FloatExp {
  if (a.mantissa === 0 || scalar === 0 || !Number.isFinite(scalar)) {
    return FLOAT_EXP_ZERO;
  }
  const [sm, se] = frexp(scalar);
  return normalizeFloatExp(a.mantissa * sm, a.exp + se);
}

export function floatExpDiv(a: FloatExp, b: FloatExp): FloatExp {
  if (a.mantissa === 0 || b.mantissa === 0) return FLOAT_EXP_ZERO;
  return normalizeFloatExp(a.mantissa / b.mantissa, a.exp - b.exp);
}

export function floatExpNeg(a: FloatExp): FloatExp {
  if (a.mantissa === 0) return FLOAT_EXP_ZERO;
  return { mantissa: -a.mantissa, exp: a.exp };
}

export function floatExpAdd(a: FloatExp, b: FloatExp): FloatExp {
  if (a.mantissa === 0) return b;
  if (b.mantissa === 0) return a;
  const diff = a.exp - b.exp;
  if (diff >= 0) {
    if (diff > 54) return a;
    return normalizeFloatExp(a.mantissa + b.mantissa * Math.pow(2, -diff), a.exp);
  }
  if (-diff > 54) return b;
  return normalizeFloatExp(b.mantissa + a.mantissa * Math.pow(2, diff), b.exp);
}

export function floatExpSub(a: FloatExp, b: FloatExp): FloatExp {
  return floatExpAdd(a, floatExpNeg(b));
}

export function floatExpLog2(a: FloatExp): number {
  if (a.mantissa <= 0) return -Infinity;
  return Math.log2(a.mantissa) + a.exp;
}

export function floatExpLog10(a: FloatExp): number {
  if (a.mantissa <= 0) return -Infinity;
  return floatExpLog2(a) * LOG10_2;
}

export function floatExpCompare(a: FloatExp, b: FloatExp): number {
  const sa = Math.sign(a.mantissa);
  const sb = Math.sign(b.mantissa);
  if (sa !== sb) return sa < sb ? -1 : 1;
  if (sa === 0) return 0;

  if (a.exp !== b.exp) {
    return (a.exp < b.exp ? -1 : 1) * sa;
  }
  if (a.mantissa === b.mantissa) return 0;
  return a.mantissa < b.mantissa ? -1 : 1;
}

export function floatExpEquals(a: FloatExp, b: FloatExp): boolean {
  return a.mantissa === b.mantissa && a.exp === b.exp;
}

export function floatExpMin(a: FloatExp, b: FloatExp): FloatExp {
  return floatExpCompare(a, b) <= 0 ? a : b;
}

export function floatExpMax(a: FloatExp, b: FloatExp): FloatExp {
  return floatExpCompare(a, b) >= 0 ? a : b;
}

export function floatExpClamp(value: FloatExp, min: FloatExp, max: FloatExp): FloatExp {
  if (floatExpCompare(value, min) < 0) return min;
  if (floatExpCompare(value, max) > 0) return max;
  return value;
}

/**
 * Formats a FloatExp in scientific notation (e.g., "1.50e+0", "1.00e-500")
 * without underflowing JS f64.
 */
export function floatExpFormat(fe: FloatExp, digits = 2): string {
  if (fe.mantissa === 0) return `0.${'0'.repeat(digits)}e+0`;
  const sign = fe.mantissa < 0 ? '-' : '';
  const absFe: FloatExp = { mantissa: Math.abs(fe.mantissa), exp: fe.exp };
  const log10Val = floatExpLog10(absFe);
  let exp10 = Math.floor(log10Val);
  let coeff = Math.pow(10, log10Val - exp10);
  if (coeff >= 10 - Math.pow(10, -(digits + 1))) {
    coeff /= 10;
    exp10 += 1;
  }
  const expSign = exp10 >= 0 ? '+' : '';
  return `${sign}${coeff.toFixed(digits)}e${expSign}${exp10}`;
}
