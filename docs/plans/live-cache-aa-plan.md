# Adaptive K-Layer Live G-Buffer Cache — Work Plan

Operational work plan for adding an **Adaptive K-Layer Live G-Buffer Cache (`K ∈ {1, 2, 4, 8}`)** on top of Apeiron's Hybrid Post-Coloring Linear Supersampling pipeline, delivering true `K×` post-coloring linear AA at 60fps during Color Cycling and slider scrubbing on capable desktop GPUs while cleanly scaling down to `K = 1` on mobile / low-VRAM devices.

---

## Architectural Summary

- **Unified Parametric `gBufferCacheTexture` (`texture_2d_array<f32>` of `K` layers):**
  - Replaces `gBufferTextureA` with a `K`-layer `rgba32float` texture (`dimension: '2d'`, `size: [w, h, K]`) storing Samples `0 .. K-1`, alongside the existing single `gBufferScratchTexture` (`size: [w, h, 1]`) for Samples `K .. aaSamples-1`.
  - Default `cacheLayers` is `1` (`OffscreenExporter` and all existing single-layer callers remain strictly at `K = 1`).
  - Explicit view helpers on `PassManager` (`getCacheLayer2DView(layer)`, `getCacheArrayView()`, `getScratch2DView()`, `getScratchArrayView()`) always pass explicit `{ dimension: '2d', baseArrayLayer: i, arrayLayerCount: 1 }` or `{ dimension: '2d-array', baseArrayLayer: 0, arrayLayerCount: count }`, so `K = 1` and `K > 1` never hit WebGPU default-dimension mismatches, and **`core_compute.wgsl`, `HistogramPass`, `OffscreenExporter`, and `fs_accum_linear` require zero compute/histogram shader changes**.
- **Single-Pass `K×` Linear Live Resolve & 1-Draw Cache Commit (`core_render.wgsl`):**
  - **No WGSL binding collision:** Keep `@group(0) @binding(0) var g_buffer: texture_2d<f32>` (used by `fs_accum_linear` and `fs_present_accum`), `@group(0) @binding(1) var<uniform> camera_scale: CameraScaleParams` (with `pad1` renamed to `cached_layers: u32`), and add `@group(0) @binding(2) var g_buffer_cache: texture_2d_array<f32>` (used by `fs_main` and `fs_commit_cached`).
  - **Three explicit group-0 bind group layouts in `PresentationPass`:**
    - `resolveCachedBindGroup0Layout`: binding `1` (`uniform`) + binding `2` (`texture: { sampleType: 'unfilterable-float', viewDimension: '2d-array' }`) for `resolvePipeline` (`fs_main`) and `commitCachedPipeline` (`fs_commit_cached`).
    - `accumLinearBindGroup0Layout`: binding `0` (`texture: { sampleType: 'unfilterable-float', viewDimension: '2d' }`) + binding `1` (`uniform`) for `accumLinearPipeline` (`fs_accum_linear`).
    - `presentAccumBindGroup0Layout`: binding `0` (`texture: { sampleType: 'unfilterable-float', viewDimension: '2d' }`) for `presentAccumPipeline` (`fs_present_accum`).
  - `fs_main` reads Layer `0` first to hoist sentinel-guarded `fwidth(de_safe * params.surface_param_a)` in uniform control flow before any branches/loops:
    - When `cached_layers <= 1u` or `debug_view_mode > 0.5`: resolves Layer `0` directly (identical to current 1× path, preserving diagnostic sentinels and debug views).
    - When `cached_layers > 1u` (during 60fps Color Cycling or slider scrubbing once `>= 2` samples are cached): loops `i = 0u .. cached_layers - 1u`, evaluates `resolve_sample_srgb`, converts via `srgb_to_linear`, averages `sum / f32(cached_layers)`, and calls `tonemap_and_encode`.
  - `@fragment fn fs_commit_cached` (target `'rgba16float'`, additive `one / one` blend) hoists `fwidth` on Layer `0`, loops `i = 0u .. max(cached_layers, 1u) - 1u`, and emits `vec4<f32>(sum_linear_rgb, f32(count))` into `accum_color` (`clearAccum: true`). On settle after theme scrubbing or pausing Color Cycling, all cached layers commit in **1 draw call**, and refinement resumes directly at **Sample `K`** (zero recomputation if `aaSamples <= K`!).
