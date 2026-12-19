use crate::fixed::Fixed;
use crate::float_exp::{ComplexExp, FloatExp};
use crate::nucleus::{ComplexExp64, FixedIterScratch, FloatExp64};

/// Maximum orbit length stored during bounded Misiurewicz ball-arithmetic detection.
pub const MAX_MISIUREWICZ_STEPS: usize = 4096;

/// Maximum number of `(q, p)` candidate pairs collected before running deflated Newton's method.
const MAX_CANDIDATES: usize = 24;

/// Result of an arbitrary-precision Misiurewicz spiral-center search (`z_{q+p}(c) = z_q(c)`
/// with strictly minimal preperiod `q >= 2` and minimal period `p >= 1`).
#[derive(Debug, Clone)]
pub struct MisiurewiczSearchResult {
    pub cr: Fixed,
    pub ci: Fixed,
    pub preperiod: u32,
    pub period: u32,
    pub converged: bool,
}

struct OrbitBall {
    zx: Fixed,
    zy: Fixed,
    zx_f64: f64,
    zy_f64: f64,
    r_fe: FloatExp,
    r_f64: f64,
}

/// Detect candidate `(preperiod, period)` = `(q, p)` pairs (strictly `q >= 2, p >= 1`) inside a
/// disk of radius `search_radius` around `(c_r, c_i)` using two-stage bounded ball arithmetic.
///
/// For any Misiurewicz point with minimal preperiod `q >= 2` and period `p >= 1`,
/// `z_{q+p} = z_q` with `z_{q+p-1} != z_{q-1}`, which is equivalent to the deflated equation
/// `z_{q+p-1} + z_{q-1} = 0`. Letting `i = q - 1 >= 1` and `j = q + p - 1 > i`, we search for
/// pairs `(i, j)` where `|z_j + z_i| <= r_j + r_i`:
/// 1. Fast `f64` pre-filter (`|z_j + z_i|_f64 <= r_j_f64 + r_i_f64 + 1e-12`) rejects
///    non-overlapping pairs in `O(1)`.
/// 2. Only when the pre-filter passes, exact `Fixed::add_into` computes `z_j + z_i` and compares
///    `|z_j + z_i|` against `r_j + r_i` in `FloatExp`, eliminating catastrophic cancellation below
///    `1e-16`.
pub fn detect_misiurewicz_candidates(
    c_r: &Fixed,
    c_i: &Fixed,
    search_radius: FloatExp,
    max_iter: u32,
) -> Vec<(u32, u32)> {
    let mut candidates = Vec::new();
    let cap_r = search_radius.abs();
    let steps = (max_iter as usize).min(MAX_MISIUREWICZ_STEPS);
    if cap_r.is_zero() || steps < 2 {
        return candidates;
    }

    let frac_limbs = c_r.frac_limbs();
    let mut iter = FixedIterScratch::new(frac_limbs);
    let mut sum_x = Fixed::zero(frac_limbs);
    let mut sum_y = Fixed::zero(frac_limbs);

    let mut stored: Vec<OrbitBall> = Vec::with_capacity(steps.min(256));
    let mut r = FloatExp::ZERO;
    let mut z_abs = FloatExp::ZERO;
    let two = FloatExp::from_f32(2.0);
    let four = FloatExp::from_f32(4.0);

    'outer: for j in 1..=steps {
        let r_next = r.mul(z_abs.scale_2(1).add(r)).add(cap_r);
        iter.step_mandelbrot(c_r, c_i);

        let z_fe = ComplexExp::from_float_exps(iter.zx.to_float_exp(), iter.zy.to_float_exp());
        let z_abs_next = z_fe.abs();

        if four.lt(z_abs_next) {
            break;
        }

        let zj_x_f64 = iter.zx.to_f64_approx();
        let zj_y_f64 = iter.zy.to_f64_approx();
        let rj_f64 = r_next.to_f64();

        // Check against all earlier stored indices i = j-1 down to 1 (stored[k] has index i = k + 1),
        // testing smallest periods p = j - i first so deep high-preperiod, low-period Misiurewicz
        // points (e.g. M_{q,1}, M_{q,2}) are prioritized before MAX_CANDIDATES fills up.
        for (k, entry) in stored.iter().enumerate().rev() {
            let sx = zj_x_f64 + entry.zx_f64;
            let sy = zj_y_f64 + entry.zy_f64;
            let sum_r_f64 = rj_f64 + entry.r_f64 + 1e-12;
            if sx * sx + sy * sy > sum_r_f64 * sum_r_f64 {
                continue;
            }

            // Stage 2: exact Fixed addition avoids f64 cancellation below 1e-16.
            Fixed::add_into(&iter.zx, &entry.zx, &mut sum_x);
            Fixed::add_into(&iter.zy, &entry.zy, &mut sum_y);
            let sum_abs =
                ComplexExp::from_float_exps(sum_x.to_float_exp(), sum_y.to_float_exp()).abs();
            let r_sum = r_next.add(entry.r_fe);

            if !r_sum.lt(sum_abs) {
                let i_idx = k + 1;
                let q = (i_idx + 1) as u32;
                let p = (j - i_idx) as u32;
                candidates.push((q, p));
                if candidates.len() >= MAX_CANDIDATES {
                    break 'outer;
                }
            }
        }

        if two.lt(r_next) && j >= 2 {
            break;
        }

        stored.push(OrbitBall {
            zx: iter.zx.clone(),
            zy: iter.zy.clone(),
            zx_f64: zj_x_f64,
            zy_f64: zj_y_f64,
            r_fe: r_next,
            r_f64: rj_f64,
        });

        r = r_next;
        z_abs = z_abs_next;
    }

    candidates
}

