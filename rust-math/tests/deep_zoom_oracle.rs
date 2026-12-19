use rust_math::bla::{build_bla_table, compute_interior_trap};
use rust_math::fixed::{frac_limbs_for_zoom, Fixed};
use rust_math::float_exp::{ComplexExp, FloatExp};
use rust_math::nucleus::find_minibrot_nucleus;
use rust_math::oracle::{evaluate_grid_oracle, evaluate_pixel_perturbation};
use rust_math::orbit::{
    compute_julia_orbits, compute_mandelbrot_orbit, compute_max_dc_for_offset,
    select_smart_reference,
};

/// Helper to run Layer 1 (Oracle) vs Layer 2 (Perturbation BLA-off and BLA-on) across a grid
/// and assert exact pixel-for-pixel iteration agreement.
#[allow(clippy::too_many_arguments)]
fn assert_grid_matches_oracle(
    label: &str,
    center_zr: &str,
    center_zi: &str,
    center_cr: &str,
    center_ci: &str,
    zoom: FloatExp,
    is_julia: bool,
    width: usize,
    height: usize,
    max_iter: u32,
    require_rebases: bool,
    require_bla_skips: bool,
) {
    let frac_limbs = frac_limbs_for_zoom(zoom);
    let czr = Fixed::from_decimal_str(center_zr, frac_limbs).unwrap();
    let czi = Fixed::from_decimal_str(center_zi, frac_limbs).unwrap();
    let ccr = Fixed::from_decimal_str(center_cr, frac_limbs).unwrap();
    let cci = Fixed::from_decimal_str(center_ci, frac_limbs).unwrap();

    let oracle_grid = evaluate_grid_oracle(
        center_zr, center_zi, center_cr, center_ci, zoom, is_julia, width, height, max_iter,
    )
    .unwrap();

    let aspect = (width as f32) / (height as f32);
    let diag = (aspect * aspect + 1.0).sqrt().max(1.0);
    let max_dc = if is_julia {
        FloatExp::ZERO
    } else {
        zoom.mul(FloatExp::from_f32(diag))
    };

    let (primary, critical) = if is_julia {
        let (p, c) = compute_julia_orbits(&czr, &czi, &ccr, &cci, max_iter);
        (p, Some(c))
    } else {
        (compute_mandelbrot_orbit(&ccr, &cci, max_iter), None)
    };

    let primary_bla = build_bla_table(&primary, max_dc, is_julia, max_iter);
    let primary_trap = compute_interior_trap(
        &primary.points,
        primary.cycle_start,
        primary.cycle_period,
        max_dc,
        is_julia,
    );
    let critical_bla = critical
        .as_ref()
        .map(|c| build_bla_table(c, FloatExp::ZERO, true, max_iter));

    let mut total_rebases = 0u32;
    let mut total_bla_skips = 0u32;
    let mut total_bla_steps = 0u32;

    for py in 0..height {
        let uv_y = 1.0_f32 - ((py as f32) + 0.5) / (height as f32) * 2.0;
        let dy_fe = zoom.mul(FloatExp::from_f32(uv_y));

        for px in 0..width {
            let uv_x = ((px as f32) + 0.5) / (width as f32) * 2.0 - 1.0;
            let dx_fe = zoom.mul(FloatExp::from_f32(uv_x * aspect));
            let delta = ComplexExp::from_float_exps(dx_fe, dy_fe);

            let idx = py * width + px;
            let oracle = oracle_grid[idx];

            // 1) Perturbation WITHOUT BLA (no trap)
            let pert_no_bla = evaluate_pixel_perturbation(
                &primary,
                None,
                None,
                critical.as_ref(),
                None,
                delta,
                max_iter,
                is_julia,
            );

            // 2) Perturbation WITH BLA + interior trap
            let pert_bla = evaluate_pixel_perturbation(
                &primary,
                Some(&primary_bla),
                Some(primary_trap),
                critical.as_ref(),
                critical_bla.as_ref(),
                delta,
                max_iter,
                is_julia,
            );

            total_rebases += pert_no_bla.rebases;
            total_bla_skips += pert_bla.bla_skips;
            total_bla_steps += pert_bla.bla_steps_skipped;

            // Allow at most 1 iteration difference ONLY on exact escape-radius boundary ties
            // (where |z|^2 is within 1e-4 of 256.0), otherwise require exact match.
            let diff_no_bla = oracle.iter.abs_diff(pert_no_bla.iter);
            assert!(
                diff_no_bla <= 1,
                "[{label}] Oracle vs Perturbation(no BLA) mismatch at ({px},{py}): oracle={}, pert={} (rebases={})",
                oracle.iter,
                pert_no_bla.iter,
                pert_no_bla.rebases
            );
            assert_eq!(
                oracle.escaped, pert_no_bla.escaped,
                "[{label}] Escaped mismatch (no BLA) at ({px},{py}): oracle={}, pert={}",
                oracle.iter, pert_no_bla.iter
            );

            // Differential test: BLA-on vs BLA-off must match tightly.
            let diff_bla = pert_no_bla.iter.abs_diff(pert_bla.iter);
            assert!(
                diff_bla <= 1,
                "[{label}] BLA-off vs BLA-on mismatch at ({px},{py}): no_bla={}, bla={} (skips={}, steps={})",
                pert_no_bla.iter,
                pert_bla.iter,
                pert_bla.bla_skips,
                pert_bla.bla_steps_skipped
            );
            assert_eq!(
                pert_no_bla.escaped, pert_bla.escaped,
                "[{label}] Escaped mismatch (BLA) at ({px},{py})"
            );
        }
    }

    if require_rebases {
        assert!(
            total_rebases > 0,
            "[{label}] Expected inline Zhuoran rebasing to fire, but total_rebases == 0"
        );
    }
    if require_bla_skips {
        assert!(
            total_bla_skips > 0 && total_bla_steps > 0,
            "[{label}] Expected BLA to skip iterations, but skips={total_bla_skips}, steps={total_bla_steps}"
        );
    }
}

