use crate::bla::{BLATable, InteriorTrap};
use crate::fixed::{frac_limbs_for_zoom, Fixed};
use crate::float_exp::{ComplexExp, FloatExp};
use crate::orbit::{ReferenceOrbit, ESCAPE_RADIUS_SQ};

#[derive(Debug, Clone, Copy)]
pub struct PixelResult {
    pub iter: u32,
    pub escaped: bool,
    pub smooth_iter: f32,
    pub rebases: u32,
    pub bla_skips: u32,
    pub bla_steps_skipped: u32,
    pub work_steps: u32,
    pub interior_early_out: bool,
}

/// Layer 1: Arbitrary-precision ground-truth evaluator for a single pixel.
pub fn evaluate_pixel_oracle(
    z0_r: &Fixed,
    z0_i: &Fixed,
    c_r: &Fixed,
    c_i: &Fixed,
    max_iter: u32,
) -> PixelResult {
    let frac_limbs = c_r.frac_limbs();
    let total_limbs = frac_limbs + 1;

    let mut zx = z0_r.clone();
    let mut zy = z0_i.clone();
    let mut sum_xy = Fixed::zero(frac_limbs);
    let mut diff_xy = Fixed::zero(frac_limbs);
    let mut next_x = Fixed::zero(frac_limbs);
    let mut next_y = Fixed::zero(frac_limbs);
    let mut scratch = vec![0u32; Fixed::mul_scratch_len(total_limbs)];

    for iter in 0..max_iter {
        let x = zx.to_f64_approx();
        let y = zy.to_f64_approx();
        let mag_sq = x * x + y * y;
        if mag_sq > ESCAPE_RADIUS_SQ {
            let log_zn = 0.5 * mag_sq.ln();
            let nu = (log_zn / std::f64::consts::LN_2).log2();
            let smooth = (iter as f64) + 1.0 - nu;
            return PixelResult {
                iter,
                escaped: true,
                smooth_iter: smooth as f32,
                rebases: 0,
                bla_skips: 0,
                bla_steps_skipped: 0,
                work_steps: iter + 1,
                interior_early_out: false,
            };
        }

        Fixed::add_into(&zx, &zy, &mut sum_xy);
        Fixed::sub_into(&zx, &zy, &mut diff_xy);
        Fixed::mul_into(&sum_xy, &diff_xy, &mut next_x, &mut scratch);

        Fixed::mul_into(&zx, &zy, &mut next_y, &mut scratch);
        next_y.shl1_in_place();

        Fixed::add_into(&next_x, c_r, &mut zx);
        Fixed::add_into(&next_y, c_i, &mut zy);
    }

    PixelResult {
        iter: max_iter,
        escaped: false,
        smooth_iter: max_iter as f32,
        rebases: 0,
        bla_skips: 0,
        bla_steps_skipped: 0,
        work_steps: max_iter,
        interior_early_out: false,
    }
}

