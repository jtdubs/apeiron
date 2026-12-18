// #import "./generated/layout.wgsl"

// 3-Stage WebGPU Compute Histogram + Prefix-Sum CDF over the active DRS G-Buffer region.
//
// Stage 0 (histogram_clear):  Zero atomic bins and reset min/max sentinels.
// Stage 1 (histogram_minmax): Parallel workgroup reduction of min/max finite escaped iterations.
// Stage 2 (histogram_bin):    Workgroup-shared atomic binning merged into global histogram bins.
// Stage 3 (histogram_cdf):    Single-workgroup Hillis-Steele prefix sum producing normalized
//                             [0.0, 1.0] CDF LUT + HistogramHeader metadata.

const HISTOGRAM_WG_SIZE: u32 = 256u;
const HISTOGRAM_BINS_PER_THREAD: u32 = HISTOGRAM_BINS / HISTOGRAM_WG_SIZE;
const FLOAT_POS_INF_BITS: u32 = 0x7F800000u;

struct HistogramAtomicBuffer {
  min_bits: atomic<u32>,
  max_bits: atomic<u32>,
  pad0: u32,
  pad1: u32,
  bins: array<atomic<u32>, HISTOGRAM_BINS>,
};

struct HistogramCdfBuffer {
  header: HistogramHeader,
  cdf: array<f32, HISTOGRAM_BINS>,
};

@group(0) @binding(0) var<uniform> hist_params: HistogramParams;
@group(0) @binding(1) var g_buffer: texture_2d<f32>;
@group(0) @binding(2) var<storage, read_write> hist_state: HistogramAtomicBuffer;
@group(0) @binding(3) var<storage, read_write> hist_cdf: HistogramCdfBuffer;

// ─── Modular Helpers ─────────────────────────────────────────────────────────

fn is_valid_escaped_iter(iter: f32, max_iter: f32) -> bool {
  let bits = bitcast<u32>(iter);
  let is_finite = (bits & FLOAT_POS_INF_BITS) != FLOAT_POS_INF_BITS;
  return is_finite && iter >= 0.0 && iter < max_iter;
}

// IEEE-754 non-negative finite f32 values preserve total ordering under bitcast<u32>.
// Normalize -0.0 (0x80000000) to +0.0 (0x00000000) so atomicMin/atomicMax stay monotonic.
fn encode_nonneg_f32_ordered(val: f32) -> u32 {
  let safe = select(val, 0.0, val == 0.0);
  return bitcast<u32>(safe);
}

fn compute_histogram_bin(iter: f32, min_iter: f32, span: f32) -> u32 {
  if (span <= 0.0) {
    return 0u;
  }
  let norm = clamp((iter - min_iter) / span, 0.0, 1.0);
  return min(u32(norm * f32(HISTOGRAM_BINS)), HISTOGRAM_BINS - 1u);
}

fn compute_inv_span(min_iter: f32, max_iter: f32, total_escaped: u32) -> f32 {
  if (total_escaped == 0u) {
    return 0.0;
  }
  let span = max_iter - min_iter;
  if (span <= 0.0) {
    return 0.0;
  }
  return 1.0 / span;
}

// ─── Stage 0: Reset Atomic Histogram State ───────────────────────────────────

@compute @workgroup_size(256)
fn histogram_clear(@builtin(local_invocation_index) tid: u32) {
  if (tid == 0u) {
    atomicStore(&hist_state.min_bits, FLOAT_POS_INF_BITS);
    atomicStore(&hist_state.max_bits, 0u);
  }
  for (var i = tid; i < HISTOGRAM_BINS; i += HISTOGRAM_WG_SIZE) {
    atomicStore(&hist_state.bins[i], 0u);
  }
}

// ─── Stage 1: Min/Max Reduction over Active DRS Region ───────────────────────

var<workgroup> wg_min: array<u32, 256>;
var<workgroup> wg_max: array<u32, 256>;

@compute @workgroup_size(16, 16)
fn histogram_minmax(
  @builtin(global_invocation_id) gid: vec3<u32>,
  @builtin(local_invocation_index) tid: u32,
) {
  var local_min = FLOAT_POS_INF_BITS;
  var local_max = 0u;

  if (gid.x < hist_params.drs_width && gid.y < hist_params.drs_height) {
    let iter = textureLoad(g_buffer, vec2<i32>(gid.xy), 0).r;
    if (is_valid_escaped_iter(iter, hist_params.compute_max_iter)) {
      let ordered = encode_nonneg_f32_ordered(iter);
      local_min = ordered;
      local_max = ordered;
    }
  }

  wg_min[tid] = local_min;
  wg_max[tid] = local_max;
  workgroupBarrier();

  for (var stride = 128u; stride > 0u; stride >>= 1u) {
    if (tid < stride) {
      wg_min[tid] = min(wg_min[tid], wg_min[tid + stride]);
      wg_max[tid] = max(wg_max[tid], wg_max[tid + stride]);
    }
    workgroupBarrier();
  }

  if (tid == 0u && wg_min[0] != FLOAT_POS_INF_BITS) {
    atomicMin(&hist_state.min_bits, wg_min[0]);
    atomicMax(&hist_state.max_bits, wg_max[0]);
  }
}