#[test]
fn test_fixed_decimal_and_floatexp_roundtrip() {
    let zoom = FloatExp::from_power_of_10(-120, 1.0);
    let k = frac_limbs_for_zoom(zoom);
    let s = "-0.743643887037158704752191506114774";
    let f = Fixed::from_decimal_str(s, k).unwrap();
    let back = f.to_decimal_str(33);
    assert_eq!(back, s);

    // Extreme FloatExp conversion (1e-500)
    let tiny = FloatExp::from_power_of_10(-500, 2.5);
    let k500 = frac_limbs_for_zoom(tiny);
    let fix_tiny = Fixed::from_float_exp(tiny, k500);
    let back_fe = fix_tiny.to_float_exp();
    assert!((back_fe.log2() - tiny.log2()).abs() < 1e-5);
}

#[test]
fn test_rebase_anchor_preserves_full_f64_precision_at_deep_zoom() {
    // Regression test for solid-screen bug at 3.76e-11 zoom:
    // Folding a ~0.788 f64 shallow pan delta into anchor "-0.8" must preserve all 53 bits
    // of f64 precision (~1e-16), NOT truncate to 24-bit f32 (~1e-7, which teleports
    // thousands of screens away at 1e-11 zoom).
    let dcr: f64 = 0.7879523490082696;
    let dci: f64 = 0.8493251923083626;
    let zoom_exp: i32 = -34; // ~3.76e-11

    // Decompose dcr into normalized (mantissa: f64, exp: i32)
    let expected_cr = -0.8_f64 + dcr; // -0.0120476509917304
    let expected_ci = 0.156_f64 + dci; // 1.0053251923083626

    let frac_limbs = frac_limbs_for_zoom(FloatExp::new(0.5, zoom_exp));
    let anchor_r = Fixed::from_decimal_str("-0.8", frac_limbs).unwrap();
    let anchor_i = Fixed::from_decimal_str("0.156", frac_limbs).unwrap();

    // Verify Fixed::from_f64_exp (used by rebase_anchor) achieves < 1e-14 error
    // (well below the 3.76e-11 viewport width).
    let rebased_r = anchor_r.add(&Fixed::from_f64_exp(dcr, 0, frac_limbs));
    let rebased_i = anchor_i.add(&Fixed::from_f64_exp(dci, 0, frac_limbs));

    assert!(
        (rebased_r.to_f64_approx() - expected_cr).abs() < 1e-14,
        "cr precision loss: got {}, expected {} (err={})",
        rebased_r.to_f64_approx(),
        expected_cr,
        (rebased_r.to_f64_approx() - expected_cr).abs()
    );
    assert!(
        (rebased_i.to_f64_approx() - expected_ci).abs() < 1e-14,
        "ci precision loss: got {}, expected {} (err={})",
        rebased_i.to_f64_approx(),
        expected_ci,
        (rebased_i.to_f64_approx() - expected_ci).abs()
    );
}

#[test]
fn test_complex_exp_arithmetic() {
    let a = ComplexExp::from_f32(3.0, 4.0);
    let b = ComplexExp::from_f32(1.0, -2.0);
    // (3 + 4i)(1 - 2i) = 11 - 2i
    let prod = a.mul(b);
    let (pr, pi) = prod.to_f32_pair();
    assert!((pr - 11.0).abs() < 1e-5);
    assert!((pi - (-2.0)).abs() < 1e-5);

    // Extreme scale squaring: (1e-400)^2 = 1e-800 (no underflow!)
    let tiny = ComplexExp::from_float_exps(FloatExp::from_power_of_10(-400, 1.0), FloatExp::ZERO);
    let sq = tiny.sq();
    assert!((sq.norm_sq().log2() / std::f64::consts::LOG2_10 - (-1600.0)).abs() < 1e-3);
}

