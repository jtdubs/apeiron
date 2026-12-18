import { describe, it, expect } from 'vitest';
import {
  FLOAT_EXP_ZERO,
  FLOAT_EXP_ONE,
  normalizeFloatExp,
  floatExpFromNumber,
  floatExpToNumber,
  floatExpFromPowerOf10,
  floatExpMul,
  floatExpMulScalar,
  floatExpDiv,
  floatExpAdd,
  floatExpSub,
  floatExpLog2,
  floatExpLog10,
  floatExpCompare,
  floatExpEquals,
  floatExpClamp,
  floatExpFormat,
} from '../floatExp';

describe('FloatExp', () => {
  it('normalizes zero and finite values into [0.5, 1.0)', () => {
    expect(floatExpFromNumber(0)).toEqual(FLOAT_EXP_ZERO);
    expect(floatExpFromNumber(1)).toEqual(FLOAT_EXP_ONE);
    expect(floatExpFromNumber(1.5)).toEqual({ mantissa: 0.75, exp: 1 });
    expect(floatExpFromNumber(-2.0)).toEqual({ mantissa: -0.5, exp: 2 });

    const tiny = floatExpFromNumber(1e-12);
    expect(Math.abs(tiny.mantissa)).toBeGreaterThanOrEqual(0.5);
    expect(Math.abs(tiny.mantissa)).toBeLessThan(1.0);
    expect(floatExpToNumber(tiny)).toBeCloseTo(1e-12, 24);
  });

  it('handles subnormal f64 values accurately', () => {
    const subnormal = 1e-320;
    const fe = floatExpFromNumber(subnormal);
    expect(fe.mantissa).toBeGreaterThanOrEqual(0.5);
    expect(fe.mantissa).toBeLessThan(1.0);
    expect(fe.exp).toBeLessThan(-1050);
    expect(floatExpToNumber(fe)).toBe(subnormal);
  });

  it('supports arbitrarily deep exponents beyond f64 underflow (1e-500, 1e-2000)', () => {
    const z500 = floatExpFromPowerOf10(-500);
    expect(z500.mantissa).toBeGreaterThanOrEqual(0.5);
    expect(z500.mantissa).toBeLessThan(1.0);
    expect(floatExpLog10(z500)).toBeCloseTo(-500, 9);
    expect(floatExpToNumber(z500)).toBe(0);
    expect(floatExpFormat(z500, 2)).toBe('1.00e-500');

    const z2000 = floatExpFromPowerOf10(-2000, 3.25);
    expect(floatExpLog10(z2000)).toBeCloseTo(-2000 + Math.log10(3.25), 9);
    expect(floatExpFormat(z2000, 2)).toBe('3.25e-2000');
  });

  it('multiplies and divides accurately across extreme exponents', () => {
    const a = floatExpFromPowerOf10(-600, 2.0);
    const b = floatExpFromPowerOf10(-400, 3.0);
    const prod = floatExpMul(a, b);
    expect(floatExpLog10(prod)).toBeCloseTo(-1000 + Math.log10(6.0), 8);

    const quot = floatExpDiv(prod, b);
    expect(floatExpLog10(quot)).toBeCloseTo(floatExpLog10(a), 8);

    const scaled = floatExpMulScalar(a, 0.5);
    expect(scaled.exp).toBe(a.exp - 1);
    expect(scaled.mantissa).toBeCloseTo(a.mantissa, 12);
  });

  it('compares and clamps correctly even when both values underflow f64', () => {
    const z400 = floatExpFromPowerOf10(-400);
    const z401 = floatExpFromPowerOf10(-401);
    const z500 = floatExpFromPowerOf10(-500);

    expect(floatExpCompare(z401, z400)).toBe(-1);
    expect(floatExpCompare(z400, z401)).toBe(1);
    expect(floatExpCompare(z400, z400)).toBe(0);
    expect(floatExpEquals(z400, z401)).toBe(false);

    expect(floatExpClamp(z500, z401, z400)).toEqual(z401);
    expect(floatExpClamp(FLOAT_EXP_ONE, z401, z400)).toEqual(z400);
  });

  it('normalizes arbitrary mantissa/exp pairs and computes log2', () => {
    const fe = normalizeFloatExp(12.0, -500);
    expect(fe).toEqual({ mantissa: 0.75, exp: -496 });
    expect(floatExpLog2(fe)).toBeCloseTo(Math.log2(12) - 500, 12);
  });

  it('adds and subtracts accurately at extreme exponents (1e-500)', () => {
    const a = floatExpFromPowerOf10(-500, 3.0);
    const b = floatExpFromPowerOf10(-500, 2.0);
    const sum = floatExpAdd(a, b);
    const diff = floatExpSub(sum, b);
    expect(floatExpLog10(sum)).toBeCloseTo(-500 + Math.log10(5.0), 8);
    expect(floatExpLog10(diff)).toBeCloseTo(-500 + Math.log10(3.0), 8);
  });
});
