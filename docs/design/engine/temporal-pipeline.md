# State Machine Architecture

## The Problem

Apeiron's rendering pipeline juggles three interlocking state machines to deliver progressive, interactive deep-zoom rendering:

1. **Interaction Machine:** The UI input state (`STATIC` vs `INTERACT_SAFE` vs `INTERACT_FAST`).
2. **Precision Machine:** The mathematical path evaluated (`f32` vs `f64 perturbation` vs `Series Approximation skipping`).
3. **Temporal Pipeline Machine:** The progressive rendering cycle across frames (`INVALIDATED` → `DEEPENING` → `ACCUMULATING` → `RESOLVED`).

Historically, these mechanics have been implicitly derived via localized booleans (e.g., checking if `refOrbits != null` to trigger perturbation) and manually tracking localized cycle counters (`accumulationCount`, `deepeningTotalIter`) inside the `ApeironViewport.tsx` render loop closure.

This tight coupling made the codebase brittle, resulting in massive "dirty-checking" arrays that attempted to implicitly deduce when a transition occurred (e.g. `lastDesc.zr !== zr || lastDesc.maxIter !== state.maxIter`).

## The Solution

To resolve this, we enforce a strict separation between **Declarative Mathematical Intent** and **Imperative Execution Flow** by introducing explicit state machines and immutable configurations.

### 1. Viewport Epochs (Immutable Math Intent)

Instead of manually identifying dirty parameters across individual geometry variables, the global UI state (via `viewportStore`) must generate an immutable `ViewEpoch` (or snapshot) describing the exact mathematical intent of the current frame (coordinates, exponents, precision bounds).

A new epoch is generated on any structural transformation (camera translation, parameter mutation) but is specifically _not_ generated during purely temporal steps (like spatial jittering for supersampling). This makes transition checking a simple `O(1)` object-identity or shallow comparison.

### 2. Temporal Pipeline Finite State Machine (FSM)

The isolated `requestAnimationFrame` loop must be stripped of its internal temporal counters. Instead, an explicit, testable class (acting as the FSM) tracks execution progress through the following discrete stages:

- **`INVALIDATED`**: Triggers when `currentViewEpoch !== lastViewEpoch` (or when user interaction starts). Outputs explicit signals to the GPU to clear the multi-frame accumulation history and wipe the execution checkpoint buffers. Transitions to `DEEPENING`.
- **`DEEPENING`**: Computes Sample 0 into `gBufferCacheTexture` Layer `0` (`writeToScratch: false`, `writeLayerIndex: 0`, `presentAccum: false`) using chunked iteration limits (`stepLimit`) against `CheckpointState`. Loops until `isTargetMet` signals Sample 0 is complete.
- **`ACCUMULATING`**: On Sample 0 completion, commits Layer `0` into the `rgba16float` `accum_color` texture (`commitAccumSample: true, commitFromScratch: false, commitLayerIndex: 0, clearAccum: true, presentAccum: true`) and begins computing R2-jittered Samples `1..aaSamples-1` (configurable `4× / 8× / 16× / 32×`, default `16×`). Samples `1..K-1` write into `gBufferCacheTexture` layers `1..K-1` (`writeToScratch: false, writeLayerIndex: s`), while Samples `K..aaSamples-1` write into `gBufferScratchTexture` (`writeToScratch: true`). Mid-sample continuation slices keep presenting `accum_color` for zero flicker; on each sample completion, `PassManager` commits the completed layer/scratch sample into `accum_color` *before* dispatching the next sample's compute pass. When the final sample finishes, the FSM emits a final `resolveOnly: true` commit and settles into `RESOLVED`.
- **`RESOLVED` / Instant 60fps Theme Scrubbing & Color Cycling**: Terminal state (`null` command, zero GPU power draw). Purely post-process theme updates (`themeVersion` changes) or active color cycling (`isColorCycling`) immediately emit `resolveOnly: true` presenting all cached layers (`presentCachedCount: cachedSampleCount`, `presentAccum: false`) via `fs_main` at 60fps for true `K×` live linear-RGB AA and arm a zero-DOM frame-delta (`dtMs`, `180ms`) settle debounce. Once scrubbing or color cycling settles, the FSM emits `commitCachedCount: commitCount, clearAccum: true, presentAccum: true` (`fs_commit_cached` in 1 draw call) — settling immediately to `RESOLVED` with zero recomputation when `aaSamples <= commitCount`, or resuming compute directly at Sample `commitCount` otherwise. Changing `aaSamples` does not bump `themeVersion`: increasing it continues accumulating cleanly (filling remaining cache layers `< K` before scratch), and decreasing it settles immediately to `RESOLVED`. Debug views (`debugViewMode > 0.5`) bypass linear accumulation and present Layer `0` directly. Only compute-affecting changes (e.g., toggling `stripe` TIA coloring via `MathContext.computeColoringMode`, or changing `renderMode` / `effectiveMathMode`) or cache reallocation (`liveCacheMode` / resize / OOM fallback bumping `canvasSizeVersion`) trigger full `INVALIDATED` recomputation.

