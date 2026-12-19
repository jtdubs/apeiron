# Phase 24 Work Plan: Launch Readiness & Test Hygiene

Operational batch plan for **Phase 24** of [docs/roadmap.md](../roadmap.md):
1. **Non-WebGPU Browser Fallback UX**: Graceful WebGPU adapter/feature detection with clear user-facing guidance and browser setup tips instead of raw initialization errors.
2. **Legacy Test Cleanup**: Resolve the `f32` ULP golden drift in `tests/engine.deno.ts` and clean up any remaining stale test debt.
3. **Release Verification**: Pre-release docs/book sync and full local verification gate (followed by `/release` for SemVer tagging & deploy).

---

## Batches

- [ ] **Batch 1: Non-WebGPU Browser Fallback UX**
  - **Scope & Primary Files**:
    - Create `src/engine/webgpuSupport.ts` — pure, DOM-independent WebGPU capability and error classification module:
      - Discriminated error codes: `'insecure-context' | 'unsupported-browser' | 'no-adapter' | 'insufficient-limits' | 'device-request-failed' | 'context-failed' | 'device-lost'`.
      - Structured `WebGPUInitError` (`Error` subclass) and serializable `WebGPUErrorInfo` (`code`, `title`, `summary`, `technicalDetails`, `recoverable`).
      - Pure helpers `checkWebGPUEnvironment(env)` and `classifyWebGPUError(err, env)` so browser/environment diagnostics are deterministically testable in Node/JSDOM without a live GPU.
    - Update `src/engine/initEngine.ts`:
      - Detect insecure browser contexts (`!window.isSecureContext` when `navigator.gpu` is absent), missing `navigator.gpu`, `requestAdapter() === null`, insufficient adapter limits (`maxStorageBuffersPerShaderStage < 7`), `requestDevice()` failures, and `canvas.getContext('webgpu') === null`, throwing typed `WebGPUInitError` instances.
      - Add optional `onDeviceLost?: (info: WebGPUErrorInfo) => void` hook on `initEngine(...)` wired to `device.lost` (ignoring intentional `destroy()` teardown) so unexpected GPU resets surface cleanly instead of freezing on a black canvas.
    - Update `src/ui/stores/viewportStore.ts` — add `engineError: WebGPUErrorInfo | null` and `setEngineError(error: WebGPUErrorInfo | null)` (one-time lifecycle state, never touched in the per-frame RAF loop).
    - Create `src/ui/components/WebGPUFallback.tsx` and `src/ui/components/WebGPUFallback.css` — minimalist dark/glassmorphic Apeiron fallback screen rendered when `engineError !== null`:
      - Tailored headline and explanation per error code (HTTPS requirement for `'insecure-context'`, supported browser matrix for `'unsupported-browser'`, hardware-acceleration / GPU driver guidance for `'no-adapter'`, and GPU reset recovery for `'device-lost'`).
      - Concise browser setup tips (Chrome/Edge 113+, Safari 26+, Firefox WebGPU flag, Linux Vulkan flag `chrome://flags/#enable-unsafe-webgpu`).
      - Action controls: Retry / Reinitialize button for recoverable errors (`'no-adapter'`, `'device-request-failed'`, `'device-lost'`), link to the User Guide (`/apeiron/docs/`), and a collapsible "Technical Details" disclosure showing the exact diagnostic code/message for bug reports.
    - Update `src/ui/components/ApeironViewport.tsx` and `src/ui/App.tsx`:
      - Catch `WebGPUInitError` (and unexpected init errors via `classifyWebGPUError`) and wire `onDeviceLost` to `viewportStore.getState().setEngineError(...)`; support retry via a remount/retry counter so clicking Retry cleanly re-runs `initEngine`.
      - When `engineError` is set, suppress `<ApeironHUD />` and `<TelemetryDashboard />` and display `<WebGPUFallback />` cleanly over the full viewport.
    - Create `src/engine/__tests__/webgpuSupport.spec.ts`, `src/ui/components/__tests__/WebGPUFallback.spec.tsx`, and extend `src/ui/components/__tests__/ApeironViewport.spec.tsx`.
  - **Key Invariants / Acceptance Criteria**:
    - `initEngine` remains 100% headless-compatible (works in Deno with `canvas === undefined` and without `window`).
    - Intentional `engine.destroy()` never triggers the `onDeviceLost` callback.
    - Zero React DOM state in the per-frame rendering hot path; `engineError` transitions only on init failure, unexpected `device.lost`, or explicit user retry.
    - Responsive layout works cleanly on both desktop and narrow mobile viewports (CSS Grid/Flexbox + `clamp()`).
  - **Verification Tier**: Tier 3: Interactive Browser / Visual
  - **Suggested Worktree Name**: `.worktrees/phase24-webgpu-fallback`

