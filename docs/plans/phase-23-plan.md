# Phase 23 Work Plan: Ultra-Deep Engine Performance (`1e-100` → `1e-1000+`)

Operational batch plan for **Phase 23** of [docs/roadmap.md](../roadmap.md):
1. **Karatsuba Multiplication (`rust-math/src/fixed.rs`)**: Sub-quadratic fixed-point multiplication for fast reference orbit computation at `1e-300`–`1e-1000+`.
2. **Reference-Orbit Periodicity & Interior Early-Out**: Limit-cycle / periodicity detection in `rust-math` to halt redundant reference iterations inside minibrots and accelerate interior pixels.
3. **WebWorker Orbit & BLA LRU Cache**: Cache recently computed reference orbits and BLA tables in the worker for instant bookmark jumps, zoom-out, and navigation undo/redo.

---

## Batches

- [x] **Batch 1: Sub-Quadratic Karatsuba Multiplication (`rust-math`)**
  - **Scope & Primary Files**:
    - Update `rust-math/src/fixed.rs` — add `Fixed::mul_scratch_len(total_limbs: usize) -> usize` and recursive Karatsuba unsigned limb multiplication (`mul_karatsuba_into`) above a limb cutoff (`KARATSUBA_THRESHOLD`, ~24–32 `u32` limbs / ~768–1024 bits), falling back to the existing schoolbook loop below threshold. Dispatch inside `Fixed::mul_into` with **zero heap allocations** by partitioning the caller-provided `scratch: &mut [u32]` slice across recursive levels. Handle odd-length splits (`lo = n / 2`, `hi = n - lo`) and the top carry bit of `(a_lo + a_hi)` / `(b_lo + b_hi)` explicitly via conditional limb-adds rather than recursing on `hi + 1` limbs.
    - Update scratch-buffer allocations at all `Fixed::mul_into` call sites in lockstep (`rust-math/src/fixed.rs` including `Fixed::mul`, `rust-math/src/orbit.rs`, `rust-math/src/oracle.rs`, `rust-math/src/nucleus.rs`) to use `Fixed::mul_scratch_len(total_limbs)`.
    - Add deterministic unit & differential tests in `rust-math/src/fixed.rs` verifying bit-for-bit identity between Karatsuba and schoolbook multiplication across threshold-adjacent sizes (`threshold - 1`, `threshold`, `threshold + 1`, odd/even limb counts, `1e-300` / ~35 limbs, `1e-1000` / ~107 limbs), carry-stress (`u32::MAX` limbs), sign combinations, sparse/zero inputs, and rounding-bit boundary cases.
    - Update `docs/design/engine/deep-zoom.md` — document the Karatsuba threshold and zero-allocation scratch sizing contract.
  - **Key Invariants / Acceptance Criteria**:
    - Karatsuba produces **bit-for-bit identical** rounded `Fixed` outputs to schoolbook multiplication for every limb length and input pattern.
    - Zero inner-loop heap allocations during `Fixed::mul_into`, `compute_reference_orbit`, `evaluate_pixel_oracle`, and `find_minibrot_nucleus`.
    - `npm run presubmit:tier1` (including `cargo test`, `clippy`, `wasm-pack`, and Vitest) passes cleanly.
  - **Verification Tier**: Tier 1: Pure Host
  - **Suggested Worktree Name**: `.worktrees/phase23-karatsuba-mul`

