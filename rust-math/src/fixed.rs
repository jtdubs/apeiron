use crate::float_exp::FloatExp;

/// Dynamic-precision signed binary fixed-point number in `Q32.(32 * frac_limbs)` format.
///
/// Layout:
/// - `limbs.len() == frac_limbs + 1` (with `frac_limbs >= 1`).
/// - `limbs[frac_limbs]` is the unsigned 32-bit integer part (`0 .. 2^32 - 1`).
/// - `limbs[0..frac_limbs]` are little-endian fractional limbs (`limbs[frac_limbs - 1]` is `2^-32`).
/// - Sign-magnitude representation (`neg == false` for zero).
///
/// Designed for Mandelbrot/Julia orbits where `|Z_n| < 16` before escape, giving
/// zero inner-loop heap allocations and dynamic precision scaled directly to zoom depth.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Fixed {
    pub neg: bool,
    pub limbs: Vec<u32>,
}

/// Compute the number of 32-bit fractional limbs required for a given zoom scale.
/// Adds at least 64 guard bits beyond `-log2(zoom)`.
pub fn frac_limbs_for_zoom(zoom: FloatExp) -> usize {
    let neg_log2 = if zoom.is_zero() {
        64.0
    } else {
        (-zoom.log2()).max(0.0)
    };
    let bits = (neg_log2.ceil() as usize) + 64;
    bits.div_ceil(32).max(2)
}

impl Fixed {
    #[inline]
    pub fn zero(frac_limbs: usize) -> Self {
        debug_assert!(frac_limbs >= 1);
        Self {
            neg: false,
            limbs: vec![0; frac_limbs + 1],
        }
    }

    #[inline]
    pub fn frac_limbs(&self) -> usize {
        self.limbs.len() - 1
    }

    #[inline]
    pub fn is_zero(&self) -> bool {
        self.limbs.iter().all(|&w| w == 0)
    }

    #[inline]
    pub fn set_zero(&mut self) {
        self.neg = false;
        self.limbs.fill(0);
    }

    #[inline]
    pub fn copy_from(&mut self, other: &Self) {
        debug_assert_eq!(self.limbs.len(), other.limbs.len());
        self.neg = other.neg;
        self.limbs.copy_from_slice(&other.limbs);
    }

    /// Approximate `f64` value (accurate to ~53 bits; used for fast escape checks).
    #[inline]
    pub fn to_f64_approx(&self) -> f64 {
        let k = self.frac_limbs();
        let int_part = self.limbs[k] as f64;
        let frac_hi = (self.limbs[k - 1] as f64) * 2.328_306_436_538_696_3e-10; // 2^-32
        let frac_lo = if k >= 2 {
            (self.limbs[k - 2] as f64) * 5.421_010_862_427_522e-20 // 2^-64
        } else {
            0.0
        };
        let v = int_part + frac_hi + frac_lo;
        if self.neg {
            -v
        } else {
            v
        }
    }

    /// Exact conversion to `FloatExp` (`m * 2^exp`, `0.5 <= |m| < 1.0`).
    /// Works even when the value is `1e-1000` (far below `f64` underflow).
    pub fn to_float_exp(&self) -> FloatExp {
        let k = self.frac_limbs();
        let mut top = self.limbs.len();
        while top > 0 && self.limbs[top - 1] == 0 {
            top -= 1;
        }
        if top == 0 {
            return FloatExp::ZERO;
        }
        let idx = top - 1;
        let hi = self.limbs[idx];
        let lz = hi.leading_zeros();
        let lo = if idx > 0 { self.limbs[idx - 1] } else { 0 };
        let combined: u32 = if lz == 0 {
            hi
        } else {
            (hi << lz) | (lo >> (32 - lz))
        };
        // `combined` is in [2^31, 2^32), so dividing by 2^32 yields [0.5, 1.0).
        let mant = (combined as f64 / 4_294_967_296.0) as f32;
        let signed_mant = if self.neg { -mant } else { mant };
        let exp = (idx as i32 - k as i32 + 1) * 32 - (lz as i32);
        FloatExp::normalize(signed_mant, exp)
    }