### 3. Context vs Command Boundary

The monolithic `RenderFrameDescriptor` is bifurcated into two distinct structural interfaces that define the barrier between the DOM logic and the WebGPU context:

- **`MathContext` (The World):** The declarative state. It defines the exact viewable parameters (the 4D topological slice, zoom offsets, and Rust `refOrbit` bounds).
- **`ExecutionCommand` (The Engine):** The imperative instruction set calculated by the Temporal FSM for the active frame. This acts as raw GPU orchestration instructions (e.g., `clearCheckpoint: true`, `writeToScratch: true`, `commitAccumSample: true`, `presentAccum: true`).

### 4. Synergy with the Interaction Machine

The original Interaction frontend states (`STATIC` vs `INTERACT_SAFE` vs `INTERACT_FAST`) are **not obsolete**, but their architectural role is uniquely constrained to configuring the domain logic:

- The Interaction state is managed exclusively by the UI event listeners to track user intent.
- It dictates the _contents_ of the `ViewEpoch` that is generated. During `INTERACT_SAFE` / `INTERACT_FAST`, `computeMaxIter` stays aligned with `paletteMaxIter` (never slashing below the local escape floor), while `AdaptiveDRSController` sheds GPU load purely by stepping `renderScale` down to `0.125` (1/64th pixel count).
- By actively panning/zooming, the Interaction Machine pumps out a high-frequency stream of mutated `ViewEpoch` objects (e.g., $60$ per second).
- The Temporal FSM blindly observes this stream of disparate epochs and mechanically reacts by holding itself in the `INVALIDATED` $\rightarrow$ `DEEPENING` phase (never advancing, dropping all accumulation data).
- Once the Interaction Machine returns to `STATIC`, the epochs stop changing, and the Temporal FSM automatically proceeds to resolve and beautifully supersample the final frame.

### 5. Extensibility: Telemetry and Adaptive DRS

Because we have severed the imperative execution variables from the declarative math variables, the pipeline is perfectly positioned for advanced performance controllers like Adaptive Dynamic Resolution Scaling (ADRS) or dynamic Iteration Budgeting.

- In the future, the `Temporal Pipeline FSM` can be injected with the WebGPU `TimestampQuery` telemetry (e.g., `lastFrameRunTimeMs`).
- If the telemetry detects the GPU is unable to maintain $16.6\text{ms}$ during `INTERACT` mode, the FSM can autonomously throttle the `ExecutionCommand.renderScale` parameter (e.g., dropping from $0.5$ to $0.25$) or reduce the `yieldIterLimit`.
- Crucially, because `renderScale` exists entirely inside the `ExecutionCommand` scope, the FSM regulates the engine's payload on-the-fly _without ever mutating_ the `MathContext` or notifying the React UI.
- The UI retains mathematically perfect coordinates, while the GPU scales dynamically beneath it to maintain fluidity.

