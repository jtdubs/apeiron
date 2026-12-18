use crate::layout::ComplexExp as LayoutComplexExp;

/// Extended-exponent scalar: value = m * 2^exp.
///
/// Normalized invariant:
/// - Zero is canonically (m = 0.0, exp = 0).
/// - Non-zero finite values satisfy 0.5 <= |m| < 1.0.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct FloatExp {
    pub m: f32,
    pub exp: i32,
}

/// Exponent floor below which `FloatExp`/`ComplexExp` products flush to zero.
/// `2^-500_000_000 ≈ 10^-150_000_000` is vastly deeper than any representable zoom while
/// preventing `i32` exponent overflow/wraparound on superattracting quadratic convergence.
const MIN_FINITE_EXP: i32 = -500_000_000;

#[allow(clippy::should_implement_trait)]
impl FloatExp {
    pub const ZERO: Self = Self { m: 0.0, exp: 0 };
    pub const ONE: Self = Self { m: 0.5, exp: 1 };

    #[inline]
    pub fn new(m: f32, exp: i32) -> Self {
        Self::normalize(m, exp)
    }

    #[inline]
    pub fn normalize(m: f32, exp: i32) -> Self {
        if m == 0.0 || !m.is_finite() {
            return Self::ZERO;
        }
        let bits = m.to_bits();
        let sign = bits & 0x8000_0000;
        let raw_exp = ((bits >> 23) & 0xFF) as i32;
        if raw_exp == 0 {
            // Subnormal f32: lift by 2^24 first so it becomes normal.
            let lifted = m * 16_777_216.0_f32;
            let lbits = lifted.to_bits();
            let lexp = ((lbits >> 23) & 0xFF) as i32;
            // IEEE-754 value = (1.frac) * 2^(lexp - 127) = (0.1frac) * 2^(lexp - 126).
            // Setting biased exponent to 126 yields 0.5 <= |mantissa| < 1.0.
            let norm_bits = sign | (126_u32 << 23) | (lbits & 0x007F_FFFF);
            return Self {
                m: f32::from_bits(norm_bits),
                exp: exp + (lexp - 126) - 24,
            };
        }
        let norm_bits = sign | (126_u32 << 23) | (bits & 0x007F_FFFF);
        Self {
            m: f32::from_bits(norm_bits),
            exp: exp + (raw_exp - 126),
        }
    }

    #[inline]
    pub fn from_f32(v: f32) -> Self {
        Self::normalize(v, 0)
    }

    #[inline]
    pub fn from_f64(v: f64) -> Self {
        if v == 0.0 || !v.is_finite() {
            return Self::ZERO;
        }
        let bits = v.to_bits();
        let sign = if (bits >> 63) != 0 { -1.0_f32 } else { 1.0_f32 };
        let raw_exp = ((bits >> 52) & 0x7FF) as i32;
        if raw_exp == 0 {
            // Subnormal f64: lift by 2^54.
            let lifted = v.abs() * (1_u64 << 54) as f64;
            let lbits = lifted.to_bits();
            let lexp = ((lbits >> 52) & 0x7FF) as i32;
            let mant_f64 = f64::from_bits((1022_u64 << 52) | (lbits & 0x000F_FFFF_FFFF_FFFF));
            return Self::normalize(sign * (mant_f64 as f32), (lexp - 1022) - 54);
        }
        // Biased exponent 1022 => 0.5 <= mant < 1.0
        let mant_f64 = f64::from_bits((1022_u64 << 52) | (bits & 0x000F_FFFF_FFFF_FFFF));
        Self::normalize(sign * (mant_f64 as f32), raw_exp - 1022)
    }

    /// Construct `coeff * 10^exp10` without f64 underflow/overflow.
    pub fn from_power_of_10(exp10: i32, coeff: f64) -> Self {
        if coeff == 0.0 || !coeff.is_finite() {
            return Self::ZERO;
        }
        let log2_val = (exp10 as f64) * std::f64::consts::LOG2_10;
        let int_part = log2_val.floor();
        let frac_part = log2_val - int_part;
        let base = Self::from_f64(coeff * frac_part.exp2());
        Self::new(base.m, base.exp + (int_part as i32))
    }

    #[inline]
    pub fn to_f32(self) -> f32 {
        if self.m == 0.0 || self.exp < -150 {
            return 0.0;
        }
        if self.exp > 128 {
            return if self.m > 0.0 {
                f32::INFINITY
            } else {
                f32::NEG_INFINITY
            };
        }
        ldexp_f32(self.m, self.exp)
    }

    #[inline]
    pub fn to_f64(self) -> f64 {
        if self.m == 0.0 || self.exp < -1075 {
            return 0.0;
        }
        if self.exp > 1024 {
            return if self.m > 0.0 {
                f64::INFINITY
            } else {
                f64::NEG_INFINITY
            };
        }
        (self.m as f64) * (self.exp as f64).exp2()
    }

    #[inline]
    pub fn is_zero(self) -> bool {
        self.m == 0.0
    }

