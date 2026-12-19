// #import "./generated/layout.wgsl"
// #import "../resolve/color_space.wgsl"
// #import "../resolve/surface_shading.wgsl"
// Minimal view into the camera uniform to read render_scale without
// duplicating the full CameraParams layout here.
struct CameraScaleParams { 
  render_scale: f32,
  debug_view_mode: f32,
  cached_layers: u32,
  pad2: u32,
};

struct HistogramCdfBuffer {
  header: HistogramHeader,
  cdf: array<f32, HISTOGRAM_BINS>,
};

@group(0) @binding(0) var g_buffer: texture_2d<f32>;
@group(0) @binding(1) var<uniform> camera_scale: CameraScaleParams;
@group(0) @binding(2) var g_buffer_cache: texture_2d_array<f32>;
@group(1) @binding(0) var<uniform> params: ResolveUniforms;
@group(1) @binding(1) var<storage, read> hist_cdf: HistogramCdfBuffer;

struct VertexOutput {
  @builtin(position) position: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@vertex
fn vs_main(@builtin(vertex_index) VertexIndex : u32) -> VertexOutput {
  var pos = array<vec2<f32>, 6>(
    vec2<f32>(-1.0, -1.0), vec2<f32>( 1.0, -1.0), vec2<f32>(-1.0,  1.0),
    vec2<f32>(-1.0,  1.0), vec2<f32>( 1.0, -1.0), vec2<f32>( 1.0,  1.0)
  );
  var out: VertexOutput;
  out.position = vec4<f32>(pos[VertexIndex], 0.0, 1.0);
  // UV naturally maps from -1.0 to 1.0
  out.uv = pos[VertexIndex];
  return out;
}


fn sample_histogram_cdf(iter: f32) -> f32 {
  if (hist_cdf.header.total_escaped == 0u) {
    return iter / max(params.palette_max_iter, 1.0);
  }
  if (hist_cdf.header.inv_span <= 0.0) {
    return 0.5;
  }
  let norm = clamp((iter - hist_cdf.header.min_iter) * hist_cdf.header.inv_span, 0.0, 1.0);
  let pos = norm * f32(HISTOGRAM_BINS);
  let idx = min(u32(pos), HISTOGRAM_BINS - 1u);
  let frac = clamp(pos - f32(idx), 0.0, 1.0);
  var lo = 0.0;
  if (idx > 0u) {
    lo = hist_cdf.cdf[idx - 1u];
  }
  let hi = hist_cdf.cdf[idx];
  return mix(lo, hi, frac);
}

fn resolve_sample_srgb(tex_color: vec4<f32>, de_fwidth: f32) -> vec3<f32> {
  let iter = tex_color.r;
  let de = tex_color.g;
  let nx = tex_color.b;
  let ny = tex_color.a;

  // DIAGNOSTIC SENTINELS: Phase 1 Color Repurposing
  if (iter == -5.0) {
    // NaN or Invalid math calculation -> Bright Cyan
    return vec3<f32>(0.0, 1.0, 1.0);
  } else if (iter == -2.0) {
    // Checkpoint suspension without proper yield -> Bright Magenta
    return vec3<f32>(1.0, 0.0, 1.0);
  } else if (iter == -6.0) {
    // Proxy Collapse Glitch -> Bright Red
    return vec3<f32>(1.0, 0.0, 0.0);
  } else if (iter == -7.0) {
    // Mantissa Exhaustion Glitch -> Solid Yellow
    return vec3<f32>(1.0, 1.0, 0.0);
  } else if (iter < 0.0) {
    // Catch-all for negative iterations not accounted for -> Orange
    return vec3<f32>(1.0, 0.5, 0.0);
  }

  if (iter >= params.max_iter) {
    // Inside the set (Black)
    return vec3<f32>(0.0, 0.0, 0.0);
  }

  var t: f32;
  if (params.coloring_mode > 3.5) {
    t = -0.05 * log(max(de, 1e-12)); // Log-DE Coloring
  } else if (params.coloring_mode > 2.5) {
    t = sample_histogram_cdf(iter); // Histogram Auto-Normalized CDF
  } else if (params.coloring_mode > 1.5) {
    t = floor(iter) / params.palette_max_iter; // Banded
  } else if (params.coloring_mode > 0.5) {
    t = iter; // TIA is directly bounded
  } else {
    t = iter / params.palette_max_iter; // Continuous
  }

  let base_color = eval_palette_color(
    t * params.color_density + params.color_phase,
    params.a.xyz,
    params.b.xyz,
    params.c.xyz,
    params.d.xyz,
    params.color_space,
  );

  var final_col = base_color;

  if (params.surface_mode == 1.0) {
    final_col = shade_3d_topography(base_color, de, nx, ny, params);
  } else if (params.surface_mode == 2.0) {
    final_col = shade_soft_glow(base_color, de, params);
  } else if (params.surface_mode == 3.0) {
    final_col = shade_aa_contours(base_color, de, de_fwidth, params);
  }

  // Smoothly fade out the absolute boundary to Black to prevent sub-pixel accumulation artifacts
  let edge_fade = clamp(params.max_iter - iter, 0.0, 1.0);
  final_col *= edge_fade;

  return clamp(final_col, vec3<f32>(0.0), vec3<f32>(1.0));
}

@fragment
fn fs_main(in: VertexOutput) -> @location(0) vec4<f32> {
  // Remap fragment position into G-Buffer sub-rect texel space.
  // When render_scale < 1.0 (INTERACT), this stretches the low-res
  // quadrant to fill the full canvas. When render_scale == 1.0 (STATIC)
  // this is a no-op (multiply by 1.0). render_scale comes from the shared
  // camera uniform (group 0 binding 1) — not from the palette buffer.
  let coord = vec2<i32>(floor(in.position.xy * camera_scale.render_scale));
  let tex0 = textureLoad(g_buffer_cache, coord, 0, 0);
  let iter0 = tex0.r;
  let de0 = tex0.g;

  // Hoist sentinel-guarded screen-space derivative into uniform control flow
  // before any non-uniform early returns or loops (required by WGSL/Naga validation).
  let de_safe = select(0.0, de0, iter0 >= 0.0 && iter0 < params.max_iter);
  let de_fwidth = fwidth(de_safe * params.surface_param_a);

  if (camera_scale.debug_view_mode > 0.5) {
    return vec4<f32>(tex0.rgb, 1.0);
  }

  let layer_count = max(camera_scale.cached_layers, 1u);
  if (layer_count <= 1u) {
    return vec4<f32>(resolve_sample_srgb(tex0, de_fwidth), 1.0);
  }

  var sum_lin = vec3<f32>(0.0);
  for (var i = 0u; i < layer_count; i = i + 1u) {
    let tex_i = textureLoad(g_buffer_cache, coord, i32(i), 0);
    let col_i = resolve_sample_srgb(tex_i, de_fwidth);
    sum_lin += srgb_to_linear(col_i);
  }
  return vec4<f32>(tonemap_and_encode(sum_lin / f32(layer_count)), 1.0);
}

@fragment
fn fs_commit_cached(in: VertexOutput) -> @location(0) vec4<f32> {
  let coord = vec2<i32>(floor(in.position.xy * camera_scale.render_scale));
  let tex0 = textureLoad(g_buffer_cache, coord, 0, 0);
  let iter0 = tex0.r;
  let de0 = tex0.g;

  // Hoist sentinel-guarded screen-space derivative into uniform control flow
  // before any non-uniform branches or loops (required by WGSL/Naga validation).
  let de_safe = select(0.0, de0, iter0 >= 0.0 && iter0 < params.max_iter);
  let de_fwidth = fwidth(de_safe * params.surface_param_a);

  let layer_count = max(camera_scale.cached_layers, 1u);
  var sum_lin = vec3<f32>(0.0);
  for (var i = 0u; i < layer_count; i = i + 1u) {
    let tex_i = textureLoad(g_buffer_cache, coord, i32(i), 0);
    let col_i = resolve_sample_srgb(tex_i, de_fwidth);
    sum_lin += srgb_to_linear(col_i);
  }
  return vec4<f32>(sum_lin, f32(layer_count));
}

@fragment
fn fs_accum_linear(in: VertexOutput) -> @location(0) vec4<f32> {
  let coord = vec2<i32>(floor(in.position.xy * camera_scale.render_scale));
  let tex_color = textureLoad(g_buffer, coord, 0);
  let iter = tex_color.r;
  let de = tex_color.g;

  // Hoist sentinel-guarded screen-space derivative into uniform control flow
  // before any non-uniform early returns (required by WGSL/Naga validation).
  let de_safe = select(0.0, de, iter >= 0.0 && iter < params.max_iter);
  let de_fwidth = fwidth(de_safe * params.surface_param_a);

  let srgb = resolve_sample_srgb(tex_color, de_fwidth);
  let lin = srgb_to_linear(srgb);
  return vec4<f32>(lin, 1.0);
}

@fragment
fn fs_present_accum(in: VertexOutput) -> @location(0) vec4<f32> {
  let coord = vec2<i32>(floor(in.position.xy));
  let accum = textureLoad(g_buffer, coord, 0);
  let linear_avg = accum.rgb / max(accum.a, 1.0);
  let encoded = tonemap_and_encode(linear_avg);
  return vec4<f32>(encoded, 1.0);
}