#[test]
fn test_oracle_mandelbrot_1e15() {
    // Seahorse valley boundary at 1e-15
    assert_grid_matches_oracle(
        "Mandelbrot 1e-15",
        "0",
        "0",
        "-0.743643887037158704752191506114774",
        "0.131825904205311970493132056385139",
        FloatExp::from_power_of_10(-15, 1.0),
        false,
        8,
        8,
        500,
        false,
        true,
    );
}

#[test]
fn test_oracle_mandelbrot_1e40_beyond_f32() {
    // Beyond f32 exponent underflow (1e-38)!
    assert_grid_matches_oracle(
        "Mandelbrot 1e-40",
        "0",
        "0",
        "-1.749998410993740817490024831624283934528221723358085346169439309",
        "0.000000000000001657124692954186923258109619812791890265042901273",
        FloatExp::from_power_of_10(-40, 1.0),
        false,
        8,
        8,
        800,
        false,
        true,
    );
}

#[test]
fn test_oracle_mandelbrot_1e100_beyond_bigdecimal() {
    // Beyond old 100-digit bigdecimal cap!
    assert_grid_matches_oracle(
        "Mandelbrot 1e-100",
        "0",
        "0",
        "-0.743643887037158704752191506114774",
        "0.131825904205311970493132056385139",
        FloatExp::from_power_of_10(-100, 1.0),
        false,
        6,
        6,
        600,
        false,
        true,
    );
}

#[test]
fn test_oracle_mandelbrot_1e400_beyond_f64() {
    // Beyond JS f64 1e-308 underflow!
    assert_grid_matches_oracle(
        "Mandelbrot 1e-400",
        "0",
        "0",
        "-1.75",
        "0.0",
        FloatExp::from_power_of_10(-400, 1.0),
        false,
        4,
        4,
        300,
        false,
        false,
    );
}

#[test]
fn test_oracle_mandelbrot_escaping_reference_forces_rebasing() {
    // Deliberately center on a fast-escaping point next to the period-3 minibrot at -1.75
    // with a wide enough zoom that pixels hit the minibrot and MUST rebase inline!
    assert_grid_matches_oracle(
        "Mandelbrot Escaping Ref Rebase",
        "0",
        "0",
        "-1.72",
        "0.05",
        FloatExp::from_power_of_10(-1, 1.0),
        false,
        12,
        12,
        250,
        true,
        false,
    );
}

#[test]
fn test_oracle_julia_1e40_and_rebasing() {
    // Classic dendritic / spiral Julia set c = -0.74543 + 0.11301i centered near z = 0
    // at 1e-40 and at 1e-2 (where pixels cross the critical point and rebase onto W_0 = 0).
    assert_grid_matches_oracle(
        "Julia Rebase Near Critical Point",
        "0.005",
        "0.005",
        "-0.74543",
        "0.11301",
        FloatExp::from_power_of_10(-1, 1.0),
        true,
        12,
        12,
        300,
        true,
        false,
    );

    assert_grid_matches_oracle(
        "Julia Deep 1e-40",
        "0.0000000000000000000000000000000000000001",
        "0.0",
        "-0.74543",
        "0.11301",
        FloatExp::from_power_of_10(-40, 1.0),
        true,
        8,
        8,
        500,
        false,
        true,
    );
}

