use crate::fixed::Fixed;
use crate::float_exp::{ComplexExp, FloatExp};
use crate::nucleus::ComplexExp64;
use crate::oracle::evaluate_pixel_perturbation;

/// Escape radius squared (`16^2 = 256.0`) matching Apeiron's smooth-iteration / DE shaders.
pub const ESCAPE_RADIUS_SQ: f64 = 256.0;

/// Fast `f64` pre-filter threshold for Brent's limit-cycle check (~2ns reject for non-matching steps).
const CYCLE_F64_PREFILTER_TOL: f64 = 1e-12;

/// Exact `Fixed` proximity check scaled to `frac_limbs`:
/// returns `true` iff `|v| < 2^(-32 * frac_limbs + 16)` (all limbs above limb 0 are 0 and
/// limb 0 <= `0xFFFF`), strictly tighter than perturbation precision so near-misses at
/// `1e-100+` never false-trigger.
#[inline]
fn fixed_within_cycle_tol(v: &Fixed) -> bool {
    v.limbs[0] <= 0xFFFF && v.limbs[1..].iter().all(|&w| w == 0)
}

#[derive(Debug, Clone)]
pub struct ReferenceOrbit {
    /// Reference orbit points `Z_0, Z_1, ..., Z_{len-1}` in `ComplexExp` format.
    pub points: Vec<ComplexExp>,
    /// Whether the reference orbit escaped before `max_iter`.
    pub escaped: bool,
    /// Iteration at which the orbit escaped (or `max_iter` if bounded).
    pub escaped_iter: u32,
    /// Start index of the detected limit cycle (`0` if non-periodic or starting at `Z_0`).
    pub cycle_start: u32,
    /// Period of the detected limit cycle (`0` if non-periodic).
    /// When `cycle_period > 0`, `points.len() == (cycle_start + cycle_period) as usize`.
    pub cycle_period: u32,
    /// Full 53-bit `ComplexExp64` samples of `Z[cycle_start .. cycle_start + cycle_period]`
    /// (populated when `cycle_period > 0` and the cycle does not start at `Z_0 = 0`), used to
    /// build drift-free `f64` periodic cycle-doubling BLA ladders.
    pub cycle_points_f64: Vec<ComplexExp64>,
}

