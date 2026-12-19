# Track B: Hybrid Post-Coloring Linear Supersampling — Work Plan

Operational batch plan for **Track B** of [feature-analysis.md](../backlog/feature-analysis.md): replacing raw G-Buffer subpixel blending (`mix(prev, out, blend_weight)`) with a **Hybrid Dual-Path Linear-RGB Supersampling** architecture that eliminates boundary haloing and high-density frequency aliasing while preserving 60fps deferred theme tuning, 60fps color cycling, and a zero-rework HDR/tone-mapping seam.

---

## Architectural Summary

- **Repurposed Dual G-Buffers (Zero Extra `rgba32float` VRAM):** Instead of ping-ponging `gBufferTextureA`/`gBufferTextureB` for raw G-Buffer mixing, `gBufferTextureA` becomes the persistent **Sample 0 G-Buffer (`g_buffer_0`)** and `gBufferTextureB` becomes the **scratch G-Buffer (`g_buffer_scratch`)** for Samples `1..N`.
- **Single `rgba16float` Additive Linear Accumulator (`+8 B/px`):** Hardware additive blending (`srcFactor: 'one'`, `dstFactor: 'one'`) writes `vec4(srgb_to_linear(col), 1.0)` per completed sample into a single `rgba16float` texture (`accum_color`), avoiding ping-pong color buffers and EMA drift while keeping resolve as a fragment pass so `fwidth()` AA contours stay intact.
  - `clearAccum: true` uses `loadOp: 'clear'` with **`clearValue: { r: 0, g: 0, b: 0, a: 0 }`** (alpha must be `0`, not `1`, so 1 sample divides by `1.0`); `clearAccum: false` uses `loadOp: 'load'`.
- **Explicit Pipeline Layouts:** `resolvePipeline` (`fs_main`) and `accumLinearPipeline` (`fs_accum_linear`) share an explicit `GPUPipelineLayout` (group 0: `g_buffer` + `camera_scale`; group 1: `params` + `hist_cdf`). `presentAccumPipeline` (`fs_present_accum`) uses its own single-binding group 0 (`accum_color`) with no group 1.
- **Exact 1×/N× Parity & Future HDR Seam:** A shared `tonemap_and_encode(linear_rgb)` helper in `color_space.wgsl` currently applies `linear_to_srgb` so 1× `g_buffer_0` live previews and N× `accum_color` frames match within ±1/255 without brightness pop—while leaving `rgba16float` unbounded linear RGB ready for future HDR speculars / AgX / ACES.
- **Frozen Histogram CDF:** Sample 0 computes the CDF when `coloringMode === 'histogram'`; Samples `1..N` set `skipHistogramDispatch: true`, and `PassManager` does **not** mark `histogramCdfDirty = true` when writing to `g_buffer_scratch` (`writeToScratch: true`).
- **Debug Views:** When `debugViewMode > 0.5`, bypass `presentAccum` and present `g_buffer_0` directly via `fs_main`.

---

## Batches