    #[inline]
    pub fn abs(self) -> Self {
        Self {
            m: self.m.abs(),
            exp: self.exp,
        }
    }

    #[inline]
    pub fn neg(self) -> Self {
        Self {
            m: -self.m,
            exp: self.exp,
        }
    }

    #[inline]
    pub fn scale_2(self, k: i32) -> Self {
        if self.m == 0.0 {
            Self::ZERO
        } else {
            Self {
                m: self.m,
                exp: self.exp + k,
            }
        }
    }

    #[inline]
    pub fn mul(self, rhs: Self) -> Self {
        if self.m == 0.0 || rhs.m == 0.0 {
            return Self::ZERO;
        }
        let exp = self.exp.saturating_add(rhs.exp);
        if exp < MIN_FINITE_EXP {
            return Self::ZERO;
        }
        Self::normalize(self.m * rhs.m, exp)
    }

    #[inline]
    pub fn div(self, rhs: Self) -> Self {
        if self.m == 0.0 || rhs.m == 0.0 {
            return Self::ZERO;
        }
        Self::normalize(self.m / rhs.m, self.exp - rhs.exp)
    }

    #[inline]
    pub fn add(self, rhs: Self) -> Self {
        if self.m == 0.0 {
            return rhs;
        }
        if rhs.m == 0.0 {
            return self;
        }
        let diff = self.exp - rhs.exp;
        if diff >= 0 {
            if diff > 25 {
                return self;
            }
            Self::normalize(self.m + ldexp_f32(rhs.m, -diff), self.exp)
        } else {
            if -diff > 25 {
                return rhs;
            }
            Self::normalize(rhs.m + ldexp_f32(self.m, diff), rhs.exp)
        }
    }

    #[inline]
    pub fn sub(self, rhs: Self) -> Self {
        self.add(rhs.neg())
    }

    #[inline]
    pub fn sqrt(self) -> Self {
        if self.m <= 0.0 {
            return Self::ZERO;
        }
        if (self.exp & 1) == 0 {
            Self::normalize(self.m.sqrt(), self.exp >> 1)
        } else {
            Self::normalize((self.m * 2.0).sqrt(), (self.exp - 1) >> 1)
        }
    }

    #[inline]
    pub fn lt(self, rhs: Self) -> bool {
        self.cmp_total(rhs) == std::cmp::Ordering::Less
    }

    #[inline]
    pub fn le(self, rhs: Self) -> bool {
        self.cmp_total(rhs) != std::cmp::Ordering::Greater
    }

    #[inline]
    pub fn min(self, rhs: Self) -> Self {
        if self.le(rhs) {
            self
        } else {
            rhs
        }
    }

    #[inline]
    pub fn max(self, rhs: Self) -> Self {
        if self.le(rhs) {
            rhs
        } else {
            self
        }
    }

    #[inline]
    pub fn cmp_total(self, rhs: Self) -> std::cmp::Ordering {
        let sa = if self.m > 0.0 {
            1
        } else if self.m < 0.0 {
            -1
        } else {
            0
        };
        let sb = if rhs.m > 0.0 {
            1
        } else if rhs.m < 0.0 {
            -1
        } else {
            0
        };
        if sa != sb {
            return sa.cmp(&sb);
        }
        if sa == 0 {
            return std::cmp::Ordering::Equal;
        }
        if self.exp != rhs.exp {
            let ord = self.exp.cmp(&rhs.exp);
            return if sa > 0 { ord } else { ord.reverse() };
        }
        self.m.total_cmp(&rhs.m)
    }

    #[inline]
    pub fn log2(self) -> f64 {
        if self.m <= 0.0 {
            return f64::NEG_INFINITY;
        }
        (self.m as f64).log2() + (self.exp as f64)
    }
}

/// Fast exact `x * 2^shift` for `f32` when `|shift| <= 126` (used inside FloatExp/ComplexExp).
#[inline]
pub fn ldexp_f32(x: f32, shift: i32) -> f32 {
    if x == 0.0 || shift < -149 {
        return 0.0;
    }
    if shift > 127 {
        return if x > 0.0 {
            f32::INFINITY
        } else {
            f32::NEG_INFINITY
        };
    }
    // Split if needed so the power-of-two multiplier is always a normal f32.
    if shift < -126 {
        let p1 = f32::from_bits(((127 - 126) as u32) << 23); // 2^-126
        let p2 = f32::from_bits(((127 + (shift + 126)) as u32) << 23);
        return x * p1 * p2;
    }
    let scale = f32::from_bits(((127 + shift) as u32) << 23);
    x * scale
}

/// Shared-exponent extended-range complex number: (re + i * im) * 2^exp.
///
/// Normalized invariant:
/// - Zero is canonically (0.0, 0.0, 0).
/// - Non-zero values satisfy 0.5 <= max(|re|, |im|) < 1.0.
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct ComplexExp {
    pub re: f32,
    pub im: f32,
    pub exp: i32,
}