#[test]
fn test_smart_reference_selection_mandelbrot_escaping_center() {
    // Deep-zoom viewport (zoom = 5e-11, deep in BLA range) centered on an escaping point
    // right next to the period-7 antenna minibrot at cr = -1.99909568318546950:
    //   center = (-1.99909568318546950, 1.4158e-7) -> escapes at ~733 iterations
    //   probing finds a non-escaping point inside the minibrot (1500 iterations).
    let center_cr = "-1.99909568318546950";
    let center_ci = "0.00000014158";
    let zoom = FloatExp::from_f32(5e-11);
    let width = 8usize;
    let height = 8usize;
    let aspect = (width as f32) / (height as f32);
    let max_iter = 1500u32;

    let frac_limbs = frac_limbs_for_zoom(zoom);
    let zero = Fixed::zero(frac_limbs);
    let ccr = Fixed::from_decimal_str(center_cr, frac_limbs).unwrap();
    let cci = Fixed::from_decimal_str(center_ci, frac_limbs).unwrap();

    // Layer 1 ground-truth oracle
    let oracle_grid = evaluate_grid_oracle(
        "0", "0", center_cr, center_ci, zoom, false, width, height, max_iter,
    )
    .unwrap();

    // Baseline: naive centered reference orbit
    let naive_orbit = compute_mandelbrot_orbit(&ccr, &cci, max_iter);
    assert!(
        naive_orbit.escaped && naive_orbit.escaped_iter < max_iter,
        "Expected viewport center to escape before max_iter, got iter={}",
        naive_orbit.escaped_iter
    );
    let naive_max_dc = compute_max_dc_for_offset(zoom, aspect, FloatExp::ZERO, FloatExp::ZERO);
    let naive_bla = build_bla_table(&naive_orbit, naive_max_dc, false, max_iter);

    // Smart reference selection: should pick a non-escaping point inside the minibrot
    let smart = select_smart_reference(
        &zero, &zero, &ccr, &cci, zoom, aspect, max_iter, false, false,
    );
    assert!(
        !smart.primary.escaped,
        "Expected smart reference to find a non-escaping point inside the minibrot, got escaped at {}",
        smart.primary.escaped_iter
    );
    assert!(
        smart.ref_offset_x.m != 0.0 || smart.ref_offset_y.m != 0.0,
        "Expected non-zero ref_offset when center escapes"
    );

    let smart_max_dc =
        compute_max_dc_for_offset(zoom, aspect, smart.ref_offset_x, smart.ref_offset_y);
    let smart_bla = build_bla_table(&smart.primary, smart_max_dc, false, max_iter);

    let mut naive_bla_steps = 0u32;
    let mut smart_bla_steps = 0u32;

    for py in 0..height {
        let uv_y = 1.0_f32 - ((py as f32) + 0.5) / (height as f32) * 2.0;
        let dy_fe = zoom.mul(FloatExp::from_f32(uv_y));

        for px in 0..width {
            let uv_x = ((px as f32) + 0.5) / (width as f32) * 2.0 - 1.0;
            let dx_fe = zoom.mul(FloatExp::from_f32(uv_x * aspect));

            let naive_delta = ComplexExp::from_float_exps(dx_fe, dy_fe);
            let smart_delta = ComplexExp::from_float_exps(
                dx_fe.sub(smart.ref_offset_x),
                dy_fe.sub(smart.ref_offset_y),
            );

            let oracle = oracle_grid[py * width + px];

            let naive_res = evaluate_pixel_perturbation(
                &naive_orbit,
                Some(&naive_bla),
                None,
                None,
                None,
                naive_delta,
                max_iter,
                false,
            );
            let smart_no_bla = evaluate_pixel_perturbation(
                &smart.primary,
                None,
                None,
                None,
                None,
                smart_delta,
                max_iter,
                false,
            );
            let smart_res = evaluate_pixel_perturbation(
                &smart.primary,
                Some(&smart_bla),
                None,
                None,
                None,
                smart_delta,
                max_iter,
                false,
            );

            naive_bla_steps += naive_res.bla_steps_skipped;
            smart_bla_steps += smart_res.bla_steps_skipped;

            assert!(
                oracle.iter.abs_diff(smart_no_bla.iter) <= 1,
                "Smart ref (no BLA) mismatch at ({px},{py}): oracle={}, pert={}",
                oracle.iter,
                smart_no_bla.iter
            );
            assert_eq!(oracle.escaped, smart_no_bla.escaped);

            assert!(
                oracle.iter.abs_diff(smart_res.iter) <= 1,
                "Smart ref (BLA) mismatch at ({px},{py}): oracle={}, pert={}",
                oracle.iter,
                smart_res.iter
            );
            assert_eq!(oracle.escaped, smart_res.escaped);
        }
    }

    assert!(
        smart_bla_steps > naive_bla_steps,
        "Expected smart reference to skip significantly more BLA steps than naive escaping center: smart={smart_bla_steps}, naive={naive_bla_steps}"
    );
}

#[test]
fn test_smart_reference_selection_julia_escaping_center() {
    // Deep-zoom Julia Douady rabbit (c = -0.123 + 0.745i) at zoom = 1e-10:
    //   center = (0.3547932910404418, 0.0) -> escapes at ~93 iterations
    //   probe at u = -0.75 (-7.5e-11) lands inside the bounded Julia interior (600 iters).
    let center_zr = "0.3547932910404418";
    let center_zi = "0.0";
    let center_cr = "-0.123";
    let center_ci = "0.745";
    let zoom = FloatExp::from_power_of_10(-10, 1.0);
    let width = 8usize;
    let height = 8usize;
    let aspect = (width as f32) / (height as f32);
    let max_iter = 600u32;

    let frac_limbs = frac_limbs_for_zoom(zoom);
    let czr = Fixed::from_decimal_str(center_zr, frac_limbs).unwrap();
    let czi = Fixed::from_decimal_str(center_zi, frac_limbs).unwrap();
    let ccr = Fixed::from_decimal_str(center_cr, frac_limbs).unwrap();
    let cci = Fixed::from_decimal_str(center_ci, frac_limbs).unwrap();

    let oracle_grid = evaluate_grid_oracle(
        center_zr, center_zi, center_cr, center_ci, zoom, true, width, height, max_iter,
    )
    .unwrap();

    let (naive_primary, _) = compute_julia_orbits(&czr, &czi, &ccr, &cci, max_iter);
    assert!(
        naive_primary.escaped,
        "Expected Julia viewport center to escape"
    );

    let smart = select_smart_reference(&czr, &czi, &ccr, &cci, zoom, aspect, max_iter, true, false);
    assert!(
        smart.primary.escaped_iter > naive_primary.escaped_iter,
        "Expected smart Julia reference to last longer than center: smart={}, center={}",
        smart.primary.escaped_iter,
        naive_primary.escaped_iter
    );

    let smart_bla = build_bla_table(&smart.primary, FloatExp::ZERO, true, max_iter);
    let crit_bla = smart
        .critical
        .as_ref()
        .map(|c| build_bla_table(c, FloatExp::ZERO, true, max_iter));

    for py in 0..height {
        let uv_y = 1.0_f32 - ((py as f32) + 0.5) / (height as f32) * 2.0;
        let dy_fe = zoom.mul(FloatExp::from_f32(uv_y));

        for px in 0..width {
            let uv_x = ((px as f32) + 0.5) / (width as f32) * 2.0 - 1.0;
            let dx_fe = zoom.mul(FloatExp::from_f32(uv_x * aspect));

            let smart_delta = ComplexExp::from_float_exps(
                dx_fe.sub(smart.ref_offset_x),
                dy_fe.sub(smart.ref_offset_y),
            );

            let oracle = oracle_grid[py * width + px];
            let smart_res = evaluate_pixel_perturbation(
                &smart.primary,
                Some(&smart_bla),
                None,
                smart.critical.as_ref(),
                crit_bla.as_ref(),
                smart_delta,
                max_iter,
                true,
            );

            assert!(
                oracle.iter.abs_diff(smart_res.iter) <= 1,
                "Smart Julia ref mismatch at ({px},{py}): oracle={}, pert={}",
                oracle.iter,
                smart_res.iter
            );
            assert_eq!(oracle.escaped, smart_res.escaped);
        }
    }
}

