// Extended-exponent scalar and complex arithmetic for arbitrarily deep zoom (1e-1000+).
// 1:1 WGSL mirror of rust-math/src/float_exp.rs.
//
// Invariants:
// - FloatExp: value = m * 2^exp, with m == 0.0 && exp == 0 for zero, else 0.5 <= |m| < 1.0.
// - ComplexExp (from generated/layout.wgsl): (re + i * im) * 2^exp, with
//   re == 0.0 && im == 0.0 && exp == 0 for zero, else 0.5 <= max(|re|, |im|) < 1.0.

// Exponent floor below which FloatExp/ComplexExp products flush to zero,
// matching rust-math/src/float_exp.rs to prevent i32 exponent wraparound on superattracting orbits.
const MIN_FINITE_EXP: i32 = -500000000;

struct FloatExp {
  m: f32,
  exp: i32,
};

fn fe_zero() -> FloatExp {
  return FloatExp(0.0, 0);
}

fn fe_one() -> FloatExp {
  return FloatExp(0.5, 1);
}

fn fe_ldexp_fast(x: f32, shift: i32) -> f32 {
  return x * bitcast<f32>(u32(127 + shift) << 23u);
}

fn fe_ldexp(x: f32, shift: i32) -> f32 {
  if (x == 0.0 || shift < -149) {
    return 0.0;
  }
  if (shift > 127) {
    return select(-3.4028234e38, 3.4028234e38, x > 0.0);
  }
  if (shift < -126) {
    let p1 = bitcast<f32>(1u << 23u); // 2^-126
    let p2 = bitcast<f32>(u32(127 + (shift + 126)) << 23u);
    return x * p1 * p2;
  }
  return fe_ldexp_fast(x, shift);
}

fn fe_normalize(m: f32, exp: i32) -> FloatExp {
  if (m == 0.0) {
    return fe_zero();
  }
  let bits = bitcast<u32>(m);
  let sign = bits & 0x80000000u;
  let raw_exp = i32((bits >> 23u) & 0xFFu);
  if (raw_exp == 255) {
    return fe_zero();
  }
  if (raw_exp == 0) {
    // Subnormal f32: lift by 2^24 first.
    let lifted = m * 16777216.0;
    let lbits = bitcast<u32>(lifted);
    let lexp = i32((lbits >> 23u) & 0xFFu);
    let norm_bits = sign | (126u << 23u) | (lbits & 0x007FFFFFu);
    return FloatExp(bitcast<f32>(norm_bits), exp + (lexp - 126) - 24);
  }
  let norm_bits = sign | (126u << 23u) | (bits & 0x007FFFFFu);
  return FloatExp(bitcast<f32>(norm_bits), exp + (raw_exp - 126));
}

fn fe_from_f32(v: f32) -> FloatExp {
  return fe_normalize(v, 0);
}

fn fe_to_f32(a: FloatExp) -> f32 {
  if (a.m == 0.0 || a.exp < -150) {
    return 0.0;
  }
  return fe_ldexp(a.m, a.exp);
}

fn fe_mul(a: FloatExp, b: FloatExp) -> FloatExp {
  if (a.m == 0.0 || b.m == 0.0) {
    return fe_zero();
  }
  if (a.exp < MIN_FINITE_EXP || b.exp < MIN_FINITE_EXP) {
    return fe_zero();
  }
  let exp = a.exp + b.exp;
  if (exp < MIN_FINITE_EXP) {
    return fe_zero();
  }
  return fe_normalize(a.m * b.m, exp);
}

fn fe_div(a: FloatExp, b: FloatExp) -> FloatExp {
  if (a.m == 0.0 || b.m == 0.0) {
    return fe_zero();
  }
  return fe_normalize(a.m / b.m, a.exp - b.exp);
}

fn fe_scale_2(a: FloatExp, k: i32) -> FloatExp {
  if (a.m == 0.0) {
    return fe_zero();
  }
  return FloatExp(a.m, a.exp + k);
}

fn fe_add(a: FloatExp, b: FloatExp) -> FloatExp {
  if (a.m == 0.0) {
    return b;
  }
  if (b.m == 0.0) {
    return a;
  }
  let diff = a.exp - b.exp;
  if (diff >= 0) {
    if (diff > 25) {
      return a;
    }
    return fe_normalize(a.m + fe_ldexp(b.m, -diff), a.exp);
  }
  if (-diff > 25) {
    return b;
  }
  return fe_normalize(b.m + fe_ldexp(a.m, diff), b.exp);
}

fn fe_lt_nonneg(a: FloatExp, b: FloatExp) -> bool {
  if (a.m == 0.0) {
    return b.m > 0.0;
  }
  if (b.m == 0.0) {
    return false;
  }
  if (a.exp != b.exp) {
    return a.exp < b.exp;
  }
  return a.m < b.m;
}

fn fe_gt_nonneg(a: FloatExp, b: FloatExp) -> bool {
  return fe_lt_nonneg(b, a);
}

fn fe_le_nonneg(a: FloatExp, b: FloatExp) -> bool {
  return !fe_lt_nonneg(b, a);
}

// ─── ComplexExp ──────────────────────────────────────────────────────────────