- [ ] **Batch 2: Reference-Orbit Periodicity Detection & Contraction Interior Trap (`rust-math`)**
  - **Scope & Primary Files**:
    - Update `rust-math/src/orbit.rs` — add Brent's power-of-two limit-cycle detection inside `compute_reference_orbit` using a fast `f64` pre-filter followed by exact `Fixed` tolerance verification scaled to `frac_limbs` (`|Z_n - Z_m| <= 2^(-32 * frac_limbs + 16)`, strictly tighter than perturbation precision so near-misses at `1e-100+` never false-trigger or corrupt escaping boundary pixels). When a limit cycle is detected, halt the `Fixed` loop immediately so `points.len() == cycle_start + cycle_period`, and record `cycle_start: u32` and `cycle_period: u32` (`0` if non-periodic) on `ReferenceOrbit`.
    - Update `rust-math/src/bla.rs` — add `InteriorTrap { r_sq: FloatExp, max_dc_sq: FloatExp }` and `compute_interior_trap(orbit, cycle_start, cycle_period, viewport_max_dc, is_julia)` handling both cycle classes cleanly without collapsing `r` on `Z_k = 0` or mixed interior+boundary viewports:
      1. **Non-zero attracting cycles** (`Z_i != 0` for all `i` in `[cycle_start .. cycle_start + cycle_period]`, e.g., off-nucleus hyperbolic points and attracting Julia cycles): build single-step cycle leaves *without* the `i == 0` guard (`r_i = |Z_i| * 2^BLA_EPSILON_EXP`), compose the pure-`A` linear cycle `(A_cycle, B_cycle, R_pure)` with `max_dc = 0` while tracking worst-case intermediate `dc` sensitivity `max_k (|B_{0..k}| / R_k)`. When `|A_cycle| < 0.9` and `R_pure > 0`, set `R_trap = 0.5 * R_pure` and solve `trap_max_dc = min(viewport_max_dc, min_k(0.5 * R_k / |B_{0..k}|), 0.5 * (1 - |A_cycle|) * R_trap / |B_cycle|)` (for Julia, `max_dc_sq = FloatExp::ZERO`).
      2. **Superattracting cycles containing `Z_k = 0`** (Mandelbrot minibrot nuclei where `cycle_start == 0`, `Z_0 = 0`, `A_0 = 0`): compose the pure-`A` linear BLA over the `p - 1` non-zero steps `[1 .. p)` to obtain `(A_rest, B_rest, R_rest)` and intermediate `dc` sensitivity, then bound the single exact quadratic step `dz_1 = dz_0^2 + dc` analytically so that `R_0^2 + trap_max_dc < 0.5 * R_rest` and `|A_rest| * (R_0^2 + trap_max_dc) + |B_rest| * trap_max_dc < 0.5 * R_0`, guaranteeing `|dz_0| < R_0` is provably forward-invariant.
    - Update `rust-math/src/oracle.rs` (and all `evaluate_pixel_perturbation` call sites in `orbit.rs` and `rust-math/tests/deep_zoom_oracle.rs` in lockstep) — mirror the exact GPU loop ordering:
      1. Check interior trap at the **top of the loop before BLA** (`ref_iter == cycle_start`, `dz_norm_sq < trap.r_sq`, and `is_julia || dc_norm_sq <= trap.max_dc_sq`).
      2. When `active_orbit.cycle_period > 0`, **suppress** the `ref_iter + 1 >= ref_len` rebase trigger (keep `z_norm_sq < dz_norm_sq` rebasing active for escaping pixels!), execute the perturbation step at `ref_len - 1`, and wrap `if ref_iter >= ref_len { ref_iter = active_orbit.cycle_start as usize; }` after both single-step and BLA skips.
    - Update `rust-math/src/lib.rs` — expose `primary_cycle_start`, `primary_cycle_period`, `primary_trap_r_sq_m`, `primary_trap_r_sq_exp`, `primary_trap_dc_sq_m`, `primary_trap_dc_sq_exp`, `critical_cycle_start`, and `critical_cycle_period` getters on `DeepZoomPayload`.
    - Update `rust-math/tests/deep_zoom_oracle.rs` — add Layer 1 vs. Layer 2 differential oracle tests on Mandelbrot minibrot nuclei & off-nucleus interior+boundary viewports (`1e-15`, `1e-40`, `1e-100`) and attracting Julia cycles, asserting early orbit halting (`points.len() << max_iter`), **zero false-positive interior classifications**, exact escape/smooth-iter parity against Layer 1, and measurable step reduction on interior pixels.
  - **Key Invariants / Acceptance Criteria**:
    - Periodicity detection halts redundant `Fixed` iterations inside minibrots (both superattracting nuclei and off-nucleus hyperbolic points) without ever truncating a non-periodic or escaping orbit.
    - Contraction interior early-out fires on both nuclei (`Z_0 = 0`) and off-nucleus attracting cycles even on mixed interior+boundary viewports, with zero false positives against Layer 1.
    - `npm run presubmit:tier1` passes cleanly.
  - **Verification Tier**: Tier 1: Pure Host
  - **Suggested Worktree Name**: `.worktrees/phase23-periodicity-rust`

