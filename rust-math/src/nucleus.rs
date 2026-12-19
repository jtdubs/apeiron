use crate::fixed::Fixed;
use crate::float_exp::{ComplexExp, FloatExp};

/// Maximum number of candidate periods collected by ball-arithmetic detection.
const MAX_CANDIDATES: usize = 16;

/// Fast exact `x * 2^shift` for `f64` (used inside `FloatExp64`).
#[inline]
pub fn ldexp_f64(x: f64, shift: i32) -> f64 {
    if x == 0.0 || shift < -1075 {
        return 0.0;
    }
    if shift > 1023 {
        if shift > 2046 {
            return if x > 0.0 {
                f64::INFINITY
            } else {
                f64::NEG_INFINITY
            };
        }
        let p1 = f64::from_bits(((1023 + 1023) as u64) << 52); // 2^1023
        let p2 = f64::from_bits(((1023 + (shift - 1023)) as u64) << 52);
        return x * p1 * p2;
    }
    if shift < -1022 {
        let p1 = f64::from_bits(((1023 - 1022) as u64) << 52); // 2^-1022
        let p2 = f64::from_bits(((1023 + (shift + 1022)) as u64) << 52);
        return x * p1 * p2;
    }
    let scale = f64::from_bits(((1023 + shift) as u64) << 52);
    x * scale
}

/// Extended-exponent 64-bit scalar: `value = m * 2^exp`.
///
/// Normalized invariant:
/// - Zero is canonically `(m = 0.0, exp = 0)`.
/// - Non-zero finite values satisfy `0.5 <= |m| < 1.0`.
///
/// Used for Newton's method derivatives `dz_n/dc` and complex steps `dc = z_p / (dz_p/dc)`
/// where `|dz_p/dc| ~ 1 / zoom` can reach `10^{+1000}` without overflowing `f64` or `Fixed`.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct FloatExp64 {
    pub m: f64,
    pub exp: i32,
}

#[allow(clippy::should_implement_trait)]
impl FloatExp64 {
    pub const ZERO: Self = Self { m: 0.0, exp: 0 };
    pub const ONE: Self = Self { m: 0.5, exp: 1 };

    #[inline]
    pub fn new(m: f64, exp: i32) -> Self {
        Self::normalize(m, exp)
    }

    #[inline]
    pub fn normalize(m: f64, exp: i32) -> Self {
        if m == 0.0 || !m.is_finite() {
            return Self::ZERO;
        }
        let bits = m.to_bits();
        let sign = bits & 0x8000_0000_0000_0000;
        let raw_exp = ((bits >> 52) & 0x7FF) as i32;
        if raw_exp == 0 {
            // Subnormal f64: lift by 2^54 first so it becomes normal.
            let lifted = m * ((1_u64 << 54) as f64);
            let lbits = lifted.to_bits();
            let lexp = ((lbits >> 52) & 0x7FF) as i32;
            let norm_bits = sign | (1022_u64 << 52) | (lbits & 0x000F_FFFF_FFFF_FFFF);
            return Self {
                m: f64::from_bits(norm_bits),
                exp: exp + (lexp - 1022) - 54,
            };
        }
        let norm_bits = sign | (1022_u64 << 52) | (bits & 0x000F_FFFF_FFFF_FFFF);
        Self {
            m: f64::from_bits(norm_bits),
            exp: exp + (raw_exp - 1022),
        }
    }

    #[inline]
    pub fn from_f64(v: f64) -> Self {
        Self::normalize(v, 0)
    }

    #[inline]
    pub fn from_float_exp(fe: FloatExp) -> Self {
        Self::normalize(fe.m as f64, fe.exp)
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
        Self::normalize(self.m * rhs.m, self.exp + rhs.exp)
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
        let diff = (self.exp as i64) - (rhs.exp as i64);
        if diff >= 0 {
            if diff > 55 {
                return self;
            }
            Self::normalize(self.m + ldexp_f64(rhs.m, -(diff as i32)), self.exp)
        } else {
            if -diff > 55 {
                return rhs;
            }
            Self::normalize(rhs.m + ldexp_f64(self.m, diff as i32), rhs.exp)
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
    pub fn gt(self, rhs: Self) -> bool {
        self.cmp_total(rhs) == std::cmp::Ordering::Greater
    }

    #[inline]
    pub fn lt(self, rhs: Self) -> bool {
        self.cmp_total(rhs) == std::cmp::Ordering::Less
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
        ldexp_f64(self.m, self.exp)
    }
}

/// Extended-exponent 64-bit complex number with independent `FloatExp64` real and imaginary parts.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ComplexExp64 {
    pub re: FloatExp64,
    pub im: FloatExp64,
}

#[allow(clippy::should_implement_trait)]
impl ComplexExp64 {
    pub const ZERO: Self = Self {
        re: FloatExp64::ZERO,
        im: FloatExp64::ZERO,
    };
    pub const ONE: Self = Self {
        re: FloatExp64::ONE,
        im: FloatExp64::ZERO,
    };