### 6. Asynchronous WebWorker Synchronization

A critical complexity in Apeiron is managing the lagging Rust calculations for perturbation Reference Orbits against a continuous stream of fast UI `pan` and `zoom` deltas.

Under the new architecture, the WebWorker heavily leverages the immutable `ViewEpoch` boundary to eliminate race conditions:

1. **Side-Effect Boundary:** The dispatcher that calculates and fires requests to the WebWorker sits strictly in the React/Zustand logic layer, observing the continuous `interaction` stream.
2. **Immutable Mathematics:** When the user pans, the `MathContext` captures the active `anchor` and the drifting `deltas`. When the delayed Rust worker finally returns the new reference orbit, the React layer calculates the _residual delta_ (where the user has panned _since_ the worker request was fired) and dispatches a unified update to the store.
3. **Implicit Reconciliation:** This dispatch simply produces a brand new `ViewEpoch` containing the exact, mathematically synchronized `anchor`, `residual_delta`, and new `refOrbits` buffer.
4. **FSM Reaction:** The `Temporal Pipeline FSM` observes this new `ViewEpoch`. Because the epoch hash has changed, the FSM organically transitions to `INVALIDATED` and rebuilds the image geometry using the pristine `MathContext`.

The complexity of orchestrating the lagging Worker is entirely decoupled from the rendering loop. WebGPU renders whatever valid `MathContext` it has until a brand new synchronized epoch replaces it.

# Progressive Rendering & Performance Design

To maintain a fluid, zero-latency UI while yielding mathematically pristine, heavily anti-aliased fractal images, Apeiron utilizes a dynamic progressive rendering pipeline. This document defines the methodologies evaluated, the chosen state-machine architecture, and the cross-layer boundary requirements necessary to execute it.

## 1. Options Evaluation

The challenge involves calculating millions of iterations per pixel without exceeding a `16.6ms` frame budget during UI interaction.

1. **Dynamic Resolution Scaling (DRS)**
   - _Behavior:_ Modifies the internal compute buffer resolution to a fraction of the viewport (e.g. 50%), then upscales visually.
   - _Verdict:_ Necessary as a fallback for ultra-punishing parameter boundaries ($>10^{300}$), but visually "soft" during panning.
2. **Sparse Pixel / Checkerboarding**
   - _Behavior:_ Renders a fraction of the pixels sequentially across multiple frames.
   - _Verdict:_ Rejected. Produces harsh ghosting/tearing during camera movement across fractal coordinate planes.
3. **Multi-Frame Accumulation (Temporal Supersampling)**
   - _Behavior:_ Renders $100\%$ scale but only $1$ math-sample per pixel continuously. When movement ceases, it applies sub-pixel offsets and averages the result mathematically over several frames.
   - _Verdict:_ The ideal solution. Fluid when in motion, crisp when stationary.

## 2. The Render Quality State Machine

Apeiron combines DRS, Accumulation, and **Asynchronous Orchestration** into a holistic state machine to maintain 60fps under punishing computational loads.

### State: `ACCUMULATING` (The Temporal Supersampling Pivot)

- **Trigger:** Sample 0 has fully finished calculating its depth geometry in `g_buffer_0` (signaled via GPU), and the user is stationary.
- **Execution:** WebGPU mathematically jitters the coordinate inputs incrementally using an R2 low-discrepancy sequence, computing Samples `1..aaSamples-1` into `g_buffer_scratch` and additively committing each resolved linear-RGB sample into `accum_color` (`rgba16float`). Once the configurable `aaSamples` limit (`4× / 8× / 16× / 32×`) is reached, rendering halts to eliminate GPU/battery drain, leaving a pristine linear-RGB anti-aliased image.

### State: `INTERACT` (The Extrapolation Pivot)