/// Layer 2: Exact Rust CPU mirror of the WGSL `ComplexExp` perturbation + inline Zhuoran
/// rebasing + linear BLA loop.
///
/// - For Mandelbrot (`is_julia == false`):
///   `primary_orbit` starts at `Z_0 = 0`, `dc` is the pixel offset from the reference `C`,
///   `dz_0 = 0`. Rebasing sets `dz = Z_n + dz`, `ref_iter = 0`.
/// - For Julia (`is_julia == true`):
///   `primary_orbit` starts at `Z_0 = Z_ref`, `critical_orbit` starts at `W_0 = 0`,
///   `dc = 0`, `dz_0` is the pixel offset from `Z_ref`. Rebasing switches to
///   `critical_orbit` at index 0 (`dz = Z_n + dz`, `on_critical = true`, `ref_iter = 0`).
#[allow(clippy::too_many_arguments)]
pub fn evaluate_pixel_perturbation(
    primary_orbit: &ReferenceOrbit,
    primary_bla: Option<&BLATable>,
    primary_trap: Option<InteriorTrap>,
    critical_orbit: Option<&ReferenceOrbit>,
    critical_bla: Option<&BLATable>,
    pixel_delta: ComplexExp,
    max_iter: u32,
    is_julia: bool,
) -> PixelResult {
    let escape_sq_fe = FloatExp::from_f32(ESCAPE_RADIUS_SQ as f32);

    let (mut dz, dc) = if is_julia {
        (pixel_delta, ComplexExp::ZERO)
    } else {
        (ComplexExp::ZERO, pixel_delta)
    };
    let dc_norm_sq = dc.norm_sq();

    let mut iter: u32 = 0;
    let mut ref_iter: usize = 0;
    let mut on_critical = !is_julia; // Mandelbrot is always on the Z_0 = 0 critical orbit.
    let mut rebases: u32 = 0;
    let mut bla_skips: u32 = 0;
    let mut bla_steps_skipped: u32 = 0;
    let mut work_steps: u32 = 0;

    while iter < max_iter {
        work_steps += 1;

        let active_orbit = if on_critical {
            critical_orbit.unwrap_or(primary_orbit)
        } else {
            primary_orbit
        };
        let active_bla = if on_critical {
            critical_bla.or(primary_bla)
        } else {
            primary_bla
        };

        let ref_len = active_orbit.points.len();
        if ref_len == 0 {
            break;
        }
        let is_periodic = active_orbit.cycle_period > 0;

        // Current full position z = Z_{ref_iter} + dz
        let z_ref = active_orbit.points[ref_iter];
        let z_full = z_ref.add(dz);
        let z_norm_sq = z_full.norm_sq();

        if !z_norm_sq.le(escape_sq_fe) {
            let mag_sq = z_norm_sq.to_f64();
            let log_zn = 0.5 * mag_sq.ln();
            let nu = (log_zn / std::f64::consts::LN_2).log2();
            let smooth = (iter as f64) + 1.0 - nu;
            return PixelResult {
                iter,
                escaped: true,
                smooth_iter: smooth as f32,
                rebases,
                bla_skips,
                bla_steps_skipped,
                work_steps,
                interior_early_out: false,
            };
        }

        let dz_norm_sq = dz.norm_sq();

        // 1. Contraction interior early-out BEFORE rebasing and BEFORE BLA.
        if (!is_julia || !on_critical)
            && is_periodic
            && ref_iter == active_orbit.cycle_start as usize
        {
            if let Some(trap) = primary_trap {
                if !trap.r_sq.is_zero()
                    && dz_norm_sq.lt(trap.r_sq)
                    && (is_julia || (!trap.max_dc_sq.is_zero() && dc_norm_sq.le(trap.max_dc_sq)))
                {
                    return PixelResult {
                        iter: max_iter,
                        escaped: false,
                        smooth_iter: max_iter as f32,
                        rebases,
                        bla_skips,
                        bla_steps_skipped,
                        work_steps,
                        interior_early_out: true,
                    };
                }
            }
        }

        // 2. Inline Zhuoran rebasing:
        // If |Z_n + dz|^2 < |dz|^2 OR we hit the end of a non-periodic reference orbit,
        // rebase onto the critical orbit (index 0, where Z_0 = 0).
        // Periodic orbits wrap to cycle_start instead of rebasing at ref_len - 1.
        let hit_end = !is_periodic && ref_iter + 1 >= ref_len;
        if (z_norm_sq.lt(dz_norm_sq) && (ref_iter > 0 || !on_critical)) || hit_end {
            dz = z_full;
            on_critical = true;
            rebases += 1;

            // After rebasing to index 0, take 1 exact perturbation step from Z_0 = 0:
            // dz_{next} = dz^2 + dc  (since Z_0 = 0 => 2 * Z_0 * dz = 0).
            dz = dz.sq().add(dc);
            iter += 1;
            let crit_orbit = critical_orbit.unwrap_or(primary_orbit);
            let crit_len = crit_orbit.points.len();
            ref_iter = if crit_orbit.cycle_period > 0 {
                if 1 >= crit_len {
                    crit_orbit.cycle_start as usize
                } else {
                    1
                }
            } else {
                1.min(crit_len.saturating_sub(1))
            };
            continue;
        }

        // 3. Try linear BLA skip when enabled.
        if let Some(bla) = active_bla {
            if let Some(node) = bla.lookup(ref_iter, dz_norm_sq, max_iter - iter, is_periodic) {
                let a = ComplexExp {
                    re: node.a_re,
                    im: node.a_im,
                    exp: node.a_exp,
                };
                let b = ComplexExp {
                    re: node.b_re,
                    im: node.b_im,
                    exp: node.b_exp,
                };
                dz = if is_julia {
                    a.mul(dz)
                } else {
                    a.mul(dz).add(b.mul(dc))
                };
                iter += node.steps;
                ref_iter += node.steps as usize;
                if is_periodic && ref_iter >= ref_len {
                    let cycle_start = active_orbit.cycle_start as usize;
                    let cycle_period = active_orbit.cycle_period as usize;
                    ref_iter = cycle_start + ((ref_iter - cycle_start) % cycle_period);
                }
                bla_skips += 1;
                bla_steps_skipped += node.steps;
                continue;
            }
        }

        // 4. Standard single perturbation step:
        // dz_{n+1} = (2 * Z_n + dz_n) * dz_n + dc
        let two_z_plus_dz = z_ref.scale_2(1).add(dz);
        dz = two_z_plus_dz.mul(dz).add(dc);
        iter += 1;
        ref_iter += 1;
        if is_periodic && ref_iter >= ref_len {
            ref_iter = active_orbit.cycle_start as usize;
        }
    }

    PixelResult {
        iter: max_iter,
        escaped: false,
        smooth_iter: max_iter as f32,
        rebases,
        bla_skips,
        bla_steps_skipped,
        work_steps,
        interior_early_out: false,
    }
}