    #[inline]
    pub fn from_f64(re: f64, im: f64) -> Self {
        Self {
            re: FloatExp64::from_f64(re),
            im: FloatExp64::from_f64(im),
        }
    }

    #[inline]
    pub fn from_fixed(re: &Fixed, im: &Fixed) -> Self {
        let (rm, rexp) = re.to_f64_exp();
        let (im_m, iexp) = im.to_f64_exp();
        Self {
            re: FloatExp64::normalize(rm, rexp),
            im: FloatExp64::normalize(im_m, iexp),
        }
    }

    #[inline]
    pub fn is_zero(self) -> bool {
        self.re.is_zero() && self.im.is_zero()
    }

    #[inline]
    pub fn scale_2(self, k: i32) -> Self {
        Self {
            re: self.re.scale_2(k),
            im: self.im.scale_2(k),
        }
    }

    #[inline]
    pub fn add(self, rhs: Self) -> Self {
        Self {
            re: self.re.add(rhs.re),
            im: self.im.add(rhs.im),
        }
    }

    #[inline]
    pub fn sub(self, rhs: Self) -> Self {
        Self {
            re: self.re.sub(rhs.re),
            im: self.im.sub(rhs.im),
        }
    }

    #[inline]
    pub fn mul(self, rhs: Self) -> Self {
        let re = self.re.mul(rhs.re).sub(self.im.mul(rhs.im));
        let im = self.re.mul(rhs.im).add(self.im.mul(rhs.re));
        Self { re, im }
    }

    #[inline]
    pub fn norm_sq(self) -> FloatExp64 {
        self.re.mul(self.re).add(self.im.mul(self.im))
    }

    #[inline]
    pub fn norm(self) -> FloatExp64 {
        self.norm_sq().sqrt()
    }

    #[inline]
    pub fn div(self, rhs: Self) -> Self {
        let denom = rhs.norm_sq();
        if denom.is_zero() {
            return Self::ZERO;
        }
        let num_re = self.re.mul(rhs.re).add(self.im.mul(rhs.im));
        let num_im = self.im.mul(rhs.re).sub(self.re.mul(rhs.im));
        Self {
            re: num_re.div(denom),
            im: num_im.div(denom),
        }
    }
}

/// Result of an arbitrary-precision minibrot nucleus search.
#[derive(Debug, Clone)]
pub struct NucleusSearchResult {
    pub cr: Fixed,
    pub ci: Fixed,
    pub period: u32,
    pub size: FloatExp,
    pub converged: bool,
}

/// Reusable scratch buffers for zero-allocation `Fixed` complex squaring steps.
pub(crate) struct FixedIterScratch {
    pub(crate) zx: Fixed,
    pub(crate) zy: Fixed,
    sum_xy: Fixed,
    diff_xy: Fixed,
    next_x: Fixed,
    next_y: Fixed,
    mul_scratch: Vec<u32>,
}

impl FixedIterScratch {
    pub(crate) fn new(frac_limbs: usize) -> Self {
        let total_limbs = frac_limbs + 1;
        Self {
            zx: Fixed::zero(frac_limbs),
            zy: Fixed::zero(frac_limbs),
            sum_xy: Fixed::zero(frac_limbs),
            diff_xy: Fixed::zero(frac_limbs),
            next_x: Fixed::zero(frac_limbs),
            next_y: Fixed::zero(frac_limbs),
            mul_scratch: vec![0u32; Fixed::mul_scratch_len(total_limbs)],
        }
    }

    #[inline]
    pub(crate) fn reset(&mut self) {
        self.zx.set_zero();
        self.zy.set_zero();
    }

    /// Advance `(zx, zy) <- (zx, zy)^2 + (c_r, c_i)` with zero heap allocations.
    #[inline]
    pub(crate) fn step_mandelbrot(&mut self, c_r: &Fixed, c_i: &Fixed) {
        Fixed::add_into(&self.zx, &self.zy, &mut self.sum_xy);
        Fixed::sub_into(&self.zx, &self.zy, &mut self.diff_xy);
        Fixed::mul_into(
            &self.sum_xy,
            &self.diff_xy,
            &mut self.next_x,
            &mut self.mul_scratch,
        );

        Fixed::mul_into(&self.zx, &self.zy, &mut self.next_y, &mut self.mul_scratch);
        self.next_y.shl1_in_place();

        Fixed::add_into(&self.next_x, c_r, &mut self.zx);
        Fixed::add_into(&self.next_y, c_i, &mut self.zy);
    }

