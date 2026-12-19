// Modular color space evaluation and conversion for the deferred resolve shader.
// Note: Do not #import layout.wgsl here — core_render.wgsl imports it at top level.

fn eval_cosine_srgb(
  t: f32,
  a: vec3<f32>,
  b: vec3<f32>,
  c: vec3<f32>,
  d: vec3<f32>,
) -> vec3<f32> {
  return a + b * cos(6.28318530718 * (c * t + d));
}

fn oklab_to_linear_srgb(L: f32, a: f32, b: f32) -> vec3<f32> {
  let l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  let m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  let s_ = L - 0.0894841775 * a - 1.2914855480 * b;

  let l = l_ * l_ * l_;
  let m = m_ * m_ * m_;
  let s = s_ * s_ * s_;

  return vec3<f32>(
     4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s,
  );
}

fn linear_channel_to_srgb(c: f32) -> f32 {
  if (c <= 0.0031308) {
    return 12.92 * c;
  }
  return 1.055 * pow(c, 1.0 / 2.4) - 0.055;
}

fn linear_to_srgb(rgb: vec3<f32>) -> vec3<f32> {
  let clamped = clamp(rgb, vec3<f32>(0.0), vec3<f32>(1.0));
  return vec3<f32>(
    linear_channel_to_srgb(clamped.r),
    linear_channel_to_srgb(clamped.g),
    linear_channel_to_srgb(clamped.b),
  );
}

fn srgb_channel_to_linear(c: f32) -> f32 {
  if (c <= 0.04045) {
    return c / 12.92;
  }
  return pow((c + 0.055) / 1.055, 2.4);
}

fn srgb_to_linear(rgb: vec3<f32>) -> vec3<f32> {
  let clamped = clamp(rgb, vec3<f32>(0.0), vec3<f32>(1.0));
  return vec3<f32>(
    srgb_channel_to_linear(clamped.r),
    srgb_channel_to_linear(clamped.g),
    srgb_channel_to_linear(clamped.b),
  );
}

// Future HDR/tone-mapping seam (AgX / ACES). Currently applies exact linear->sRGB
// encoding so 1x g_buffer_0 previews and Nx linear-accumulated frames match without pop.
fn tonemap_and_encode(linear_rgb: vec3<f32>) -> vec3<f32> {
  return linear_to_srgb(linear_rgb);
}

fn oklch_to_srgb(L: f32, C: f32, H: f32) -> vec3<f32> {
  let a = C * cos(H);
  let b = C * sin(H);
  let lin = oklab_to_linear_srgb(L, a, b);
  return linear_to_srgb(lin);
}

fn eval_palette_color(
  t: f32,
  a: vec3<f32>,
  b: vec3<f32>,
  c: vec3<f32>,
  d: vec3<f32>,
  color_space: f32,
) -> vec3<f32> {
  if (color_space < 0.5) {
    return eval_cosine_srgb(t, a, b, c, d);
  }
  let raw = a + b * cos(6.28318530718 * (c * t + d));
  let L = clamp(raw.x, 0.0, 1.0);
  let C = clamp(raw.y, 0.0, 1.0) * 0.25;
  let H = raw.z * 6.28318530718;
  return oklch_to_srgb(L, C, H);
}