- [ ] **Batch 3: GPU Cycle Wrapping & Interior Early-Out (`schema` + WGSL + `PassManager` + Deno Oracle)**
  - **Scope & Primary Files**:
    - Update `schema/MemoryLayout.json` and run `npm run build:deps` — append 8 fields (32 bytes, keeping `CameraParams` 16-byte aligned at 192 bytes): `primary_cycle_start: u32`, `primary_cycle_period: u32`, `primary_trap_r_sq_m: f32`, `primary_trap_r_sq_exp: i32`, `primary_trap_dc_sq_m: f32`, `primary_trap_dc_sq_exp: i32`, `critical_cycle_start: u32`, `critical_cycle_period: u32`.
    - Update `src/engine/shaders/escape/perturbation_exp.wgsl` (Tier 3) and `src/engine/shaders/escape/perturbation_f32.wgsl` (Tier 2):
      1. **Interior trap BEFORE BLA**: At the top of the loop (before the BLA fast-path), when `(!is_julia || !on_critical) && camera.primary_cycle_period > 0u && ref_iter == camera.primary_cycle_start && camera.primary_trap_r_sq_m > 0.0`:
         - In `perturbation_exp.wgsl`: test `fe_lt_nonneg(ce_norm_sq(dz), trap_r_sq)` and `(is_julia || fe_le_nonneg(ce_norm_sq(dc), trap_dc_sq))`.
         - In `perturbation_f32.wgsl`: **avoid `f32` squaring underflow** (below `1e-19`, `dot(dz, dz)` underflows to `0.0`!) by reusing `fe_sqrt_to_f32(m, exp)` to compare unsquared L-infinity bounds: `trap_r > 0.0 && dz_inf * 1.4142136 < trap_r && (is_julia || (trap_dc > 0.0 && dc_inf * 1.4142136 <= trap_dc))`.
         - If trapped, immediately finalize as interior (`max_iter_f`) and write the completed checkpoint.
      2. **Cycle wrapping instead of end-of-orbit rebase**: When `active_cycle_period > 0u`, disable the `ref_iter + 1u >= active_len` rebase trigger (keeping `z_smaller` / `z_norm_sq < dz_norm_sq` rebasing active), allow BLA skips up to `ref_iter + steps <= active_len`, and wrap `if (ref_iter >= active_len) { ref_iter = active_cycle_start; }` after both BLA skips and single steps.
    - Refactor `setDeepZoomOrbits` in lockstep across `src/engine/PassManager.ts`, `src/engine/initEngine.ts`, `src/engine/OffscreenExporter.ts`, `src/engine/math-workers/deepZoom.worker.ts`, `src/ui/components/ApeironViewport.tsx`, `tests/engine/DeepZoomOracle.deno.ts`, `tests/engine/OffscreenExport.deno.ts`, and affected Vitest mocks to accept a single structured `DeepZoomOrbitPayload` object (including the periodicity & trap fields) instead of 16 positional arguments (zero backwards-compatibility shims).
    - Update `tests/engine/DeepZoomOracle.deno.ts` — add Layer 3 headless WebGPU differential tests on periodic minibrot nucleus & off-nucleus interior+boundary viewports across both Tier 2 (`f32`) and Tier 3 (`ComplexExp`) shaders, passing cycle-wrapping metadata in Pass A (BLA & trap off) and full BLA + trap in Pass B, verifying pixel-for-pixel parity against Layer 1 Rust oracle.
    - Update `docs/design/engine/deep-zoom.md` — document reference-orbit limit-cycle detection, GPU cycle wrapping, and Banach contraction interior early-out.
  - **Key Invariants / Acceptance Criteria**:
    - All cross-boundary fields are generated from `schema/MemoryLayout.json` (zero hardcoded offsets).
    - Tier 2 (`perturbation_f32.wgsl`) never suffers `f32` squaring underflow on trap comparisons down to `~1e-28`.
    - Layer 3 Deno WebGPU tests confirm zero false-positive interior classifications and exact escape parity on minibrot boundaries.
    - `npm run presubmit` (Tier 1 + `lint:wgsl` + headless WebGPU engine & deep-zoom oracle suites) passes cleanly.
  - **Verification Tier**: Tier 2: Headless WebGPU / Deno
  - **Suggested Worktree Name**: `.worktrees/phase23-periodicity-gpu`