#[allow(clippy::should_implement_trait)]
impl ComplexExp {
    pub const ZERO: Self = Self {
        re: 0.0,
        im: 0.0,
        exp: 0,
    };
    pub const ONE: Self = Self {
        re: 0.5,
        im: 0.0,
        exp: 1,
    };

    #[inline]
    pub fn normalize(re: f32, im: f32, exp: i32) -> Self {
        let max_c = re.abs().max(im.abs());
        if max_c == 0.0 || !max_c.is_finite() {
            return Self::ZERO;
        }
        let fe = FloatExp::normalize(max_c, 0);
        let shift = -fe.exp;
        Self {
            re: ldexp_f32(re, shift),
            im: ldexp_f32(im, shift),
            exp: exp + fe.exp,
        }
    }

    #[inline]
    pub fn from_f32(re: f32, im: f32) -> Self {
        Self::normalize(re, im, 0)
    }

    #[inline]
    pub fn from_float_exps(re: FloatExp, im: FloatExp) -> Self {
        if re.is_zero() && im.is_zero() {
            return Self::ZERO;
        }
        if re.is_zero() {
            return Self {
                re: 0.0,
                im: im.m,
                exp: im.exp,
            };
        }
        if im.is_zero() {
            return Self {
                re: re.m,
                im: 0.0,
                exp: re.exp,
            };
        }
        if re.exp >= im.exp {
            let diff = re.exp - im.exp;
            let im_s = if diff > 25 {
                0.0
            } else {
                ldexp_f32(im.m, -diff)
            };
            Self {
                re: re.m,
                im: im_s,
                exp: re.exp,
            }
        } else {
            let diff = im.exp - re.exp;
            let re_s = if diff > 25 {
                0.0
            } else {
                ldexp_f32(re.m, -diff)
            };
            Self {
                re: re_s,
                im: im.m,
                exp: im.exp,
            }
        }
    }

    #[inline]
    pub fn to_layout(self) -> LayoutComplexExp {
        LayoutComplexExp {
            re: self.re,
            im: self.im,
            exp: self.exp,
            pad: 0,
        }
    }

    #[inline]
    pub fn is_zero(self) -> bool {
        self.re == 0.0 && self.im == 0.0
    }

    #[inline]
    pub fn scale_2(self, k: i32) -> Self {
        if self.is_zero() {
            Self::ZERO
        } else {
            Self {
                re: self.re,
                im: self.im,
                exp: self.exp + k,
            }
        }
    }

    #[inline]
    pub fn add(self, rhs: Self) -> Self {
        if self.is_zero() {
            return rhs;
        }
        if rhs.is_zero() {
            return self;
        }
        let diff = self.exp - rhs.exp;
        if diff >= 0 {
            if diff > 25 {
                return self;
            }
            let s = ldexp_f32(1.0, -diff);
            Self::normalize(self.re + rhs.re * s, self.im + rhs.im * s, self.exp)
        } else {
            if -diff > 25 {
                return rhs;
            }
            let s = ldexp_f32(1.0, diff);
            Self::normalize(rhs.re + self.re * s, rhs.im + self.im * s, rhs.exp)
        }
    }

    #[inline]
    pub fn sub(self, rhs: Self) -> Self {
        self.add(Self {
            re: -rhs.re,
            im: -rhs.im,
            exp: rhs.exp,
        })
    }

    #[inline]
    pub fn mul(self, rhs: Self) -> Self {
        if self.is_zero() || rhs.is_zero() {
            return Self::ZERO;
        }
        let exp = self.exp.saturating_add(rhs.exp);
        if exp < MIN_FINITE_EXP {
            return Self::ZERO;
        }
        let re = self.re * rhs.re - self.im * rhs.im;
        let im = self.re * rhs.im + self.im * rhs.re;
        Self::normalize(re, im, exp)
    }

    #[inline]
    pub fn sq(self) -> Self {
        if self.is_zero() {
            return Self::ZERO;
        }
        let exp = self.exp.saturating_add(self.exp);
        if exp < MIN_FINITE_EXP {
            return Self::ZERO;
        }
        let re = self.re * self.re - self.im * self.im;
        let im = 2.0 * self.re * self.im;
        Self::normalize(re, im, exp)
    }

    #[inline]
    pub fn norm_sq(self) -> FloatExp {
        if self.is_zero() {
            return FloatExp::ZERO;
        }
        let exp = self.exp.saturating_add(self.exp);
        if exp < MIN_FINITE_EXP {
            return FloatExp::ZERO;
        }
        FloatExp::normalize(self.re * self.re + self.im * self.im, exp)
    }

    #[inline]
    pub fn abs(self) -> FloatExp {
        if self.is_zero() {
            return FloatExp::ZERO;
        }
        FloatExp::normalize((self.re * self.re + self.im * self.im).sqrt(), self.exp)
    }

    #[inline]
    pub fn to_f32_pair(self) -> (f32, f32) {
        if self.is_zero() || self.exp < -150 {
            return (0.0, 0.0);
        }
        (ldexp_f32(self.re, self.exp), ldexp_f32(self.im, self.exp))
    }
}