    /// Exact conversion to `(mantissa, exp)` with full 53-bit `f64` mantissa precision:
    /// `value ≈ mantissa * 2^exp`, normalized so `0.5 <= |mantissa| < 1.0` (or `(0.0, 0)` for zero).
    ///
    /// Extracts the top 64 bits across up to 3 limbs so values far below `f64` underflow
    /// (e.g., `1e-1000`) retain full 53-bit accuracy without truncation.
    pub fn to_f64_exp(&self) -> (f64, i32) {
        let k = self.frac_limbs();
        let mut top = self.limbs.len();
        while top > 0 && self.limbs[top - 1] == 0 {
            top -= 1;
        }
        if top == 0 {
            return (0.0, 0);
        }
        let idx = top - 1;
        let w0 = self.limbs[idx];
        let lz = w0.leading_zeros();
        let w1 = if idx > 0 { self.limbs[idx - 1] } else { 0 };
        let w2 = if idx > 1 { self.limbs[idx - 2] } else { 0 };

        let top64: u64 = if lz == 0 {
            ((w0 as u64) << 32) | (w1 as u64)
        } else {
            ((w0 as u64) << (32 + lz)) | ((w1 as u64) << lz) | ((w2 as u64) >> (32 - lz))
        };

        // `top64` is in [2^63, 2^64). Multiplying by exact 2^-64 yields [0.5, 1.0] (rounding to
        // 1.0 only when top64 rounds up to 2^64, which we re-normalize to 0.5 * 2^(exp + 1)).
        const TWO_POW_NEG_64: f64 = 1.0 / 18_446_744_073_709_551_616.0;
        let mut mant = (top64 as f64) * TWO_POW_NEG_64;
        let mut exp = (idx as i32 - k as i32 + 1) * 32 - (lz as i32);
        if mant >= 1.0 {
            mant *= 0.5;
            exp += 1;
        }
        if self.neg {
            (-mant, exp)
        } else {
            (mant, exp)
        }
    }

    /// Construct a `Fixed` from a `FloatExp` (`m * 2^exp`).
    pub fn from_float_exp(fe: FloatExp, frac_limbs: usize) -> Self {
        let mut out = Self::zero(frac_limbs);
        if fe.is_zero() {
            return out;
        }
        let neg = fe.m < 0.0;
        let abs_m = fe.m.abs() as f64;
        // Scale mantissa (in [0.5, 1.0)) to a 32-bit integer in [2^31, 2^32).
        // Value = mant_u32 * 2^(fe.exp - 32).
        let mant_u32 = (abs_m * 4_294_967_296.0).round().min(4_294_967_295.0) as u64;
        // Bit 0 of `limbs[0]` represents 2^(-32 * frac_limbs).
        // So `mant_u32` starts at bit position `bit_pos = fe.exp - 32 + 32 * frac_limbs`.
        let bit_pos = (fe.exp as i64) - 32 + 32 * (frac_limbs as i64);
        let total_bits = 32 * ((frac_limbs + 1) as i64);

        if bit_pos >= total_bits {
            // Overflow integer limb; saturate.
            out.limbs.fill(u32::MAX);
            out.neg = neg;
            return out;
        }
        if bit_pos + 32 <= 0 {
            // Underflow below LSB -> zero.
            return out;
        }

        if bit_pos >= 0 {
            let limb_idx = (bit_pos / 32) as usize;
            let bit_shift = (bit_pos % 32) as u32;
            let lo_part = (mant_u32 << bit_shift) as u32;
            let hi_part = (mant_u32 >> (32 - bit_shift)) as u32;
            if limb_idx < out.limbs.len() {
                out.limbs[limb_idx] = lo_part;
            }
            if bit_shift > 0 && limb_idx + 1 < out.limbs.len() {
                out.limbs[limb_idx + 1] = hi_part;
            }
        } else {
            // Partially overlaps limb 0.
            let right_shift = (-bit_pos) as u32;
            out.limbs[0] = (mant_u32 >> right_shift) as u32;
        }

        out.neg = neg && !out.is_zero();
        out
    }

    pub fn from_f64(val: f64, frac_limbs: usize) -> Self {
        Self::from_f64_exp(val, 0, frac_limbs)
    }

