# Rendering Engine Design

## 1. WebGPU Architecture

Apeiron utilizes a direct WebGPU pipeline optimized for parallel mathematical computation and deterministic execution.

### 1.1 The Deferred Resolve Pipeline (G-Buffer)

To decouple heavy orbit calculations from UI responsiveness, Apeiron utilizes a Deferred Resolve pipeline via an intermediate G-Buffer.

- **Accumulator Math Pass (Compute Kernel):** During progressive rendering, the parallel math engines operate purely as `GPUComputePipeline` distributions. This natively allows calculating multi-sampled limits without the severe GPU performance penalty of "Quad-Divergence" stalls. It outputs raw mathematical floats (Continuous Iteration, DE, surface normals) directly into `texture_storage_2d` targets (`gBufferCacheTexture` layers `0..K-1` for Samples `0..K-1`, and `gBufferScratchTexture` for Samples `K..N`) without raw G-Buffer mixing.
- **Histogram / CDF Pass (Optional Compute Kernel):** When `coloringMode === 'histogram'`, a 3-stage compute pass (`src/engine/shaders/escape/histogram.wgsl`) runs over the active `drs_width × drs_height` Layer `0` region of `gBufferCacheTexture` before resolve: (1) min/max reduction over valid finite escaped pixels (`0 <= iter < compute_max_iter`, excluding diagnostic sentinels and `NaN`), (2) workgroup-shared atomic binning into `HISTOGRAM_BINS` bins (`schema/MemoryLayout.json`), and (3) single-workgroup prefix-sum CDF outputting a normalized `[0.0, 1.0]` LUT and `HistogramHeader` (`min_iter`, `inv_span`, `total_escaped`, `max_iter_seen`). Sample 0 freezes the CDF for Samples `1..N` (`skipHistogramDispatch: true`; writes to layers `1..K-1` or `gBufferScratchTexture` do not dirty the CDF) so tone never shifts mid-accumulation. Skipped completely with zero dispatch overhead in all other coloring modes.
- **Hybrid Dual-Path Linear-RGB Presentation Pass & Adaptive K-Layer Live Cache (Resolve Fragment):** `PresentationPass` (`src/engine/shaders/escape/core_render.wgsl`) exposes four fragment entry points over three explicit group-0 `GPUPipelineLayout`s (`resolveCachedBindGroup0Layout` with `texture_2d_array<f32>` at binding `2`, `accumLinearBindGroup0Layout` with `texture_2d<f32>` at binding `0`, and `presentAccumBindGroup0Layout` with `texture_2d<f32>` at binding `0`):
  - `fs_main`: Direct 1× or multi-layer `K×` linear-RGB resolve from `gBufferCacheTexture` (`cached_layers: u32` in `CameraScaleParams`) to the swapchain. Used during `INTERACT`, `DEEPENING`, `debugViewMode > 0.5` (always Layer `0`), and 60fps theme scrubbing / Color Cycling (averaging all `K` cached layers in linear RGB when `cached_layers > 1u`).
  - `fs_commit_cached`: Resolves cached layers `0..cached_layers-1` of `gBufferCacheTexture` in a single fragment pass and additively emits `vec4(sum_linear_rgb, f32(layer_count))` into `accum_color` (`rgba16float`, `clearAccum: true`). On settle after theme scrubbing or pausing Color Cycling, all `K` cached samples re-seed `accum_color` in **1 draw call** so refinement resumes directly at Sample `K` (or settles immediately with zero recomputation when `aaSamples <= K`).
  - `fs_accum_linear`: Resolves a single completed G-Buffer layer (`gBufferCacheTexture` layer `i` or `gBufferScratchTexture`) to sRGB via `resolve_sample_srgb`, converts to linear RGB (`srgb_to_linear`), and additively blends `vec4(linear_rgb, 1.0)` (`srcFactor: 'one'`, `dstFactor: 'one'`) into `accum_color`. Keeping resolve as a fragment pass preserves `fwidth()` anti-aliased contours while eliminating boundary haloing and high-frequency palette aliasing.
  - `fs_present_accum`: Reads `accum_color` via a single-binding group 0 layout, divides `accum.rgb / max(accum.a, 1.0)`, and applies `tonemap_and_encode(linear_avg)` (currently `linear_to_srgb` for ±1/255 1×/N× parity, leaving an unbounded linear HDR seam for future AgX/ACES).
  - **Device-Adaptive VRAM Budget & Async OOM Safety (`src/engine/liveCacheBudget.ts`):** `computeAutoLiveCacheLayers` sizes `K ∈ {1, 2, 4}` (with user opt-in up to `8×` via `Live Preview AA`) from viewport dimensions (`bytesPerLayer = width * height * 16`) and runtime device capabilities (`maxStorageBufferBindingSize`, `maxTextureArrayLayers`, `deviceMemory`, coarse-pointer heuristic), defaulting to `K = 1` on mobile / low-VRAM devices and for `OffscreenExporter`. `PassManager.initGBuffer` wraps multi-layer cache allocation in `pushErrorScope('out-of-memory')` and asynchronously falls back to `K = 1` (invoking `onCacheLayersChanged(1)`) if allocation fails.
  - Following our shader modularization rule, resolve math is factored into standalone WGSL modules under `src/engine/shaders/resolve/`:
    - `color_space.wgsl`: Trigonometric Cosine Palette evaluation in both direct `sRGB` (`color_space < 0.5`) and perceptual `OKLCH` (`color_space >= 0.5`), plus `srgb_to_linear` and `tonemap_and_encode`.
    - `surface_shading.wgsl`: Modular surface modes including `shade_3d_topography` (Blinn-Phong specular lighting + Distance-Estimate Crevice Ambient Occlusion via `surface_param_a` + opposing-azimuth Fresnel secondary Rim Light via `surface_param_b`), `shade_soft_glow`, and `shade_aa_contours` (symmetric triangle-wave distance with clamped `smoothstep` anti-aliasing).
    - **Uniform-Control-Flow `fwidth` Hoisting:** To satisfy strict WebGPU/Naga derivative validation and prevent wrap-seam spikes, `core_render.wgsl` hoists a sentinel-guarded `fwidth(de_safe * params.surface_param_a)` on Layer `0` to uniform control flow near the top of `fs_main`, `fs_commit_cached`, and `fs_accum_linear` before any diagnostic sentinel, branch, or loop, and clamps the filter width (`[1e-5, 0.45]`) so `smoothstep` remains well-defined even under ADRS when `fwidth == 0`.
  This delivers true linear-RGB supersampling both at rest and at 60fps during interactive theme updates and Color Cycling.