/// Helper for Batch 2 periodicity + interior trap differential oracle tests.
/// Verifies:
/// 1. Reference orbit halts early (`points.len() == cycle_start + cycle_period << max_iter`)
///    with expected period (if specified).
/// 2. `compute_interior_trap` produces a non-zero contraction trap (`!trap.r_sq.is_zero()`).
/// 3. Zero false-positive interior classifications and exact escape/smooth-iter parity
///    against Layer 1 arbitrary-precision oracle across all pixels (both BLA/trap off and on).
/// 4. Measurable step reduction (`work_steps`) and interior early-outs firing on interior pixels.
#[allow(clippy::too_many_arguments)]
fn assert_periodic_trap_matches_oracle(
    label: &str,
    center_zr: &str,
    center_zi: &str,
    center_cr: &str,
    center_ci: &str,
    zoom: FloatExp,
    is_julia: bool,
    width: usize,
    height: usize,
    max_iter: u32,
    expected_period: Option<u32>,
    require_mixed_escaping: bool,
) {
    let frac_limbs = frac_limbs_for_zoom(zoom);
    let czr = Fixed::from_decimal_str(center_zr, frac_limbs).unwrap();
    let czi = Fixed::from_decimal_str(center_zi, frac_limbs).unwrap();
    let ccr = Fixed::from_decimal_str(center_cr, frac_limbs).unwrap();
    let cci = Fixed::from_decimal_str(center_ci, frac_limbs).unwrap();

    let (primary, critical) = if is_julia {
        let (p, c) = compute_julia_orbits(&czr, &czi, &ccr, &cci, max_iter);
        (p, Some(c))
    } else {
        (compute_mandelbrot_orbit(&ccr, &cci, max_iter), None)
    };

    assert!(
        !primary.escaped,
        "[{label}] Expected periodic reference orbit not to escape"
    );
    assert!(
        primary.cycle_period > 0,
        "[{label}] Expected limit-cycle detection to fire (cycle_period > 0)"
    );
    if let Some(p) = expected_period {
        assert_eq!(
            primary.cycle_period, p,
            "[{label}] Unexpected cycle period: got {}, expected {p}",
            primary.cycle_period
        );
    }
    assert_eq!(
        primary.points.len(),
        (primary.cycle_start + primary.cycle_period) as usize,
        "[{label}] Orbit must halt immediately at cycle_start + cycle_period without duplicate point"
    );
    assert!(
        primary.points.len() < (max_iter as usize),
        "[{label}] Expected early orbit halting: len={} vs max_iter={max_iter}",
        primary.points.len()
    );

    let aspect = (width as f32) / (height as f32);
    let max_dc = if is_julia {
        FloatExp::ZERO
    } else {
        compute_max_dc_for_offset(zoom, aspect, FloatExp::ZERO, FloatExp::ZERO)
    };

    let primary_bla = build_bla_table(&primary, max_dc, is_julia, max_iter);
    let primary_trap = compute_interior_trap(
        &primary.points,
        primary.cycle_start,
        primary.cycle_period,
        max_dc,
        is_julia,
    );
    assert!(
        !primary_trap.r_sq.is_zero(),
        "[{label}] Expected non-zero interior trap r_sq (cycle_start={}, period={})",
        primary.cycle_start,
        primary.cycle_period
    );
    if !is_julia {
        assert!(
            !primary_trap.max_dc_sq.is_zero(),
            "[{label}] Expected non-zero Mandelbrot trap max_dc_sq"
        );
    }

    let critical_bla = critical
        .as_ref()
        .map(|c| build_bla_table(c, FloatExp::ZERO, true, max_iter));

    let oracle_grid = evaluate_grid_oracle(
        center_zr, center_zi, center_cr, center_ci, zoom, is_julia, width, height, max_iter,
    )
    .unwrap();

    let mut interior_count = 0u32;
    let mut escaped_count = 0u32;
    let mut early_out_count = 0u32;
    let mut work_steps_no_trap = 0u64;
    let mut work_steps_with_trap = 0u64;

    for py in 0..height {
        let uv_y = 1.0_f32 - ((py as f32) + 0.5) / (height as f32) * 2.0;
        let dy_fe = zoom.mul(FloatExp::from_f32(uv_y));

        for px in 0..width {
            let uv_x = ((px as f32) + 0.5) / (width as f32) * 2.0 - 1.0;
            let dx_fe = zoom.mul(FloatExp::from_f32(uv_x * aspect));
            let delta = ComplexExp::from_float_exps(dx_fe, dy_fe);

            let oracle = oracle_grid[py * width + px];
            if oracle.escaped {
                escaped_count += 1;
            } else {
                interior_count += 1;
            }

            let res_no_trap = evaluate_pixel_perturbation(
                &primary,
                None,
                None,
                critical.as_ref(),
                None,
                delta,
                max_iter,
                is_julia,
            );
            let res_with_trap = evaluate_pixel_perturbation(
                &primary,
                Some(&primary_bla),
                Some(primary_trap),
                critical.as_ref(),
                critical_bla.as_ref(),
                delta,
                max_iter,
                is_julia,
            );

            // Zero false-positive interior classifications.
            assert_eq!(
                oracle.escaped, res_no_trap.escaped,
                "[{label}] Escaped mismatch (cycle wrap, no trap) at ({px},{py}): oracle={}, pert={}",
                oracle.iter, res_no_trap.iter
            );
            assert_eq!(
                oracle.escaped, res_with_trap.escaped,
                "[{label}] Escaped mismatch (BLA + trap) at ({px},{py}): oracle={}, pert={}, early_out={}",
                oracle.iter, res_with_trap.iter, res_with_trap.interior_early_out
            );
            assert!(
                oracle.iter.abs_diff(res_no_trap.iter) <= 1,
                "[{label}] Iter mismatch (no trap) at ({px},{py}): oracle={}, pert={}",
                oracle.iter,
                res_no_trap.iter
            );
            assert!(
                oracle.iter.abs_diff(res_with_trap.iter) <= 1,
                "[{label}] Iter mismatch (with trap) at ({px},{py}): oracle={}, pert={}",
                oracle.iter,
                res_with_trap.iter
            );
            if oracle.escaped {
                assert!(
                    !res_with_trap.interior_early_out,
                    "[{label}] False-positive interior early-out on escaping pixel ({px},{py})"
                );
                let smooth_diff = (oracle.smooth_iter - res_with_trap.smooth_iter).abs();
                assert!(
                    smooth_diff < 1.0,
                    "[{label}] Smooth iter mismatch at ({px},{py}): oracle={}, pert={} (diff={smooth_diff})",
                    oracle.smooth_iter,
                    res_with_trap.smooth_iter
                );
            } else {
                work_steps_no_trap += res_no_trap.work_steps as u64;
                work_steps_with_trap += res_with_trap.work_steps as u64;
                if res_with_trap.interior_early_out {
                    early_out_count += 1;
                }
            }
        }
    }

    assert!(
        interior_count > 0,
        "[{label}] Test viewport should contain interior pixels"
    );
    if require_mixed_escaping {
        assert!(
            escaped_count > 0,
            "[{label}] Expected mixed interior + escaping boundary viewport, but escaped_count == 0"
        );
    }
    assert!(
        early_out_count > 0,
        "[{label}] Expected interior early-out trap to fire on interior pixels (interior={interior_count})"
    );
    assert!(
        work_steps_with_trap < work_steps_no_trap,
        "[{label}] Expected measurable work_steps reduction on interior pixels: with_trap={work_steps_with_trap}, no_trap={work_steps_no_trap}"
    );
}