    /// Construct a `Fixed` from `val * 2^extra_exp`, preserving all 53 bits of `f64` mantissa.
    pub fn from_f64_exp(val: f64, extra_exp: i32, frac_limbs: usize) -> Self {
        let mut out = Self::zero(frac_limbs);
        if val == 0.0 || !val.is_finite() {
            return out;
        }
        let neg = val < 0.0;
        let abs = val.abs();
        let bits = abs.to_bits();
        let raw_exp = ((bits >> 52) & 0x7FF) as i32;
        let (sig, exp_lsb): (u64, i64) = if raw_exp == 0 {
            (bits & 0x000F_FFFF_FFFF_FFFF, -1074_i64 + (extra_exp as i64))
        } else {
            (
                (1_u64 << 52) | (bits & 0x000F_FFFF_FFFF_FFFF),
                (raw_exp - 1023 - 52) as i64 + (extra_exp as i64),
            )
        };
        // Value = sig * 2^exp_lsb. Bit 0 of limbs[0] is 2^(-32 * frac_limbs).
        let bit_pos = exp_lsb + 32 * (frac_limbs as i64);
        let total_bits = 32 * ((frac_limbs + 1) as i64);
        if bit_pos >= total_bits {
            out.limbs.fill(u32::MAX);
            out.neg = neg;
            return out;
        }
        if bit_pos + 64 <= 0 {
            return out;
        }
        if bit_pos >= 0 {
            let limb_idx = (bit_pos / 32) as usize;
            let shift = (bit_pos % 32) as u32;
            let shifted_lo = sig << shift;
            let w0 = shifted_lo as u32;
            let w1 = (shifted_lo >> 32) as u32;
            let w2 = if shift > 0 {
                (sig >> (64 - shift)) as u32
            } else {
                0
            };
            if limb_idx < out.limbs.len() {
                out.limbs[limb_idx] = w0;
            }
            if limb_idx + 1 < out.limbs.len() {
                out.limbs[limb_idx + 1] = w1;
            }
            if limb_idx + 2 < out.limbs.len() {
                out.limbs[limb_idx + 2] = w2;
            }
        } else {
            let rshift = (-bit_pos) as u32;
            let shifted = sig >> rshift;
            out.limbs[0] = shifted as u32;
            if out.limbs.len() > 1 {
                out.limbs[1] = (shifted >> 32) as u32;
            }
        }
        out.neg = neg && !out.is_zero();
        out
    }

    /// Parse an arbitrary-precision decimal string (e.g. `"-0.743643887037..."` or `"1.5e-50"`)
    /// into a `Fixed` with `frac_limbs` 32-bit fractional limbs.
    pub fn from_decimal_str(s: &str, frac_limbs: usize) -> Result<Self, String> {
        let trimmed = s.trim();
        if trimmed.is_empty() {
            return Err("empty decimal string".to_string());
        }
        let (neg, rest) = if let Some(r) = trimmed.strip_prefix('-') {
            (true, r)
        } else if let Some(r) = trimmed.strip_prefix('+') {
            (false, r)
        } else {
            (false, trimmed)
        };

        let (mant_str, exp10): (&str, i32) = if let Some(pos) = rest.find(['e', 'E']) {
            let e = rest[pos + 1..]
                .parse::<i32>()
                .map_err(|_| format!("invalid exponent in '{s}'"))?;
            (&rest[..pos], e)
        } else {
            (rest, 0)
        };

        let (int_raw, frac_raw) = if let Some(dot) = mant_str.find('.') {
            (&mant_str[..dot], &mant_str[dot + 1..])
        } else {
            (mant_str, "")
        };

        if !int_raw.bytes().all(|b| b.is_ascii_digit())
            || !frac_raw.bytes().all(|b| b.is_ascii_digit())
            || (int_raw.is_empty() && frac_raw.is_empty())
        {
            return Err(format!("invalid decimal string '{s}'"));
        }

        // Combine digits and shift decimal point according to `exp10`.
        let mut all_digits: Vec<u8> = Vec::with_capacity(int_raw.len() + frac_raw.len());
        all_digits.extend(int_raw.bytes().map(|b| b - b'0'));
        all_digits.extend(frac_raw.bytes().map(|b| b - b'0'));
        let dot_pos = (int_raw.len() as i64) + (exp10 as i64);

        let mut int_part: u64 = 0;
        let mut frac_digits: Vec<u8> = Vec::new();

        if dot_pos <= 0 {
            let leading_zeros = (-dot_pos) as usize;
            // Only keep enough fractional decimal digits to exceed 32 * frac_limbs bits.
            let max_dec_digits = (frac_limbs * 10) + 16;
            if leading_zeros < max_dec_digits {
                frac_digits.resize(leading_zeros, 0);
                let take = (max_dec_digits - leading_zeros).min(all_digits.len());
                frac_digits.extend_from_slice(&all_digits[..take]);
            }
        } else {
            let dp = dot_pos as usize;
            for i in 0..dp {
                let d = if i < all_digits.len() {
                    all_digits[i] as u64
                } else {
                    0
                };
                int_part = int_part.saturating_mul(10).saturating_add(d);
            }
            if dp < all_digits.len() {
                let max_dec_digits = (frac_limbs * 10) + 16;
                let end = all_digits.len().min(dp + max_dec_digits);
                frac_digits.extend_from_slice(&all_digits[dp..end]);
            }
        }

        let mut out = Self::zero(frac_limbs);
        out.limbs[frac_limbs] = int_part.min(u32::MAX as u64) as u32;

        // Pack fractional decimal digits into base-10^9 chunks (big-endian: chunk 0 is most significant).
        if !frac_digits.is_empty() {
            let rem = frac_digits.len() % 9;
            if rem != 0 {
                frac_digits.resize(frac_digits.len() + (9 - rem), 0);
            }
            let num_chunks = frac_digits.len() / 9;
            let mut dec_chunks: Vec<u32> = Vec::with_capacity(num_chunks);
            for chunk in frac_digits.as_chunks::<9>().0 {
                let mut val: u32 = 0;
                for &d in chunk {
                    val = val * 10 + (d as u32);
                }
                dec_chunks.push(val);
            }

            // Repeatedly multiply fractional decimal by 2^32 to extract each binary limb from MSB to LSB.
            const BASE: u64 = 1_000_000_000;
            for limb_idx in (0..frac_limbs).rev() {
                let mut carry: u64 = 0;
                for c in dec_chunks.iter_mut().rev() {
                    let prod = ((*c as u64) << 32) + carry;
                    *c = (prod % BASE) as u32;
                    carry = prod / BASE;
                }
                out.limbs[limb_idx] = carry as u32;
            }
        }

        out.neg = neg && !out.is_zero();
        Ok(out)
    }

