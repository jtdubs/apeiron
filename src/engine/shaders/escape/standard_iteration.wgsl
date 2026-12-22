// ==========================================
// STANDARD MATH ENGINE & INTERIOR DETECTION
// ==========================================

// Fallback runtime to evaluate the standard sequence directly up to the max_iterations budget.
// Also implements Brent's Algorithm (`check_mu`, `check_lam`) to passively detect fixed cycles
// when deep within chaotic black regions representing the Mandelbrot interior, preventing infinite loops.
fn continue_mandelbrot_iterations(start_z: vec2<f32>, start_c: vec2<f32>, start_iter: f32, max_iterations: f32, start_der_x: f32, start_der_y: f32, start_tia: f32, pixel_idx: u32, force_resume_checkpoint: bool) -> vec4<f32> {
  var x = start_z.x;
  var y = start_z.y;
  var der_x = start_der_x;
  var der_y = start_der_y;
  var der_exp: i32 = 0;
  var iter = start_iter;
  var tia_sum = start_tia;
  
  // Progressive Rendering Checkpoint Resumption.
  // If the previous frame's render yielded due to frame-time limits (load_checkpoint > 0.5),
  // we bypass initializing the pixel from `start_z` entirely and instantly resume calculus
  // exactly from where the prior GPU pass left off using the checkpoint G-Buffer.
  if (force_resume_checkpoint && camera.load_checkpoint > 0.5 && checkpoint[pixel_idx].iter > 0.0) {
    x = checkpoint[pixel_idx].zx_hi;
    y = checkpoint[pixel_idx].zy_hi;
    der_x = checkpoint[pixel_idx].der_x;
    der_y = checkpoint[pixel_idx].der_y;
    der_exp = checkpoint[pixel_idx].der_exp;
    iter = checkpoint[pixel_idx].iter;
    tia_sum = checkpoint[pixel_idx].tia_sum;
  }
  
  // Synchronizes iterator bounds with the ProgressiveRenderScheduler to allow
  let target_steps = select(camera.step_limit, max_iterations, camera.debug_view_mode == 5.0);
  var steps = 0.0;
  let d = camera.exponent;
  let is_julia = camera.is_julia != 0u;
  var inv_der_scale: f32 = fe_ldexp(1.0, -der_exp);
  var prev_z_mag = length(vec2<f32>(x, y));
  let c_mag = length(start_c);
  
  // Period finding constants for Brent's Algorithm limit cycle detection.
  // Stops computation if `z` converges on an infinitely stable internal pattern.
  var check_z = vec2<f32>(x, y);
  var check_lam: f32 = 1.0;
  var check_mu: f32 = 1.0;

  while (iter < max_iterations && steps < target_steps) {
    let mag_sq = x * x + y * y;
    if (!(mag_sq <= 256.0)) {
      let ret = get_escape_data(iter, x, y, der_x, der_y, der_exp, 1.0, tia_sum);
      checkpoint[pixel_idx] = CheckpointState(ret.x, 0.0, ret.y, 0.0, ret.z, ret.w, -1.0, 0.0, 0, 0, 0u, 0u);
      return ret;
    }
    
    let add_term = select(inv_der_scale, 0.0, is_julia);
    let step_res = step_mandelbrot(vec2<f32>(x, y), start_c, vec2<f32>(der_x, der_y), d, add_term);
    let new_x = step_res.x;
    let new_y = step_res.y;
    var new_der_x = step_res.z;
    var new_der_y = step_res.w;
    
    let cur_z_mag = length(vec2<f32>(new_x, new_y));
    if (coloring_mode > 0.5) {
      let n_mag = pow(prev_z_mag, d);
      let den = n_mag + c_mag - abs(n_mag - c_mag);
      if (den > 0.0) {
         tia_sum += (cur_z_mag - abs(n_mag - c_mag)) / den;
      }
    }
    prev_z_mag = cur_z_mag;
    
    let new_der_max = max(abs(new_der_x), abs(new_der_y));
    if (new_der_max > 1e16 || (new_der_max > 0.0 && new_der_max < 1e-16)) {
       let fe_d = fe_normalize(new_der_max, 0);
       let rescale = fe_ldexp(1.0, -fe_d.exp);
       new_der_x *= rescale;
       new_der_y *= rescale;
       der_exp += fe_d.exp;
       inv_der_scale = fe_ldexp(1.0, -der_exp);
    }
    
    x = new_x;
    y = new_y;
    der_x = new_der_x;
    der_y = new_der_y;
    iter += 1.0;
    steps += 1.0;
    
    let dz = vec2<f32>(x - check_z.x, y - check_z.y);
    if (dot(dz, dz) < 1e-20) {
      let ret = vec4<f32>(max_iterations, 0.0, 0.0, 0.0);
      checkpoint[pixel_idx] = CheckpointState(ret.x, 0.0, ret.y, 0.0, ret.z, ret.w, -1.0, 0.0, 0, 0, 0u, 0u);
      return ret;
    }
    
    check_mu -= 1.0;
    if (check_mu == 0.0) {
      check_z = vec2<f32>(x, y);
      check_lam *= 2.0;
      check_mu = check_lam;
    }
  }
  
  if (iter >= max_iterations) {
      let ret = vec4<f32>(max_iterations, 0.0, 0.0, 0.0);
      checkpoint[pixel_idx] = CheckpointState(ret.x, 0.0, ret.y, 0.0, ret.z, ret.w, -1.0, 0.0, 0, 0, 0u, 0u);
      return ret;
  }
  
  checkpoint[pixel_idx] = CheckpointState(x, 0.0, y, 0.0, der_x, der_y, iter, tia_sum, 0, der_exp, 0u, 0u);
  completion_flag[0] = 0u;
  return vec4<f32>(-2.0, 0.0, 0.0, 0.0); // Sentinel
}