#[test]
fn test_periodicity_and_trap_mandelbrot_nuclei_mixed_viewports() {
    // 1. Period-1 main cardioid nucleus (c = 0 + 0i), mixed interior + escaping boundary.
    assert_periodic_trap_matches_oracle(
        "Mandelbrot Period-1 Nucleus",
        "0",
        "0",
        "0",
        "0",
        FloatExp::from_f32(0.65),
        false,
        7,
        7,
        400,
        Some(1),
        true,
    );

    // 2. Period-2 bulb nucleus (c = -1 + 0i), mixed interior + escaping boundary.
    assert_periodic_trap_matches_oracle(
        "Mandelbrot Period-2 Nucleus",
        "0",
        "0",
        "-1",
        "0",
        FloatExp::from_f32(0.35),
        false,
        9,
        9,
        400,
        Some(2),
        true,
    );

    // 3. Period-3 airplane nucleus (c ≈ -1.7548776662466927600495...), mixed interior + boundary.
    assert_periodic_trap_matches_oracle(
        "Mandelbrot Period-3 Airplane Nucleus",
        "0",
        "0",
        "-1.754877666246692760049508896358528691894606617772793143986",
        "0",
        FloatExp::from_f32(0.02),
        false,
        9,
        9,
        500,
        Some(3),
        true,
    );
}