- **Device-Adaptive VRAM Budget & Async OOM Safety (`src/engine/liveCacheBudget.ts`):**
  - Computes `bytesPerLayer = width * height * 16` and chooses `K` automatically from observable WebGPU/device capabilities (`maxStorageBufferBindingSize`, `maxTextureArrayLayers`, `deviceMemory`, coarse pointer / mobile heuristic):
    - Mobile / low-VRAM (`deviceMemory <= 4`, coarse pointer, or `maxStorageBufferBindingSize <= 128 MiB`): `K = 1`.
    - Integrated / mid-tier desktop (`maxStorageBufferBindingSize < 1 GiB` or `deviceMemory <= 8`): ~`150 MiB` budget (`K ∈ {1, 2, 4}`).
    - Discrete / high-end desktop (`maxStorageBufferBindingSize >= 1 GiB`): ~`300 MiB` budget, auto-capped at `K = 4` (so 60fps fragment ALU stays fast) with user opt-in up to `8×`.
  - `PassManager.initGBuffer(width, height, cacheLayers?)` stays synchronous, increments `gBufferGeneration++`, wraps `gBufferCacheTexture = device.createTexture(...)` in `pushErrorScope('out-of-memory')` when `cacheLayers > 1` (guarded on `typeof device.pushErrorScope === 'function'`), and in async `popErrorScope().then(...)` cleanly falls back to `initGBuffer(this.width, this.height, 1)` + invokes `onCacheLayersChanged?.(1)` if OOM occurs on the current generation.
- **Minimal UI Control (`ApeironSettingsPanel.tsx`):**
  - Compact `Live Preview AA` selector (`Auto` displaying resolved tier e.g. `Auto (4×)`, `1×`, `4×`, `8×`) inside `ApeironSettingsPanel.tsx` right next to `Anti-Aliasing` — zero top-bar HUD chrome. Changing `liveCacheMode` does not bump `themeVersion`, and `ApeironViewport.tsx` detects `liveCacheMode` / resize changes, reallocates `gBufferCacheTexture`, updates `resolvedLiveCacheLayers`, and increments `canvasSizeVersion++` so the scheduler cleanly rebuilds the cache.

---

## Batches