### 1.2 Offscreen and Headless Capabilities

The engine initializes via a `createFractalEngine(canvas?)` abstraction.

- If passed a valid `HTMLCanvasElement`, it constructs the SwapChain, the core Compute Accumulators, and Fragment pipelines for real-time visualization.
- If omitted, it binds exclusively to offscreen textures and mapping buffers. This creates the backbone of our data-first unit testing.

#### Tiled Offscreen Render-to-Texture Export (`OffscreenExporter`)

For high-resolution still exports (1080p, 4K, 8K) and future headless video rendering, `src/engine/OffscreenExporter.ts` executes a DOM-free, deterministic tiled render pipeline directly against any `GPUDevice` (browser or Deno):

- **SSOT Tile Sub-Rect Uniforms (`CameraParams`):** `schema/MemoryLayout.json` defines `tile_offset_x`, `tile_offset_y`, `full_width`, and `full_height`. In `core_compute.wgsl`, normalized viewport coordinates are derived from `(global_id.xy + tile_offset_xy + 0.5) / full_wh` while keeping `camera.aspect = full_width / full_height` and `camera.scale` at the full-image scale. When `tile_offset = (0, 0)` and `full_wh = drs_wh`, this is bit-identical to single-pass rendering; when tiled (including clipped edge tiles), every math tier (`f32`, `DS`, `perturbation_f32`, `perturbation_exp`), Distance Estimation (`de`), surface mode (`3d-topography`, `soft-glow`, `contours`), and subpixel jitter produces bit-identical output to an untiled render while reusing a single full-image reference orbit + BLA with zero per-tile Rust recomputation.
- **VRAM-Bounded Tiling:** Output dimensions are partitioned into tiles capped at `maxTileSize` (default `1024×1024`) and bounded by `device.limits.maxTextureDimension2D` and `device.limits.maxStorageBufferBindingSize` for `CheckpointState`, keeping peak VRAM under 100 MB even at 8K (`7680×4320`). A single reusable `rgba8unorm` render target and 256-byte row-aligned staging buffer read back each tile into a contiguous `Uint8ClampedArray`.
- **Deterministic Linear-RGB Supersampling & Deepening:** Multi-sample exports (`4×`, `8×`, `16×`) use a deterministic 2D Halton `(2, 3)` subpixel jitter sequence (with Sample 0 centered at `(0, 0)` in `g_buffer_0` and Samples `1..N` in `g_buffer_scratch`), awaiting `PassManager.waitForCompletion()` across continuation slices before issuing a dedicated `resolveOnly: true` linear-RGB commit (`fs_accum_linear` → `accum_color`, presenting `fs_present_accum` on the final sample). Single-sample exports (`1×`) resolve directly via `fs_main` for bit-identical parity.
- **Frozen Global Histogram Pre-Pass:** When `coloringMode === 'histogram'`, a fast full-frame low-res pre-pass (scaled to fit `<= 1024px`, preserving aspect ratio) populates `HistogramPass.cdfBuffer` before resizing the G-Buffer to tile dimensions via `PassManager.initGBuffer(...)`. All subsequent tiles set `skipHistogramDispatch: true` and resolve against the frozen global CDF, eliminating tile-boundary color seams.
- **Deterministic Teardown:** `PassManager.destroy()` and `OffscreenExporter`'s `try / finally` block deterministically destroy all temporary textures, checkpoint/orbit/uniform buffers, and staging buffers upon completion or `AbortSignal` cancellation.

