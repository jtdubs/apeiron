# Track A: Resolve-Only Visual Craft — Operational Work Plan

**Source:** [docs/backlog/feature-analysis.md](../backlog/feature-analysis.md) (Track A)  
**Goal:** Elevate still-image and interactive visual quality using data Apeiron already computes and stores in `g_buffer` (`rgba32float`: `iter`, `de`, `nx`, `ny`), with **zero compute-pass overhead** and **zero top-bar HUD clutter**.

## Locked Design Decisions

1. **Compact `ResolveUniforms` (128 B, zero size growth):** Reuse `surface_param_a` and `surface_param_b` for 3D Topography `ao_strength` and `rim_intensity` (consistent with `soft-glow` and `contours`), and repurpose `pad1` → `color_space` (`0.0` = sRGB, `1.0` = OKLCH) in `schema/MemoryLayout.json`.
2. **In-Shader OKLCH Remapping + Palette Randomizer:** Evaluate OKLCH cosine palettes in-shader with `L ∈ [0, 1]`, `C` scaled to an sRGB-safe envelope (`~0.25` with soft gamut clamping), and `H` in full turns (`2π`), converted via OKLab → linear sRGB → sRGB transfer function. Existing sRGB presets work seamlessly when toggling `sRGB ↔ OKLCH`, and the randomizer generates custom `(a, b, c, d)` tuples serialized cleanly in URL hashes.
3. **Zero-DOM 60fps Color Cycling with Freeze-on-Pause:** Keep only declarative `colorCycleEnabled` and `colorCycleSpeed` in `renderStore`. Advance a transient `cyclePhaseOffset` strictly in the `rAF` / `RenderOrchestrator` loop, emit `resolveOnly: true` when `IDLE`, and update `ResolveUniforms.color_phase` via a 4-byte `writeBuffer`. On pause, commit the frozen effective phase once into `renderStore.colorPhase`; snapshot the live effective phase during still exports.
4. **WGSL `fwidth()` Uniform Control Flow:** Hoist `fwidth(de * freq)` to uniform control flow near the top of `fs_main` in `core_render.wgsl` (before non-uniform sentinel / `iter >= max_iter` early returns) and before `fract()` to satisfy strict WebGPU/Naga validation and avoid wrap-seam spikes.

---

## Execution Batches

- [x] **Batch 1: Resolve Schema, Store State, Palette Randomizer & URL Sync**
  - **Scope & Primary Files:**
    - `schema/MemoryLayout.json` — Repurpose `ResolveUniforms.pad1` → `color_space` (`f32`); keep `ResolveUniforms` at 128 bytes. Regenerate via `npm run build:schema` (`src/engine/generated/MemoryLayout.ts`, `src/engine/shaders/escape/generated/layout.wgsl`, `rust-math/src/generated/layout.rs`).
    - `src/util/paletteRandomizer.ts` & `src/util/__tests__/paletteRandomizer.spec.ts` — Pure, seedable `generateRandomPalette(colorSpace, rng?)` returning balanced `(a, b, c, d)` cosine vectors tuned for both `oklch` and `srgb`.
    - `src/ui/stores/renderStore.ts` — Add `'log-de'` to `ColoringMode`, `ColorSpace = 'srgb' | 'oklch'` (`colorSpace`, `setColorSpace`), `aoStrength` (default `0.35`), `rimIntensity` (default `0.25`), `colorCycleEnabled` (default `false`), and `colorCycleSpeed` (default `0.15`). Add an explicit `partialize` option to `persist` that retains all existing persistent fields plus `colorSpace`, `aoStrength`, `rimIntensity`, and `colorCycleSpeed`, while excluding `colorCycleEnabled` (and actions).
    - `src/util/urlSync.ts` & `src/util/__tests__/urlSync.spec.ts` — Serialize and restore `colorSpace`, `aoStrength`, `rimIntensity`, `'log-de'` coloring mode, and custom `(a, b, c, d)` tuples when `paletteName === 'custom'` (validating finite 3-tuples on deserialize and preserving backward compatibility with legacy hashes).
    - `src/engine/PassManager.ts` & `src/engine/__tests__/PassManager.spec.ts` — Pack `coloring_mode = 4.0` for `'log-de'`, `color_space = 1.0` for `'oklch'`, and `surface_param_a = aoStrength`, `surface_param_b = rimIntensity` when `surfaceMode === '3d-topography'`.
    - `docs/architecture/data-boundaries.md` — Sync `ResolveUniforms` documentation if referenced.
  - **Key Invariants / Acceptance Criteria:**
    - `ResolveUniforms_SIZE` remains unchanged (32 words / 128 bytes); `npm run build:deps` succeeds cleanly.
    - `urlSync` round-trips both preset palettes and randomized `custom` palettes (including `colorSpace`, `aoStrength`, `rimIntensity`, `coloringMode: 'log-de'`).
    - `colorCycleEnabled` does not persist as `true` across page reloads.
    - `PassManager` unit tests verify uniform packing for `'log-de'`, `'oklch'`, and 3D topography AO/rim params.
  - **Verification Tier:** `Tier 1: Pure Host` (`npm run presubmit:tier1`)
  - **Suggested Worktree Name:** `.worktrees/track-a-schema-store`