    /// Format this `Fixed` as a decimal string with up to `decimal_places` fractional digits
    /// (rounded to nearest).
    pub fn to_decimal_str(&self, decimal_places: usize) -> String {
        let k = self.frac_limbs();
        let mut int_part = self.limbs[k] as u64;
        if decimal_places == 0 {
            if k > 0 && (self.limbs[k - 1] & 0x8000_0000) != 0 {
                int_part += 1;
            }
            return if self.neg && int_part > 0 {
                format!("-{int_part}")
            } else {
                int_part.to_string()
            };
        }

        let mut frac = self.limbs[..k].to_vec();
        let mut digits: Vec<u8> = Vec::with_capacity(decimal_places + 1);
        const BASE: u64 = 1_000_000_000;
        let needed = decimal_places + 1;
        while digits.len() < needed {
            let mut carry: u64 = 0;
            for limb in frac.iter_mut() {
                let prod = (*limb as u64) * BASE + carry;
                *limb = prod as u32;
                carry = prod >> 32;
            }
            let chunk_str = format!("{carry:09}");
            let remaining = needed - digits.len();
            let take = remaining.min(9);
            for b in chunk_str.as_bytes()[..take].iter() {
                digits.push(b - b'0');
            }
        }

        // Round half-up using the extra guard digit.
        let round_up = digits[decimal_places] >= 5;
        digits.truncate(decimal_places);
        if round_up {
            let mut carry = 1u8;
            for d in digits.iter_mut().rev() {
                let sum = *d + carry;
                if sum >= 10 {
                    *d = 0;
                    carry = 1;
                } else {
                    *d = sum;
                    carry = 0;
                    break;
                }
            }
            if carry > 0 {
                int_part += 1;
            }
        }

        // Trim trailing zeros, keeping at least one digit after the decimal point.
        while digits.len() > 1 && *digits.last().unwrap() == 0 {
            digits.pop();
        }

        let all_zero = int_part == 0 && digits.iter().all(|&d| d == 0);
        let mut s = String::with_capacity(digits.len() + 16);
        if self.neg && !all_zero {
            s.push('-');
        }
        s.push_str(&int_part.to_string());
        s.push('.');
        for d in digits {
            s.push((b'0' + d) as char);
        }
        s
    }

    /// Multiply by 2 in-place (shift left by 1 bit).
    #[inline]
    pub fn shl1_in_place(&mut self) {
        let mut carry = 0u32;
        for limb in &mut self.limbs {
            let next_carry = *limb >> 31;
            *limb = (*limb << 1) | carry;
            carry = next_carry;
        }
    }