- **Trigger:** The user pans/zooms actively.
- **Execution:** Operations drop to 1-sample-per-pixel and flush the accumulation buffer. To maintain 60fps without blacking out high-escape-floor regions (such as the Feigenbaum point), the FSM preserves `computeMaxIter = paletteMaxIter` and employs **Adaptive Dynamic Resolution Scaling (ADRS)**, reading live GPU macro-benchmarks (`lastMathPassMs`) to dynamically step `renderScale` down to `0.125` (1/64th pixel count) based on computational load. Concurrently, a request for a _new_ Reference Orbit is posted to the asynchronous Rust Web Worker when in perturbation range.

### State: `DEEPENING` (The Decoupled Compute Pivot)

- **Trigger:** The user stablizes movement, but the heavy deep-zoom geometry requires more iterations than can fit in a single 16.6ms frame.
- **Execution:** Operations execute chunks of computation defined by a non-blocking frame budget (`stepLimit`). WebGPU saves cross-frame memory into a `Checkpoint Buffer`, continuing calculation exactly where the previous frame ended, until the mathematical evaluation limit (`computeMaxIter`) is reached.

## 3. Asynchronous Orchestration Protocol (The Latest-Only Buffer)

To guarantee the UI never fundamentally locks up during continuous mouse panning, we must enforce a strict one-job limit on the Rust Web Worker queue. If we fire a Web Worker request on every $60$fps pointer event, the worker queue will explode and create a massive resolution delay.

To solve this, the orchestrator acts as a **Latest-Only Dispatch Buffer**:

1. **The First Move:** When the user initiates a pan, the UI checks the Worker state. It is `IDLE`. The UI dispatches the coordinates (Epoch 1) and locks the worker to `BUSY`.
2. **The Continuous Movement:** The user continues panning rapidly (e.g., generating Epochs 2 through 15). Because the worker is `BUSY`, the UI **does not** post messages to it. WebGPU transitions into `INTERACT_FAST` (rendering scaled 2D textures at 60fps). The UI silently queues _only_ the most recent coordinate event into a singular holding variable (`pendingRequest = Epoch 15`).
3. **The Yield:** The Rust Worker finishes Epoch 1 and posts the data back to the main thread.
4. **The Resolution & Discard:** The UI receives Epoch 1. It checks the active user state:
   - _Is the user still panning?_ Yes, the active trailing state is Epoch 15.
   - _Action:_ The UI **discards** the mathematical render data from Epoch 1 entirely (avoiding a jarring visual pop-in). It immediately grabs the freshest coordinate sitting in the holding variable (`Epoch 15`), clears the holding variable, and dispatches Epoch 15 to the worker.

This logic guarantees the Rust calculations are never separated from the UI state by more than a single calculation cycle, maintaining UI fluidity infinitely regardless of how wildly or continuously the user scrubs the map.

## 4. Execution Budget Decoupling & Telemetry

To eliminate lag during deep, interior-heavy fractal exploration, the system enforces a strict quality budget utilizing asynchronous memory flags and relies on GPU telemetry for tuning.

### Deterministic Execution Boundaries (`stepLimit`)

To ensure smooth 60fps bounds without sacrificing mathematically exact geometry bounds, the FSM isolates frame budgets from analytical depths:

- **Asynchronous Chunking:** During `DEEPENING`, the system provides a fixed processing chunk (`stepLimit`) to the fragment kernel. The shader computes forward strictly up to this limit.
- **`completion_flag` Hardware Signaling:** When the entire buffer successfully finishes parsing the mathematical iteration limits without breaking early, the GPU writes directly to an `atomic<u32>` buffer copied into a 2-slot double-buffered staging pool and mapped immediately via `mapAsync(GPUMapMode.READ)` (without a redundant `queue.onSubmittedWorkDone()` round-trip). Slot selection is guarded by `!slot.pending && slot.buffer.mapState === 'unmapped'`, while `completionEpoch` isolation and a monotonic dispatch sequence (`completionDispatchSeq`) prevent stale or out-of-order readbacks from overwriting newer state. When the previous frame's actually dispatched `stepLimit` (`lastDispatchedStepLimit`) already met or exceeded `computeMaxIter`, `RenderOrchestrator` takes a single-pass shortcut to advance immediately without waiting for async readback.
- **Zero-DOM Execution Guarantee:** The frame execution yields deterministic math regardless of how small the chunk slices are, keeping logic purely independent of timing or screen FPS fluctuations.