### 1.3 4D Viewport Mapping & Unified Conformal Projection Seam

The WebGPU shaders explicitly abandon hardcoding purely 2D bounds arrays. The UI's `CameraParams` uniform buffer constructs a visual 2D viewport by projecting screen coordinates through a single modular WGSL seam (`src/engine/shaders/math/projection.wgsl`) before dispatching across the 4D parameter space (`[zr, zi, cr, ci]`) or deep-zoom perturbation deltas:

- **Screen-to-Plane Projection (`project_screen_to_plane`):** Consumes jittered NDC `(uv_x + jitter_x, uv_y + jitter_y)` and `CameraParams` (`roll_cos`, `roll_sin`, `roll_angle`, `projection_mode`) and emits a `ProjectionSample` carrying separated `uv_mapped` (for shallow `f32`/`DS`), `perturb_delta_f32` (for Tier 2 `perturbation_f32`), `perturb_delta_ce` (for Tier 3 `perturbation_exp`), `de_scale_inv`, and `(rot_cos, rot_sin)`:
  - **Planar (`projection_mode == 0u`):** Rotates `(uv_x * aspect, uv_y)` by `(roll_cos, roll_sin)`, scales by `scale` / `scale_fe`, and adds world pan for perturbation modes. `de_scale_inv = 1.0`, normal rotation = `-roll`.
  - **Exponential Map / Log-Polar (`projection_mode == 1u`):** Maps `u_nat = uv_x * π * aspect`, `θ = uv_y * π + roll_angle` via `u_nat / ln(2) = floor + frac` (`exp_u_fe = fe_normalize(exp2(frac), k)`) so `r = scale * exp(u_nat)` never overflows or underflows `f32` even at `1e-1000+`, adds world pan in `ComplexExp` so HUD scrubbing remains live before rebase, sets `de_scale_inv = clamp(1 / (π * exp(u_nat)), 0.0, 1e6)`, and sets local normal rotation = `-θ`.
- **Single-Pass Conformal Escape Transform (`apply_projection_escape_transform`):** Because both Roll and Exponential Map are holomorphic/conformal maps, `core_compute.wgsl` rescales `ret.y` (DE, skipped only for perturbation TIA where `coloring_mode > 0.5 && (math_compute_mode == 2u || math_compute_mode == 3u)`) by `de_scale_inv` and rotates `(ret.z, ret.w)` by `-local_angle` once on newly finalized escaped pixels (`0.0 <= ret.x < compute_max_iter`), then writes the transformed result back into the terminal `checkpoint[pixel_id]` (`iter = -1.0`). Subsequent deepening slices hitting the terminal fast-path return the already-transformed G-Buffer value with zero double-transform and **zero changes** to `core_render.wgsl` or the four inner iteration kernels.
- **4D Slicing Plane:** Screen $X/Y$ mapped vectors project along `cos(slice_angle)` / `sin(slice_angle)` onto `(cr, ci)` and `(zr, zi)`, smoothly morphing between Mandelbrot and Julia slices without UI restructuring.