/// Compute a single arbitrary-precision reference orbit:
/// `Z_{n+1} = Z_n^2 + C` starting from `(z0_r, z0_i)` for up to `max_iter` steps.
///
/// Uses 2 real multiplications per iteration (`(x+y)(x-y)` and `2xy`) with zero
/// inner-loop heap allocations, and Brent's power-of-two limit-cycle detection
/// (plus direct return-to-origin detection for `Z_0 = 0`) to halt redundant
/// iterations inside attracting/superattracting cycles.
pub fn compute_reference_orbit(
    z0_r: &Fixed,
    z0_i: &Fixed,
    c_r: &Fixed,
    c_i: &Fixed,
    max_iter: u32,
) -> ReferenceOrbit {
    let frac_limbs = c_r.frac_limbs();
    let total_limbs = frac_limbs + 1;

    let mut zx = z0_r.clone();
    let mut zy = z0_i.clone();

    // Reusable scratch buffers (zero heap allocations inside the loop).
    let mut sum_xy = Fixed::zero(frac_limbs);
    let mut diff_xy = Fixed::zero(frac_limbs);
    let mut next_x = Fixed::zero(frac_limbs);
    let mut next_y = Fixed::zero(frac_limbs);
    let mut scratch = vec![0u32; Fixed::mul_scratch_len(total_limbs)];

    // Brent's power-of-two tortoise state & diff scratch (zero inner-loop allocations).
    let mut tx = z0_r.clone();
    let mut ty = z0_i.clone();
    let mut tx_approx = tx.to_f64_approx();
    let mut ty_approx = ty.to_f64_approx();
    let mut diff_tx = Fixed::zero(frac_limbs);
    let mut diff_ty = Fixed::zero(frac_limbs);
    let mut tortoise_iter: u32 = 0;
    let mut power: u32 = 1;
    let starts_at_zero = z0_r.is_zero() && z0_i.is_zero();

    let mut points = Vec::with_capacity((max_iter as usize).min(65536));
    let mut escaped = false;
    let mut escaped_iter = max_iter;
    let mut cycle_start: u32 = 0;
    let mut cycle_period: u32 = 0;

    for iter in 0..max_iter {
        // Fast approximation using top limbs (~53 bits) for escape check & cycle pre-filter.
        let x_approx = zx.to_f64_approx();
        let y_approx = zy.to_f64_approx();

        if iter > 0 {
            // 1. Direct superattracting return-to-origin check when starting at Z_0 = 0.
            if starts_at_zero
                && x_approx.abs() < CYCLE_F64_PREFILTER_TOL
                && y_approx.abs() < CYCLE_F64_PREFILTER_TOL
                && fixed_within_cycle_tol(&zx)
                && fixed_within_cycle_tol(&zy)
            {
                cycle_start = 0;
                cycle_period = iter;
                break;
            }

            // 2. Brent's power-of-two cycle check (fast f64 pre-filter -> exact Fixed tolerance).
            if (x_approx - tx_approx).abs() < CYCLE_F64_PREFILTER_TOL
                && (y_approx - ty_approx).abs() < CYCLE_F64_PREFILTER_TOL
            {
                Fixed::sub_into(&zx, &tx, &mut diff_tx);
                Fixed::sub_into(&zy, &ty, &mut diff_ty);
                if fixed_within_cycle_tol(&diff_tx) && fixed_within_cycle_tol(&diff_ty) {
                    cycle_start = tortoise_iter;
                    cycle_period = iter - tortoise_iter;
                    break;
                }
            }

            if iter - tortoise_iter == power {
                tx.copy_from(&zx);
                ty.copy_from(&zy);
                tx_approx = x_approx;
                ty_approx = y_approx;
                tortoise_iter = iter;
                power = power.saturating_mul(2);
            }
        }

        let z_fe = ComplexExp::from_float_exps(zx.to_float_exp(), zy.to_float_exp());
        points.push(z_fe);

        if x_approx * x_approx + y_approx * y_approx > ESCAPE_RADIUS_SQ {
            escaped = true;
            escaped_iter = iter;
            break;
        }

        // next_x = (zx + zy) * (zx - zy) + c_r
        Fixed::add_into(&zx, &zy, &mut sum_xy);
        Fixed::sub_into(&zx, &zy, &mut diff_xy);
        Fixed::mul_into(&sum_xy, &diff_xy, &mut next_x, &mut scratch);

        // next_y = 2 * zx * zy + c_i
        Fixed::mul_into(&zx, &zy, &mut next_y, &mut scratch);
        next_y.shl1_in_place();

        Fixed::add_into(&next_x, c_r, &mut zx);
        Fixed::add_into(&next_y, c_i, &mut zy);
    }

    // Populate 53-bit ComplexExp64 cycle points when Brent detected a non-zero-start limit cycle
    // (at loop break, `(tx, ty)` holds `Z[cycle_start]` to full `Fixed` precision).
    let mut cycle_points_f64 = Vec::new();
    if cycle_period > 0 && !(cycle_start == 0 && starts_at_zero) {
        cycle_points_f64.reserve(cycle_period as usize);
        let mut cx = tx;
        let mut cy = ty;
        for step in 0..cycle_period {
            cycle_points_f64.push(ComplexExp64::from_fixed(&cx, &cy));
            if step + 1 < cycle_period {
                Fixed::add_into(&cx, &cy, &mut sum_xy);
                Fixed::sub_into(&cx, &cy, &mut diff_xy);
                Fixed::mul_into(&sum_xy, &diff_xy, &mut next_x, &mut scratch);
                Fixed::mul_into(&cx, &cy, &mut next_y, &mut scratch);
                next_y.shl1_in_place();
                Fixed::add_into(&next_x, c_r, &mut cx);
                Fixed::add_into(&next_y, c_i, &mut cy);
            }
        }
    }

    ReferenceOrbit {
        points,
        escaped,
        escaped_iter,
        cycle_start,
        cycle_period,
        cycle_points_f64,
    }
}

/// Compute a Mandelbrot reference orbit starting at the critical point `Z_0 = 0`.
pub fn compute_mandelbrot_orbit(c_r: &Fixed, c_i: &Fixed, max_iter: u32) -> ReferenceOrbit {
    let frac_limbs = c_r.frac_limbs();
    let zero = Fixed::zero(frac_limbs);
    compute_reference_orbit(&zero, &zero, c_r, c_i, max_iter)
}

/// Compute both orbits needed for deep-zoom Julia rendering with inline Zhuoran rebasing:
/// 1. `primary`: starts at `Z_0 = (z0_r, z0_i)`
/// 2. `critical`: starts at `W_0 = 0` (used as the inline rebase target when `|Z + dz| < |dz|`)
pub fn compute_julia_orbits(
    z0_r: &Fixed,
    z0_i: &Fixed,
    c_r: &Fixed,
    c_i: &Fixed,
    max_iter: u32,
) -> (ReferenceOrbit, ReferenceOrbit) {
    let primary = compute_reference_orbit(z0_r, z0_i, c_r, c_i, max_iter);
    let critical = compute_mandelbrot_orbit(c_r, c_i, max_iter);
    (primary, critical)
}