### GPU Frame-Time Telemetry

`PassManager` integrates asynchronous WebGPU `TimestampQuery` infrastructure surrounding the mathematical accumulation pass (likewise issuing immediate `mapAsync(GPUMapMode.READ)` once the staging buffer is unmapped).

- Bounding the math execution with GPU timers provides a rolling, non-blocking measure of precise kernel execution times, tagged as `MathPassTiming { sampleId, gpuMs, stepLimit, isFirstSlice }` so `RenderOrchestrator` only updates `IterationBudgetController` when a fresh readback resolves (ignoring stale or uninitialized `-1` readings) and extrapolates from the `stepLimit` actually dispatched on the measured pass.
- `IterationBudgetController` caps single-step upward growth (`MAX_UPWARD_RATIO`), cuts aggressively on frame-time spikes (`> 1.5x targetMs`), and scales up to a dynamic per-call ceiling (`DEFAULT_MAX_BUDGET = 5000`, `HARD_MAX_BUDGET = 100_000`, passed as `Math.min(100_000, Math.max(5000, paletteMaxIter))` during static deepening/accumulation). It calibrates `fullFrameBudget` from slice-0 (`isFirstSlice`) measurements—clamping the pre-EMA estimate to `HARD_MAX_BUDGET` rather than the per-call ceiling so fast views converge cleanly to `computeMaxIter` without EMA Zeno stalling—and restores it via `onNewSample(maxBudget)` on `clearCheckpoint` so fast tail slices never carry an inflated `stepLimit` into a full-screen pass.
- These metric points are surfaced to the React UI via a `showPerfHUD` toggle, ensuring that optimization tuning is driven by objective telemetry rather than subjective perception.

## 5. Impact on Architectural Boundaries

Executing this requires clear, isolated boundaries across our three top-level components:

### A. Frontend Layer (React/Zustand)

- **Role:** Input detection and debouncing.
- **Impact:** The UI layer handles pointer events and active zooming. It must expose a reactive `AppState.isInteracting` boolean in the Zustand store. It is responsible for the $150\text{ms}$ trailing timeout that triggers the `STATIC` fallback. It must never manipulate the raw WebGPU cycle.

### B. Math Backend (Rust/WASM)

- **Role:** Sub-pixel jitter handling.
- **Impact:** The Math layer calculates the reference orbits. Since the Render Engine handles accumulation via sub-pixel offset mapping, the Math logic must be built to support receiving a `[offsetX, offsetY]` vector uniform. This allows it to physically shift the starting $Z$ calculation by fractions of a pixel width during the `STATIC` cycle.

### C. Rendering Engine (WebGPU)

- **Role:** Parametric K-Layer G-Buffer Cache (`gBufferCacheTexture` + `gBufferScratchTexture`) and additive linear-RGB accumulation (`accum_color`).
- **Impact:** Maintains `gBufferCacheTexture` (persistent `K`-layer `rgba32float` texture array for Samples `0..K-1`), `gBufferScratchTexture` (scratch `rgba32float` for Samples `K..N`), and `accum_color` (`rgba16float` hardware-blended additive linear RGB sum with sample count in alpha). Resolves each completed sample via `fs_accum_linear` into `accum_color` before the next compute pass overwrites its target, re-seeds all `K` cached layers in 1 draw via `fs_commit_cached` on theme/cycling settle, and presents either `K×` live preview (`fs_main`) or `accum_color` (`fs_present_accum`) without blocking the main thread.