- [x] **Batch 1: Post-Coloring Linear Accumulator in `PassManager` & `OffscreenExporter`**
  - **Scope & Primary Files:**
    - `src/engine/shaders/resolve/color_space.wgsl`: Add `srgb_channel_to_linear`, `srgb_to_linear`, and `tonemap_and_encode` (currently `linear_to_srgb`).
    - `src/engine/shaders/escape/core_render.wgsl`: Extract `resolve_sample_srgb(tex_color, de_fwidth)` from `fs_main` (preserving uniform-control-flow `fwidth` hoisting before early returns); add `@fragment fn fs_accum_linear` (emits `vec4<f32>(srgb_to_linear(col), 1.0)` for additive blending into `rgba16float`) and `@fragment fn fs_present_accum` (loads `accum_color` via `@group(0) @binding(0)`, divides `rgb / max(a, 1.0)`, calls `tonemap_and_encode`). Keep `fs_main` intact for direct 1× preview and debug view modes.
    - `src/engine/RenderFrameDescriptor.ts`: Add explicit linear-accumulation command fields on `ExecutionCommand`:
      - `writeToScratch?: boolean` (target `gBufferTextureB` instead of `gBufferTextureA` for compute)
      - `commitAccumSample?: boolean` (run `fs_accum_linear` into `accumColorTexture`)
      - `commitFromScratch?: boolean` (when committing, read `gBufferTextureB` instead of `gBufferTextureA`)
      - `clearAccum?: boolean` (when committing, use `loadOp: 'clear'` with `{ r: 0, g: 0, b: 0, a: 0 }` instead of `'load'`)
      - `presentAccum?: boolean` (present `accumColorTexture` via `fs_present_accum` instead of `fs_main` from G-Buffer)
    - `src/engine/PassManager.ts` & `src/engine/__tests__/PassManager.spec.ts`:
      - Allocate/resize/destroy `accumColorTexture` (`rgba16float`, `RENDER_ATTACHMENT | TEXTURE_BINDING | COPY_SRC`) in `initGBuffer` / `destroy`, and expose `getAccumColorTexture()` for data-first tests.
      - Give `PresentationPass` an explicit shared `GPUPipelineLayout` for `resolvePipeline` and `accumLinearPipeline` (target `'rgba16float'`, additive blend `one / one` on both color & alpha), and a dedicated single-binding group 0 layout for `presentAccumPipeline` (target `canvasFormat`, `loadOp: 'clear'`). Update `PassManager.spec.ts` `GPUShaderStage` mock to include `FRAGMENT: 2`.
      - Sequence `commitAccumSample` cleanly in `PassManager.render()`:
        - On `resolveOnly: true`: run optional `HistogramPass` (against `commitFromScratch ? B : A` if dirty & not skipped), run `fs_accum_linear` if `commitAccumSample`, then present `accumColorTexture` if `presentAccum && debugViewMode <= 0.5` (else present `g_buffer_0` via `fs_main`).
        - On compute frames: check `accumPipeline !== null` first (so cold-pipeline rollback never double-commits); if `commitAccumSample`, commit the *previously completed* G-Buffer (`commitFromScratch ? B : A`) **before** `accumPass.execute` writes to `writeToScratch ? B : A` (preventing scratch overwrite hazards). Guard `this.histogramCdfDirty = true` so `writeToScratch: true` does not dirty Sample 0's CDF.
      - Keep the legacy `blendWeight` / `advancePingPong` path intact during Batch 1 so the live viewport remains green until Batch 2 migrates it.
    - `src/engine/OffscreenExporter.ts`:
      - Keep the global histogram pre-pass strictly on `g_buffer_0` (`writeToScratch: false, commitAccumSample: false, presentAccum: false`).
      - For `samplesPerPixel === 1`, preserve bit-identical 1× output via direct `fs_main`.
      - For `samplesPerPixel > 1`, run compute slices in the inner loop with `blendWeight: 0.0, writeToScratch: s > 0, commitAccumSample: false, presentAccum: false`; **after** the slice loop completes (`done === true` or `maxSlices`), issue a dedicated `resolveOnly: true` commit call: `{ resolveOnly: true, commitFromScratch: s > 0, clearAccum: s === 0, commitAccumSample: true, presentAccum: s === samplesPerPixel - 1, skipHistogramDispatch: isHistogramMode }`.
    - `tests/engine/LinearAA.deno.ts` & `package.json`: Add a new topical Deno headless WebGPU test suite registered in `npm run test:engine`.
  - **Key Invariants / Acceptance Criteria:**
    - `npm run lint:wgsl` passes with zero errors/warnings (including Naga uniform-control-flow validation on `fwidth` in both `fs_main` and `fs_accum_linear`).
    - **Boundary Halo Test:** Multi-sample render straddling interior (`iter >= max_iter`) and escaped subpixels averages linearly toward `(0, 0, 0)` + escaped color with zero bright mid-iteration ghost halo.
    - **Frequency Aliasing Test:** High-`colorDensity` multi-sample render matches `linear_to_srgb(mean(srgb_to_linear(c_i)))` rather than evaluating the palette at the mean iteration.
    - **1× Parity Test:** 1-sample `fs_accum_linear` → `fs_present_accum` output matches direct `fs_main` output within ±1/255, and `OffscreenExporter` `samplesPerPixel: 1` remains bit-identical to untiled `fs_main`.
    - **Histogram Tiled Continuity:** Multi-sample tiled `histogram` export matches untiled render with zero tile-boundary seams.
    - All existing Deno (`OffscreenExport`, `ResolveOnly`, `ResolveVisualCraft`, `Histogram`, `engine`, `DeepZoomOracle`) and Vitest suites pass.
  - **Verification Tier:** Tier 2 (Headless WebGPU / Deno) — `npm run presubmit`.
  - **Suggested Worktree Name:** `.worktrees/track-b-linear-accum-core`