/// Result of smart reference selection: the chosen primary (and optional Julia critical) orbit
/// plus its exact `FloatExp` offset from the viewport center (`ref - center`).
#[derive(Debug, Clone)]
pub struct SelectedReference {
    pub primary: ReferenceOrbit,
    pub critical: Option<ReferenceOrbit>,
    pub ref_offset_x: FloatExp,
    pub ref_offset_y: FloatExp,
}

/// Compute the conservative, rotation-safe maximum `|dc|` across the viewport relative to an
/// offset reference.
///
/// The viewport spans `[-aspect * zoom, +aspect * zoom]` in X and `[-zoom, +zoom]` in Y
/// around the viewport center. Under arbitrary 2D viewport roll, every pixel lies within
/// distance `hypot(aspect * zoom, zoom)` of the center, so by the triangle inequality its
/// distance from `(ref_offset_x, ref_offset_y)` is bounded by
/// `|ref_offset| + hypot(aspect * zoom, zoom)`.
pub fn compute_max_dc_for_offset(
    zoom: FloatExp,
    aspect: f32,
    ref_offset_x: FloatExp,
    ref_offset_y: FloatExp,
) -> FloatExp {
    let safe_aspect = aspect.max(1.0 / 1024.0);
    let abs_zoom = zoom.abs();
    let half_w = abs_zoom.mul(FloatExp::from_f32(safe_aspect));
    let half_h = abs_zoom;
    let corner_radius = ComplexExp::from_float_exps(half_w, half_h).abs();
    let offset_dist = ComplexExp::from_float_exps(ref_offset_x, ref_offset_y).abs();
    offset_dist.add(corner_radius)
}

/// Compute the maximum `|dc|` across an Exponential Map (log-polar) strip:
/// `|zoom| * exp(PI * aspect)`.
///
/// Uses `exp2` decomposition (`u_nat / ln(2) = floor + frac`) so it never overflows or
/// underflows even at ultra-deep zooms (`1e-1000+`) or extreme aspect ratios.
pub fn compute_max_dc_expmap(zoom: FloatExp, aspect: f32) -> FloatExp {
    let abs_zoom = zoom.abs();
    if abs_zoom.is_zero() {
        return FloatExp::ZERO;
    }
    let safe_aspect = if aspect.is_finite() {
        aspect.max(1.0 / 1024.0)
    } else {
        1.0
    };
    let u_nat = std::f64::consts::PI * (safe_aspect as f64);
    let log2_val = u_nat * std::f64::consts::LOG2_E;
    let int_part = log2_val.floor();
    let frac_part = log2_val - int_part;
    let exp_u = FloatExp::new(frac_part.exp2() as f32, int_part as i32);
    abs_zoom.mul(exp_u)
}

/// Ordered 5×5 dyadic NDC probe offsets (excluding center `(0, 0)`), inner ring first so
/// bounded references closer to the viewport center are preferred (keeping BLA `max_dc` tighter).
/// Using exact binary fractions (`0.375 = 3/8`, `0.75 = 3/4`) avoids binary representation drift.
const VIEWPORT_PROBE_OFFSETS: [(f32, f32); 24] = [
    // Inner ring (axial first, then diagonal)
    (-0.375, 0.0),
    (0.375, 0.0),
    (0.0, -0.375),
    (0.0, 0.375),
    (-0.375, -0.375),
    (0.375, -0.375),
    (-0.375, 0.375),
    (0.375, 0.375),
    // Outer ring (axial, edge-midpoints, then corners)
    (-0.75, 0.0),
    (0.75, 0.0),
    (0.0, -0.75),
    (0.0, 0.75),
    (-0.75, -0.375),
    (-0.75, 0.375),
    (0.75, -0.375),
    (0.75, 0.375),
    (-0.375, -0.75),
    (0.375, -0.75),
    (-0.375, 0.75),
    (0.375, 0.75),
    (-0.75, -0.75),
    (0.75, -0.75),
    (-0.75, 0.75),
    (0.75, 0.75),
];

/// Only run viewport probing when zoomed deep enough (`zoom < 2^-16 ≈ 1.5e-5`) that BLA
/// can actually fire and benefit from a longer reference orbit. At shallow zooms (`zoom >= 1e-5`),
/// inline Zhuoran rebasing handles escaping centers directly without introducing `f32` offset
/// subtraction noise.
const SMART_REF_MAX_ZOOM_EXP: i32 = -17;