    /// Compare magnitudes `|a|` vs `|b|`.
    #[inline]
    fn cmp_mag(a: &[u32], b: &[u32]) -> std::cmp::Ordering {
        debug_assert_eq!(a.len(), b.len());
        for i in (0..a.len()).rev() {
            if a[i] != b[i] {
                return a[i].cmp(&b[i]);
            }
        }
        std::cmp::Ordering::Equal
    }

    #[inline]
    fn add_mag(a: &[u32], b: &[u32], out: &mut [u32]) {
        let mut carry: u64 = 0;
        for i in 0..a.len() {
            let sum = (a[i] as u64) + (b[i] as u64) + carry;
            out[i] = sum as u32;
            carry = sum >> 32;
        }
    }

    /// Computes `out = big - small` assuming `|big| >= |small|`.
    #[inline]
    fn sub_mag(big: &[u32], small: &[u32], out: &mut [u32]) {
        let mut borrow: i64 = 0;
        for i in 0..big.len() {
            let diff = (big[i] as i64) - (small[i] as i64) - borrow;
            if diff < 0 {
                out[i] = (diff + (1_i64 << 32)) as u32;
                borrow = 1;
            } else {
                out[i] = diff as u32;
                borrow = 0;
            }
        }
    }

    /// `out = a + b` with zero heap allocations.
    #[inline]
    pub fn add_into(a: &Self, b: &Self, out: &mut Self) {
        if a.neg == b.neg {
            Self::add_mag(&a.limbs, &b.limbs, &mut out.limbs);
            out.neg = a.neg && !out.is_zero();
        } else {
            match Self::cmp_mag(&a.limbs, &b.limbs) {
                std::cmp::Ordering::Greater => {
                    Self::sub_mag(&a.limbs, &b.limbs, &mut out.limbs);
                    out.neg = a.neg;
                }
                std::cmp::Ordering::Less => {
                    Self::sub_mag(&b.limbs, &a.limbs, &mut out.limbs);
                    out.neg = b.neg;
                }
                std::cmp::Ordering::Equal => {
                    out.set_zero();
                }
            }
        }
    }

    /// `out = a - b` with zero heap allocations.
    #[inline]
    pub fn sub_into(a: &Self, b: &Self, out: &mut Self) {
        if a.neg != b.neg {
            Self::add_mag(&a.limbs, &b.limbs, &mut out.limbs);
            out.neg = a.neg && !out.is_zero();
        } else {
            match Self::cmp_mag(&a.limbs, &b.limbs) {
                std::cmp::Ordering::Greater => {
                    Self::sub_mag(&a.limbs, &b.limbs, &mut out.limbs);
                    out.neg = a.neg;
                }
                std::cmp::Ordering::Less => {
                    Self::sub_mag(&b.limbs, &a.limbs, &mut out.limbs);
                    out.neg = !a.neg;
                }
                std::cmp::Ordering::Equal => {
                    out.set_zero();
                }
            }
        }
    }

    /// `out = a * b` using reusable `scratch` (`scratch.len() >= 2 * a.limbs.len()`).
    /// Zero heap allocations.
    #[inline]
    pub fn mul_into(a: &Self, b: &Self, out: &mut Self, scratch: &mut [u32]) {
        let n = a.limbs.len();
        let k = n - 1;
        debug_assert_eq!(b.limbs.len(), n);
        debug_assert_eq!(out.limbs.len(), n);
        debug_assert!(scratch.len() >= 2 * n);

        scratch[..2 * n].fill(0);
        for i in 0..n {
            let ai = a.limbs[i] as u64;
            if ai == 0 {
                continue;
            }
            let mut carry: u64 = 0;
            for (j, &bj) in b.limbs.iter().enumerate() {
                let idx = i + j;
                let prod = ai * (bj as u64) + (scratch[idx] as u64) + carry;
                scratch[idx] = prod as u32;
                carry = prod >> 32;
            }
            scratch[i + n] = (scratch[i + n] as u64 + carry) as u32;
        }

        // Copy aligned limbs `[k .. k + n]` and round to nearest using bit 31 of `scratch[k - 1]`.
        out.limbs.copy_from_slice(&scratch[k..k + n]);
        if k > 0 && (scratch[k - 1] & 0x8000_0000) != 0 {
            let mut carry: u64 = 1;
            for limb in &mut out.limbs {
                let sum = (*limb as u64) + carry;
                *limb = sum as u32;
                carry = sum >> 32;
                if carry == 0 {
                    break;
                }
            }
        }
        out.neg = (a.neg ^ b.neg) && !out.is_zero();
    }

