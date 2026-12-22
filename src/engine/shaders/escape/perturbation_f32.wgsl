// Tier 2: Native hardware f32 single-reference perturbation + linear BLA + inline Zhuoran rebasing.
// Covers zoom 1e-11 down to ~1e-28 using pure vec2<f32> hardware FMA instructions (~5-10x faster
// than software ComplexExp), reusing the exact same primary/critical orbit & BLA storage buffers.
//
// Uses L-infinity / unsquared radius comparison (|dz|_inf * sqrt(2) < R) so BLA and rebasing
// stay immune to f32 squaring underflow all the way down to ~1e-28.

fn fe_sqrt_to_f32(m: f32, exp: i32) -> f32 {
  if (m <= 0.0) {
    return 0.0;
  }
  if ((exp & 1) == 0) {
    return fe_ldexp(sqrt(m), exp >> 1);
  }
  return fe_ldexp(sqrt(m * 2.0), (exp - 1) >> 1);
}

fn finalize_perturbation_f32_escape(
  iter: f32,
  z_full: vec2<f32>,
  der: vec2<f32>,
  der_exp: i32,
  tia_sum: f32,
) -> vec4<f32> {
  let mag_sq = max(dot(z_full, z_full), 1.0001);
  let log_zn = 0.5 * log(mag_sq);
  let nu = log(max(log_zn / log(2.0), 1e-6)) / log(2.0);
  let smooth_iter = iter + 1.0 - nu;

  let abs_z_fe = fe_from_f32(sqrt(mag_sq));
  let abs_der_fe = fe_normalize(length(der), der_exp);
  let scale_fe = fe_normalize(camera.scale_mantissa, camera.scale_exp);
  let denom = fe_mul(abs_der_fe, scale_fe);
  var de: f32 = 0.0;
  if (denom.m > 0.0) {
    let numer = fe_mul(abs_z_fe, fe_from_f32(0.5 * max(log_zn, 0.0)));
    de = clamp(fe_to_f32(fe_div(numer, denom)), 0.0, 1e6);
  }

  var nx: f32 = 0.0;
  var ny: f32 = 0.0;
  let der_m2 = dot(der, der);
  if (der_m2 > 0.0) {
    let ux = z_full.x * der.x + z_full.y * der.y;
    let uy = z_full.y * der.x - z_full.x * der.y;
    let u_len = sqrt(ux * ux + uy * uy);
    if (u_len > 0.0) {
      nx = ux / u_len;
      ny = uy / u_len;
    }
  }

  if (coloring_mode == 1.0) {
    let avg_tia = select(0.0, tia_sum / max(iter, 1.0), iter > 0.0);
    return vec4<f32>(avg_tia, de, nx, ny);
  }
  return vec4<f32>(smooth_iter, de, nx, ny);
}