/// Automatically select a high-iteration (or non-escaping) reference point inside the viewport.
///
/// 1. Evaluates the viewport center first; if it does not escape (or zoom is shallow), returns
///    immediately with zero offset.
/// 2. If the center escapes before `max_iter`, probes a 5×5 grid inside the viewport using fast
///    `ComplexExp` perturbation + inline Zhuoran rebasing ($O(1)$ per iteration regardless of zoom depth).
/// 3. Early-exits on the first non-escaping probe; otherwise switches only if the best probe
///    meaningfully beats the center (`>= max(16, 10%)` more iterations), then computes the exact
///    arbitrary-precision `Fixed` orbit at the chosen offset.
#[allow(clippy::too_many_arguments)]
pub fn select_smart_reference(
    z0_r: &Fixed,
    z0_i: &Fixed,
    c_r: &Fixed,
    c_i: &Fixed,
    zoom: FloatExp,
    aspect: f32,
    max_iter: u32,
    is_julia: bool,
    is_expmap: bool,
) -> SelectedReference {
    let (center_primary, critical) = if is_julia {
        let (p, c) = compute_julia_orbits(z0_r, z0_i, c_r, c_i, max_iter);
        (p, Some(c))
    } else {
        (compute_mandelbrot_orbit(c_r, c_i, max_iter), None)
    };

    if is_expmap || !center_primary.escaped || zoom.is_zero() || zoom.exp > SMART_REF_MAX_ZOOM_EXP {
        return SelectedReference {
            primary: center_primary,
            critical,
            ref_offset_x: FloatExp::ZERO,
            ref_offset_y: FloatExp::ZERO,
        };
    }

    let safe_aspect = aspect.max(1.0 / 1024.0);
    let mut best_iter = center_primary.escaped_iter;
    let mut best_escaped = true;
    let mut best_dx = FloatExp::ZERO;
    let mut best_dy = FloatExp::ZERO;

    for &(u, v) in &VIEWPORT_PROBE_OFFSETS {
        let dx_fe = zoom.mul(FloatExp::from_f32(u * safe_aspect));
        let dy_fe = zoom.mul(FloatExp::from_f32(v));
        let delta = ComplexExp::from_float_exps(dx_fe, dy_fe);

        let res = evaluate_pixel_perturbation(
            &center_primary,
            None,
            None,
            critical.as_ref(),
            None,
            delta,
            max_iter,
            is_julia,
        );

        if !res.escaped {
            best_iter = max_iter;
            best_escaped = false;
            best_dx = dx_fe;
            best_dy = dy_fe;
            break;
        }

        if res.iter > best_iter {
            best_iter = res.iter;
            best_dx = dx_fe;
            best_dy = dy_fe;
        }
    }

    let min_gain = (center_primary.escaped_iter / 10).max(16);
    let should_switch =
        !best_escaped || best_iter >= center_primary.escaped_iter.saturating_add(min_gain);

    if !should_switch || (best_dx.is_zero() && best_dy.is_zero()) {
        return SelectedReference {
            primary: center_primary,
            critical,
            ref_offset_x: FloatExp::ZERO,
            ref_offset_y: FloatExp::ZERO,
        };
    }

    let frac_limbs = c_r.frac_limbs();
    let dx_fix = Fixed::from_float_exp(best_dx, frac_limbs);
    let dy_fix = Fixed::from_float_exp(best_dy, frac_limbs);

    let primary = if is_julia {
        let new_zr = z0_r.add(&dx_fix);
        let new_zi = z0_i.add(&dy_fix);
        compute_reference_orbit(&new_zr, &new_zi, c_r, c_i, max_iter)
    } else {
        let new_cr = c_r.add(&dx_fix);
        let new_ci = c_i.add(&dy_fix);
        compute_mandelbrot_orbit(&new_cr, &new_ci, max_iter)
    };

    SelectedReference {
        primary,
        critical,
        ref_offset_x: best_dx,
        ref_offset_y: best_dy,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fixed::frac_limbs_for_zoom;

    #[test]
    fn compute_max_dc_for_offset_is_rotation_invariant() {
        let zoom = FloatExp::from_power_of_10(-500, 1.0);
        let aspect = 16.0_f32 / 9.0_f32;
        let ox = FloatExp::from_power_of_10(-500, 0.6);
        let oy = FloatExp::from_power_of_10(-500, -0.45);

        let max_dc = compute_max_dc_for_offset(zoom, aspect, ox, oy);
        let expected_coeff = (0.6_f64).hypot(-0.45) + (aspect as f64).hypot(1.0);
        let expected = FloatExp::from_power_of_10(-500, expected_coeff);
        let rel_err = (max_dc.log2() - expected.log2()).abs();
        assert!(
            rel_err < 1e-5,
            "Expected log2 match for rotation-safe max_dc at 1e-500, got rel_err={rel_err}"
        );

        // Verify bound dominates every rotated viewport corner across angles in [0, 2*PI).
        let zoom_f64 = 1e-15_f64;
        let zoom_fe = FloatExp::from_f64(zoom_f64);
        let ox_f64 = 0.75 * zoom_f64;
        let oy_f64 = -0.375 * zoom_f64;
        let bound = compute_max_dc_for_offset(
            zoom_fe,
            aspect,
            FloatExp::from_f64(ox_f64),
            FloatExp::from_f64(oy_f64),
        )
        .to_f64();

        for deg in (0..360).step_by(5) {
            let theta = (deg as f64).to_radians();
            let (s, c) = theta.sin_cos();
            for &(sx, sy) in &[
                (-(aspect as f64), -1.0),
                (aspect as f64, -1.0),
                (-(aspect as f64), 1.0),
                (aspect as f64, 1.0),
            ] {
                let rx = (sx * c - sy * s) * zoom_f64;
                let ry = (sx * s + sy * c) * zoom_f64;
                let dist = (rx - ox_f64).hypot(ry - oy_f64);
                assert!(
                    bound >= dist * (1.0 - 1e-6),
                    "Bound {bound} failed to cover rotated corner at deg={deg}: dist={dist}"
                );
            }
        }
    }

    #[test]
    fn compute_max_dc_expmap_accurate_at_1e_15_and_1e_500() {
        let aspect = 16.0_f32 / 9.0_f32;
        let expected_factor = (std::f64::consts::PI * (aspect as f64)).exp();

        // 1e-15 (within f64 range)
        let zoom_15 = FloatExp::from_power_of_10(-15, 1.0);
        let dc_15 = compute_max_dc_expmap(zoom_15, aspect);
        let expected_15 = 1e-15_f64 * expected_factor;
        let rel_err_15 = (dc_15.to_f64() - expected_15).abs() / expected_15;
        assert!(
            rel_err_15 < 1e-5,
            "ExpMap max_dc at 1e-15 diverged: got={}, expected={expected_15}, rel_err={rel_err_15}",
            dc_15.to_f64()
        );

        // 1e-500 (well beyond f64 underflow)
        let zoom_500 = FloatExp::from_power_of_10(-500, 1.0);
        let dc_500 = compute_max_dc_expmap(zoom_500, aspect);
        assert!(
            !dc_500.is_zero(),
            "ExpMap max_dc at 1e-500 must not underflow"
        );
        let expected_log2_500 =
            zoom_500.log2() + (std::f64::consts::PI * (aspect as f64)) * std::f64::consts::LOG2_E;
        let log2_err_500 = (dc_500.log2() - expected_log2_500).abs();
        assert!(
            log2_err_500 < 1e-5,
            "ExpMap max_dc at 1e-500 log2 mismatch: got={}, expected={expected_log2_500}",
            dc_500.log2()
        );

        assert!(compute_max_dc_expmap(FloatExp::ZERO, aspect).is_zero());
    }

    #[test]
    fn select_smart_reference_locks_pole_in_expmap_mode() {
        // Escaping anchor near a period-doubling minibrot where planar smart-ref shifts off-center.
        let zoom = FloatExp::from_f32(5e-11);
        let frac_limbs = frac_limbs_for_zoom(zoom);
        let zero = Fixed::zero(frac_limbs);
        let ccr = Fixed::from_decimal_str("-1.99909568318546950", frac_limbs).unwrap();
        let cci = Fixed::from_decimal_str("0.00000014158", frac_limbs).unwrap();

        let planar =
            select_smart_reference(&zero, &zero, &ccr, &cci, zoom, 1.0, 1500, false, false);
        assert!(
            !planar.ref_offset_x.is_zero() || !planar.ref_offset_y.is_zero(),
            "Sanity check: planar smart-ref should shift off the escaping center"
        );

        let expmap = select_smart_reference(&zero, &zero, &ccr, &cci, zoom, 1.0, 1500, false, true);
        assert!(
            expmap.ref_offset_x.is_zero() && expmap.ref_offset_y.is_zero(),
            "ExpMap mode must lock reference to exact pole (0, 0) even on an escaping anchor"
        );
        assert!(
            expmap.primary.escaped,
            "ExpMap reference should remain on the exact escaping center orbit"
        );
    }
}