    pub fn add(&self, rhs: &Self) -> Self {
        let mut out = Self::zero(self.frac_limbs());
        Self::add_into(self, rhs, &mut out);
        out
    }

    pub fn sub(&self, rhs: &Self) -> Self {
        let mut out = Self::zero(self.frac_limbs());
        Self::sub_into(self, rhs, &mut out);
        out
    }

    pub fn mul(&self, rhs: &Self) -> Self {
        let mut out = Self::zero(self.frac_limbs());
        let mut scratch = vec![0u32; 2 * self.limbs.len()];
        Self::mul_into(self, rhs, &mut out, &mut scratch);
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn to_f64_exp_zero_and_powers_of_two() {
        let z = Fixed::zero(4);
        assert_eq!(z.to_f64_exp(), (0.0, 0));

        assert_eq!(Fixed::from_f64(1.0, 4).to_f64_exp(), (0.5, 1));
        assert_eq!(Fixed::from_f64(-1.0, 4).to_f64_exp(), (-0.5, 1));
        assert_eq!(Fixed::from_f64(0.5, 4).to_f64_exp(), (0.5, 0));
        assert_eq!(Fixed::from_f64(-0.5, 4).to_f64_exp(), (-0.5, 0));
        assert_eq!(Fixed::from_f64(0.75, 4).to_f64_exp(), (0.75, 0));
        assert_eq!(Fixed::from_f64(1.5, 4).to_f64_exp(), (0.75, 1));
        assert_eq!(Fixed::from_f64(-4.0, 4).to_f64_exp(), (-0.5, 3));
    }

    #[test]
    fn to_f64_exp_retains_53_bits_across_three_limbs() {
        let frac_limbs = 12;
        let mantissas = [
            0.618_033_988_749_894_9_f64,
            -std::f64::consts::FRAC_1_SQRT_2,
            0.999_999_999_999_999_9_f64,
            -0.500_000_000_000_000_1_f64,
        ];
        // Test every bit alignment modulo 32 so values straddle 2 and 3 limbs.
        for &m in &mantissas {
            for shift in -128..=0 {
                let fx = Fixed::from_f64_exp(m, shift, frac_limbs);
                let (got_m, got_exp) = fx.to_f64_exp();
                assert!(
                    got_m.abs() >= 0.5 && got_m.abs() < 1.0,
                    "mantissa out of [0.5, 1.0): {got_m}"
                );
                assert_eq!(got_exp, shift, "exponent mismatch for m={m}, shift={shift}");
                let ulp_err = (got_m - m).abs();
                assert!(
                    ulp_err <= 2.0 * f64::EPSILON,
                    "precision loss for m={m}, shift={shift}: got {got_m} (err={ulp_err:e})"
                );
            }
        }
    }

    #[test]
    fn to_f64_exp_deep_underflow_below_f64_min() {
        // 1e-100 and 2^-1500 are far below f64 subnormal underflow (~5e-324 for 2^-1500).
        let frac_limbs = 52; // 1664 fractional bits
        let m = -0.841_470_984_807_896_5_f64;
        let exp = -1500;
        let fx = Fixed::from_f64_exp(m, exp, frac_limbs);
        let (got_m, got_exp) = fx.to_f64_exp();
        assert_eq!(got_exp, exp);
        assert!(
            (got_m - m).abs() <= 2.0 * f64::EPSILON,
            "got {got_m}, expected {m}"
        );

        // Also verify decimal 1e-100
        let dec = Fixed::from_decimal_str("1e-100", 16).unwrap();
        let (dm, dexp) = dec.to_f64_exp();
        assert!((0.5..1.0).contains(&dm));
        // log2(1e-100) = -100 * log2(10) = -332.19280948873626
        let log2_val = dm.log2() + (dexp as f64);
        let expected_log2 = -100.0 * std::f64::consts::LOG2_10;
        assert!(
            (log2_val - expected_log2).abs() < 1e-12,
            "log2 mismatch: got {log2_val}, expected {expected_log2}"
        );
    }

    #[test]
    fn to_f64_exp_handles_mantissa_rounding_to_one() {
        // Top 64 bits all 1s -> rounds to 1.0 in f64 -> must re-normalize to (0.5, exp + 1).
        let mut fx = Fixed::zero(3);
        fx.limbs[2] = u32::MAX;
        fx.limbs[1] = u32::MAX;
        let (m, exp) = fx.to_f64_exp();
        assert_eq!(m, 0.5);
        assert_eq!(exp, 1);
    }
}