/// Check whether two orbit points `z_a` and `z_b` (with derivatives `dz_a`, `dz_b`) are equal
/// within the `Fixed` precision floor (`tol_exp`), using both absolute difference and the
/// scale-invariant implied Newton step `|(z_a - z_b) / (dz_a - dz_b)|`.
#[allow(clippy::too_many_arguments)]
fn orbit_points_equal(
    ax: &Fixed,
    ay: &Fixed,
    bx: &Fixed,
    by: &Fixed,
    dza: ComplexExp64,
    dzb: ComplexExp64,
    diff_x: &mut Fixed,
    diff_y: &mut Fixed,
    tol_exp: i32,
) -> bool {
    Fixed::sub_into(ax, bx, diff_x);
    Fixed::sub_into(ay, by, diff_y);
    let diff = ComplexExp64::from_fixed(diff_x, diff_y);
    if diff.is_zero() {
        return true;
    }
    let diff_norm = diff.norm();
    if diff_norm.is_zero() || diff_norm.exp <= tol_exp {
        return true;
    }
    let ddiff = dza.sub(dzb);
    if !ddiff.is_zero() {
        let implied_step = diff.div(ddiff).norm();
        if implied_step.is_zero() || implied_step.exp <= tol_exp {
            return true;
        }
    }
    false
}