/// Convenience helper for Layer 1 grid evaluation over an `nx x ny` viewport centered at
/// `(center_zr, center_zi, center_cr, center_ci)` with half-height `zoom`.
#[allow(clippy::too_many_arguments)]
pub fn evaluate_grid_oracle(
    center_zr: &str,
    center_zi: &str,
    center_cr: &str,
    center_ci: &str,
    zoom: FloatExp,
    is_julia: bool,
    width: usize,
    height: usize,
    max_iter: u32,
) -> Result<Vec<PixelResult>, String> {
    let frac_limbs = frac_limbs_for_zoom(zoom);
    let czr = Fixed::from_decimal_str(center_zr, frac_limbs)?;
    let czi = Fixed::from_decimal_str(center_zi, frac_limbs)?;
    let ccr = Fixed::from_decimal_str(center_cr, frac_limbs)?;
    let cci = Fixed::from_decimal_str(center_ci, frac_limbs)?;

    let aspect = (width as f32) / (height as f32);
    let mut results = Vec::with_capacity(width * height);

    for py in 0..height {
        let uv_y = 1.0_f32 - ((py as f32) + 0.5) / (height as f32) * 2.0;
        let dy_fe = zoom.mul(FloatExp::from_f32(uv_y));
        let dy_fix = Fixed::from_float_exp(dy_fe, frac_limbs);

        for px in 0..width {
            let uv_x = ((px as f32) + 0.5) / (width as f32) * 2.0 - 1.0;
            let dx_fe = zoom.mul(FloatExp::from_f32(uv_x * aspect));
            let dx_fix = Fixed::from_float_exp(dx_fe, frac_limbs);

            let res = if is_julia {
                let zr = czr.add(&dx_fix);
                let zi = czi.add(&dy_fix);
                evaluate_pixel_oracle(&zr, &zi, &ccr, &cci, max_iter)
            } else {
                let cr = ccr.add(&dx_fix);
                let ci = cci.add(&dy_fix);
                evaluate_pixel_oracle(&czr, &czi, &cr, &ci, max_iter)
            };
            results.push(res);
        }
    }

    Ok(results)
}