### 1.4 Dual Render Pipelines

To avoid an explosion of complexity across disparate math modes, the Engine maintains two entirely isolated mapping and shading targets:

1. **Escape-Time Engine:** Used for standard boundary thresholds, Distance Estimation, and Orbit Traps. Operates heavily on ray-marched, per-pixel fragment logic.
2. **Stochastic Engine (Buddhabrot):** Used for density accumulation mapping. Instead of per-pixel marching, it runs particle scatter compute shaders to fill iteration histogram buckets simultaneously, mapping densities to the final canvas.

### 1.5 Interior Early-Out Defenses

To prevent rendering bottlenecks caused by dense fractal interior locations that never escape their iteration loop, the f32 GPU mathematical loops use twin termination heuristics:

- **Analytic Checks (O(1)):** For unmodified views of the c-plane Mandelbrot set ($d=2$, $Z_0=(0,0)$), points are instantly evaluated against bounding formulas of the main cardioid and period-2 continuous bulb.
- **Cycle Detection (Brent's Algorithm):** Because arbitrary 4D rotations (slice angles) and exotic polynomial powers inherently alter mathematical boundaries, static analytic checks are systematically disabled in these modes. We use Brent's Cycle Algorithm inline ($O(1)$ spacial cost, $\epsilon < 10^{-20}$ bound threshold) to detect repeating loops and arbitrarily trap cyclic limits regardless of slicing domains. (_Note: The equivalent mechanism for the perturbation deep-zoom path lives in the reference cycle detectors outlined in the backend specifications._)

### 1.6 Spatial History Cache (Mipmapping)

To prevent the engine from rendering a "Black Void" when the user rapidly pans or zooms out of mathematical bounds, the engine maintains a hidden **History Cache** of WebGPU textures:

- As the user zooms _in_, the engine occasionally snapshots the 4K canvas, downscales it to a reduced resolution to conserve VRAM, and pushes it to an off-screen Ring Buffer array.
- During rapid traversal (the `INTERACT_FAST` progressive rendering state), the compute pass downsizes calculation dispatches natively using Dynamic Resolution Scaling (DRS) via `drs_width/drs_height`, and the presentation fragment shader smoothly interpolates this low-res data across the full UI canvas. The engine also samples from a persistent History Cache to patch surrounding bounds.
- To prevent VRAM starvation and browser context crashes (especially on mobile browsers like iOS Safari), the History Cache is strictly limited to a Ring Buffer of the most recent 3 to 5 zoom tiers.

## 2. Advanced Coloring Features

Because the rendering engine is computationally decoupled from the math layer via the G-Buffer, it independently implements advanced visual processors:

1. **Histogram / Density Coloring:** Scans compute output bounds to perfectly distribute color frequencies across varying depths.
2. **Distance Estimation (DE) & Log-DE Coloring:** Interprets derivative vectors from the compute shader to cast 3D lighting shadows (with DE Crevice Ambient Occlusion and secondary Fresnel Rim Light), specular gloss, soft glow, and `fwidth`-anti-aliased topological contours across mathematical surfaces. In `log-de` coloring mode (`coloring_mode > 3.5`), the resolve shader maps `t = -0.05 * log(max(de, 1e-12))` directly to the active palette (`sRGB` or `OKLCH`), revealing smooth, anti-aliased detail along dense filaments without mutating or re-running the G-Buffer.
3. **Orbit Traps:** Traces closest-approaches directly within the WGSL loop and exposes them as a secondary Buffer channel to map entirely different fractal structures geometry.
4. **Triangle Inequality Average (TIA / Stripe Rendering):** TIA limits are used for high-quality, smooth visual banding (`stripe-average`). At extreme perturbation depths ($>10^{15}$), the rendering pipeline compresses TIA by calculating it exclusively from the floating-point $\Delta z$ proxy values. Because TIA naturally functions as a visual frequency smoother, this avoids taxing the Rust arbitrary-precision core while remaining visually coherent.
