// Modular conformal screen-to-complex-plane projection seam.
// Supports Planar (with optional 2D viewport Roll) and Exponential Map (Log-Polar / Mercator)
// across all 4 compute tiers (f32, DS, perturbation_f32, perturbation_exp) without
// overflowing or underflowing f32 at arbitrarily deep zoom (1e-1000+).

const PROJ_PI: f32 = 3.14159265358979323846;
const PROJ_INV_PI: f32 = 0.31830988618379067154;
const PROJ_LOG2_E: f32 = 1.44269504088896340736;

struct ProjectionSample {
  // Offset from camera center/anchor in f32 (without pan) for shallow f32 and DS modes.
  uv_mapped: vec2<f32>,
  // Offset from reference orbit in f32 (with pan) for Tier 2 perturbation_f32.
  perturb_delta_f32: vec2<f32>,
  // Offset from reference orbit in ComplexExp (with pan) for Tier 3 perturbation_exp.
  perturb_delta_ce: ComplexExp,
  // Conformal inverse Jacobian magnitude relative to Planar:
  // 1.0 in Planar; clamp(1 / (PI * exp(u_nat)), 0.0, 1e6) in Exponential Map.
  de_scale_inv: f32,
  // Unit local rotation vector (cos(angle), sin(angle)) for pulling complex normals back to screen space.
  rot_cos: f32,
  rot_sin: f32,
};

fn project_screen_to_plane(
  uv_x: f32,
  uv_y: f32,
  camera: CameraParams,
) -> ProjectionSample {
  // Zero-init guards for uninitialized uniform buffers in legacy or minimal test harnesses.
  let roll_zero = camera.roll_cos == 0.0 && camera.roll_sin == 0.0;
  let rc = select(camera.roll_cos, 1.0, roll_zero);
  let rs = select(camera.roll_sin, 0.0, roll_zero);

  var scale_fe: FloatExp;
  if (camera.scale_mantissa == 0.0) {
    scale_fe = fe_from_f32(camera.scale);
  } else {
    scale_fe = fe_normalize(camera.scale_mantissa, camera.scale_exp);
  }
  let pan_x_fe = fe_normalize(camera.pan_x_m, camera.pan_x_exp);
  let pan_y_fe = fe_normalize(camera.pan_y_m, camera.pan_y_exp);
  let pan_x_f32 = fe_to_f32(pan_x_fe);
  let pan_y_f32 = fe_to_f32(pan_y_fe);

  if (camera.projection_mode == 1u) {
    // Exponential Map (Log-Polar / Mercator):
    // w = u_nat + i * theta, c - c0 = scale * exp(w) = scale * exp(u_nat) * (cos(theta) + i*sin(theta))
    let u_nat = uv_x * PROJ_PI * camera.aspect;
    let theta = uv_y * PROJ_PI + camera.roll_angle;

    // Decompose u_nat / ln(2) = floor + frac so exp(u_nat) = exp2(frac) * 2^k never overflows f32.
    let u_log2 = u_nat * PROJ_LOG2_E;
    let u_floor = floor(u_log2);
    let k = i32(u_floor);
    let frac = u_log2 - u_floor;
    let exp_u_fe = fe_normalize(exp2(frac), k);

    let r_fe = fe_mul(scale_fe, exp_u_fe);
    let c = cos(theta);
    let s = sin(theta);

    let exp_offset_ce = ce_normalize(r_fe.m * c, r_fe.m * s, r_fe.exp);
    let pan_ce = ce_from_float_exps(pan_x_fe, pan_y_fe);
    let perturb_delta_ce = ce_add(pan_ce, exp_offset_ce);

    let r_f32 = fe_to_f32(r_fe);
    let uv_mapped = vec2<f32>(r_f32 * c, r_f32 * s);
    let perturb_delta_f32 = vec2<f32>(pan_x_f32 + uv_mapped.x, pan_y_f32 + uv_mapped.y);

    let de_scale_inv = clamp(fe_to_f32(fe_div(fe_from_f32(PROJ_INV_PI), exp_u_fe)), 0.0, 1e6);

    return ProjectionSample(
      uv_mapped,
      perturb_delta_f32,
      perturb_delta_ce,
      de_scale_inv,
      c,
      s,
    );
  }

  // Planar mode (projection_mode == 0u) with optional 2D Roll.
  let s = vec2<f32>(uv_x * camera.aspect, uv_y);
  let r = vec2<f32>(s.x * rc - s.y * rs, s.x * rs + s.y * rc);

  let uv_mapped = vec2<f32>(r.x * camera.scale, r.y * camera.scale);
  let scale_f32 = fe_to_f32(scale_fe);
  let perturb_delta_f32 = vec2<f32>(
    pan_x_f32 + r.x * scale_f32,
    pan_y_f32 + r.y * scale_f32,
  );
  let dx_fe = fe_add(pan_x_fe, fe_mul(scale_fe, fe_from_f32(r.x)));
  let dy_fe = fe_add(pan_y_fe, fe_mul(scale_fe, fe_from_f32(r.y)));
  let perturb_delta_ce = ce_from_float_exps(dx_fe, dy_fe);

  return ProjectionSample(
    uv_mapped,
    perturb_delta_f32,
    perturb_delta_ce,
    1.0,
    rc,
    rs,
  );
}

fn apply_projection_escape_transform(
  ret: vec4<f32>,
  proj: ProjectionSample,
  max_iter: f32,
  is_perturb_tia: bool,
) -> vec4<f32> {
  if (ret.x < 0.0 || ret.x >= max_iter) {
    return ret;
  }
  let de_out = select(
    clamp(ret.y * proj.de_scale_inv, 0.0, 1e6),
    ret.y,
    is_perturb_tia || proj.de_scale_inv == 1.0,
  );
  let nx = ret.z * proj.rot_cos + ret.w * proj.rot_sin;
  let ny = -ret.z * proj.rot_sin + ret.w * proj.rot_cos;
  return vec4<f32>(ret.x, de_out, nx, ny);
}
