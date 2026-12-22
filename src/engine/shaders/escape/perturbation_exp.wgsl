// Single-reference ComplexExp perturbation with inline Zhuoran rebasing
// for both Mandelbrot (Z_0 = 0) and Julia (primary Z_0 = Z_ref + critical W_0 = 0).
//
// Also tracks the running derivative `der` in ComplexExp so Distance Estimation (DE)
// and surface normals never overflow or produce NaNs at arbitrary depths (1e-1000+).

fn finalize_perturbation_escape(
  iter: f32,
  z_full: ComplexExp,
  der: ComplexExp,
  tia_sum: f32,
) -> vec4<f32> {
  let z_vec = ce_to_vec2(z_full);
  let mag_sq = max(dot(z_vec, z_vec), 1.0001);
  let log_zn = 0.5 * log(mag_sq);
  let nu = log(max(log_zn / log(2.0), 1e-6)) / log(2.0);
  let smooth_iter = iter + 1.0 - nu;

  // Distance Estimation in world units (scaled cleanly via FloatExp to avoid overflow):
  // DE = 0.5 * |z| * ln(|z|) / (|der| * scale) — unified across all 4 compute tiers so
  // 3D lighting height and contour spacing remain invariant across tier handoffs.
  let abs_z_fe = ce_abs(z_full);
  let abs_der_fe = ce_abs(der);
  let scale_fe = fe_normalize(camera.scale_mantissa, camera.scale_exp);
  let denom = fe_mul(abs_der_fe, scale_fe);
  var de: f32 = 0.0;
  if (denom.m > 0.0) {
    let numer = fe_mul(abs_z_fe, fe_from_f32(0.5 * max(log_zn, 0.0)));
    de = clamp(fe_to_f32(fe_div(numer, denom)), 0.0, 1e6);
  }

  // Surface normal u = normalize(z / der):
  // Since normalization cancels all positive scalar factors (including 2^(z.exp - der.exp)),
  // we compute the quotient purely on the normalized mantissas — 100% immune to overflow/underflow!
  var nx: f32 = 0.0;
  var ny: f32 = 0.0;
  let der_m2 = der.re * der.re + der.im * der.im;
  if (der_m2 > 0.0) {
    let ux = z_full.re * der.re + z_full.im * der.im;
    let uy = z_full.im * der.re - z_full.re * der.im;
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

fn calculate_perturbation_exp(
  pixel_delta: ComplexExp,
  max_iter_f: f32,
  pixel_idx: u32,
) -> vec4<f32> {
  let max_iter = u32(max_iter_f);
  let is_julia = camera.is_julia != 0u;
  let primary_len = camera.primary_len;
  let critical_len = camera.critical_len;
  let escape_sq_fe = fe_from_f32(256.0);

  var dz: ComplexExp;
  var dc: ComplexExp;
  var der: ComplexExp;
  var iter: u32 = 0u;
  var ref_iter: u32 = 0u;
  var on_critical: bool = !is_julia;
  var tia_sum: f32 = 0.0;

  if (is_julia) {
    dc = ce_zero();
  } else {
    dc = pixel_delta;
  }

  let cp = checkpoint[pixel_idx];
  if (camera.load_checkpoint > 0.5 && cp.iter != 0.0) {
    if (cp.iter < 0.0) {
      return vec4<f32>(cp.zx_hi, cp.zy_hi, cp.der_x, cp.der_y);
    }
    dz = ComplexExp(cp.zx_hi, cp.zy_hi, cp.dz_exp, 0u);
    der = ComplexExp(cp.der_x, cp.der_y, cp.der_exp, 0u);
    iter = u32(cp.iter);
    ref_iter = cp.ref_iter;
    on_critical = (cp.flags & 1u) != 0u;
    tia_sum = cp.tia_sum;
  } else {
    if (is_julia) {
      dz = pixel_delta;
      der = ce_one();
    } else {
      dz = ce_zero();
      der = ce_zero();
    }
  }

  let dc_norm_sq = ce_norm_sq(dc);
  let primary_trap_r_sq = FloatExp(camera.primary_trap_r_sq_m, camera.primary_trap_r_sq_exp);
  let primary_trap_dc_sq = FloatExp(camera.primary_trap_dc_sq_m, camera.primary_trap_dc_sq_exp);
  let has_primary_trap = camera.primary_cycle_period > 0u && primary_trap_r_sq.m > 0.0;
  let dc_in_trap = is_julia || (primary_trap_dc_sq.m > 0.0 && fe_le_nonneg(dc_norm_sq, primary_trap_dc_sq));
  let bla_max_dc = FloatExp(camera.bla_max_dc_m, camera.bla_max_dc_exp);
  let dc_within_bla = is_julia || bla_max_dc.m <= 0.0 || fe_le_nonneg(ce_abs(dc), bla_max_dc);

  let step_budget = max(u32(camera.step_limit), 1u);
  var work_steps: u32 = 0u;

  // Hoist loop-invariant BLA metadata out of the hot loop.
  let p_num_levels = bla_offsets[2u * MAX_BLA_LEVELS];
  let c_num_levels = bla_offsets[2u * MAX_BLA_LEVELS + 1u];
  let p_cycle_bla_offset = bla_offsets[2u * MAX_BLA_LEVELS + 2u];
  let p_cycle_bla_levels = bla_offsets[2u * MAX_BLA_LEVELS + 3u];
  let c_cycle_bla_offset = bla_offsets[2u * MAX_BLA_LEVELS + 4u];
  let c_cycle_bla_levels = bla_offsets[2u * MAX_BLA_LEVELS + 5u];

  while (iter < max_iter && work_steps < step_budget) {
    let use_crit = is_julia && on_critical;
    let active_len = select(primary_len, critical_len, use_crit);
    if (active_len == 0u) {
      break;
    }

    let active_cycle_start = select(camera.primary_cycle_start, camera.critical_cycle_start, use_crit);
    let active_cycle_period = select(camera.primary_cycle_period, camera.critical_cycle_period, use_crit);
    let is_periodic = active_cycle_period > 0u;

    // 1. Contraction interior early-out BEFORE BLA:
    if (!use_crit && has_primary_trap && dc_in_trap && ref_iter == camera.primary_cycle_start) {
      let dz_trap_norm_sq = ce_norm_sq(dz);
      if (fe_lt_nonneg(dz_trap_norm_sq, primary_trap_r_sq)) {
        let ret = vec4<f32>(max_iter_f, 0.0, 0.0, 0.0);
        checkpoint[pixel_idx] = CheckpointState(
          ret.x, 0.0, ret.y, 0.0, ret.z, ret.w, -1.0, 0.0, 0, 0, 0u, 0u
        );
        return ret;
      }
    }

    let safe_ref_idx = min(ref_iter, active_len - 1u);
    var z_ref: ComplexExp;
    if (use_crit) {
      z_ref = critical_orbit[safe_ref_idx];
    } else {
      z_ref = primary_orbit[safe_ref_idx];
    }

    // Fast-path: when |dz| < 2^-20 * |z_ref| (necessary condition for any BLA node with
    // BLA_EPSILON_EXP = -22), attempt linear BLA skip directly before ce_add(z_ref, dz).
    let num_levels = select(p_num_levels, c_num_levels, use_crit);
    let cycle_bla_offset = select(p_cycle_bla_offset, c_cycle_bla_offset, use_crit);
    let cycle_bla_levels = select(p_cycle_bla_levels, c_cycle_bla_levels, use_crit);

    // Fast-path A: Periodic cycle-doubling BLA ladder when at active_cycle_start.
    // Skips cycle_period * 2^k steps in O(1) while leaving ref_iter at active_cycle_start.
    // Disabled when coloring_mode == 1.0 (Stripe Average) so every iteration contributes to tia_sum.
    let dz_is_tiny = ce_is_zero(dz) || dz.exp < z_ref.exp - 20;
    if (coloring_mode != 1.0 && dc_within_bla && is_periodic && ref_iter == active_cycle_start && cycle_bla_levels > 0u && dz_is_tiny) {
      let dz_norm_sq_fast = ce_norm_sq(dz);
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
        let r_sq = FloatExp(node.r_sq_m, node.r_sq_exp);
        if (r_sq.m > 0.0 && fe_lt_nonneg(dz_norm_sq_fast, r_sq)) {
          let a = ComplexExp(node.a_re, node.a_im, node.a_exp, 0u);
          let b = ComplexExp(node.b_re, node.b_im, node.b_exp, 0u);
          if (is_julia) {
            dz = ce_mul(a, dz);
            der = ce_mul(a, der);
          } else {
            dz = ce_add(ce_mul(a, dz), ce_mul(b, dc));
            der = ce_add(ce_mul(a, der), b);
          }
          iter += steps;
          work_steps += 1u;
          skipped = true;
          break;
        }
      }
      if (skipped) {
        continue;
      }
    }

    // Fast-path B: Standard binary-tree BLA along the orbit prefix/body (skip level-0 1-step nodes).
    // Disabled when coloring_mode == 1.0 (Stripe Average) so every iteration contributes to tia_sum.
    if (coloring_mode != 1.0 && dc_within_bla && ref_iter > 0u && (ref_iter & 1u) == 0u && num_levels > 1u && (is_periodic || ref_iter + 2u < active_len) && dz_is_tiny) {
      let dz_norm_sq_fast = ce_norm_sq(dz);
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
        let r_sq = FloatExp(node.r_sq_m, node.r_sq_exp);
        if (r_sq.m > 0.0 && fe_lt_nonneg(dz_norm_sq_fast, r_sq)) {
          let a = ComplexExp(node.a_re, node.a_im, node.a_exp, 0u);
          let b = ComplexExp(node.b_re, node.b_im, node.b_exp, 0u);
          if (is_julia) {
            dz = ce_mul(a, dz);
            der = ce_mul(a, der);
          } else {
            dz = ce_add(ce_mul(a, dz), ce_mul(b, dc));
            der = ce_add(ce_mul(a, der), b);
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

      if (skipped) {
        continue;
      }
    }

    // Fast-path C: Native hardware f32 inner loop once |dz| has grown into normal f32 range
    // (>= 2^-44 ≈ 5.7e-14) and dc is either zero, fits in f32, or is >46 bits smaller than dz.
    // Preserves the exact 24-bit mantissa of ComplexExp while running ~5-8x faster per iteration.
    if (!ce_is_zero(dz) && dz.exp >= -44 && (is_julia || (der.exp >= -100 && (dc.exp < -90 || dc.exp >= -44)))) {
      let dc_f32 = ce_to_vec2(dc);
      let dc_flushed = !is_julia && dc.exp < -120;
      var dz_f32 = ce_to_vec2(dz);
      var der_f32 = vec2<f32>(der.re, der.im);
      var der_exp = der.exp;
      var inv_der_scale: f32 = fe_ldexp(1.0, -der_exp);
      var escaped_f32 = false;
      var did_f32_work = false;
      var z_escape_f32 = vec2<f32>(0.0, 0.0);

      while (iter < max_iter && work_steps < step_budget) {
        let f_use_crit = is_julia && on_critical;
        let f_active_len = select(primary_len, critical_len, f_use_crit);
        if (f_active_len == 0u) {
          break;
        }
        if (!f_use_crit && has_primary_trap && dc_in_trap && ref_iter == camera.primary_cycle_start) {
          break;
        }
        if (!is_julia && der_exp < -100) {
          break;
        }
        let dz_inf = max(abs(dz_f32.x), abs(dz_f32.y));
        if (dz_inf < 2.5e-14) {
          break;
        }

        let f_safe_idx = min(ref_iter, f_active_len - 1u);
        var f_z_ref_ce: ComplexExp;
        if (f_use_crit) {
          f_z_ref_ce = critical_orbit[f_safe_idx];
        } else {
          f_z_ref_ce = primary_orbit[f_safe_idx];
        }
        if (f_z_ref_ce.exp < -48 && !ce_is_zero(f_z_ref_ce)) {
          break;
        }
        let f_z_ref = ce_to_vec2(f_z_ref_ce);

        // If |dz| < 2^-21 * |z_ref| (within BLA linearity radius), return to ComplexExp BLA path.
        let f_cycle_start = select(camera.primary_cycle_start, camera.critical_cycle_start, f_use_crit);
        let f_cycle_period = select(camera.primary_cycle_period, camera.critical_cycle_period, f_use_crit);
        let f_is_periodic = f_cycle_period > 0u;
        let f_z_ref_inf = max(abs(f_z_ref.x), abs(f_z_ref.y));
        if (coloring_mode != 1.0 && dc_within_bla && dz_inf * 2097152.0 < f_z_ref_inf && (ref_iter > 0u || (f_is_periodic && ref_iter == f_cycle_start))) {
          break;
        }

        let f_z_full = f_z_ref + dz_f32;
        let f_z_mag_sq = dot(f_z_full, f_z_full);
        if (f_z_mag_sq > 256.0) {
          z_escape_f32 = f_z_full;
          escaped_f32 = true;
          break;
        }
        // Guard against near-critical cancellation (|z_full|^2 < 1e-20) where a flushed dc or
        // +1 derivative term would be lost in f32 — hand back to exact ComplexExp before mutating state.
        if (f_z_mag_sq < 1e-20) {
          break;
        }

        let f_dz_mag_sq = dot(dz_f32, dz_f32);
        let f_should_rebase = (f_z_mag_sq < f_dz_mag_sq && (ref_iter > 0u || !on_critical))
          || (!f_is_periodic && ref_iter + 1u >= f_active_len);

        var f_next_dz = vec2<f32>(0.0, 0.0);
        if (!f_should_rebase) {
          let f_prod = complex_mul(2.0 * f_z_ref + dz_f32, dz_f32);
          if (dc_flushed && max(abs(f_prod.x), abs(f_prod.y)) < 1e-20) {
            break;
          }
          f_next_dz = f_prod + dc_f32;
        }

        if (coloring_mode == 1.0 && iter > 0u) {
          tia_sum += 0.5 + 0.5 * sin(3.0 * atan2(f_z_full.y, f_z_full.x));
        }

        let f_two_z_der = 2.0 * complex_mul(f_z_full, der_f32);
        if (is_julia) {
          der_f32 = f_two_z_der;
        } else {
          der_f32 = vec2<f32>(f_two_z_der.x + inv_der_scale, f_two_z_der.y);
        }
        let f_d_inf = max(abs(der_f32.x), abs(der_f32.y));
        if (f_d_inf > 1e16 || (f_d_inf > 0.0 && f_d_inf < 1e-16)) {
          let fe_d = fe_normalize(f_d_inf, 0);
          der_f32 = der_f32 * fe_ldexp(1.0, -fe_d.exp);
          der_exp += fe_d.exp;
          inv_der_scale = fe_ldexp(1.0, -der_exp);
        }

        if (f_should_rebase) {
          dz_f32 = complex_sq(f_z_full) + dc_f32;
          on_critical = true;
          iter += 1u;
          work_steps += 1u;
          did_f32_work = true;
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

        dz_f32 = f_next_dz;
        iter += 1u;
        ref_iter += 1u;
        if (f_is_periodic && ref_iter >= f_active_len) {
          ref_iter = f_cycle_start;
        }
        work_steps += 1u;
        did_f32_work = true;
      }

      dz = ce_from_f32(dz_f32.x, dz_f32.y);
      der = ce_normalize(der_f32.x, der_f32.y, der_exp);
      if (escaped_f32) {
        let ret = finalize_perturbation_escape(f32(iter), ce_from_f32(z_escape_f32.x, z_escape_f32.y), der, tia_sum);
        checkpoint[pixel_idx] = CheckpointState(
          ret.x, 0.0, ret.y, 0.0, ret.z, ret.w, -1.0, 0.0, 0, 0, 0u, 0u
        );
        return ret;
      }
      if (iter >= max_iter || work_steps >= step_budget) {
        break;
      }
      if (did_f32_work) {
        continue;
      }
      // 0 f32 steps ran: z_ref is still fresh; fall through to execute 1 ComplexExp step.
    }

    let z_full = ce_add(z_ref, dz);
    let z_norm_sq = ce_norm_sq(z_full);

    if (fe_gt_nonneg(z_norm_sq, escape_sq_fe)) {
      let ret = finalize_perturbation_escape(f32(iter), z_full, der, tia_sum);
      checkpoint[pixel_idx] = CheckpointState(
        ret.x, 0.0, ret.y, 0.0, ret.z, ret.w, -1.0, 0.0, 0, 0, 0u, 0u
      );
      return ret;
    }

    if (coloring_mode == 1.0 && iter > 0u) {
      let z_vec = ce_to_vec2(z_full);
      tia_sum += 0.5 + 0.5 * sin(3.0 * atan2(z_vec.y, z_vec.x));
    }

    let dz_norm_sq = ce_norm_sq(dz);

    // Inline Zhuoran rebasing:
    // If |Z_n + dz|^2 < |dz|^2 OR we hit the end of a non-periodic reference orbit,
    // rebase onto the critical orbit (index 0, where Z_0 = 0).
    // Periodic orbits wrap to cycle_start instead of rebasing at active_len - 1.
    let should_rebase = (fe_lt_nonneg(z_norm_sq, dz_norm_sq) && (ref_iter > 0u || !on_critical))
      || (!is_periodic && ref_iter + 1u >= active_len);

    if (should_rebase) {
      let two_z_der = ce_mul(ce_scale_2(z_full, 1), der);
      if (is_julia) {
        der = two_z_der;
      } else {
        der = ce_add(two_z_der, ce_one());
      }
      dz = z_full;
      on_critical = true;
      // Exact step from Z_0 = 0: dz_{next} = dz^2 + dc
      dz = ce_add(ce_sq(dz), dc);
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

    // Running derivative update for single step: der_{n+1} = 2 * z_full * der_n (+ 1 for Mandelbrot).
    // Depends only on z_full, so rebasing never disturbs der.
    let two_z_der = ce_mul(ce_scale_2(z_full, 1), der);
    if (is_julia) {
      der = two_z_der;
    } else {
      der = ce_add(two_z_der, ce_one());
    }

    // Standard single perturbation step: dz_{n+1} = (2 * Z_n + dz_n) * dz_n + dc
    let two_z_plus_dz = ce_add(ce_scale_2(z_ref, 1), dz);
    dz = ce_add(ce_mul(two_z_plus_dz, dz), dc);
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

  // Yield checkpoint for progressive multi-frame deepening.
  let flags = select(0u, 1u, on_critical);
  checkpoint[pixel_idx] = CheckpointState(
    dz.re, 0.0, dz.im, 0.0, der.re, der.im, f32(iter), tia_sum, dz.exp, der.exp, ref_iter, flags
  );
  completion_flag[0] = 0u;
  return vec4<f32>(-2.0, 0.0, 0.0, 0.0);
}