fn calculate_mandelbrot_iterations(start_z: vec2<f32>, start_c: vec2<f32>, max_iterations: f32, pixel_idx: u32) -> vec4<f32> {
  if (exponent_branch_mode == 1.0 && start_z.x == 0.0 && start_z.y == 0.0) {
    if (is_interior_analytic(start_c.x, start_c.y)) {
      let ret = vec4<f32>(max_iterations, 0.0, 0.0, 0.0);
      checkpoint[pixel_idx] = CheckpointState(ret.x, 0.0, ret.y, 0.0, ret.z, ret.w, -1.0, 0.0, 0, 0, 0u, 0u);
      return ret;
    }
  }
  let init_der_x = select(0.0, 1.0, camera.is_julia != 0u);
  return continue_mandelbrot_iterations(start_z, start_c, 0.0, max_iterations, init_der_x, 0.0, 0.0, pixel_idx, true);
}

// DS Iteration
fn continue_mandelbrot_iterations_ds(start_z: DSComplex, start_c: DSComplex, start_iter: f32, max_iterations: f32, start_der_x: f32, start_der_y: f32, start_tia: f32, pixel_idx: u32, force_resume_checkpoint: bool) -> vec4<f32> {
  var z = start_z;
  var der_x = start_der_x;
  var der_y = start_der_y;
  var der_exp: i32 = 0;
  var iter = start_iter;
  var tia_sum = start_tia;
  
  if (force_resume_checkpoint && camera.load_checkpoint > 0.5 && checkpoint[pixel_idx].iter > 0.0) {
    z.x = checkpoint[pixel_idx].zx_hi;
    z.y = checkpoint[pixel_idx].zx_lo;
    z.z = checkpoint[pixel_idx].zy_hi;
    z.w = checkpoint[pixel_idx].zy_lo;
    der_x = checkpoint[pixel_idx].der_x;
    der_y = checkpoint[pixel_idx].der_y;
    der_exp = checkpoint[pixel_idx].der_exp;
    iter = checkpoint[pixel_idx].iter;
    tia_sum = checkpoint[pixel_idx].tia_sum;
  }
  
  let target_steps = select(camera.step_limit, max_iterations, camera.debug_view_mode == 5.0);
  var steps = 0.0;
  let is_julia = camera.is_julia != 0u;
  var inv_der_scale: f32 = fe_ldexp(1.0, -der_exp);
  
  var check_z = z;
  var check_lam: f32 = 1.0;
  var check_mu: f32 = 1.0;

  while (iter < max_iterations && steps < target_steps) {
    let mag_sq = z.x * z.x + z.z * z.z;
    if (!(mag_sq <= 256.0)) {
      let ret = get_escape_data(iter, z.x, z.z, der_x, der_y, der_exp, 1.0, tia_sum);
      checkpoint[pixel_idx] = CheckpointState(ret.x, 0.0, ret.y, 0.0, ret.z, ret.w, -1.0, 0.0, 0, 0, 0u, 0u);
      return ret;
    }
    
    // derivative = 2 * z * der (+ 1 * 2^-der_exp for Mandelbrot)
    let z_f32 = vec2<f32>(z.x, z.z);
    let der_f32 = vec2<f32>(der_x, der_y);
    let der_sq = 2.0 * complex_mul(z_f32, der_f32);
    var new_der_x = der_sq.x + select(inv_der_scale, 0.0, is_julia);
    var new_der_y = der_sq.y;
    
    let new_der_max = max(abs(new_der_x), abs(new_der_y));
    if (new_der_max > 1e16 || (new_der_max > 0.0 && new_der_max < 1e-16)) {
       let fe_d = fe_normalize(new_der_max, 0);
       let rescale = fe_ldexp(1.0, -fe_d.exp);
       new_der_x *= rescale;
       new_der_y *= rescale;
       der_exp += fe_d.exp;
       inv_der_scale = fe_ldexp(1.0, -der_exp);
    }
    der_x = new_der_x;
    der_y = new_der_y;
    
    // z = z^2 + c
    z = complex_add_ds(complex_sq_ds(z), start_c);
    
    iter += 1.0;
    steps += 1.0;
    
    // Full Double-Single cycle check (cheap f32 pre-filter before 48-bit complex_sub_ds).
    // Comparing only high f32 limbs (z.x, z.z) ignores the low limbs (z.y, z.w), which causes
    // escaping orbits near repelling cycles (e.g. Misiurewicz points) to falsely terminate
    // whenever z and check_z fall in the same f32 quantization cell (~1e-7).
    if (abs(z.x - check_z.x) < 1e-6 && abs(z.z - check_z.z) < 1e-6) {
      let diff = complex_sub_ds(z, check_z);
      let dz = vec2<f32>(diff.x, diff.z);
      if (dot(dz, dz) < 1e-28) {
        let ret = vec4<f32>(max_iterations, 0.0, 0.0, 0.0);
        checkpoint[pixel_idx] = CheckpointState(ret.x, 0.0, ret.y, 0.0, ret.z, ret.w, -1.0, 0.0, 0, 0, 0u, 0u);
        return ret;
      }
    }
    
    check_mu -= 1.0;
    if (check_mu == 0.0) {
      check_z = z;
      check_lam *= 2.0;
      check_mu = check_lam;
    }
  }
  
  if (iter >= max_iterations) {
      let ret = vec4<f32>(max_iterations, 0.0, 0.0, 0.0);
      checkpoint[pixel_idx] = CheckpointState(ret.x, 0.0, ret.y, 0.0, ret.z, ret.w, -1.0, 0.0, 0, 0, 0u, 0u);
      return ret;
  }
  
  checkpoint[pixel_idx] = CheckpointState(z.x, z.y, z.z, z.w, der_x, der_y, iter, tia_sum, 0, der_exp, 0u, 0u);
  completion_flag[0] = 0u;
  return vec4<f32>(-2.0, 0.0, 0.0, 0.0);
}

fn calculate_mandelbrot_iterations_ds(start_z: DSComplex, start_c: DSComplex, max_iterations: f32, pixel_idx: u32) -> vec4<f32> {
  if (start_z.x == 0.0 && start_z.y == 0.0 && start_z.z == 0.0 && start_z.w == 0.0) {
    if (is_interior_analytic_conservative(start_c.x, start_c.z)) {
      let ret = vec4<f32>(max_iterations, 0.0, 0.0, 0.0);
      checkpoint[pixel_idx] = CheckpointState(ret.x, 0.0, ret.y, 0.0, ret.z, ret.w, -1.0, 0.0, 0, 0, 0u, 0u);
      return ret;
    }
  }
  let init_der_x = select(0.0, 1.0, camera.is_julia != 0u);
  return continue_mandelbrot_iterations_ds(start_z, start_c, 0.0, max_iterations, init_der_x, 0.0, 0.0, pixel_idx, true);
}