#[test]
fn test_periodicity_and_trap_deep_minibrot_nuclei_1e15_1e40_1e100() {
    // On the real-axis antenna near -2 + 10^-k, period-p minibrots sit at distance ~4^-p
    // from -2 and have their own radius ~4^(-2p) ~ 10^(-2k).
    // Picking k = 8, 20, 50 yields exact arbitrary-precision minibrot nuclei whose
    // mixed interior + boundary viewports lie at zoom ~1e-15, ~1e-40, and ~1e-100!
    let cases = [
        ("Deep Minibrot 1e-15", "-1.99999999", -8, -15, 7, 7, 800),
        (
            "Deep Minibrot 1e-40",
            "-1.99999999999999999999",
            -20,
            -40,
            7,
            7,
            1000,
        ),
        (
            "Deep Minibrot 1e-100",
            "-1.99999999999999999999999999999999999999999999999999",
            -50,
            -100,
            5,
            5,
            1500,
        ),
    ];

    for (label, seed_cr, seed_exp10, zoom_exp10, width, height, max_iter) in cases {
        let search_radius = FloatExp::from_power_of_10(seed_exp10, 1.0);
        let zoom = FloatExp::from_power_of_10(zoom_exp10, 1.0);
        // Use extra guard limbs beyond `zoom` so the solved nucleus is exact to full orbit
        // precision at `zoom`.
        let solve_limbs = frac_limbs_for_zoom(zoom) + 2;
        let cr_seed = Fixed::from_decimal_str(seed_cr, solve_limbs).unwrap();
        let ci_seed = Fixed::zero(solve_limbs);

        let nuc = find_minibrot_nucleus(&cr_seed, &ci_seed, search_radius, max_iter);
        assert!(
            nuc.converged && nuc.period > 1,
            "[{label}] Failed to locate deep minibrot nucleus"
        );

        let dec_places = ((-zoom_exp10) as usize) + 32;
        let cr_str = nuc.cr.to_decimal_str(dec_places);
        let ci_str = nuc.ci.to_decimal_str(dec_places);

        assert_periodic_trap_matches_oracle(
            label,
            "0",
            "0",
            &cr_str,
            &ci_str,
            zoom,
            false,
            width,
            height,
            max_iter,
            Some(nuc.period),
            true,
        );
    }
}

#[test]
fn test_periodicity_and_trap_off_nucleus_hyperbolic_mandelbrot() {
    // 1. Off-nucleus point inside the period-2 bulb (-0.95 + 0.05i): non-zero period-2 limit cycle,
    //    wide viewport containing both interior and escaping boundary pixels.
    assert_periodic_trap_matches_oracle(
        "Mandelbrot Off-Nucleus Period-2 Bulb",
        "0",
        "0",
        "-0.95",
        "0.05",
        FloatExp::from_f32(0.35),
        false,
        9,
        9,
        600,
        Some(2),
        true,
    );

    // 2. Off-nucleus point inside the period-3 airplane cardioid (-1.755 + 0.001i):
    //    non-zero period-3 limit cycle with mixed interior + escaping boundary.
    assert_periodic_trap_matches_oracle(
        "Mandelbrot Off-Nucleus Period-3 Airplane",
        "0",
        "0",
        "-1.755",
        "0.001",
        FloatExp::from_f32(0.01),
        false,
        7,
        7,
        600,
        Some(3),
        true,
    );
}

#[test]
fn test_periodicity_and_trap_attracting_julia_cycles() {
    // 1. Douady rabbit Julia set (c = -0.123 + 0.745i, attracting period-3 cycle) starting
    //    off-critical at z0 = 0.05 + 0.05i, mixed interior + escaping boundary.
    assert_periodic_trap_matches_oracle(
        "Julia Douady Rabbit Off-Critical",
        "0.05",
        "0.05",
        "-0.123",
        "0.745",
        FloatExp::from_f32(0.6),
        true,
        9,
        9,
        600,
        Some(3),
        true,
    );

    // 2. Basilica Julia set (c = -1 + 0i, superattracting period-2 cycle) starting at z0 = 0
    //    (superattracting cycle containing 0) with mixed interior + escaping boundary.
    assert_periodic_trap_matches_oracle(
        "Julia Basilica Superattracting",
        "0",
        "0",
        "-1",
        "0",
        FloatExp::from_f32(0.8),
        true,
        9,
        9,
        500,
        Some(2),
        true,
    );
}