// ─── Stage 2: Workgroup-Shared Atomic Binning ────────────────────────────────

var<workgroup> local_bins: array<atomic<u32>, HISTOGRAM_BINS>;

@compute @workgroup_size(16, 16)
fn histogram_bin(
  @builtin(global_invocation_id) gid: vec3<u32>,
  @builtin(local_invocation_index) tid: u32,
) {
  for (var i = tid; i < HISTOGRAM_BINS; i += HISTOGRAM_WG_SIZE) {
    atomicStore(&local_bins[i], 0u);
  }
  workgroupBarrier();

  let min_bits = atomicLoad(&hist_state.min_bits);
  let max_bits = atomicLoad(&hist_state.max_bits);

  if (min_bits <= max_bits && gid.x < hist_params.drs_width && gid.y < hist_params.drs_height) {
    let iter = textureLoad(g_buffer, vec2<i32>(gid.xy), 0).r;
    if (is_valid_escaped_iter(iter, hist_params.compute_max_iter)) {
      let min_iter = bitcast<f32>(min_bits);
      let max_iter = bitcast<f32>(max_bits);
      let bin = compute_histogram_bin(iter, min_iter, max_iter - min_iter);
      atomicAdd(&local_bins[bin], 1u);
    }
  }
  workgroupBarrier();

  for (var i = tid; i < HISTOGRAM_BINS; i += HISTOGRAM_WG_SIZE) {
    let count = atomicLoad(&local_bins[i]);
    if (count > 0u) {
      atomicAdd(&hist_state.bins[i], count);
    }
  }
}

// ─── Stage 3: Prefix-Sum CDF & Header Write ──────────────────────────────────

var<workgroup> scan_a: array<u32, 256>;
var<workgroup> scan_b: array<u32, 256>;

@compute @workgroup_size(256)
fn histogram_cdf(@builtin(local_invocation_index) tid: u32) {
  let base = tid * HISTOGRAM_BINS_PER_THREAD;
  var local_prefix: array<u32, HISTOGRAM_BINS_PER_THREAD>;
  var running = 0u;
  for (var k = 0u; k < HISTOGRAM_BINS_PER_THREAD; k += 1u) {
    running += atomicLoad(&hist_state.bins[base + k]);
    local_prefix[k] = running;
  }

  // Inclusive Hillis-Steele scan over the 256 workgroup-thread block sums (8 steps)
  scan_a[tid] = running;
  workgroupBarrier();

  var v = scan_a[tid];
  if (tid >= 1u) { v += scan_a[tid - 1u]; }
  scan_b[tid] = v;
  workgroupBarrier();

  v = scan_b[tid];
  if (tid >= 2u) { v += scan_b[tid - 2u]; }
  scan_a[tid] = v;
  workgroupBarrier();

  v = scan_a[tid];
  if (tid >= 4u) { v += scan_a[tid - 4u]; }
  scan_b[tid] = v;
  workgroupBarrier();

  v = scan_b[tid];
  if (tid >= 8u) { v += scan_b[tid - 8u]; }
  scan_a[tid] = v;
  workgroupBarrier();

  v = scan_a[tid];
  if (tid >= 16u) { v += scan_a[tid - 16u]; }
  scan_b[tid] = v;
  workgroupBarrier();

  v = scan_b[tid];
  if (tid >= 32u) { v += scan_b[tid - 32u]; }
  scan_a[tid] = v;
  workgroupBarrier();

  v = scan_a[tid];
  if (tid >= 64u) { v += scan_a[tid - 64u]; }
  scan_b[tid] = v;
  workgroupBarrier();

  v = scan_b[tid];
  if (tid >= 128u) { v += scan_b[tid - 128u]; }
  scan_a[tid] = v;
  workgroupBarrier();

  let total = scan_a[HISTOGRAM_WG_SIZE - 1u];
  var block_offset = 0u;
  if (tid > 0u) {
    block_offset = scan_a[tid - 1u];
  }

  let denom = max(f32(total), 1.0);
  for (var k = 0u; k < HISTOGRAM_BINS_PER_THREAD; k += 1u) {
    let cum = block_offset + local_prefix[k];
    hist_cdf.cdf[base + k] = select(0.0, clamp(f32(cum) / denom, 0.0, 1.0), total > 0u);
  }

  if (tid == 0u) {
    let min_bits = atomicLoad(&hist_state.min_bits);
    let max_bits = atomicLoad(&hist_state.max_bits);
    let has_valid = total > 0u && min_bits <= max_bits;
    let min_iter = select(0.0, bitcast<f32>(min_bits), has_valid);
    let max_iter = select(0.0, bitcast<f32>(max_bits), has_valid);
    let valid_total = select(0u, total, has_valid);
    hist_cdf.header.min_iter = min_iter;
    hist_cdf.header.max_iter_seen = max_iter;
    hist_cdf.header.total_escaped = valid_total;
    hist_cdf.header.inv_span = compute_inv_span(min_iter, max_iter, valid_total);
  }
}
