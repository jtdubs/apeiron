// ==========================================
// FRACTAL POLYNOMIAL ITERATORS
// ==========================================

// Evaluates the spatial derivative: z_der = d * z^(d-1) * z_der + add_term
// where add_term = 2^-der_exp for Mandelbrot (is_julia == 0) and 0.0 for Julia (is_julia != 0).
// Necessary for Distance Estimation which measures distance mapping distortion to trace boundary edges.
fn step_derivative(z: vec2<f32>, der: vec2<f32>, d: f32, add_term: f32) -> vec2<f32> {
  if (exponent_branch_mode == 1.0) {
      let der_sq = 2.0 * complex_mul(z, der);
      return vec2<f32>(der_sq.x + add_term, der_sq.y);
  }
  let r = length(z);
  let th = atan2(z.y, z.x);
  let r_pow_dm1 = d * pow(r, d - 1.0);
  let dx_z = r_pow_dm1 * cos((d - 1.0) * th);
  let dy_z = r_pow_dm1 * sin((d - 1.0) * th);
  let der_mul = complex_mul(vec2<f32>(dx_z, dy_z), der);
  return vec2<f32>(der_mul.x + add_term, der_mul.y);
}

// Evaluates polynomial geometric progression: z = z^d + c
// Uses discrete branches to skip heavy trigonometric functions (`atan2`, `pow`) via binomial
// expansion if exponent `d` is exactly `2.0` or a whole integer.
fn step_polynomial(z: vec2<f32>, c: vec2<f32>, d: f32) -> vec2<f32> {
    if (exponent_branch_mode == 1.0) {
        return complex_add(complex_sq(z), c);
    } else if (exponent_branch_mode == 2.0) {
        var z_temp = z;
        for(var i: f32 = 1.0; i < d; i += 1.0) {
            z_temp = complex_mul(z_temp, z);
        }
        return complex_add(z_temp, c);
    } else {
        let r = length(z);
        let th = atan2(z.y, z.x);
        let r_pow = pow(r, d);
        return vec2<f32>(r_pow * cos(d * th) + c.x, r_pow * sin(d * th) + c.y);
    }
}

fn step_mandelbrot(z: vec2<f32>, c: vec2<f32>, der: vec2<f32>, d: f32, add_term: f32) -> vec4<f32> {
    let new_z = step_polynomial(z, c, d);
    let new_der = step_derivative(z, der, d, add_term);
    return vec4<f32>(new_z.x, new_z.y, new_der.x, new_der.y);
}

fn get_escape_data(
  iter: f32,
  zx: f32,
  zy: f32,
  der_x: f32,
  der_y: f32,
  der_exp: i32,
  offset: f32,
  tia_sum: f32,
) -> vec4<f32> {
  let mag_sq = max(zx * zx + zy * zy, 1.0001);
  let log_zn = 0.5 * log(mag_sq);
  let p = max(camera.exponent, 2.0);
  let nu = log(max(log_zn / log(2.0), 1e-6)) / log(p);
  let smooth_iter = iter + offset - nu;

  let abs_z_fe = fe_from_f32(sqrt(mag_sq));
  let abs_der_fe = fe_normalize(sqrt(der_x * der_x + der_y * der_y), der_exp);
  var scale_fe: FloatExp;
  if (camera.scale_mantissa == 0.0) {
      scale_fe = fe_from_f32(camera.scale);
  } else {
      scale_fe = fe_normalize(camera.scale_mantissa, camera.scale_exp);
  }
  let denom = fe_mul(abs_der_fe, scale_fe);
  var de: f32 = 0.0;
  if (denom.m > 0.0) {
      // Scale-invariant screen-space Distance Estimation unified across all 4 tiers:
      // DE = 0.5 * |z| * ln(|z|) / (|der| * scale)
      let numer = fe_mul(abs_z_fe, fe_from_f32(0.5 * max(log_zn, 0.0)));
      de = clamp(fe_to_f32(fe_div(numer, denom)), 0.0, 1e6);
  }

  var nx: f32 = 0.0;
  var ny: f32 = 0.0;
  let der_m2 = der_x * der_x + der_y * der_y;
  if (der_m2 > 0.0) {
      let ux = zx * der_x + zy * der_y;
      let uy = zy * der_x - zx * der_y;
      let u_len = sqrt(ux * ux + uy * uy);
      if (u_len > 0.0) {
          nx = ux / u_len;
          ny = uy / u_len;
      }
  }
  
  var ret_x = smooth_iter;
  
  // Triangle Inequality Average (TIA) / Stripe Average Rendering.
  // Instead of smoothing by logarithmic potential (smooth_iter), if coloring_mode is enabled,
  // we yield the normalized bounded mathematical integrals accumulated during polynomial looping.
  if (coloring_mode > 0.5) {
     let exact_iter = max(1.0, iter + offset);
     ret_x = tia_sum / exact_iter;
  }
  return vec4<f32>(ret_x, de, nx, ny);
}

fn is_interior_analytic(cr: f32, ci: f32) -> bool {
  let q = (cr - 0.25) * (cr - 0.25) + ci * ci;
  if (q * (q + (cr - 0.25)) < 0.25 * ci * ci) { return true; } // cardioid
  let br = cr + 1.0;
  if (br * br + ci * ci < 0.0625) { return true; }             // period-2 bulb
  return false;
}

// Conservative analytic interior early-out for Double-Single (DS) mode:
// Insets the cardioid and period-2 bulb boundaries by 1e-5 (>80x f32 ULP at |c| <= 1.25)
// so pixels near Seahorse neck (-0.75 + 0i), Elephant cusp (0.25 + 0i), or period-2 neck
// (-1.25 + 0i) always fall through to the exact 48-bit DS loop instead of quantizing to f32 blocks.
fn is_interior_analytic_conservative(cr: f32, ci: f32) -> bool {
  let q = (cr - 0.25) * (cr - 0.25) + ci * ci;
  if (q * (q + (cr - 0.25)) + 1e-5 < 0.25 * ci * ci) { return true; } // inset cardioid
  let br = cr + 1.0;
  if (br * br + ci * ci < 0.0625 - 1e-5) { return true; }             // inset period-2 bulb
  return false;
}