fn ce_zero() -> ComplexExp {
  return ComplexExp(0.0, 0.0, 0, 0u);
}

fn ce_one() -> ComplexExp {
  return ComplexExp(0.5, 0.0, 1, 0u);
}

fn ce_is_zero(z: ComplexExp) -> bool {
  return z.re == 0.0 && z.im == 0.0;
}

fn ce_normalize(re: f32, im: f32, exp: i32) -> ComplexExp {
  let max_c = max(abs(re), abs(im));
  if (max_c == 0.0) {
    return ce_zero();
  }
  let bits = bitcast<u32>(max_c);
  let raw_exp = i32((bits >> 23u) & 0xFFu);
  if (raw_exp == 255) {
    return ce_zero();
  }
  if (raw_exp > 0 && raw_exp < 253) {
    let delta_exp = raw_exp - 126;
    let inv_scale = bitcast<f32>(u32(127 - delta_exp) << 23u);
    return ComplexExp(re * inv_scale, im * inv_scale, exp + delta_exp, 0u);
  }
  let fe = fe_normalize(max_c, 0);
  let shift = -fe.exp;
  return ComplexExp(fe_ldexp(re, shift), fe_ldexp(im, shift), exp + fe.exp, 0u);
}

fn ce_from_f32(re: f32, im: f32) -> ComplexExp {
  return ce_normalize(re, im, 0);
}

fn ce_from_float_exps(re_fe: FloatExp, im_fe: FloatExp) -> ComplexExp {
  if (re_fe.m == 0.0 && im_fe.m == 0.0) {
    return ce_zero();
  }
  if (re_fe.m == 0.0) {
    return ComplexExp(0.0, im_fe.m, im_fe.exp, 0u);
  }
  if (im_fe.m == 0.0) {
    return ComplexExp(re_fe.m, 0.0, re_fe.exp, 0u);
  }
  if (re_fe.exp >= im_fe.exp) {
    let diff = re_fe.exp - im_fe.exp;
    let im_s = select(fe_ldexp(im_fe.m, -diff), 0.0, diff > 25);
    return ComplexExp(re_fe.m, im_s, re_fe.exp, 0u);
  }
  let diff = im_fe.exp - re_fe.exp;
  let re_s = select(fe_ldexp(re_fe.m, -diff), 0.0, diff > 25);
  return ComplexExp(re_s, im_fe.m, im_fe.exp, 0u);
}

fn ce_scale_2(z: ComplexExp, k: i32) -> ComplexExp {
  if (ce_is_zero(z)) {
    return ce_zero();
  }
  return ComplexExp(z.re, z.im, z.exp + k, 0u);
}

fn ce_add(a: ComplexExp, b: ComplexExp) -> ComplexExp {
  if (ce_is_zero(a)) {
    return b;
  }
  if (ce_is_zero(b)) {
    return a;
  }
  let diff = a.exp - b.exp;
  if (diff >= 0) {
    if (diff > 25) {
      return a;
    }
    let s = fe_ldexp_fast(1.0, -diff);
    return ce_normalize(a.re + b.re * s, a.im + b.im * s, a.exp);
  }
  if (-diff > 25) {
    return b;
  }
  let s = fe_ldexp_fast(1.0, diff);
  return ce_normalize(b.re + a.re * s, b.im + a.im * s, b.exp);
}

fn ce_sub(a: ComplexExp, b: ComplexExp) -> ComplexExp {
  return ce_add(a, ComplexExp(-b.re, -b.im, b.exp, 0u));
}

fn ce_mul(a: ComplexExp, b: ComplexExp) -> ComplexExp {
  if (ce_is_zero(a) || ce_is_zero(b)) {
    return ce_zero();
  }
  if (a.exp < MIN_FINITE_EXP || b.exp < MIN_FINITE_EXP) {
    return ce_zero();
  }
  let exp = a.exp + b.exp;
  if (exp < MIN_FINITE_EXP) {
    return ce_zero();
  }
  let re = a.re * b.re - a.im * b.im;
  let im = a.re * b.im + a.im * b.re;
  return ce_normalize(re, im, exp);
}

fn ce_sq(z: ComplexExp) -> ComplexExp {
  if (ce_is_zero(z) || z.exp < MIN_FINITE_EXP / 2) {
    return ce_zero();
  }
  let re = z.re * z.re - z.im * z.im;
  let im = 2.0 * z.re * z.im;
  return ce_normalize(re, im, z.exp + z.exp);
}

fn ce_norm_sq(z: ComplexExp) -> FloatExp {
  if (ce_is_zero(z) || z.exp < MIN_FINITE_EXP / 2) {
    return fe_zero();
  }
  return fe_normalize(z.re * z.re + z.im * z.im, z.exp + z.exp);
}

fn ce_abs(z: ComplexExp) -> FloatExp {
  if (ce_is_zero(z)) {
    return fe_zero();
  }
  return fe_normalize(sqrt(z.re * z.re + z.im * z.im), z.exp);
}

fn ce_to_vec2(z: ComplexExp) -> vec2<f32> {
  if (ce_is_zero(z) || z.exp < -150) {
    return vec2<f32>(0.0, 0.0);
  }
  let s = fe_ldexp(1.0, z.exp);
  return vec2<f32>(z.re * s, z.im * s);
}
