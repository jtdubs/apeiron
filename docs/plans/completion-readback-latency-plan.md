# Completion Readback Latency & Dynamic Budget Ceiling Plan

Eliminate idle RAF-frame stalls between progressive accumulation samples on fast / BLA-accelerated deep-zoom views by removing redundant WebGPU readback round-trips in `PassManager`, double-buffering the completion staging buffer, and allowing `IterationBudgetController` to scale above its hardcoded `5000` ceiling when GPU headroom permits.

---

## Batch Sequence

- [x] **Batch 1: Low-Latency `PassManager` Async Readback & Double-Buffered Completion Staging**
  - **Scope & Primary Files:**
    - `src/engine/PassManager.ts`
    - `src/engine/__tests__/PassManager.spec.ts`
    - `tests/WebGPUTestHarness.ts`
  - **Key Invariants / Acceptance Criteria:**
    - Remove the redundant `device.queue.onSubmittedWorkDone()` gate prior to `staging.mapAsync(GPUMapMode.READ)` on both the completion-flag readback and the timestamp-query readback (WebGPU's `mapAsync` already synchronizes with prior `queue.submit(...)` commands referencing the buffer).
    - Replace the single `completionStagingBuffer` / `_isCompletionQueryPending` slot with a 2-slot double-buffered pool (`[GPUBuffer, GPUBuffer]`) so back-to-back frames never skip copying `completionFlagBuffer` while a prior readback is in flight.
    - Guard slot selection prior to `commandEncoder.copyBufferToBuffer(...)` with `!slot.pending && slot.buffer.mapState === 'unmapped'` (and guard timestamp copy with `this.stagingBuffer.mapState === 'unmapped'`) so WebGPU never receives a copy into a mapped/pending buffer.
    - Preserve `completionEpoch` isolation and add a monotonic `completionDispatchSeq` / `lastAppliedCompletionSeq` guard so stale or out-of-order readbacks can never overwrite newer completion state.
    - Ensure `PassManager.waitForCompletion()` deterministically awaits queue submission and all in-flight completion readbacks so `OffscreenExporter` and headless Deno tests remain bit-exact and race-free.
    - Remove `PassManager.latestMapPromise` and update `tests/WebGPUTestHarness.ts` (`readResolved()` / `readGBuffer()`) in lockstep to `await this.pm.waitForCompletion()` (per `AGENTS.md` No Backwards-Compatibility Shims).
    - Ensure `initGBuffer()` and `destroy()` cleanly destroy both staging buffers, advance `completionEpoch`, and guard against unmap/destroy races while readbacks are in flight.
    - Update `PassManager Completion Epoch Isolation` in `PassManager.spec.ts` to defer `mapAsync` directly (instead of `onSubmittedWorkDone()`), and add Vitest coverage verifying: immediate `mapAsync` without `onSubmittedWorkDone()`, back-to-back frames utilizing both staging slots without skipped copies, epoch + sequence ordering, and safe mid-flight teardown.
  - **Verification Tier:** Tier 2: Headless WebGPU / Deno (`npm run presubmit`, explicitly validating Deno `wgpu` compatibility with immediate `mapAsync`, `WebGPUTestHarness`, and `OffscreenExporter` tests).
  - **Suggested Worktree Name:** `.worktrees/completion-readback-latency`

- [ ] **Batch 2: Dynamic `IterationBudgetController` Ceiling, Single-Pass Shortcut Fix, & Docs Cleanup**
  - **Scope & Primary Files:**
    - `src/engine/IterationBudgetController.ts`
    - `src/engine/RenderOrchestrator.ts`
    - `src/engine/__tests__/IterationBudgetController.spec.ts`
    - `src/engine/__tests__/RenderOrchestrator.spec.ts`
    - `docs/design/engine/temporal-pipeline.md`
  - **Key Invariants / Acceptance Criteria:**
    - Replace the hardcoded `MAX_BUDGET = 5000` ceiling in `IterationBudgetController` with a dynamic per-call ceiling (`maxBudget = DEFAULT_MAX_BUDGET` by default, where `DEFAULT_MAX_BUDGET = 5000` and `HARD_MAX_BUDGET = 100_000`) accepted by both `update(gpuMs, measuredStepLimit?, isFirstSlice?, maxBudget?)` and `onNewSample(maxBudget?)`.
    - Avoid EMA Zeno's Paradox on `fullFrameBudget`: clamp `calibrated = refBudget * rawRatio` to `HARD_MAX_BUDGET` (not the per-call `maxBudget`) before the `0.5 / 0.5` EMA into `this.fullFrameBudget`, and apply `Math.min(HARD_MAX_BUDGET, Math.max(MIN_BUDGET, maxBudget))` only when clamping `currentBudget` / returning from `update()` and `onNewSample()`. This guarantees fast views like Deep Julia Spiral (`0.5 ms`, `maxIter = 30,150`) actually reach `stepLimit === computeMaxIter` within a couple of samples instead of asymptotically stalling at `30,149`.
    - Preserve smooth upward ramp-up (`MAX_UPWARD_RATIO`), aggressive downward cuts on frame-time spikes (`> 1.5× targetMs`), and `fullFrameBudget` restoration on `onNewSample()` so interior-heavy views (e.g., Seahorse Valley) do not overshoot into frame spikes.
    - In `RenderOrchestrator.tick()`, pass `dynamicMaxBudget = Math.min(100_000, Math.max(5000, state.paletteMaxIter))` (when `!isInteracting`, where `computeMaxIter === state.paletteMaxIter`) to both `this.budget.update(...)` and `this.budget.onNewSample(dynamicMaxBudget)`.
    - Fix the single-pass shortcut in `RenderOrchestrator.tick()` to check `this.lastDispatchedStepLimit >= context.computeMaxIter` (the `stepLimit` actually dispatched on the previous frame) rather than the newly computed next-frame `stepLimit`. Capture `this.lastDispatchedStepLimit = command.stepLimit` *after* the post-scheduler `budget.reset()` / `budget.onNewSample()` overrides, and reset `this.lastDispatchedStepLimit = 0` whenever `isInteracting`, `!didLastFrameDispatch`, `!command`, or `command.resolveOnly`.
    - Add Vitest coverage in `IterationBudgetController.spec.ts` and `RenderOrchestrator.spec.ts` for: dynamic ceiling scaling reaching `30,150` without EMA Zeno stalling, spike protection, `onNewSample(maxBudget)` clamping, and the `lastDispatchedStepLimit` guard (ensuring a frame dispatched with `stepLimit < computeMaxIter` never prematurely advances when the next frame's budget ramps up).
    - Sync `docs/design/engine/temporal-pipeline.md` with the double-buffered immediate `mapAsync` readback and dynamic budget ceiling.
  - **Verification Tier:** Tier 3: Interactive Browser / Visual (`npm run presubmit` + browser smoke-test checklist covering Deep Julia Spiral convergence frame count, Seahorse Valley frame pacing, and smooth pan/zoom interaction).
  - **Suggested Worktree Name:** `.worktrees/dynamic-iteration-budget`