/// Verify that `(c_r, c_i)` is a strictly preperiodic Misiurewicz point with minimal preperiod
/// `q >= 2` and minimal period `p >= 1`:
/// - No orbit point up to `q + p` escapes.
/// - No earlier `k < q` satisfies `z_{k+p} = z_k` (which also rejects periodic nuclei `k = 0`
///   and degenerate roots where `z_{q+p-1} = z_{q-1}` at `k = q - 1`).
/// - No proper divisor `d | p` (`1 <= d < p`) satisfies `z_{q+d} = z_q`.
fn is_strict_minimal_misiurewicz(
    c_r: &Fixed,
    c_i: &Fixed,
    q: u32,
    p: u32,
    eps_exp: i32,
    scratch: &mut FixedIterScratch,
) -> bool {
    if q < 2 || p < 1 {
        return false;
    }

    let total = (q as usize) + (p as usize);
    let frac_limbs = c_r.frac_limbs();
    let tol_exp = eps_exp + 12;

    scratch.reset();
    let mut dz = ComplexExp64::ZERO;

    let mut orbit_x: Vec<Fixed> = Vec::with_capacity(total + 1);
    let mut orbit_y: Vec<Fixed> = Vec::with_capacity(total + 1);
    let mut orbit_dz: Vec<ComplexExp64> = Vec::with_capacity(total + 1);

    // Index 0: z_0 = 0, dz_0 = 0
    orbit_x.push(Fixed::zero(frac_limbs));
    orbit_y.push(Fixed::zero(frac_limbs));
    orbit_dz.push(ComplexExp64::ZERO);

    for _ in 1..=total {
        let z_fe = ComplexExp64::from_fixed(&scratch.zx, &scratch.zy);
        dz = z_fe.mul(dz).scale_2(1).add(ComplexExp64::ONE);
        scratch.step_mandelbrot(c_r, c_i);
        if scratch.escaped_radius_4() {
            return false;
        }
        orbit_x.push(scratch.zx.clone());
        orbit_y.push(scratch.zy.clone());
        orbit_dz.push(dz);
    }

    let mut diff_x = Fixed::zero(frac_limbs);
    let mut diff_y = Fixed::zero(frac_limbs);
    let q_usize = q as usize;
    let p_usize = p as usize;

    // Minimal preperiod: no earlier k < q may have z_{k+p} = z_k.
    // This covers k = 0 (periodic nuclei where z_p = 0) and k = q - 1 (z_{q+p-1} != z_{q-1}).
    for k in 0..q_usize {
        if orbit_points_equal(
            &orbit_x[k + p_usize],
            &orbit_y[k + p_usize],
            &orbit_x[k],
            &orbit_y[k],
            orbit_dz[k + p_usize],
            orbit_dz[k],
            &mut diff_x,
            &mut diff_y,
            tol_exp,
        ) {
            return false;
        }
    }

    // Minimal period: no proper divisor d | p (1 <= d < p) may have z_{q+d} = z_q.
    for d in 1..p_usize {
        if p_usize.is_multiple_of(d)
            && orbit_points_equal(
                &orbit_x[q_usize + d],
                &orbit_y[q_usize + d],
                &orbit_x[q_usize],
                &orbit_y[q_usize],
                orbit_dz[q_usize + d],
                orbit_dz[q_usize],
                &mut diff_x,
                &mut diff_y,
                tol_exp,
            )
        {
            return false;
        }
    }

    true
}