- [x] **Batch 2: Modular Resolve Shaders — Log-DE, OKLCH, Sculpted 3D Relief & AA Contours**
  - **Scope & Primary Files:**
    - `src/engine/shaders/resolve/color_space.wgsl` — Standalone WGSL module (no duplicate `layout.wgsl` import, matching `core_compute.wgsl` convention since `scripts/lintWgsl.ts` does not deduplicate imports) implementing `eval_cosine_srgb(...)`, `oklch_to_srgb(...)` (OKLCH → OKLab → linear sRGB → soft gamut clamp → sRGB transfer function), and `eval_palette_color(t, a, b, c, d, color_space)`.
    - `src/engine/shaders/resolve/surface_shading.wgsl` — Standalone WGSL module (no duplicate `layout.wgsl` import) implementing `shade_3d_topography(base_color, de, nx, ny, params)` (Blinn-Phong + DE crevice ambient occlusion + cool/warm secondary rim light), `shade_soft_glow(...)`, and `shade_aa_contours(base_color, de, de_fwidth, params)` using strictly positive clamped filter width (`clamp(de_fwidth * 0.75, 1e-5, 0.45)`) to avoid WGSL `smoothstep` UB when `fwidth == 0` under ADRS, and symmetric wrap-seam AA (`abs(fract(x + 0.5) - 0.5)`).
    - `src/engine/shaders/escape/core_render.wgsl` — Import both resolve modules after `./generated/layout.wgsl`; hoist sentinel-guarded `let de_safe = select(0.0, de, iter >= 0.0 && iter < params.max_iter); let de_fw = fwidth(de_safe * params.surface_param_a);` into uniform control flow before early returns; add `coloring_mode > 3.5` Log-DE mapping (`-log(max(de, 1e-12))` scaled for smooth default cycling); route palette evaluation and surface modes through the modular functions.
    - `tests/engine/ResolveVisualCraft.deno.ts` (and register in `package.json` `test:engine`) — Headless WebGPU tests verifying:
      - Log-DE coloring produces finite, varied, non-NaN output across boundary/filament/interior pixels via `resolveOnly` with zero G-Buffer mutation.
      - OKLCH mode produces finite, in-gamut output distinct from sRGB on identical `(a, b, c, d)` inputs and matches analytical OKLCH → sRGB reference checkpoints.
      - 3D Topography DE Crevice AO darkens low-DE crevices (`aoStrength > 0` vs `0`), Rim Light brightens grazing normals (`rimIntensity > 0` vs `0`), and `(0, 0)` matches baseline Blinn-Phong.
      - Anti-Aliased Contours pass `npm run lint:wgsl`, produce smooth intermediate anti-aliased values along contour edges (no binary `step()` aliasing), and stay seamless across tiled `OffscreenExporter` boundaries (within tight 2×2-quad finite-difference tolerance).
    - `docs/design/engine/webgpu-passes.md` — Document modular resolve shaders, Log-DE, OKLCH, DE Crevice AO + Rim Light, and hoisted `fwidth` AA contours.
  - **Key Invariants / Acceptance Criteria:**
    - `npm run lint:wgsl` passes with zero validation or uniform-control-flow errors.
    - All existing `ResolveOnly.deno.ts` and `OffscreenExport.deno.ts` tests remain green (note: update any `contours` bit-exact tiled assertion if needed to reflect 2×2-quad `fwidth` boundary tolerance).
    - Zero changes to `core_compute.wgsl` or compute-pass performance.
  - **Verification Tier:** `Tier 2: Headless WebGPU / Deno` (`npm run presubmit`)
  - **Suggested Worktree Name:** `.worktrees/track-a-resolve-shaders`