    #[inline]
    pub(crate) fn escaped_radius_4(&self) -> bool {
        let xf = self.zx.to_f64_approx();
        let yf = self.zy.to_f64_approx();
        xf * xf + yf * yf > 16.0
    }
}

/// Detect candidate minibrot periods inside a disk of radius `search_radius` around `(c_r, c_i)`
/// using ball arithmetic in `Fixed` + `FloatExp`.
///
/// Starting from `z_0 = 0`, `r_0 = 0`, `R = |search_radius|`:
/// - `r_{n} = r_{n-1} * (2 * |z_{n-1}| + r_{n-1}) + R`
/// - `z_{n} = z_{n-1}^2 + c`
///
/// If `|z_n| < r_n`, the origin lies inside the conservative ball `B(z_n, r_n)`, so period `n`
/// is recorded as a candidate. Stops when `|z_n| > 4`, `r_n > 4`, `n > max_iter`, or
/// `MAX_CANDIDATES` candidates have been found.
pub fn detect_candidate_periods(
    c_r: &Fixed,
    c_i: &Fixed,
    search_radius: FloatExp,
    max_iter: u32,
) -> Vec<u32> {
    let mut candidates = Vec::new();
    let cap_r = search_radius.abs();
    if cap_r.is_zero() || max_iter == 0 {
        return candidates;
    }

    let frac_limbs = c_r.frac_limbs();
    let mut iter = FixedIterScratch::new(frac_limbs);
    let mut r = FloatExp::ZERO;
    let mut z_abs = FloatExp::ZERO;
    let four = FloatExp::from_f32(4.0);

    for n in 1..=max_iter {
        let r_next = r.mul(z_abs.scale_2(1).add(r)).add(cap_r);
        iter.step_mandelbrot(c_r, c_i);

        let z_fe = ComplexExp::from_float_exps(iter.zx.to_float_exp(), iter.zy.to_float_exp());
        let z_abs_next = z_fe.abs();

        if four.lt(z_abs_next) {
            break;
        }

        if z_abs_next.lt(r_next) {
            candidates.push(n);
            if candidates.len() >= MAX_CANDIDATES {
                break;
            }
        }

        if four.lt(r_next) {
            break;
        }

        r = r_next;
        z_abs = z_abs_next;
    }

    candidates
}

/// Verify that `period` is the primitive (smallest) period of `(c_r, c_i)`, rejecting any
/// multiple of a smaller divisor `d | period` (`1 <= d < period`) where `z_d(c) = 0`.
fn is_primitive_period(
    c_r: &Fixed,
    c_i: &Fixed,
    period: u32,
    eps_exp: i32,
    scratch: &mut FixedIterScratch,
) -> bool {
    if period <= 1 {
        return period == 1;
    }

    scratch.reset();
    let mut dz = ComplexExp64::ZERO;
    let divisor_tol_exp = eps_exp + 12;

    for n in 1..period {
        let z_fe = ComplexExp64::from_fixed(&scratch.zx, &scratch.zy);
        dz = z_fe.mul(dz).scale_2(1).add(ComplexExp64::ONE);
        scratch.step_mandelbrot(c_r, c_i);

        if scratch.escaped_radius_4() {
            return false;
        }

        if period.is_multiple_of(n) {
            let z_n = ComplexExp64::from_fixed(&scratch.zx, &scratch.zy);
            if z_n.is_zero() {
                return false;
            }
            if !dz.is_zero() {
                // Compare the implied Newton step `|z_n / dz_n|` against the Fixed precision
                // tolerance rather than a hardcoded absolute threshold on `|z_n|`, so deep
                // period-doubling satellites (where `|z_d| ~ sqrt(size)`) are never falsely
                // rejected while exact multiples (where `|z_d / dz_d| ~ 0`) are always caught.
                let step_n = z_n.div(dz).norm();
                if step_n.is_zero() || step_n.exp <= divisor_tol_exp {
                    return false;
                }
            }
        }
    }

    true
}

/// Estimate the linear renormalization size of a period-`period` minibrot at its nucleus
/// `(c_r, c_i)`: `r_size = 1 / |b * l|`, where `b = prod_{n=1}^{p-1} (2 * z_n)` (`b = 1` for
/// `p = 1`) and `l = dz_p / dc`, evaluated in `ComplexExp64` to avoid `f64` overflow/underflow.
fn estimate_minibrot_size(
    c_r: &Fixed,
    c_i: &Fixed,
    period: u32,
    scratch: &mut FixedIterScratch,
) -> FloatExp {
    if period == 0 {
        return FloatExp::ZERO;
    }

    scratch.reset();
    let mut dz = ComplexExp64::ZERO;
    let mut b = ComplexExp64::ONE;

    for n in 0..period {
        let z_fe = ComplexExp64::from_fixed(&scratch.zx, &scratch.zy);
        if n >= 1 {
            b = b.mul(z_fe.scale_2(1));
        }
        dz = z_fe.mul(dz).scale_2(1).add(ComplexExp64::ONE);
        scratch.step_mandelbrot(c_r, c_i);
        if scratch.escaped_radius_4() {
            return FloatExp::ZERO;
        }
    }

    let denom = b.norm().mul(dz.norm());
    if denom.is_zero() || !denom.m.is_finite() {
        return FloatExp::ZERO;
    }
    let r = FloatExp64::ONE.div(denom);
    if r.is_zero() || !r.m.is_finite() {
        return FloatExp::ZERO;
    }
    FloatExp::new(r.m as f32, r.exp)
}

/// Run Newton's method `c <- c - z_p(c) / (dz_p/dc)` in-place on `(cur_cr, cur_ci)` for a fixed
/// candidate `period`. Returns `(converged, steps_taken)`.
#[allow(clippy::too_many_arguments)]
fn run_newton_for_period(
    cur_cr: &mut Fixed,
    cur_ci: &mut Fixed,
    next_cr: &mut Fixed,
    next_ci: &mut Fixed,
    period: u32,
    max_newton_steps: usize,
    eps_exp: i32,
    scratch: &mut FixedIterScratch,
) -> (bool, usize) {
    let frac_limbs = cur_cr.frac_limbs();

    for step in 0..max_newton_steps {
        scratch.reset();
        let mut dz = ComplexExp64::ZERO;
        let mut escaped = false;

        for _ in 0..period {
            let z_fe = ComplexExp64::from_fixed(&scratch.zx, &scratch.zy);
            dz = z_fe.mul(dz).scale_2(1).add(ComplexExp64::ONE);
            scratch.step_mandelbrot(cur_cr, cur_ci);
            if scratch.escaped_radius_4() {
                escaped = true;
                break;
            }
        }

        if escaped || dz.is_zero() {
            return (false, step + 1);
        }

        let z_p = ComplexExp64::from_fixed(&scratch.zx, &scratch.zy);
        let dc = z_p.div(dz);
        let dc_norm = dc.norm();
        let z_p_norm = z_p.norm();

        let dc_r = Fixed::from_f64_exp(dc.re.m, dc.re.exp, frac_limbs);
        let dc_i = Fixed::from_f64_exp(dc.im.m, dc.im.exp, frac_limbs);

        Fixed::sub_into(cur_cr, &dc_r, next_cr);
        Fixed::sub_into(cur_ci, &dc_i, next_ci);
        cur_cr.copy_from(next_cr);
        cur_ci.copy_from(next_ci);

        let step_tiny =
            dc_norm.is_zero() || dc_norm.exp <= eps_exp || (dc_r.is_zero() && dc_i.is_zero());
        let residual_small = z_p_norm.is_zero() || z_p_norm.exp <= -10;

        if step_tiny && residual_small {
            return (true, step + 1);
        }

        // Abort early if Newton wanders outside the Mandelbrot disk.
        if cur_cr.to_f64_approx().abs() > 4.0 || cur_ci.to_f64_approx().abs() > 4.0 {
            return (false, step + 1);
        }
    }

    (false, max_newton_steps)
}

/// Refine a known period-`period` minibrot nucleus `(c_r, c_i)` to the full `Fixed` precision of
/// `c_r`/`c_i` (typically allocated at `frac_limbs_for_zoom(target_zoom) + 1`) via Newton's method,
/// without redoing ball-arithmetic period detection.
pub fn refine_minibrot_nucleus(c_r: &Fixed, c_i: &Fixed, period: u32) -> NucleusSearchResult {
    if period == 0 {
        return NucleusSearchResult {
            cr: c_r.clone(),
            ci: c_i.clone(),
            period: 0,
            size: FloatExp::ZERO,
            converged: false,
        };
    }

    let frac_limbs = c_r.frac_limbs();
    let eps_exp = -(32 * (frac_limbs as i32) - 16);
    let max_newton_steps = (frac_limbs * 2).clamp(48, 128);

    let mut scratch = FixedIterScratch::new(frac_limbs);
    let mut cur_cr = c_r.clone();
    let mut cur_ci = c_i.clone();
    let mut next_cr = Fixed::zero(frac_limbs);
    let mut next_ci = Fixed::zero(frac_limbs);

    let (converged, _) = run_newton_for_period(
        &mut cur_cr,
        &mut cur_ci,
        &mut next_cr,
        &mut next_ci,
        period,
        max_newton_steps,
        eps_exp,
        &mut scratch,
    );

    if !converged || !is_primitive_period(&cur_cr, &cur_ci, period, eps_exp, &mut scratch) {
        return NucleusSearchResult {
            cr: c_r.clone(),
            ci: c_i.clone(),
            period: 0,
            size: FloatExp::ZERO,
            converged: false,
        };
    }

    let size = estimate_minibrot_size(&cur_cr, &cur_ci, period, &mut scratch);
    NucleusSearchResult {
        cr: cur_cr,
        ci: cur_ci,
        period,
        size,
        converged: true,
    }
}

/// Find the nearest Mandelbrot minibrot nucleus within `2 * search_radius` of `(c_r, c_i)`.
///
/// Uses ball-arithmetic period detection followed by hybrid arbitrary-precision `Fixed` +
/// `ComplexExp64` Newton's method (`c <- c - z_p(c) / (dz_p/dc)`).
pub fn find_minibrot_nucleus(
    c_r: &Fixed,
    c_i: &Fixed,
    search_radius: FloatExp,
    max_iter: u32,
) -> NucleusSearchResult {
    let candidates = detect_candidate_periods(c_r, c_i, search_radius, max_iter);
    if candidates.is_empty() {
        return NucleusSearchResult {
            cr: c_r.clone(),
            ci: c_i.clone(),
            period: 0,
            size: FloatExp::ZERO,
            converged: false,
        };
    }

    let frac_limbs = c_r.frac_limbs();
    let eps_exp = -(32 * (frac_limbs as i32) - 16);
    let max_newton_steps = (frac_limbs * 2).clamp(48, 128);
    let max_drift = FloatExp64::from_float_exp(search_radius.abs()).scale_2(1);

    let mut scratch = FixedIterScratch::new(frac_limbs);
    let mut cur_cr = Fixed::zero(frac_limbs);
    let mut cur_ci = Fixed::zero(frac_limbs);
    let mut next_cr = Fixed::zero(frac_limbs);
    let mut next_ci = Fixed::zero(frac_limbs);
    let mut diff_r = Fixed::zero(frac_limbs);
    let mut diff_i = Fixed::zero(frac_limbs);

    for &period in &candidates {
        cur_cr.copy_from(c_r);
        cur_ci.copy_from(c_i);

        let (converged, _) = run_newton_for_period(
            &mut cur_cr,
            &mut cur_ci,
            &mut next_cr,
            &mut next_ci,
            period,
            max_newton_steps,
            eps_exp,
            &mut scratch,
        );

        if !converged {
            continue;
        }

        // Reject if Newton drifted beyond `2 * search_radius` from the starting viewport center.
        Fixed::sub_into(&cur_cr, c_r, &mut diff_r);
        Fixed::sub_into(&cur_ci, c_i, &mut diff_i);
        let drift = ComplexExp64::from_fixed(&diff_r, &diff_i).norm();
        if drift.gt(max_drift) {
            continue;
        }

        // Verify primitive period so multiples (e.g. P=4 on a P=2 nucleus) are rejected.
        if !is_primitive_period(&cur_cr, &cur_ci, period, eps_exp, &mut scratch) {
            continue;
        }

        let size = estimate_minibrot_size(&cur_cr, &cur_ci, period, &mut scratch);
        return NucleusSearchResult {
            cr: cur_cr,
            ci: cur_ci,
            period,
            size,
            converged: true,
        };
    }

    NucleusSearchResult {
        cr: c_r.clone(),
        ci: c_i.clone(),
        period: 0,
        size: FloatExp::ZERO,
        converged: false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fixed::frac_limbs_for_zoom;

    /// Helper: evaluate `|z_p(c)|` in `Fixed` and return its `FloatExp64` norm.
    fn eval_z_p_norm(c_r: &Fixed, c_i: &Fixed, p: u32) -> FloatExp64 {
        let mut scratch = FixedIterScratch::new(c_r.frac_limbs());
        for _ in 0..p {
            scratch.step_mandelbrot(c_r, c_i);
        }
        ComplexExp64::from_fixed(&scratch.zx, &scratch.zy).norm()
    }

    #[test]
    fn float_exp64_and_complex_exp64_arithmetic() {
        let a = FloatExp64::from_f64(3.0);
        let b = FloatExp64::from_f64(-1.5);
        assert!((a.add(b).to_f64() - 1.5).abs() < 1e-15);
        assert!((a.sub(b).to_f64() - 4.5).abs() < 1e-15);
        assert!((a.mul(b).to_f64() - (-4.5)).abs() < 1e-15);
        assert!((a.div(b).to_f64() - (-2.0)).abs() < 1e-15);

        // Huge exponent arithmetic without f64 overflow: (2^2000 + 0i) / (2^1999 + 0i) = 2
        let huge_num = ComplexExp64 {
            re: FloatExp64::new(0.5, 2001),
            im: FloatExp64::ZERO,
        };
        let huge_den = ComplexExp64 {
            re: FloatExp64::new(0.5, 2000),
            im: FloatExp64::ZERO,
        };
        let q = huge_num.div(huge_den);
        assert!((q.re.to_f64() - 2.0).abs() < 1e-15);
        assert!(q.im.is_zero());

        // Complex division: (1 + 2i) / (3 - 4i) = (-5 + 10i) / 25 = -0.2 + 0.4i
        let z1 = ComplexExp64::from_f64(1.0, 2.0);
        let z2 = ComplexExp64::from_f64(3.0, -4.0);
        let q2 = z1.div(z2);
        assert!((q2.re.to_f64() - (-0.2)).abs() < 1e-15);
        assert!((q2.im.to_f64() - 0.4).abs() < 1e-15);

        // `ldexp_f64` and `to_f64` at `shift == 1024` must stay finite and exact.
        let half_1024 = ldexp_f64(0.5, 1024);
        assert!(half_1024.is_finite());
        assert_eq!(half_1024, 2.0_f64.powi(1023));

        let roundtrip_1e308 = FloatExp64::from_f64(1e308).to_f64();
        assert!(roundtrip_1e308.is_finite());
        assert!(((roundtrip_1e308 - 1e308) / 1e308).abs() < 1e-15);

        let roundtrip_max = FloatExp64::from_f64(f64::MAX).to_f64();
        assert_eq!(roundtrip_max, f64::MAX);
    }

    #[test]
    fn detect_candidate_periods_handles_large_radius_and_degenerate_inputs() {
        let frac_limbs = 4;
        let cr = Fixed::from_f64(0.2, frac_limbs);
        let ci = Fixed::from_f64(-0.1, frac_limbs);

        // Degenerate inputs return empty cleanly.
        assert!(detect_candidate_periods(&cr, &ci, FloatExp::ZERO, 100).is_empty());
        assert!(detect_candidate_periods(&cr, &ci, FloatExp::from_f32(1.0), 0).is_empty());

        // Zoomed-out widescreen viewport (`search_radius = 5.0 > 4.0`) still finds period-1 nucleus.
        let large_radius = FloatExp::from_f32(5.0);
        let candidates = detect_candidate_periods(&cr, &ci, large_radius, 100);
        assert_eq!(candidates, vec![1]);

        let res = find_minibrot_nucleus(&cr, &ci, large_radius, 100);
        assert!(res.converged);
        assert_eq!(res.period, 1);
        assert!(res.cr.to_f64_approx().abs() < 1e-15);
        assert!(res.ci.to_f64_approx().abs() < 1e-15);
    }

    #[test]
    fn finds_known_period_1_nucleus() {
        let frac_limbs = 4;
        let cr = Fixed::from_f64(0.12, frac_limbs);
        let ci = Fixed::from_f64(-0.08, frac_limbs);
        let res = find_minibrot_nucleus(&cr, &ci, FloatExp::from_f32(0.3), 100);
        assert!(res.converged);
        assert_eq!(res.period, 1);
        assert!(res.cr.to_f64_approx().abs() < 1e-15);
        assert!(res.ci.to_f64_approx().abs() < 1e-15);
    }

    #[test]
    fn finds_known_period_2_nucleus_and_verifies_primitive_period() {
        let frac_limbs = 4;
        // Start near -1 + 0i; ball arithmetic will see both P=2 and P=4, must return P=2.
        let cr = Fixed::from_f64(-1.001, frac_limbs);
        let ci = Fixed::from_f64(0.002, frac_limbs);
        let res = find_minibrot_nucleus(&cr, &ci, FloatExp::from_f32(0.05), 100);
        assert!(res.converged);
        assert_eq!(res.period, 2);
        assert!((res.cr.to_f64_approx() - (-1.0)).abs() < 1e-15);
        assert!(res.ci.to_f64_approx().abs() < 1e-15);

        // Also directly verify `is_primitive_period` rejects period 4 and 6 at -1 + 0i.
        let mut scratch = FixedIterScratch::new(frac_limbs);
        let eps_exp = -(32 * (frac_limbs as i32) - 16);
        assert!(is_primitive_period(
            &res.cr,
            &res.ci,
            2,
            eps_exp,
            &mut scratch
        ));
        assert!(!is_primitive_period(
            &res.cr,
            &res.ci,
            4,
            eps_exp,
            &mut scratch
        ));
        assert!(!is_primitive_period(
            &res.cr,
            &res.ci,
            6,
            eps_exp,
            &mut scratch
        ));
    }

    #[test]
    fn finds_known_period_3_airplane_nucleus() {
        let frac_limbs = 5;
        // Real period-3 airplane nucleus: c ≈ -1.7548776662466927600495088963585...
        let cr = Fixed::from_f64(-1.755, frac_limbs);
        let ci = Fixed::from_f64(0.001, frac_limbs);
        let res = find_minibrot_nucleus(&cr, &ci, FloatExp::from_f32(0.02), 100);
        assert!(res.converged);
        assert_eq!(res.period, 3);
        assert!((res.cr.to_f64_approx() - (-1.754_877_666_246_692_7)).abs() < 1e-15);
        assert!(res.ci.to_f64_approx().abs() < 1e-15);
        let residual = eval_z_p_norm(&res.cr, &res.ci, 3);
        assert!(
            residual.is_zero() || residual.exp < -100,
            "expected near-zero residual, got {residual:?}"
        );
    }

    #[test]
    fn finds_known_period_4_nuclei() {
        let frac_limbs = 5;
        // Real period-4 minibrot: c ≈ -1.940799806529484752232091...
        let cr = Fixed::from_f64(-1.9408, frac_limbs);
        let ci = Fixed::from_f64(0.0001, frac_limbs);
        let res = find_minibrot_nucleus(&cr, &ci, FloatExp::from_f32(0.01), 100);
        assert!(res.converged);
        assert_eq!(res.period, 4);
        assert!((res.cr.to_f64_approx() - (-1.940_799_806_529_484_7)).abs() < 1e-15);
        assert!(res.ci.to_f64_approx().abs() < 1e-15);

        // Complex period-4 bulb (off the real axis): c ≈ -0.15652016683375508 + 1.0322471089228318i
        let cr2 = Fixed::from_f64(-0.1565, frac_limbs);
        let ci2 = Fixed::from_f64(1.0322, frac_limbs);
        let res2 = find_minibrot_nucleus(&cr2, &ci2, FloatExp::from_f32(0.01), 100);
        assert!(res2.converged);
        assert_eq!(res2.period, 4);
        assert!((res2.cr.to_f64_approx() - (-0.156_520_166_833_755_08)).abs() < 1e-14);
        assert!((res2.ci.to_f64_approx() - 1.032_247_108_922_831_8).abs() < 1e-14);
    }

    #[test]
    fn deep_zoom_minibrot_convergence_below_1e_30() {
        // Famous deep minibrot on the real-axis antenna / Seahorse-like filament around -1.9999...
        // Using the real-axis Myrberg-Feigenbaum / antenna minibrot near -1.7548776662466927600495...
        // perturbed by 1e-35 with search_radius = 1e-32 tests >115 bits of Fixed + FloatExp64
        // precision without f64 underflow or derivative overflow.
        let zoom = FloatExp::from_power_of_10(-32, 1.0);
        let frac_limbs = frac_limbs_for_zoom(zoom) + 1;

        // First find the exact period-3 nucleus to full `frac_limbs` precision.
        let coarse_r = Fixed::from_f64(-1.755, frac_limbs);
        let coarse_i = Fixed::from_f64(0.0, frac_limbs);
        let exact_p3 = find_minibrot_nucleus(&coarse_r, &coarse_i, FloatExp::from_f32(0.02), 50);
        assert!(exact_p3.converged);
        assert_eq!(exact_p3.period, 3);

        // Perturb by ~1e-35 (far below f64 precision) and re-converge at zoom 1e-32.
        let tiny_dx = Fixed::from_decimal_str("3.7e-35", frac_limbs).unwrap();
        let tiny_dy = Fixed::from_decimal_str("-2.1e-35", frac_limbs).unwrap();
        let start_r = exact_p3.cr.add(&tiny_dx);
        let start_i = exact_p3.ci.add(&tiny_dy);

        let res = find_minibrot_nucleus(&start_r, &start_i, zoom, 200);
        assert!(res.converged);
        assert_eq!(res.period, 3);

        let residual = eval_z_p_norm(&res.cr, &res.ci, 3);
        assert!(
            residual.is_zero() || residual.exp < -160,
            "deep-zoom residual did not vanish to precision limit: {residual:?}"
        );

        // Also test a genuinely high-period deep minibrot (< 1e-30 scale) near the real-axis
        // tip c = -1.9999999999999999999999999999999... (period-n antenna minibrots lie near
        // -2 + O(4^-n), so at 1e-31 from -2 we have a high-period minibrot with |dz/dc| > 10^30!).
        let deep_zoom = FloatExp::from_power_of_10(-32, 1.0);
        let deep_limbs = frac_limbs_for_zoom(deep_zoom) + 2;
        // Near -2 + 2e-31 on the real axis:
        // Period p antenna minibrot sits near -2 + O(4^-p), specifically p ~ 52 gives 4^-52 ~ 5e-32.
        // Start right at -2 + 1e-31 with search_radius = 1e-31 so ball arithmetic detects the
        // high-period antenna minibrot cleanly.
        let tip_r =
            Fixed::from_decimal_str("-1.9999999999999999999999999999999", deep_limbs).unwrap();
        let tip_i = Fixed::zero(deep_limbs);
        let tip_radius = FloatExp::from_power_of_10(-31, 1.0);
        let deep_res = find_minibrot_nucleus(&tip_r, &tip_i, tip_radius, 500);
        assert!(
            deep_res.converged,
            "expected deep high-period antenna minibrot to converge"
        );
        assert!(
            deep_res.period >= 40,
            "expected high-period minibrot (P >= 40), got P={}",
            deep_res.period
        );
        let deep_residual = eval_z_p_norm(&deep_res.cr, &deep_res.ci, deep_res.period);
        assert!(
            deep_residual.is_zero() || deep_residual.exp < -80,
            "high-period deep minibrot residual too large: {deep_residual:?}"
        );
    }

    #[test]
    fn rejects_far_exterior_and_out_of_bounds_points() {
        let frac_limbs = 4;
        let cr = Fixed::from_f64(3.0, frac_limbs);
        let ci = Fixed::from_f64(3.0, frac_limbs);
        let res = find_minibrot_nucleus(&cr, &ci, FloatExp::from_f32(0.1), 200);
        assert!(!res.converged);
        assert_eq!(res.period, 0);
        assert!(res.size.is_zero());
        assert_eq!(res.cr, cr);
        assert_eq!(res.ci, ci);
    }

    #[test]
    fn estimates_known_minibrot_renormalization_sizes() {
        let frac_limbs = 5;

        // Period 1 (main cardioid): b = 1, l = 1 => size = 1.0
        let res_p1 = find_minibrot_nucleus(
            &Fixed::from_f64(0.1, frac_limbs),
            &Fixed::from_f64(-0.05, frac_limbs),
            FloatExp::from_f32(0.3),
            100,
        );
        assert!(res_p1.converged);
        assert_eq!(res_p1.period, 1);
        assert!((res_p1.size.to_f64() - 1.0).abs() < 1e-6);

        // Period 2 (main bulb at c = -1): b = -2, l = -1 => size = 0.5
        let res_p2 = find_minibrot_nucleus(
            &Fixed::from_f64(-1.001, frac_limbs),
            &Fixed::from_f64(0.002, frac_limbs),
            FloatExp::from_f32(0.05),
            100,
        );
        assert!(res_p2.converged);
        assert_eq!(res_p2.period, 2);
        assert!((res_p2.size.to_f64() - 0.5).abs() < 1e-6);

        // Period 3 (airplane minibrot at c ≈ -1.7548776662466927): size ≈ 0.019036
        let res_p3 = find_minibrot_nucleus(
            &Fixed::from_f64(-1.755, frac_limbs),
            &Fixed::from_f64(0.001, frac_limbs),
            FloatExp::from_f32(0.02),
            100,
        );
        assert!(res_p3.converged);
        assert_eq!(res_p3.period, 3);
        let p3_size = res_p3.size.to_f64();
        assert!(
            (p3_size - 0.019_036).abs() < 1e-4,
            "expected period-3 airplane size ≈ 0.019036, got {p3_size}"
        );

        // Period 4 (real-axis antenna minibrot at c ≈ -1.9408): size ≈ 0.00119
        let res_p4 = find_minibrot_nucleus(
            &Fixed::from_f64(-1.9408, frac_limbs),
            &Fixed::from_f64(0.0001, frac_limbs),
            FloatExp::from_f32(0.01),
            100,
        );
        assert!(res_p4.converged);
        assert_eq!(res_p4.period, 4);
        let p4_size = res_p4.size.to_f64();
        assert!(
            p4_size > 1e-4 && p4_size < 1e-2,
            "expected period-4 real-axis minibrot size in (1e-4, 1e-2), got {p4_size}"
        );

        // Deep high-period antenna minibrot (< 1e-30 scale): size must be positive and < 1e-30
        // without f64 overflow or underflow.
        let deep_zoom = FloatExp::from_power_of_10(-32, 1.0);
        let deep_limbs = frac_limbs_for_zoom(deep_zoom) + 2;
        let tip_r =
            Fixed::from_decimal_str("-1.9999999999999999999999999999999", deep_limbs).unwrap();
        let tip_i = Fixed::zero(deep_limbs);
        let deep_res =
            find_minibrot_nucleus(&tip_r, &tip_i, FloatExp::from_power_of_10(-31, 1.0), 500);
        assert!(deep_res.converged);
        assert!(
            !deep_res.size.is_zero(),
            "deep minibrot size should be non-zero"
        );
        assert!(
            deep_res.size.lt(FloatExp::from_power_of_10(-30, 1.0)),
            "expected deep minibrot size < 1e-30, got {:?}",
            deep_res.size
        );
    }

    #[test]
    fn refine_minibrot_nucleus_converges_from_coarse_to_deep_precision() {
        // Start with a coarse period-3 airplane nucleus accurate to ~1e-10.
        let target_zoom = FloatExp::from_power_of_10(-35, 1.0);
        let target_limbs = frac_limbs_for_zoom(target_zoom) + 1;
        let coarse_r = Fixed::from_decimal_str("-1.7548776662", target_limbs).unwrap();
        let coarse_i = Fixed::from_decimal_str("0.0000000001", target_limbs).unwrap();

        // Check step count directly via `run_newton_for_period` (must converge in <= 8 steps).
        let eps_exp = -(32 * (target_limbs as i32) - 16);
        let mut scratch = FixedIterScratch::new(target_limbs);
        let mut cur_cr = coarse_r.clone();
        let mut cur_ci = coarse_i.clone();
        let mut next_cr = Fixed::zero(target_limbs);
        let mut next_ci = Fixed::zero(target_limbs);
        let (conv, steps) = run_newton_for_period(
            &mut cur_cr,
            &mut cur_ci,
            &mut next_cr,
            &mut next_ci,
            3,
            48,
            eps_exp,
            &mut scratch,
        );
        assert!(conv);
        assert!(
            steps <= 8,
            "expected refinement from 1e-10 to < 1e-35 in <= 8 Newton steps, took {steps}"
        );

        // Verify public `refine_minibrot_nucleus` returns converged result, residual < 2^-100, and size.
        let refined = refine_minibrot_nucleus(&coarse_r, &coarse_i, 3);
        assert!(refined.converged);
        assert_eq!(refined.period, 3);
        assert!((refined.size.to_f64() - 0.019_036).abs() < 1e-4);
        let residual = eval_z_p_norm(&refined.cr, &refined.ci, 3);
        assert!(
            residual.is_zero() || residual.exp < -100,
            "expected refined residual < 2^-100, got {residual:?}"
        );

        // Degenerate period 0 and non-primitive multiple (P=4 at c = -1) must be rejected.
        assert!(!refine_minibrot_nucleus(&coarse_r, &coarse_i, 0).converged);
        let p2_r = Fixed::from_f64(-1.0, 4);
        let p2_i = Fixed::zero(4);
        assert!(!refine_minibrot_nucleus(&p2_r, &p2_i, 4).converged);
    }
}