/// Find the nearest Mandelbrot Misiurewicz spiral center (`z_{q+p}(c) = z_q(c)`, strictly
/// `q >= 2, p >= 1`) within `2 * search_radius` of `(c_r, c_i)`.
///
/// Uses two-stage bounded ball-arithmetic `(q, p)` detection followed by deflated
/// arbitrary-precision `Fixed` + `ComplexExp64` Newton's method solving
/// `g(c) = z_{q+p-1}(c) + z_{q-1}(c) = 0`.
pub fn find_misiurewicz(
    c_r: &Fixed,
    c_i: &Fixed,
    search_radius: FloatExp,
    max_iter: u32,
) -> MisiurewiczSearchResult {
    let candidates = detect_misiurewicz_candidates(c_r, c_i, search_radius, max_iter);
    if candidates.is_empty() {
        return MisiurewiczSearchResult {
            cr: c_r.clone(),
            ci: c_i.clone(),
            preperiod: 0,
            period: 0,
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
    let mut za_x = Fixed::zero(frac_limbs);
    let mut za_y = Fixed::zero(frac_limbs);
    let mut g_x = Fixed::zero(frac_limbs);
    let mut g_y = Fixed::zero(frac_limbs);
    let mut diff_r = Fixed::zero(frac_limbs);
    let mut diff_i = Fixed::zero(frac_limbs);

    for &(q, p) in &candidates {
        if q < 2 || p < 1 {
            continue;
        }
        let idx_a = q - 1;
        let idx_b = q + p - 1;

        cur_cr.copy_from(c_r);
        cur_ci.copy_from(c_i);

        let mut converged = false;

        for _step in 0..max_newton_steps {
            scratch.reset();
            let mut dz = ComplexExp64::ZERO;
            let mut dza = ComplexExp64::ZERO;
            let mut escaped = false;

            for n in 1..=idx_b {
                let z_fe = ComplexExp64::from_fixed(&scratch.zx, &scratch.zy);
                dz = z_fe.mul(dz).scale_2(1).add(ComplexExp64::ONE);
                scratch.step_mandelbrot(&cur_cr, &cur_ci);
                if scratch.escaped_radius_4() {
                    escaped = true;
                    break;
                }
                if n == idx_a {
                    za_x.copy_from(&scratch.zx);
                    za_y.copy_from(&scratch.zy);
                    dza = dz;
                }
            }

            if escaped {
                break;
            }

            // Evaluate g(c) = z_{idx_b} + z_{idx_a} in Fixed before converting to ComplexExp64
            // so deep-zoom cancellation below 1e-16 is preserved cleanly.
            Fixed::add_into(&scratch.zx, &za_x, &mut g_x);
            Fixed::add_into(&scratch.zy, &za_y, &mut g_y);
            let g = ComplexExp64::from_fixed(&g_x, &g_y);
            let dg = dz.add(dza);

            if dg.is_zero() {
                break;
            }

            let dc = g.div(dg);
            let dc_norm = dc.norm();
            let g_norm = g.norm();

            let dc_r = Fixed::from_f64_exp(dc.re.m, dc.re.exp, frac_limbs);
            let dc_i = Fixed::from_f64_exp(dc.im.m, dc.im.exp, frac_limbs);

            Fixed::sub_into(&cur_cr, &dc_r, &mut next_cr);
            Fixed::sub_into(&cur_ci, &dc_i, &mut next_ci);
            cur_cr.copy_from(&next_cr);
            cur_ci.copy_from(&next_ci);

            let step_tiny =
                dc_norm.is_zero() || dc_norm.exp <= eps_exp || (dc_r.is_zero() && dc_i.is_zero());
            let residual_small = g_norm.is_zero() || g_norm.exp <= -10;

            if step_tiny && residual_small {
                converged = true;
                break;
            }

            if cur_cr.to_f64_approx().abs() > 4.0 || cur_ci.to_f64_approx().abs() > 4.0 {
                break;
            }
        }

        if !converged {
            continue;
        }

        // Reject if Newton drifted beyond `2 * search_radius` from the starting point.
        Fixed::sub_into(&cur_cr, c_r, &mut diff_r);
        Fixed::sub_into(&cur_ci, c_i, &mut diff_i);
        let drift = ComplexExp64::from_fixed(&diff_r, &diff_i).norm();
        if drift.gt(max_drift) {
            continue;
        }

        // Verify strictness (q >= 2 minimal preperiod) and primitivity (p >= 1 minimal period).
        if !is_strict_minimal_misiurewicz(&cur_cr, &cur_ci, q, p, eps_exp, &mut scratch) {
            continue;
        }

        return MisiurewiczSearchResult {
            cr: cur_cr,
            ci: cur_ci,
            preperiod: q,
            period: p,
            converged: true,
        };
    }

    MisiurewiczSearchResult {
        cr: c_r.clone(),
        ci: c_i.clone(),
        preperiod: 0,
        period: 0,
        converged: false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fixed::frac_limbs_for_zoom;

    /// Helper: evaluate `|z_{q+p-1}(c) + z_{q-1}(c)|` in `Fixed` and return its `FloatExp64` norm.
    fn eval_misiurewicz_residual(c_r: &Fixed, c_i: &Fixed, q: u32, p: u32) -> FloatExp64 {
        let frac_limbs = c_r.frac_limbs();
        let mut scratch = FixedIterScratch::new(frac_limbs);
        let mut za_x = Fixed::zero(frac_limbs);
        let mut za_y = Fixed::zero(frac_limbs);
        let idx_a = q - 1;
        let idx_b = q + p - 1;
        for n in 1..=idx_b {
            scratch.step_mandelbrot(c_r, c_i);
            if n == idx_a {
                za_x.copy_from(&scratch.zx);
                za_y.copy_from(&scratch.zy);
            }
        }
        let mut gx = Fixed::zero(frac_limbs);
        let mut gy = Fixed::zero(frac_limbs);
        Fixed::add_into(&scratch.zx, &za_x, &mut gx);
        Fixed::add_into(&scratch.zy, &za_y, &mut gy);
        ComplexExp64::from_fixed(&gx, &gy).norm()
    }

    #[test]
    fn finds_m_2_1_at_minus_2() {
        let frac_limbs = 5;
        let cr = Fixed::from_f64(-1.995, frac_limbs);
        let ci = Fixed::from_f64(0.004, frac_limbs);
        let res = find_misiurewicz(&cr, &ci, FloatExp::from_f32(0.02), 200);
        assert!(res.converged);
        assert_eq!(res.preperiod, 2);
        assert_eq!(res.period, 1);
        assert!((res.cr.to_f64_approx() - (-2.0)).abs() < 1e-15);
        assert!(res.ci.to_f64_approx().abs() < 1e-15);
        let residual = eval_misiurewicz_residual(&res.cr, &res.ci, 2, 1);
        assert!(residual.is_zero() || residual.exp < -100);
    }

    #[test]
    fn finds_m_2_2_at_i() {
        let frac_limbs = 5;
        let cr = Fixed::from_f64(0.003, frac_limbs);
        let ci = Fixed::from_f64(0.996, frac_limbs);
        let res = find_misiurewicz(&cr, &ci, FloatExp::from_f32(0.02), 200);
        assert!(res.converged);
        assert_eq!(res.preperiod, 2);
        assert_eq!(res.period, 2);
        assert!(res.cr.to_f64_approx().abs() < 1e-15);
        assert!((res.ci.to_f64_approx() - 1.0).abs() < 1e-15);
        let residual = eval_misiurewicz_residual(&res.cr, &res.ci, 2, 2);
        assert!(residual.is_zero() || residual.exp < -100);
    }

    #[test]
    fn finds_m_3_1_real_axis() {
        let frac_limbs = 5;
        // M_{3,1}: c ≈ -1.54368901269207636...
        let cr = Fixed::from_f64(-1.544, frac_limbs);
        let ci = Fixed::from_f64(0.001, frac_limbs);
        let res = find_misiurewicz(&cr, &ci, FloatExp::from_f32(0.01), 200);
        assert!(res.converged);
        assert_eq!(res.preperiod, 3);
        assert_eq!(res.period, 1);
        assert!((res.cr.to_f64_approx() - (-1.543_689_012_692_076_4)).abs() < 1e-14);
        assert!(res.ci.to_f64_approx().abs() < 1e-14);
        let residual = eval_misiurewicz_residual(&res.cr, &res.ci, 3, 1);
        assert!(residual.is_zero() || residual.exp < -100);
    }

    #[test]
    fn finds_m_4_1_complex_spiral() {
        let frac_limbs = 5;
        // M_{4,1}: c ≈ -0.10109636384562216 + 0.9562865108091415i
        let cr = Fixed::from_f64(-0.1011, frac_limbs);
        let ci = Fixed::from_f64(0.9563, frac_limbs);
        let res = find_misiurewicz(&cr, &ci, FloatExp::from_f32(0.005), 200);
        assert!(res.converged);
        assert_eq!(res.preperiod, 4);
        assert_eq!(res.period, 1);
        assert!((res.cr.to_f64_approx() - (-0.101_096_363_845_622_16)).abs() < 1e-14);
        assert!((res.ci.to_f64_approx() - 0.956_286_510_809_141_5).abs() < 1e-14);
        let residual = eval_misiurewicz_residual(&res.cr, &res.ci, 4, 1);
        assert!(residual.is_zero() || residual.exp < -100);
    }

    #[test]
    fn finds_deep_misiurewicz_below_1e_25() {
        // Test deep-zoom Misiurewicz convergence below 1e-25 (far below f64 cancellation limit)
        // by first locating M_{4,1} to >128-bit Fixed precision, perturbing by ~1e-27, and
        // re-converging with search_radius = 1e-25.
        let zoom = FloatExp::from_power_of_10(-25, 1.0);
        let frac_limbs = frac_limbs_for_zoom(zoom) + 2;

        let coarse_r = Fixed::from_f64(-0.1011, frac_limbs);
        let coarse_i = Fixed::from_f64(0.9563, frac_limbs);
        let exact = find_misiurewicz(&coarse_r, &coarse_i, FloatExp::from_f32(0.005), 200);
        assert!(exact.converged);
        assert_eq!(exact.preperiod, 4);
        assert_eq!(exact.period, 1);

        let dx = Fixed::from_decimal_str("4.3e-27", frac_limbs).unwrap();
        let dy = Fixed::from_decimal_str("-2.9e-27", frac_limbs).unwrap();
        let start_r = exact.cr.add(&dx);
        let start_i = exact.ci.add(&dy);

        let deep = find_misiurewicz(&start_r, &start_i, zoom, 200);
        assert!(deep.converged);
        assert_eq!(deep.preperiod, 4);
        assert_eq!(deep.period, 1);

        let residual = eval_misiurewicz_residual(&deep.cr, &deep.ci, 4, 1);
        assert!(
            residual.is_zero() || residual.exp < -140,
            "deep Misiurewicz residual did not vanish: {residual:?}"
        );

        // Also test a genuinely high-preperiod deep Misiurewicz point near -2 + 1e-25
        // with search_radius = 4e-26 (so c = -2 at distance 1e-25 > 2*radius is excluded,
        // and the solver must locate a deep antenna Misiurewicz point with q >= 30).
        let tip_r = Fixed::from_decimal_str("-1.9999999999999999999999999", frac_limbs).unwrap();
        let tip_i = Fixed::zero(frac_limbs);
        let tip_res = find_misiurewicz(&tip_r, &tip_i, FloatExp::from_power_of_10(-26, 4.0), 500);
        assert!(
            tip_res.converged,
            "expected deep high-preperiod Misiurewicz point near -2 + 1e-25 to converge"
        );
        assert!(
            tip_res.preperiod >= 30,
            "expected high preperiod q >= 30, got q={}",
            tip_res.preperiod
        );
        assert!(
            tip_res.period >= 1,
            "expected valid period p >= 1, got p={}",
            tip_res.period
        );
        let tip_residual =
            eval_misiurewicz_residual(&tip_res.cr, &tip_res.ci, tip_res.preperiod, tip_res.period);
        assert!(
            tip_residual.is_zero() || tip_residual.exp < -80,
            "high-preperiod deep Misiurewicz residual too large: {tip_residual:?}"
        );
    }

    #[test]
    fn rejects_periodic_nuclei_and_open_regions() {
        let frac_limbs = 5;

        // c = 0 (period-1 nucleus): must be rejected as Misiurewicz.
        let zero = Fixed::zero(frac_limbs);
        let res_p1 = find_misiurewicz(&zero, &zero, FloatExp::from_f32(0.05), 200);
        assert!(!res_p1.converged, "c=0 periodic nucleus must be rejected");

        // c = -1 (period-2 nucleus): must be rejected as Misiurewicz.
        let minus_one = Fixed::from_f64(-1.0, frac_limbs);
        let res_p2 = find_misiurewicz(&minus_one, &zero, FloatExp::from_f32(0.02), 200);
        assert!(!res_p2.converged, "c=-1 periodic nucleus must be rejected");

        // Open exterior region: must be rejected cleanly.
        let ext_r = Fixed::from_f64(2.5, frac_limbs);
        let ext_i = Fixed::from_f64(2.5, frac_limbs);
        let res_ext = find_misiurewicz(&ext_r, &ext_i, FloatExp::from_f32(0.1), 200);
        assert!(!res_ext.converged);
        assert_eq!(res_ext.preperiod, 0);
        assert_eq!(res_ext.period, 0);
        assert_eq!(res_ext.cr, ext_r);
        assert_eq!(res_ext.ci, ext_i);
    }
}