- [ ] **Batch 3: Zero-DOM 60fps Color Cycling Engine & Scheduler**
  - **Scope & Primary Files:**
    - `src/engine/RenderFrameDescriptor.ts` — Add optional `colorPhaseOverride?: number` to `ExecutionCommand`.
    - `src/engine/ProgressiveRenderScheduler.ts` & `src/engine/__tests__/ProgressiveRenderScheduler.test.ts` — Accept `isColorCycling = false` in `update()`; when `IDLE` (`accumulationCount >= MAX_ACCUM_FRAMES`) and `isColorCycling` is true, emit a `resolveOnly: true` command instead of returning `null`, without resetting accumulation or triggering compute.
    - `src/engine/RenderOrchestrator.ts` & `src/engine/__tests__/RenderOrchestrator.spec.ts` — Accept `dtMs = 0` in `tick()` (clamped to `<= 100ms` to avoid tab-backgrounding phase jumps); maintain transient `cyclePhaseOffset` in-engine; attach `colorPhaseOverride` when cycling; on `wasColorCycling && !theme.colorCycleEnabled`, latch `pendingFrozenPhase = ((theme.colorPhase + cyclePhaseOffset) % 1 + 1) % 1`, reset `cyclePhaseOffset = 0`, and emit `colorPhaseOverride: pendingFrozenPhase` on that transition frame for zero flicker; expose `getEffectiveColorPhase(theme)` and `consumePausedColorPhase()`.
    - `src/engine/PassManager.ts` — Track `hadColorPhaseOverride`: when `desc.command.colorPhaseOverride !== undefined`, write the 4-byte `f32` directly to `ResolveUniforms_BYTE_OFFSET_COLOR_PHASE` and set `hadColorPhaseOverride = true`; when `undefined` and `hadColorPhaseOverride` (and theme wasn't just repacked), restore `desc.theme?.colorPhase ?? 0.0` and clear the flag so stale overrides never linger.
    - `tests/engine/ResolveOnly.deno.ts` — Add headless WebGPU test verifying consecutive `resolveOnly` frames with changing `colorPhaseOverride` shift resolved colors while leaving the G-Buffer bit-identical.
  - **Key Invariants / Acceptance Criteria:**
    - Zero Zustand/React writes, zero `localStorage` writes, and zero `urlSync` triggers during active 60fps cycling.
    - Progressive accumulation (`DEEPENING` → `ACCUMULATING` → `IDLE`) proceeds uninterrupted while cycling is enabled, then continues at 60fps in `resolveOnly` mode once converged.
    - Pausing cycling returns the exact visual phase `(colorPhase + cyclePhaseOffset) % 1` to commit once.
  - **Verification Tier:** `Tier 2: Headless WebGPU / Deno` (`npm run presubmit`)
  - **Suggested Worktree Name:** `.worktrees/track-a-color-cycling`

- [ ] **Batch 4: Settings Drawer UI, Palette Randomizer & Keyboard Shortcut**
  - **Scope & Primary Files:**
    - `src/ui/components/ApeironSettingsPanel.tsx` —
      - Add `Log Distance Estimate (DE)` option to `Mapping Mode`.
      - Add `Custom (Randomized)` option when `paletteName === 'custom'`, compact `sRGB / OKLCH` color-space toggle, and `Randomize` button inside the `Color Palette` section.
      - Add `Color Cycling` play/pause toggle and `Cycle Speed` `ScrubbableNumber` (`-2.0` to `2.0` cycles/sec).
      - Add `Crevice AO` (`0`–`1`) and `Rim Light` (`0`–`1`) `ScrubbableNumber` controls inside the `3D Topography` section.
    - `src/ui/components/ApeironViewport.tsx` — Hoist `orchestrator = new RenderOrchestrator()` from `initialize()` to the `useEffect` body scope so both `loop()` and `bridgeHandlers.exportStill` can access it; pass frame `dt` to `orchestrator.tick(...)`; commit `orchestrator.consumePausedColorPhase()` to `renderStore.setColorPhase` once on pause; pass `{ ...theme, colorPhase: orchestrator.getEffectiveColorPhase(theme) }` into `engine.exportStill(...)` when exporting while cycling.
    - `src/ui/components/ApeironHUD.tsx` — Add `C` keyboard shortcut (ignored in form inputs, alongside `H` and `B`) to toggle 60fps Color Cycling.
    - `src/ui/components/__tests__/ApeironSettingsPanel.spec.tsx`, `src/ui/components/__tests__/ApeironHUD.spec.tsx`, & `src/ui/components/__tests__/ApeironViewport.spec.tsx` — Vitest UI tests covering Log-DE mode selection, OKLCH toggle, Palette Randomizer (`custom` palette + distinct vectors), AO/Rim controls, Color Cycling toggle/speed, `C` keyboard shortcut, and viewport 60fps `resolveOnly` cycling / pause-freeze / `exportStill` phase snapshotting.
  - **Key Invariants / Acceptance Criteria:**
    - Zero new buttons or chrome added to the docked top HUD bar.
    - No React state or `useEffect` in per-frame hot paths (`ApeironViewport` `rAF` loop only commits phase once on pause).
    - Includes a concrete browser smoke-test checklist (Log-DE on filaments, OKLCH toggle + Randomize + URL reload, 3D Crevice AO & Rim Light scrub, AA Contours zoom & 4K export, `C` + `H` Zen Mode 60fps cycling + pause freeze).
  - **Verification Tier:** `Tier 3: Interactive Browser / Visual` (`npm run presubmit` + `/review` + browser smoke-test checklist)
  - **Suggested Worktree Name:** `.worktrees/track-a-settings-ui`
