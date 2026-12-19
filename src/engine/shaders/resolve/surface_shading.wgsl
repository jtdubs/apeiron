// Modular surface shading routines for the deferred resolve shader.
// Note: Do not #import layout.wgsl here — core_render.wgsl imports it at top level.

fn shade_3d_topography(
  base_color: vec3<f32>,
  de: f32,
  nx: f32,
  ny: f32,
  params: ResolveUniforms,
) -> vec3<f32> {
  let N = normalize(vec3<f32>(nx, ny, params.height_scale));
  let az = radians(params.light_azimuth);
  let el = radians(params.light_elevation);
  let L = normalize(vec3<f32>(cos(az) * cos(el), sin(az) * cos(el), sin(el)));
  let V = vec3<f32>(0.0, 0.0, 1.0);
  let diff = max(dot(N, L), 0.0) * params.diffuse;
  let H = normalize(L + V);
  let spec = pow(max(dot(N, H), 0.0), params.shininess);

  // DE Crevice Ambient Occlusion (surface_param_a = ao_strength)
  // Smoothly darkens tight crevices where de is small; ao_strength == 0.0 yields ao == 1.0.
  let ao_strength = clamp(params.surface_param_a, 0.0, 1.0);
  let ao_raw = clamp(pow(max(clamp(de * 20.0, 0.0, 1.0), 0.0), 0.35), 0.0, 1.0);
  let ao = mix(1.0, ao_raw, ao_strength);

  // Secondary opposing-azimuth Fresnel Rim Light (surface_param_b = rim_intensity)
  // rim_intensity == 0.0 contributes identically 0.0.
  let rim_intensity = clamp(params.surface_param_b, 0.0, 1.0);
  let one_minus_ndotv = max(1.0 - max(dot(N, V), 0.0), 0.0);
  let fresnel = select(0.0, pow(one_minus_ndotv, 2.5), one_minus_ndotv > 0.0);
  let L_rim = normalize(vec3<f32>(-cos(az) * 0.7, -sin(az) * 0.7, 0.35));
  let rim_align = 0.35 + 0.65 * max(dot(N, L_rim), 0.0);
  let rim_color = vec3<f32>(0.75, 0.88, 1.0);
  let rim = rim_color * (fresnel * rim_align * rim_intensity);

  return base_color * (params.ambient + diff) * ao + vec3<f32>(spec) + rim;
}

fn shade_soft_glow(
  base_color: vec3<f32>,
  de: f32,
  params: ResolveUniforms,
) -> vec3<f32> {
  // param_a = glow falloff, param_b = glow scatter/intensity
  let glow = clamp(pow(max(de * params.surface_param_a, 0.0), 0.5), 0.0, 1.0);
  return base_color * (params.ambient + glow * params.surface_param_b);
}

fn shade_aa_contours(
  base_color: vec3<f32>,
  de: f32,
  de_fwidth: f32,
  params: ResolveUniforms,
) -> vec3<f32> {
  // param_a = contour frequency, param_b = contour thickness
  // Symmetric triangle-wave distance eliminates the un-antialiased fract() wrap seam.
  let dist = abs(fract(de * params.surface_param_a + 0.5) - 0.5);
  let half_fill = clamp(params.surface_param_b, 0.0, 1.0) * 0.5;
  // Strictly positive clamped filter width prevents WGSL smoothstep UB when de_fwidth == 0 (ADRS).
  let w = clamp(de_fwidth * 0.75, 1e-5, 0.45);
  let edge = smoothstep(half_fill - w, half_fill + w, dist);
  return base_color * (params.ambient + 1.0) * (1.0 - edge * 0.5);
}
