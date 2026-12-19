# Apeiron Test Plan & Debugging Methodology

## 1. Overview and Core Philosophy

Rendering fractals using perturbation theory and complex UI state machines introduces multiple potential failure points: arbitrary precision truncation across Web Workers, floating-point GPU limits, and asynchronous queue starvation.

To resolve these deterministically, Apeiron explicitly separates testing by stack layer. We avoid perceptual image diffing (e.g. `pixelmatch` on PNGs) because multi-sampling (MSAA) generates false positives. All testing operates _headlessly_, enforcing rigid data constraints before ever summoning a pixel.

## 2. Layer 1: Math Core (Rust/WASM)

The native Rust backend (`rust-math/`) acts as our unassailable mathematical ground truth. It executes entirely independently of WebGPU or React states and is tested via `npm run test:math` (`cargo test`).

- **Goal:** Provide pristine arbitrary-precision data (dynamic binary fixed-point orbits, `FloatExp`/`ComplexExp` extended-exponent arithmetic, linear BLA tables, Karatsuba multiplication, periodicity detection, and Newton minibrot nucleus finding) for downstream boundary and oracle tests.
- **Methodology:** `rust-math` unit tests verify fixed-point arithmetic, orbit computation, BLA validity bounds, and periodicity invariants directly in Rust, while the 3-layer deep-zoom oracle (`tests/engine/DeepZoomOracle.deno.ts`, run via `npm run test:deep-zoom`) validates Rust arbitrary-precision orbits directly against the headless WebGPU compute pipeline across `1e-12` to `1e-400+` zooms.

## 3. Layer 2: Render Engine (WebGPU)

The WebGPU engine is tested headlessly (`npm run test:engine` and `npm run test:deep-zoom`) using Deno to validate shader execution, pipeline passes, and mathematical parity against Rust ground truth. We employ four flavors of Data-First testing:

### Flavor A: Deep-Zoom Differential Oracle (3-Layer Rust ↔ GPU)

- **Goal:** Prove the WGSL `ComplexExp` and `f32` perturbation + BLA shaders match the arbitrary-precision Rust reference implementation across shallow, deep (`1e-40`), and ultra-deep (`1e-400+`) Mandelbrot and Julia coordinates.
- **Methodology:** `tests/engine/DeepZoomOracle.deno.ts` executes the compiled `rust-math` WASM core and `deepZoom.worker.ts` alongside the headless WebGPU compute pipeline, verifying `ComplexExp` arithmetic (`unit_test_complex_exp`), smart reference selection, BLA table skipping, inline Zhuoran rebasing, and pixel-level escape iteration parity without relying on visual diffs.
- **Tolerance:** Bounded iteration parity against exact Rust arbitrary-precision evaluation, with strict rejection of `NaN`, `Infinity`, or spurious interior/exterior misclassification.

### Flavor B: Regression Testing (ULP-Bounded `f32` Comparison)

- **Goal:** Ensure refactors and engine updates do not silently break previously mapped `f32` shader behavior while avoiding false positives from minor cross-driver/FMA rounding differences.
- **Methodology:** `tests/engine.deno.ts` evaluates `tests/cases.json` coordinate clusters via `unit_test_engine_math` and compares the output buffer against the golden baseline in `tests/artifacts/cached_gpu_result_f32.json` (refreshable via `UPDATE_SNAPSHOTS=true`).
- **Tolerance:**
  - `NaN` and `Infinity` are rejected immediately.
  - Interior/sentinel outputs (e.g., `iter === maxIter`, negative yield sentinels, exact `0.0`) require strict exact equality.
  - Non-sentinel `f32` smooth-iteration, distance-estimation, and normal outputs must stay within `<= 2 ULPs` using signed-magnitude IEEE-754 bit-distance comparison (canonicalizing `-0.0` and `+0.0`).

### Flavor C: Presentation & Pass Integration Testing

- **Goal:** Verify that UI configuration (color palettes, histogram CDF normalization, shading models, tiled offscreen export, progressive accumulation, and checkpointing) correctly filters through `PassManager` and `OffscreenExporter` to generate stable pixels without WebGPU rendering artifacts.
- **Methodology:** `tests/engine.deno.ts`, `tests/engine/Histogram.deno.ts`, and `tests/engine/OffscreenExport.deno.ts` decouple rendering dependencies (`HTMLCanvasElement`) and run full multi-pass compute + histogram + resolve sequences targeting offscreen textures. Output buffers are scanned explicitly for `NaN`-derived colors (e.g., solid Magenta), temporal accumulation means, yield-to-interior fallback, and tiled-vs-untiled exact pixel parity.
- **Tolerance:** Explicit fault logic and deterministic pixel/buffer parity.

### Flavor D: Isolated WGSL Unit Tests