- [ ] **Batch 1: Adaptive K-Layer Live G-Buffer Cache, Device Budget & Live Preview AA**
  - **Scope & Primary Files:**
    - `src/engine/liveCacheBudget.ts` & `src/engine/__tests__/liveCacheBudget.spec.ts`: Pure capability-driven budget calculator (`LiveCacheMode = 'auto' | 1 | 4 | 8`, `computeAutoLiveCacheLayers`, `resolveLiveCacheLayers`, `readRuntimeCacheCapabilities`).
    - `src/engine/shaders/escape/core_render.wgsl`:
      - Rename `CameraScaleParams.pad1` → `cached_layers: u32`.
      - Keep `@group(0) @binding(0) var g_buffer: texture_2d<f32>` for `fs_accum_linear` and `fs_present_accum`; add `@group(0) @binding(2) var g_buffer_cache: texture_2d_array<f32>` for `fs_main` and `fs_commit_cached`.
      - Hoist sentinel-guarded `fwidth` on Layer `0` in uniform control flow in both `fs_main` and `fs_commit_cached` before any branches/loops.
      - Implement multi-layer linear-RGB averaging in `fs_main` when `cached_layers > 1u && debug_view_mode <= 0.5`, and implement `fs_commit_cached` emitting `vec4<f32>(sum_linear_rgb, f32(count))`.
    - `src/engine/RenderFrameDescriptor.ts`:
      - Add optional layer-routing fields on `ExecutionCommand`: `writeLayerIndex?: number` (`0..K-1` writes to `gBufferCacheTexture` layer `i`), `commitLayerIndex?: number` (single cached layer to commit via `fs_accum_linear`), `commitCachedCount?: number` (`> 0` runs `fs_commit_cached` for layers `0..count-1` with `clearAccum: true`), `presentCachedCount?: number` (`1..K` layers to resolve live in `fs_main`).
    - `src/engine/PassManager.ts` & `src/engine/__tests__/PassManager.spec.ts`:
      - Add `cacheLayers?: number` (default `1`) and `onCacheLayersChanged?: (layers: number) => void` to `PassManagerOptions`.
      - Replace `gBufferTextureA` with `gBufferCacheTexture` (`size: [w, h, cacheLayers]`) and keep `gBufferScratchTexture` (`size: [w, h, 1]`), with explicit view helpers (`getCacheLayer2DView`, `getCacheArrayView`, `getScratch2DView`, `getScratchArrayView`), `getCacheLayers()`, and async OOM fallback in `initGBuffer`.
      - Update `PresentationPass` with the three explicit group-0 layouts + `commitCachedPipeline` (update `PassManager.spec.ts` `createRenderPipeline` count from `3` to `4` + add coverage for multi-layer bind groups & OOM fallback).
      - Update `PassManager.render()`:
        - Pack `renderScaleBuffer` via a 16-byte `ArrayBuffer` (`Float32Array` at `[0..1]`, `Uint32Array` at `[2] = cachedLayers`, `[3] = 0`), clamping `cachedLayers` cleanly for `commitCachedCount`, `commitFromScratch && !presentAccum` (force `1`), and `presentCachedCount`.
        - Route compute output to `getCacheLayer2DView(writeLayerIndex)` when `!writeToScratch` else `getScratch2DView()`.
        - Guard `this.histogramCdfDirty = true` and post-compute `HistogramPass` strictly on `!writeToScratch && writeLayerIndex === 0`; always pass `getCacheLayer2DView(0)` to `HistogramPass.execute(...)` across all dispatch sites, including pre-commit when `commitCachedCount > 0`.
        - Run `fs_commit_cached` (or `fs_accum_linear`) **before** `accumPass.execute` on compute frames so scratch/cache layers are never overwritten before commit; ensure cold-pipeline (`!accumPipeline`) fallback uses `getCacheArrayView()` + `getResolveCachedBindGroup0`.
    - `src/engine/ProgressiveRenderScheduler.ts`, `src/engine/RenderOrchestrator.ts`, `src/engine/initEngine.ts`, `src/ui/components/ApeironViewport.tsx`:
      - Pass `cacheLayers` (default `1`) into `ProgressiveRenderScheduler.update(...)` and track `cachedSampleCount` (`0..cacheLayers`) in `SchedulerSnapshot` (for `didLastFrameDispatch === false` rollback).
      - Route Samples `0 .. cacheLayers-1` into `gBufferCacheTexture` layers `0 .. cacheLayers-1` (`writeLayerIndex: s, writeToScratch: false`) across both initial deepening, continuation slices (Section 7), and resume-from-IDLE on `aaSamples` increase (Section 6); route Samples `cacheLayers .. aaSamples-1` to `gBufferScratchTexture` (`writeToScratch: true`).
      - During `isThemePreview` (slider scrub) and `isColorCycling`: present `gBufferCacheTexture` with `presentCachedCount: Math.max(1, cachedSampleCount)` at 60fps.
      - On settle after theme scrub / color-cycling pause:
        - Compute `commitCount = Math.min(effectiveAaSamples, Math.max(1, cachedSampleCount))`.
        - Emit `commitCachedCount: commitCount, clearAccum: true, presentAccum: true` (as `resolveOnly: true` if `effectiveAaSamples <= commitCount`, settling immediately to `IDLE` with zero recomputation; or paired with Sample `commitCount` compute dispatch otherwise, skipping Samples `0 .. commitCount-1`).
      - Expose `getCacheLayers()` / `setCacheLayers(layers)` on `ApeironEngine` (`initEngine.ts`) and wire runtime `liveCacheMode` + resize recalculation + `onCacheLayersChanged` OOM callback in `ApeironViewport.tsx` (bumping `canvasSizeVersion++` and updating `renderStore.resolvedLiveCacheLayers` whenever active layer count changes).
    - `src/ui/stores/renderStore.ts`, `src/ui/components/ApeironSettingsPanel.tsx`, & tests:
      - Add `liveCacheMode: LiveCacheMode` (`'auto' | 1 | 4 | 8`, default `'auto'`, persisted, `setLiveCacheMode` does **not** bump `themeVersion`) and transient `resolvedLiveCacheLayers: number` (default `1`, non-persisted).
      - Add compact `Live Preview AA` segmented control in `ApeironSettingsPanel.tsx` (`Auto (4×)`, `1×`, `4×`, `8×`).
    - Tests & Docs:
      - `tests/engine/LinearAA.deno.ts`: Add headless WebGPU tests for `K = 4` multi-layer `fs_main` parity against 4-sample `accum_color` (within ±1/255, zero halos/false hues), `fs_commit_cached` 1-draw re-seeding + Samples `4..7` matching uninterrupted 8-sample `accum_color` within ±1/255, and `K = 1` fallback parity.
      - Update `ProgressiveRenderScheduler.test.ts`, `RenderOrchestrator.spec.ts`, `PassManager.spec.ts`, `renderStore.spec.ts`, `ApeironSettingsPanel.spec.tsx`, and `liveCacheBudget.spec.ts`.
      - Update `docs/design/engine/webgpu-passes.md` and `docs/design/engine/temporal-pipeline.md`.
  - **Key Invariants / Acceptance Criteria:**
    - `npm run lint:wgsl` passes with zero errors/warnings (Naga uniform-control-flow `fwidth` validation passes for all 4 fragment entry points).
    - Deno headless WebGPU test proves 4-layer `fs_main` live resolve matches 4-sample `accum_color` within ±1/255 with zero boundary halos and zero false-hue frequency aliasing.
    - Deno headless WebGPU test proves `fs_commit_cached` (4 layers in 1 draw) + Samples `4..7` matches an uninterrupted 8-sample `accum_color` render within ±1/255.
    - `OffscreenExporter` remains strictly `K = 1` (zero VRAM regression on 4K/8K exports).
    - Pure unit tests cover `computeAutoLiveCacheLayers` across mobile, integrated, and discrete profiles + 1080p/1440p/4K resolutions.
    - Full `npm run presubmit` green + independent `/review` (`APPROVE`) + Tier 3 browser smoke-test checklist.
  - **Verification Tier:** Tier 3 (Interactive Browser / Visual) — `npm run presubmit` + independent `/review` + browser smoke-test checklist.
  - **Suggested Worktree Name:** `.worktrees/live-cache-aa`
