# Execution Orchestration

While `core-math.md` defines the pure mathematical algorithms operating inside Rust and WGSL, the **Execution Orchestration** layer defines the JavaScript/TypeScript boundary responsible for scheduling, dispatching, and managing those calculations without blocking the main UI thread.

The orchestration layer acts as the bridge between declarative user intent (e.g., "zoom into this coordinate") and the imperative execution of complex, asynchronous computations.

## 1. Core Components

The orchestration layer primarily consists of the following systems within `src/engine/`:

- **`PerturbationOrchestrator.ts`**: The central coordinator. It maintains the current high-precision positional state and decides _when_ a new reference orbit needs to be calculated versus when the existing orbit can be reused (e.g., perturbation theory).
- **`math-workers/deepZoom.worker.ts`**: The WebWorker boundary. Heavy arbitrary-precision calculations (dynamic binary fixed-point reference orbits, BLA tables, and Newton minibrot nucleus finding) cannot run on the main thread without causing UI stutter. All Rust/WASM executions are routed through this asynchronous worker.
- **`seriesApproximation.ts`**: The TypeScript-side heuristics engine that governs Series Approximation and Bilinear Approximation coefficient application before data is flushed to the GPU.

## 2. The Orchestration Lifecycle

When the user interacts with the fractal, the following asynchronous workflow is executed:

1. **Intent Reception**: The `ApeironViewport` updates the centralized Zustand store, which triggers a state change in the `MathContext`.
2. **Evaluation & Dispatch**: `PerturbationOrchestrator` receives the new `MathContext`. It evaluates the scale and coordinates against the currently cached reference orbit.
   - _Cache Hit_: If the zoom delta is small enough, it falls back to Perturbation offsets.
   - _Cache Miss_: It serializes the precision inputs and dispatches a message to `deepZoom.worker.ts`.
3. **Off-Thread WASM Execution**: The WebWorker invokes the compiled Rust core, generates the Deep Zoom orbit data and coefficient structures, and returns the payloads (ideally via zero-copy transferable ArrayBuffers).
4. **Data Binding**: The Orchestrator hands the calculated high-precision boundaries over to the structures defined in `MemoryLayout.ts`.
5. **Pipeline Trigger**: Finally, it signals the `ProgressiveRenderScheduler` (which governs the Temporal Pipeline) that new reference data is ready on the GPU, resetting the accumulation buffers and dispatching the WebGPU render passes.

## 3. Strict WebWorker Constraints

Because this layer operates heavily with WebWorkers, it strictly adheres to these rules:

- **No Class Instances Over Boundaries**: Complex classes with functional methods cannot cross the `postMessage` barrier. All data moving between the Orchestrator and the WebWorker must be flattened into structured clones or raw `ArrayBuffers`.
- **Headless Deno Parity**: For testing (as defined in `headless-execution.md`), the Orchestrator must not rely on browser-specific Worker polyfills that lack Deno equivalents. Worker initialization uses paths abstract enough to execute concurrently in CI pipelines.

## 4. WebWorker Byte-Budgeted Orbit & BLA LRU Cache

To make bookmark jumps, navigation undo/redo, zoom-out revisits, and offscreen exports instantaneous without recomputing arbitrary-precision reference orbits, `src/engine/math-workers/deepZoom.worker.ts` maintains a module-scoped `OrbitLruCache` (`src/engine/math-workers/OrbitLruCache.ts`).

### Budgets & Keying

- **Dual Bounds**: Bounded by both entry count (`maxEntries = 32`) and total `Uint32Array` payload bytes (`maxBytes = 64 MiB`). Oversized payloads (`byteLength > maxBytes`) bypass caching without evicting useful existing entries.
- **Canonical Anchor Keying**: Post-rebase decimal anchors are normalized (`normalizeDecimalAnchor`: trim whitespace, strip leading `+`, collapse leading integer zeros and trailing fractional zeros, normalize `-0` / `-0.0` to `0`).
- **Multi-Depth Storage**: Entries are keyed by `(isJulia, normCr, normCi, normZr, normZi, fracLimbs)` so zooming into a deeper `fracLimbs` never overwrites shallower entries needed for zoom-out revisits.

### Compatibility Invariants

A cached entry matching the normalized anchor tuple is only served when **all** of the following hold:

1. **Precision (`fracLimbs`)**: `cached.fracLimbs >= fracLimbsForZoom(req.zoomExp)` (exact parity with `rust-math/src/fixed.rs::frac_limbs_for_zoom`), preventing precision-truncated orbits from being served to deeper zooms.
2. **Primary `maxIter`**: `cached.maxIter >= req.maxIter || cached.escaped || cached.primaryCyclePeriod > 0`.
3. **Julia `critical` `maxIter`**: When `isJulia`, also requires `cached.maxIter >= req.maxIter || cached.criticalLen < cached.maxIter || cached.criticalCyclePeriod > 0` so an early-escaping primary orbit cannot mask a truncated critical orbit.
4. **Viewport & Conservative BLA Radius**: Smart `refOffset` must still lie inside the requested viewport (`|refOffsetX| <= halfW` and `|refOffsetY| <= halfH`), and for Mandelbrot, `computeMaxDcForOffset(req.zoomExp, req.aspect, cached.refOffsetX, cached.refOffsetY) <= cached.maxDc` (evaluated in `FloatExp` to avoid `f64` underflow at `1e-1000+`).

### Clone-Before-Transfer Invariant

- `OrbitLruCache` clones (`slice()`) all six `Uint32Array` buffers on both `put()` and `get()`.
- `deepZoom.worker.ts` transfers only the outgoing clones in `postMessage(response, transferables)`, guaranteeing cached `ArrayBuffer`s are never detached across repeated hits.
- Every cache-hit response stamps `requestId`, `exportOnly`, `appliedPanX`, and `appliedPanY` from the incoming request and sets `cacheHit: true` (`false` on miss).