- **Goal:** Prove the mathematical fidelity of pure WGSL helper functions (e.g., Double-Single `ds_add`/`ds_mul`, `ComplexExp` `ce_add`/`ce_mul`, and `calculate_mandelbrot_iterations`) independently of the full rendering pipeline.
- **Methodology:** Use dedicated `@compute` entry points (`unit_test_ds_math`, `unit_test_engine_math`, `unit_test_complex_exp` in `src/engine/shaders/escape/core_compute.wgsl`). Feed `data_in` storage buffers containing known operands and assert against `data_out` storage buffers.
- **Tolerance:** Strict finite bounds / mathematical tolerance matching host double-precision or Rust reference verification.

### Headless Execution Adapter Requirements

Because CI environments lack physical GPUs, test runner initialization MUST include an explicit hardware check via `navigator.gpu.requestAdapter()`. The Deno orchestration script explicitly passes `--unstable-webgpu` to securely leverage SwiftShader software rasterization before compiling and running `.wgsl` cases.

## 4. Layer 3: Frontend UI & Worker Orchestration

The outermost layer relies on React, Zustand, and a Web Worker (communicating back to Layer 1) to operate the Render Quality State Machine without freezing the UI. This is validated via `npm run test:ui`.

- **Goal:** Ensure the "Latest-Only Dispatch Buffer" never spams the WASM worker, and UI rendering states pivot fluidly between `STATIC`, `INTERACT_SAFE`, and `INTERACT_FAST`.
- **Methodology:** We utilize **Vitest + `@vitest/web-worker`** layered over JSDOM.
- **Implementation:**
  1. The WebGPU context (`initEngine`) is strictly mocked out.
  2. The actual Rust Web Worker class is natively intercepted and executed in real-time by `@vitest/web-worker`, granting full validation of `postMessage` data-passing strings and absolute deltas.
  3. We apply `vi.useFakeTimers()` inside isolated hooks to guarantee exact debounce timings (e.g., verifying rendering falls back to `STATIC` _exactly_ 150ms after the last user pan).

## 5. Test-Driven Bug Resolution Protocol

Across all application layers, any identified bug or rendering glitch must be resolved using the following strict test-driven workflow:

### Visual Diagnostic Validation & Pair-Debugging (Agent Protocol)

**CRITICAL DIRECTIVE FOR AGENTS:** Due to the complexity of inspecting WebGPU canvases and the limitations of headless browser emulation, **Agents must not attempt to orchestrate autonomous browser testing for visual rendering flaws.** Instead, agents must actively engage the User in a strict **Pair-Debugging workflow**:

1. **Request Visual Validation:** When a bug involves visual artifacts (e.g., solid colors, proxy collapses), the Agent must ask the User to activate the built-in diagnostic visuals in their local browser.
2. **Direct the User:** Instruct the User to toggle `camera.debug_view_mode = 5.0` (Dual-Path BLA Diff) or `6.0` (Cycle Detection Drift) via the application's developer UI.
3. **Analyze User Feedback:** The User will observe the 100% synchronous render of BLA vs `f32` fallback, and report back the visual heatmap results (e.g. "The screen turned solid red" or "There are magenta glitch bands at depth X").
4. **Extract State for Headless:** Instruct the User to utilize the "Dump State" or "Copy MathContext" UI buttons (once implemented) to paste the exact failing coordinate parameters into the chat.
5. **Drop to Headless Validation:** Only _after_ visually identifying the nature of the math drift via the User's report and extracting the coordinates, should the Agent drop down into the headless array comparison (`tests/cases.json`) to programmatically fix the shader arithmetic.

### Protocol Steps

1. **Document:** Capture the failing coordinates, expected behavior, and observed failure clearly in your active work plan (`docs/plans/<name>-plan.md`) or issue description.
2. **Research:** Review the implementation and relevant design documentation (e.g., `design/engine/core-math.md`, `design/engine/webgpu-passes.md`) to isolate the theoretical root causes (state machines, WebGPU float tolerances, worker starvation, etc.).
3. **Reproduce via Test:** Create a deterministic test case that specifically detects the bug and fails under the current implementation. **Crucially, do not modify application source code during this step.** Whether it requires a new ground-truth entry in `tests/cases.json`, a new array validation in `engine.deno.ts`, or a UI state mock in Vitest, the test must capture the faulty state without altering application mechanics.
4. **Fix and Validate:** Once a test definitively fails because of the documented bug, implement the patch in the application code. Iterate on the source code until the isolated test case succeeds, validating the resolution.

For visual or mathematical glitches specifically, trace this path:

- Extract the coordinate inputs into a new test case in `tests/engine/DeepZoomOracle.deno.ts` or `tests/cases.json`.
- Verify the expected escape iteration and behavior against the Rust arbitrary-precision oracle (or assert against expected out-of-bounds metrics like `NaN`/`Infinity`).
- Debug the WGSL pipeline and validate headlessly until mathematical parity is achieved and the test passes.
- Update `tests/artifacts/cached_gpu_result_f32.json` (`UPDATE_SNAPSHOTS=true`) when intentionally adding `tests/cases.json` entries to prevent future regressions via Layer 2 "Flavor B" ULP-bounded regression checks.