- [ ] **Batch 2: Legacy Test Hygiene, Harness Cleanup & Pre-Release Docs Sync**
  - **Scope & Primary Files**:
    - Update `tests/engine.deno.ts` and `tests/artifacts/cached_gpu_result_f32.json`:
      - Resolve the brittle `f32` exact-equality ULP drift in `Validating Bit-Perfect Regression Match`: enforce exact equality for interior/sentinel outputs and bounded ULP tolerance (`<= 2 ULPs` via `Float32Array`/`Int32Array` bit-distance helper, with `NaN`/`Infinity` rejection) for `f32` smooth-iteration / DE / normal values so cross-driver/SwiftShader FMA differences do not cause false failures while genuine math regressions still fail loudly.
      - Refresh `tests/artifacts/cached_gpu_result_f32.json` if drifted and clean up unused/stale scaffolding in `tests/engine.deno.ts`.
    - Remove orphaned legacy test files and artifacts referencing the deleted `rust.worker.ts` / obsolete BTA/v1 perturbation APIs:
      - Delete `tests/engine/BtaVerification.deno.ts`, `tests/engine/Phase4Test.deno.ts`, `tests/engine/ReferenceSelection.deno.ts`, and `tests/artifacts/cached_gpu_result_perturb.json`.
    - Clean up dead legacy bindings and entry-point branches in `tests/WebGPUTestHarness.ts` (unused `refBlaGridDs`, `refBtaGrid`, `refReferenceTreeFlat`, `unit_test_sa_init`, `unit_test_bla_advance` scaffolding) and audit unused `@compute fn unit_test_*` entry points in `src/engine/shaders/escape/core_compute.wgsl` (keeping every active entry point used by `engine.deno.ts` and `DeepZoomOracle.deno.ts`, removing dead shims per `AGENTS.md`).
    - Sync stale documentation & pre-release docs:
      - Update `docs/process/test-plan.md` to reflect the current 3-layer Rust↔GPU deep-zoom oracle (`DeepZoomOracle.deno.ts`) and ULP-bounded `f32` regression contract.
      - Update `docs/architecture/headless-execution.md` and `docs/design/engine/orchestration.md` to replace stale `rust.worker.ts` references with `deepZoom.worker.ts`.
      - Update `book/src/` to document WebGPU browser requirements/troubleshooting and Phase 22–23 user-facing features (Box-Zoom, Minibrot Nucleus Finder, High-Res Still Export).
      - Remove completed `docs/plans/phase-22-plan.md`, clean up its row in `docs/plans/README.md`, remove the stale `phase-21-plan.md` link in `docs/roadmap.md`, and mark Phase 24 items complete (leaving `/release` for the user's explicit SemVer release step).
    - Verify the full local release gate (`npm run presubmit && npm run build`, plus `mdbook build book` if available).
  - **Key Invariants / Acceptance Criteria**:
    - Zero orphaned or unrun `.deno.ts` test files remain in `tests/`; every Deno test file in `tests/` is executed by `npm run test:engine` or `npm run test:deep-zoom`.
    - `npm run presubmit && npm run build` passes deterministically from a clean build.
    - No remaining references to deleted `rust.worker.ts` in `tests/` or `docs/`.
    - No autonomous `git push` or tag creation — hands off cleanly to `/release`.
  - **Verification Tier**: Tier 2: Headless WebGPU / Deno
  - **Suggested Worktree Name**: `.worktrees/phase24-test-hygiene`