- [x] **Batch 2: Live Viewport Hybrid Dual-Path FSM, Configurable AA & Legacy Blend Cleanup**
  - **Scope & Primary Files:**
    - `src/ui/stores/renderStore.ts`, `src/ui/stores/__tests__/renderStore.spec.ts`, `src/ui/components/ApeironSettingsPanel.tsx`, & `src/ui/components/__tests__/ApeironSettingsPanel.spec.tsx`:
      - Add `aaSamples: 4 | 8 | 16 | 32` (default `16`, persisted in `apeiron-render-store`) with a compact selector inside `ApeironSettingsPanel.tsx` (zero top-bar HUD chrome).
      - `setAaSamples` must **not** increment `themeVersion` (mirroring `setColorCycleEnabled`) so increasing `aaSamples` seamlessly continues accumulating from the existing `accum_color` and decreasing it settles cleanly to `IDLE`.
    - `src/engine/ProgressiveRenderScheduler.ts` & `src/engine/RenderOrchestrator.ts`:
      - Migrate live progressive rendering to Hybrid Dual-Path (passing `aaSamples` and `dtMs` into `scheduler.update(...)`):
        - `INTERACT` & `debugViewMode > 0.5`: direct `g_buffer_0` (`writeToScratch: false`, `presentAccum: false`).
        - `DEEPENING` (Sample 0): deepen in `g_buffer_0`; present `g_buffer_0` while deepening. When `isTargetMet` fires on the next frame, commit Sample 0 from `g_buffer_0` (`commitAccumSample: true, commitFromScratch: false, clearAccum: true, presentAccum: true`) and begin Sample 1 in `g_buffer_scratch` (`writeToScratch: true`).
        - `ACCUMULATING` (Samples `1..aaSamples-1`): deepen each sample in `g_buffer_scratch` (`writeToScratch: true`, `skipHistogramDispatch: true`). While mid-deepening across continuation slices, keep presenting `accum_color` (`presentAccum: true`, `commitAccumSample: false`) for zero flicker. When `isTargetMet` fires:
          - If `nextSample < aaSamples`, commit the completed sample (`commitAccumSample: true, commitFromScratch: true, clearAccum: false, presentAccum: true`) **before** computing the next sample in `g_buffer_scratch`.
          - If the final sample (`aaSamples - 1`) just completed, emit a final `resolveOnly: true` commit command (`commitAccumSample: true, commitFromScratch: true, clearAccum: false, presentAccum: true`) and transition to `IDLE` (`null`) on the following frame.
        - **Instant 60fps Theme Scrubbing & Color Cycling:** On `themeVersion` change or `isColorCycling`, immediately emit `resolveOnly: true` presenting `g_buffer_0` directly (`presentAccum: false`) at 60fps. Track a frame-delta (`dtMs`) settle debounce (~180ms, zero `setTimeout`/DOM in hot path); once settled (and not cycling), re-commit Sample 0 from `g_buffer_0` into `accum_color` (`resolveOnly: true, commitAccumSample: true, commitFromScratch: false, clearAccum: true, presentAccum: true`) and re-accumulate Samples `1..aaSamples-1` without recomputing Sample 0.
        - Preserve `didLastFrameDispatch` rollback across all new scheduler state fields.
    - **Lockstep Removal of Legacy G-Buffer Blending (No Backwards-Compatibility Shims):**
      - `schema/MemoryLayout.json`: Replace `blend_weight` in `CameraParams` with a trailing `pad: u32` (preserving exact 48-word / 192-byte 16-byte struct alignment) and run `npm run build:schema`.
      - `src/engine/shaders/escape/core_compute.wgsl`: Remove raw G-Buffer `mix(prev, out, blend_weight)` and `@binding(4) var readTex`.
      - `src/engine/PassManager.ts` & `src/engine/RenderFrameDescriptor.ts`: Remove `blendWeight`, `advancePingPong`, and `pingPongTargetIsB`; update `measuredIsFirstSlice` to `(!desc.command.loadCheckpoint || desc.command.clearCheckpoint) && desc.command.renderScale >= 1.0`; define `getActiveGBuffer()` deterministically as `lastWriteWasScratch ? gBufferTextureB : gBufferTextureA` (defaulting to `gBufferTextureA` / `g_buffer_0`).
      - Update all lockstep callers: `src/engine/OffscreenExporter.ts`, `src/engine/ProgressiveRenderScheduler.ts` (remove dead `cmd.advancePingPong` / `cmd.blendWeight` telemetry channels), `tests/WebGPUTestHarness.ts`, `tests/engine.deno.ts` (migrate/replace the legacy raw G-Buffer `blendWeight` tests), `tests/engine/Histogram.deno.ts`, `tests/engine/ResolveOnly.deno.ts`, `tests/engine/ResolveVisualCraft.deno.ts`, `tests/engine/DeepZoomOracle.deno.ts`, and `scripts/renderBookAssets.ts`.
      - Review `edge_fade` in `src/engine/shaders/escape/core_render.wgsl` and clean up if obsolete without regressing 1× edges.
    - **Vitest FSM & UI Tests:** Update and expand `src/engine/__tests__/ProgressiveRenderScheduler.test.ts`, `src/engine/__tests__/RenderOrchestrator.spec.ts`, `src/engine/__tests__/PassManager.spec.ts`, `src/ui/stores/__tests__/renderStore.spec.ts`, and `src/ui/components/__tests__/ApeironSettingsPanel.spec.tsx` covering Sample 0 commit, mid-sample continuation presentation, final-sample commit into `IDLE`, `themeVersion` instant `g_buffer_0` fallback + `dtMs` settle debounce re-accumulation, `isColorCycling` pause → re-accumulation, `aaSamples` cap changes, `debugViewMode` bypass, and `didLastFrameDispatch === false` rollback.
    - **Docs Sync:** Update `docs/design/engine/webgpu-passes.md`, `docs/design/engine/temporal-pipeline.md`, and `docs/backlog/feature-analysis.md` to document the shipped Hybrid Dual-Path Linear AA pipeline.
  - **Key Invariants / Acceptance Criteria:**
    - Zero React DOM in hot paths (debounce driven purely by `dtMs` inside `RenderOrchestrator`/`ProgressiveRenderScheduler`).
    - Zero dead schema fields or legacy G-Buffer `mix()` shims (`schema/MemoryLayout.json` 16-byte aligned and generated TS/Rust/WGSL in sync).
    - Full `npm run presubmit` green (Rust, Vitest, ESLint, Clippy, WGSL lint, Deno engine & deep-zoom oracle tests).
    - Concrete Tier 3 browser smoke-test checklist included in handoff summary.
  - **Verification Tier:** Tier 3 (Interactive Browser / Visual) — `npm run presubmit` + independent `/review` + browser smoke-test checklist.
  - **Suggested Worktree Name:** `.worktrees/track-b-live-hybrid-aa`