- [ ] **Batch 4: WebWorker Byte-Budgeted Orbit & BLA LRU Cache**
  - **Scope & Primary Files**:
    - Create `src/engine/math-workers/OrbitLruCache.ts` — pure, DOM-free, byte-budgeted LRU cache (bounded by both `maxEntries`, e.g. 32, and `maxBytes`, e.g. 64 MiB) storing computed deep-zoom orbit + BLA + periodicity/trap payloads:
      - Normalize canonical post-rebase decimal anchor strings (strip leading `+`, trim trailing fractional zeros, normalize `-0` → `0`) and key entries by `(isJulia, cr, ci, zr, zi, fracLimbs)` so zooming in to higher `fracLimbs` never overwrites shallower entries needed for zoom-out revisits.
      - Compute `reqFracLimbs` using the exact same `frac_limbs_for_zoom(zoomExp)` formula as `rust-math` and require `cached.fracLimbs >= reqFracLimbs` (preventing precision-truncated orbits from being served at deeper zooms).
      - Check `maxIter` compatibility (`cached.maxIter >= req.maxIter || cached.escaped || cached.primaryCyclePeriod > 0`, AND for Julia also `cached.maxIter >= req.maxIter || cached.criticalLen < cached.maxIter || cached.criticalCyclePeriod > 0`).
      - Check conservative BLA radius compatibility by computing `reqMaxDc(req.zoomExp, req.aspect, cached.refOffsetX, cached.refOffsetY)` in `FloatExp` and requiring `reqMaxDc <= cached.maxDc` (and `|refOffset|` within viewport bounds), enabling instant hits on bookmark jumps, undo/redo, zoom-out revisits, offscreen exports, and same-precision zoom-in.
    - Update `src/engine/math-workers/deepZoom.worker.ts` — integrate `OrbitLruCache` into `handleDeepZoomOrbit` (serving both live interactive requests and `exportOnly` requests):
      - Always **clone** (`slice()`) cached `Uint32Array` buffers before passing them in `postMessage(response, transferables)` so cached `ArrayBuffer`s are never detached.
      - Always stamp `requestId`, `exportOnly`, `appliedPanX`, and `appliedPanY` from the incoming `req` (never from the cached entry) and include `cacheHit?: boolean` on `DeepZoomOrbitResponse`.
    - Create `src/engine/__tests__/OrbitLruCache.spec.ts` — unit tests covering exact hits, anchor string normalization, `fracLimbs` precision rejection (shallow entry rejected on deep zoom-in), zoom-out revisit hits without overwrite, `refOffset`-aware `reqMaxDc` checks, Julia `critical` truncation guards, LRU recency promotion, entry-count and byte-budget eviction, oversized-entry bypass, and buffer non-detachment across repeated transfers.
    - Update `src/engine/__tests__/DeepZoomOrchestrator.spec.ts` — verify `cacheHit` passthrough and export-orbit compatibility.
    - Update `docs/design/engine/orchestration.md` — document the worker-side Orbit & BLA LRU cache, `fracLimbs`/BLA compatibility rules, byte budget, and clone-before-transfer invariant.
  - **Key Invariants / Acceptance Criteria**:
    - Zero detached-buffer errors across repeated cache hits (`postMessage` transfers clones only).
    - Zero precision corruption (`cached.fracLimbs >= reqFracLimbs` strictly enforced) and zero Julia `critical` truncation bugs.
    - Worker memory remains strictly bounded by `maxBytes` and `maxEntries` during prolonged exploration.
    - `npm run presubmit:tier1` passes cleanly.
  - **Verification Tier**: Tier 1: Pure Host
  - **Suggested Worktree Name**: `.worktrees/phase23-worker-lru-cache`