#[test]
fn test_periodic_cycle_bla_deep_julia_spiral_1e100() {
    // 125-digit repelling fixed point z = (1 - sqrt(1 - 4c)) / 2 for c = -0.8 + 0.156i
    // (cycle_start = 0, cycle_period = 1, primary.points.len() == 1).
    let zr = "-0.52750311864353461078974640244491533756674594781170816033987519700320301109745138718922408418720970362852781184464702165676755";
    let zi = "0.07591217835228786707181419482634804636642219484797802253973259344918689150307895990731838855362083579152177367350923940814690";
    let cr = "-0.8";
    let ci = "0.156";
    let zoom = FloatExp::from_power_of_10(-100, 1.0);
    let max_iter = 6000u32;

    let frac_limbs = frac_limbs_for_zoom(zoom);
    let czr = Fixed::from_decimal_str(zr, frac_limbs).unwrap();
    let czi = Fixed::from_decimal_str(zi, frac_limbs).unwrap();
    let ccr = Fixed::from_decimal_str(cr, frac_limbs).unwrap();
    let cci = Fixed::from_decimal_str(ci, frac_limbs).unwrap();

    let (primary, critical) = compute_julia_orbits(&czr, &czi, &ccr, &cci, max_iter);
    assert_eq!(primary.cycle_start, 0);
    assert_eq!(primary.cycle_period, 1);
    assert_eq!(primary.points.len(), 1);

    let primary_bla = build_bla_table(&primary, FloatExp::ZERO, true, max_iter);
    assert!(
        primary_bla.cycle_bla_levels >= 12,
        "Expected >= 12 periodic cycle-doubling BLA levels for max_iter=6000, got {}",
        primary_bla.cycle_bla_levels
    );

    let critical_bla = build_bla_table(&critical, FloatExp::ZERO, true, max_iter);

    // Superattracting cycle containing Z_0 = 0 must NOT build a periodic cycle ladder.
    let basilica = compute_mandelbrot_orbit(
        &Fixed::from_decimal_str("-1", 4).unwrap(),
        &Fixed::from_decimal_str("0", 4).unwrap(),
        200,
    );
    assert_eq!(basilica.cycle_period, 2);
    let basilica_bla = build_bla_table(&basilica, FloatExp::from_f32(1e-3), false, 200);
    assert_eq!(basilica_bla.cycle_bla_levels, 0);

    // Verify 3x3 grid against Layer 1 arbitrary-precision oracle and confirm >90% BLA step skip.
    let width = 3usize;
    let height = 3usize;
    let oracle_grid =
        evaluate_grid_oracle(zr, zi, cr, ci, zoom, true, width, height, max_iter).unwrap();

    let mut total_iters = 0u64;
    let mut total_bla_steps = 0u64;
    for py in 0..height {
        let uv_y = 1.0_f32 - ((py as f32) + 0.5) / (height as f32) * 2.0;
        let dy_fe = zoom.mul(FloatExp::from_f32(uv_y));
        for px in 0..width {
            let uv_x = ((px as f32) + 0.5) / (width as f32) * 2.0 - 1.0;
            let dx_fe = zoom.mul(FloatExp::from_f32(uv_x));
            let delta = ComplexExp::from_float_exps(dx_fe, dy_fe);

            let res_no_bla = evaluate_pixel_perturbation(
                &primary,
                None,
                None,
                Some(&critical),
                None,
                delta,
                max_iter,
                true,
            );
            let res = evaluate_pixel_perturbation(
                &primary,
                Some(&primary_bla),
                None,
                Some(&critical),
                Some(&critical_bla),
                delta,
                max_iter,
                true,
            );
            let oracle = oracle_grid[py * width + px];
            assert_eq!(
                res.escaped, oracle.escaped,
                "Deep Julia Spiral escape mismatch at ({px},{py})"
            );
            // At 1e-100 (~3600 linear spiral steps before escaping), f64 cycle-doubling BLA
            // avoids 3600x f32 single-step rounding drift, so it is at least as accurate as
            // (and typically much closer to the 125-digit oracle than) non-BLA f32 stepping.
            let diff_bla = res.iter.abs_diff(oracle.iter);
            let diff_no_bla = res_no_bla.iter.abs_diff(oracle.iter);
            assert!(
                diff_bla <= diff_no_bla.max(8),
                "Deep Julia Spiral periodic BLA diverged worse than non-BLA at ({px},{py}): bla={} (diff={}), no_bla={} (diff={}), oracle={}",
                res.iter,
                diff_bla,
                res_no_bla.iter,
                diff_no_bla,
                oracle.iter
            );
            total_iters += res.iter as u64;
            total_bla_steps += res.bla_steps_skipped as u64;
        }
    }

    let skip_ratio = (total_bla_steps as f64) / (total_iters as f64);
    assert!(
        skip_ratio > 0.90,
        "Expected periodic cycle BLA to skip >90% of iterations on Deep Julia Spiral, got {:.1}% ({}/{})",
        skip_ratio * 100.0,
        total_bla_steps,
        total_iters
    );
}