fn calculate_perturbation_f32(
  pixel_delta: vec2<f32>,
  max_iter_f: f32,
  pixel_idx: u32,
) -> vec4<f32> {
  let max_iter = u32(max_iter_f);
  let is_julia = camera.is_julia != 0u;
  let primary_len = camera.primary_len;
  let critical_len = camera.critical_len;

  var dz: vec2<f32>;
  var dc: vec2<f32>;
  var der: vec2<f32>;
  var der_exp: i32 = 0;
  var iter: u32 = 0u;
  var ref_iter: u32 = 0u;
  var on_critical: bool = !is_julia;
  var tia_sum: f32 = 0.0;

  if (is_julia) {
    dc = vec2<f32>(0.0, 0.0);
  } else {
    dc = pixel_delta;
  }

  let cp = checkpoint[pixel_idx];
  if (camera.load_checkpoint > 0.5 && cp.iter != 0.0) {
    if (cp.iter < 0.0) {
      return vec4<f32>(cp.zx_hi, cp.zy_hi, cp.der_x, cp.der_y);
    }
    dz = vec2<f32>(cp.zx_hi, cp.zy_hi);
    der = vec2<f32>(cp.der_x, cp.der_y);
    der_exp = cp.der_exp;
    iter = u32(cp.iter);
    ref_iter = cp.ref_iter;
    on_critical = (cp.flags & 1u) != 0u;
    tia_sum = cp.tia_sum;
  } else {
    if (is_julia) {
      dz = pixel_delta;
      der = vec2<f32>(1.0, 0.0);
    } else {
      dz = vec2<f32>(0.0, 0.0);
      der = vec2<f32>(0.0, 0.0);
    }
  }

  // Unsquared L-infinity trap bounds immune to f32 squaring underflow down to ~1e-28.
  let trap_r = fe_sqrt_to_f32(camera.primary_trap_r_sq_m, camera.primary_trap_r_sq_exp);
  let trap_dc = fe_sqrt_to_f32(camera.primary_trap_dc_sq_m, camera.primary_trap_dc_sq_exp);
  let dc_bound = max(abs(dc.x), abs(dc.y)) * 1.4142136;
  let has_primary_trap = camera.primary_cycle_period > 0u && trap_r > 0.0;
  let dc_in_trap = is_julia || (trap_dc > 0.0 && dc_bound <= trap_dc);
  let bla_max_dc = FloatExp(camera.bla_max_dc_m, camera.bla_max_dc_exp);
  let dc_within_bla = is_julia || bla_max_dc.m <= 0.0 || fe_le_nonneg(ce_abs(ce_from_f32(dc.x, dc.y)), bla_max_dc);

  let step_budget = max(u32(camera.step_limit), 1u);
  var work_steps: u32 = 0u;

  // Hoist loop-invariant BLA metadata out of the hot loop to avoid 3 global storage reads/iter.
  let p_num_levels = bla_offsets[2u * MAX_BLA_LEVELS];
  let c_num_levels = bla_offsets[2u * MAX_BLA_LEVELS + 1u];
  let p_cycle_bla_offset = bla_offsets[2u * MAX_BLA_LEVELS + 2u];
  let p_cycle_bla_levels = bla_offsets[2u * MAX_BLA_LEVELS + 3u];
  let c_cycle_bla_offset = bla_offsets[2u * MAX_BLA_LEVELS + 4u];
  let c_cycle_bla_levels = bla_offsets[2u * MAX_BLA_LEVELS + 5u];
  var inv_der_scale: f32 = fe_ldexp(1.0, -der_exp);

  while (iter < max_iter && work_steps < step_budget) {
    let use_crit = is_julia && on_critical;
    let active_len = select(primary_len, critical_len, use_crit);
    if (active_len == 0u) {
      break;
    }

    let active_cycle_start = select(camera.primary_cycle_start, camera.critical_cycle_start, use_crit);
    let active_cycle_period = select(camera.primary_cycle_period, camera.critical_cycle_period, use_crit);
    let is_periodic = active_cycle_period > 0u;
    let dz_inf = max(abs(dz.x), abs(dz.y));

    // 1. Contraction interior early-out BEFORE BLA (unsquared L-infinity bound):
    if (!use_crit && has_primary_trap && dc_in_trap && ref_iter == camera.primary_cycle_start) {
      if (dz_inf * 1.4142136 < trap_r) {
        let ret = vec4<f32>(max_iter_f, 0.0, 0.0, 0.0);
        checkpoint[pixel_idx] = CheckpointState(
          ret.x, 0.0, ret.y, 0.0, ret.z, ret.w, -1.0, 0.0, 0, 0, 0u, 0u
        );
        return ret;
      }
    }

    let safe_ref_idx = min(ref_iter, active_len - 1u);
    var z_ref_ce: ComplexExp;
    if (use_crit) {
      z_ref_ce = critical_orbit[safe_ref_idx];
    } else {
      z_ref_ce = primary_orbit[safe_ref_idx];
    }
    let z_ref = ce_to_vec2(z_ref_ce);

    // Fast-path linear BLA skip using unsquared L-infinity bound (|dz|_inf * sqrt(2) < R).
    // Since every BLA node has R <= 2^-22 * |z_ref| <= 2^-21 * z_ref_inf, skip all BLA VRAM
    // fetches whenever dz_inf * 2^21 >= z_ref_inf.
    let num_levels = select(p_num_levels, c_num_levels, use_crit);
    let cycle_bla_offset = select(p_cycle_bla_offset, c_cycle_bla_offset, use_crit);
    let cycle_bla_levels = select(p_cycle_bla_levels, c_cycle_bla_levels, use_crit);
    let z_ref_inf = max(abs(z_ref.x), abs(z_ref.y));
    let dz_in_bla_range = dz_inf * 2097152.0 < z_ref_inf;

    // Fast-path A: Periodic cycle-doubling BLA ladder when at active_cycle_start.
    // Disabled when coloring_mode == 1.0 (Stripe Average) so every iteration contributes to tia_sum.
    if (coloring_mode != 1.0 && dc_within_bla && is_periodic && ref_iter == active_cycle_start && cycle_bla_levels > 0u && dz_in_bla_range) {
      let dz_bound = dz_inf * 1.4142136;
      var skipped = false;
      for (var l_i: i32 = i32(cycle_bla_levels) - 1; l_i >= 0; l_i -= 1) {
        let idx = cycle_bla_offset + u32(l_i);
        var node: DeepBLANode;
        if (use_crit) {
          node = critical_bla[idx];
        } else {
          node = primary_bla[idx];
        }
        let steps = node.steps;
        if (iter + steps > max_iter) {
          continue;
        }
        if (node.r_sq_m > 0.0) {
          let r = fe_sqrt_to_f32(node.r_sq_m, node.r_sq_exp);
          if (dz_bound < r && node.a_exp < 70 && node.a_exp > -40 && node.b_exp < 110) {
            let a = ce_to_vec2(ComplexExp(node.a_re, node.a_im, node.a_exp, 0u));
            let b = ce_to_vec2(ComplexExp(node.b_re, node.b_im, node.b_exp, 0u));
            if (is_julia) {
              dz = complex_mul(a, dz);
              der = complex_mul(a, der);
            } else {
              dz = complex_mul(a, dz) + complex_mul(b, dc);
              der = complex_mul(a, der) + inv_der_scale * b;
            }
            let d_inf = max(abs(der.x), abs(der.y));
            if (d_inf > 1e16 || (d_inf > 0.0 && d_inf < 1e-16)) {
              let fe_d = fe_normalize(d_inf, 0);
              der = der * fe_ldexp(1.0, -fe_d.exp);
              der_exp += fe_d.exp;
              inv_der_scale = fe_ldexp(1.0, -der_exp);
            }
            iter += steps;
            work_steps += 1u;
            skipped = true;
            break;
          }
        }
      }
      if (skipped) {
        continue;
      }
    }

    // Fast-path B: Standard binary-tree BLA along the orbit prefix/body.
    // Skip level 0 (1-step BLA on odd ref_iter): a 48B VRAM node fetch + sqrt is slower than
    // taking the single native f32 step directly (which advances ref_iter to an even index).
    // Disabled when coloring_mode == 1.0 (Stripe Average) so every iteration contributes to tia_sum.
    if (coloring_mode != 1.0 && dc_within_bla && ref_iter > 0u && (ref_iter & 1u) == 0u && num_levels > 1u && (is_periodic || ref_iter + 2u < active_len) && dz_in_bla_range) {
      let dz_bound = dz_inf * 1.4142136;
      let offsets_base = select(0u, MAX_BLA_LEVELS, use_crit);
      let tz = countTrailingZeros(ref_iter);
      let max_level = min(tz, num_levels - 1u);
      var skipped = false;

      for (var l_i: i32 = i32(max_level); l_i >= 1; l_i -= 1) {
        let level = u32(l_i);
        let steps = 1u << level;
        let exceeds_orbit = select(ref_iter + steps >= active_len, ref_iter + steps > active_len, is_periodic);
        if (iter + steps > max_iter || exceeds_orbit) {
          continue;
        }
        let idx = bla_offsets[offsets_base + level] + (ref_iter >> level);
        var node: DeepBLANode;
        if (use_crit) {
          node = critical_bla[idx];
        } else {
          node = primary_bla[idx];
        }
        if (node.r_sq_m > 0.0) {
          let r = fe_sqrt_to_f32(node.r_sq_m, node.r_sq_exp);
          if (dz_bound < r) {
            // Only take the native f32 BLA skip if A and B fit in safe f32 product range
            // (|a| < 2^70 avoids a*der overflow when |der| <= 1e16; |a| > 2^-40 avoids a*dz underflow).
            if (node.a_exp < 70 && node.a_exp > -40 && node.b_exp < 110) {
              let a = ce_to_vec2(ComplexExp(node.a_re, node.a_im, node.a_exp, 0u));
              let b = ce_to_vec2(ComplexExp(node.b_re, node.b_im, node.b_exp, 0u));
              if (is_julia) {
                dz = complex_mul(a, dz);
                der = complex_mul(a, der);
              } else {
                dz = complex_mul(a, dz) + complex_mul(b, dc);
                der = complex_mul(a, der) + inv_der_scale * b;
              }
              let d_inf = max(abs(der.x), abs(der.y));
              if (d_inf > 1e16 || (d_inf > 0.0 && d_inf < 1e-16)) {
                let fe_d = fe_normalize(d_inf, 0);
                der = der * fe_ldexp(1.0, -fe_d.exp);
                der_exp += fe_d.exp;
                inv_der_scale = fe_ldexp(1.0, -der_exp);
              }
              iter += steps;
              ref_iter += steps;
              if (is_periodic && ref_iter >= active_len) {
                ref_iter = active_cycle_start;
              }
              work_steps += 1u;
              skipped = true;
              break;
            }
          }
        }
      }

      if (skipped) {
        continue;
      }
    }

    let z_full = z_ref + dz;
    let z_mag_sq = dot(z_full, z_full);

    if (z_mag_sq > 256.0) {
      let ret = finalize_perturbation_f32_escape(f32(iter), z_full, der, der_exp, tia_sum);
      checkpoint[pixel_idx] = CheckpointState(
        ret.x, 0.0, ret.y, 0.0, ret.z, ret.w, -1.0, 0.0, 0, 0, 0u, 0u
      );
      return ret;
    }

    if (coloring_mode == 1.0 && iter > 0u) {
      tia_sum += 0.5 + 0.5 * sin(3.0 * atan2(z_full.y, z_full.x));
    }

    // Running derivative update: der_{n+1} = 2 * z_full * der_n (+ 1 * 2^-der_exp for Mandelbrot)
    let two_z_der = 2.0 * complex_mul(z_full, der);
    if (is_julia) {
      der = two_z_der;
    } else {
      der = vec2<f32>(two_z_der.x + inv_der_scale, two_z_der.y);
    }
    let d_inf = max(abs(der.x), abs(der.y));
    if (d_inf > 1e16 || (d_inf > 0.0 && d_inf < 1e-16)) {
      let fe_d = fe_normalize(d_inf, 0);
      der = der * fe_ldexp(1.0, -fe_d.exp);
      der_exp += fe_d.exp;
      inv_der_scale = fe_ldexp(1.0, -der_exp);
    }

    // Inline Zhuoran rebasing: |z_full|^2 < |dz|^2 (avoiding f32 squaring underflow when dz_inf < 1e-15).
    var z_smaller = false;
    let z_inf = max(abs(z_full.x), abs(z_full.y));
    if (dz_inf > 0.0 && z_inf <= dz_inf * 1.4142136) {
      if (dz_inf > 1e-15) {
        z_smaller = z_mag_sq < dot(dz, dz);
      } else {
        let s = 1.0 / dz_inf;
        let zs = z_full * s;
        let dzs = dz * s;
        z_smaller = dot(zs, zs) < dot(dzs, dzs);
      }
    }

    let should_rebase = (z_smaller && (ref_iter > 0u || !on_critical))
      || (!is_periodic && ref_iter + 1u >= active_len);
    if (should_rebase) {
      dz = z_full;
      on_critical = true;
      dz = complex_sq(dz) + dc;
      iter += 1u;
      work_steps += 1u;
      let next_len = select(primary_len, critical_len, is_julia);
      let next_cycle_start = select(camera.primary_cycle_start, camera.critical_cycle_start, is_julia);
      let next_cycle_period = select(camera.primary_cycle_period, camera.critical_cycle_period, is_julia);
      if (next_cycle_period > 0u) {
        ref_iter = select(1u, next_cycle_start, 1u >= next_len);
      } else {
        ref_iter = min(1u, max(next_len, 1u) - 1u);
      }
      continue;
    }

    // Pure hardware FMA single perturbation step: dz_{n+1} = (2 * Z_n + dz_n) * dz_n + dc
    let two_z_plus_dz = 2.0 * z_ref + dz;
    dz = complex_mul(two_z_plus_dz, dz) + dc;
    iter += 1u;
    ref_iter += 1u;
    if (is_periodic && ref_iter >= active_len) {
      ref_iter = active_cycle_start;
    }
    work_steps += 1u;
  }

  if (iter >= max_iter) {
    let ret = vec4<f32>(max_iter_f, 0.0, 0.0, 0.0);
    checkpoint[pixel_idx] = CheckpointState(
      ret.x, 0.0, ret.y, 0.0, ret.z, ret.w, -1.0, 0.0, 0, 0, 0u, 0u
    );
    return ret;
  }

  let flags = select(0u, 1u, on_critical);
  checkpoint[pixel_idx] = CheckpointState(
    dz.x, 0.0, dz.y, 0.0, der.x, der.y, f32(iter), tia_sum, 0, der_exp, ref_iter, flags
  );
  completion_flag[0] = 0u;
  return vec4<f32>(-2.0, 0.0, 0.0, 0.0);
}
