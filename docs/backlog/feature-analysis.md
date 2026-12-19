# Apeiron Feature Analysis & Enhancement Tracks

A structured evaluation of candidate enhancements for **Apeiron**—drawn from deep-zoom literature and prior-art renderers (*Kalles Fraktaler*, *fraktaler-3*, *Fractalshades*, *Imagina*, *Ultra Fractal*, *XaoS*)—while staying strictly within Apeiron's core focus: attractive, fast, deep-zoom Mandelbrot/Julia exploration.

> [!NOTE]
> **Living Write-Up:** This document is organized by architectural track and dependency order (independent of release timing) so we can pressure-test each track's trade-offs, UI budget, and engineering seams before slicing approved tracks into `/plan-work` batches.

---

## Track Dependency Overview

```mermaid
flowchart LR
    A["Track A: Resolve-Only Visual Craft"]
    B["Track B: Hybrid Post-Coloring AA"]
    C["Track C: Camera Projections (Roll + Exp Map)"]
    D["Track D: Interop & Navigation History"]
    E["Track E: Math Discovery Tools"]
    HUD["Cross-Cutting: HUD / Top-Bar Redesign"]

    subgraph F["Track F: Ultra-Deep Engine Frontier"]
        F1["F1: Integer Multibrot Deep-Zoom"]
        F2["F2: BTA & WASM SIMD"]
        F3["F3: GPU-Side BLA Construction"]
        F1 --> F3
        F2 --> F3
    end

    A --> B
    C -. "Fast zoom-movie foundation" .-> ANIM["Backlog: Animation Studio"]
    C --> HUD
    D --> HUD
    E --> HUD
```

---

## Track A — Resolve-Only Visual Craft

**Goal:** Maximize still-image and interactive beauty using data Apeiron *already* computes and stores in `g_buffer` (`rgba32float`: `iter`, `de`, `nx`, `ny`), with zero compute-pass overhead.

| Feature | Architectural Seam | UI Footprint | Notes & Prior Art |
| :--- | :--- | :--- | :--- |
| **Log-DE Coloring** | [`core_render.wgsl`](../../src/engine/shaders/escape/core_render.wgsl) | +1 option in existing `Mapping Mode` dropdown | Maps `log(de)` directly to the cosine palette. Produces crisp, anti-aliased detail in dense filament/seahorse zones where escape-time coloring gets noisy. |
| **Sculpted 3D Relief (DE Crevice AO + Rim Light)** | [`core_render.wgsl`](../../src/engine/shaders/escape/core_render.wgsl), [`MemoryLayout.json`](../../schema/MemoryLayout.json) | 1–2 sliders in existing `3D Topography` drawer section | Uses `de` for ambient crevice darkening + a cool/warm secondary rim light. Elevates Blinn-Phong normals from glossy plastic to sculpted relief (*Fractalshades* / *Mandel Machine*). |
| **Anti-Aliased Contours** | [`core_render.wgsl`](../../src/engine/shaders/escape/core_render.wgsl) | Zero (replaces current `step()` implementation) | Replace hard `step(thickness, fract(de * freq))` with `fwidth()` / `smoothstep()` for print-grade isolines. |
| **OKLCH Perceptual Cosine Palettes + Randomizer** | [`core_render.wgsl`](../../src/engine/shaders/escape/core_render.wgsl), [`renderStore.ts`](../../src/ui/stores/renderStore.ts) | +1 color-space toggle & 1 randomize button inside Settings drawer | Evaluates cosine palettes in OKLCH (converted to sRGB in-shader) to avoid muddy sRGB mid-tones while preserving zero-texture, URL-friendly palette serialization. |
| **60fps Color Cycling** | `rAF` loop + `ResolveUniforms` (`color_phase`) | Toggle + speed control in Settings drawer (or shortcut) | Animates `colorPhase` smoothly at 60fps with zero compute re-runs. Pairs well with Zen Mode (`H`). |

**Risks / Open Questions:**
- Should `ResolveUniforms` gain dedicated rim-light / AO uniforms, or pack them into existing `surface_param_*` fields to keep `MemoryLayout.json` compact?
- Verify `fwidth()` behavior across tiled `OffscreenExporter` boundaries (tile edges should stay seamless since `de` is continuous across tiles).

---

## Track B — Hybrid Post-Coloring Linear Supersampling *(Shipped — Option 1: Hybrid Dual-Path)*

**Shipped Architecture:**
Replaced raw G-Buffer subpixel mixing (`mix(prev, out_val, blend_weight)`) with **Option 1 (Hybrid Dual-Path Linear-RGB Supersampling)** across both the live viewport (`ProgressiveRenderScheduler` + `PassManager`) and tiled offscreen exports (`OffscreenExporter`):
- Sample 0 persists in `g_buffer_0` (`rgba32float`), while Samples `1..N` compute in `g_buffer_scratch` (`rgba32float`), resolve immediately via `fs_accum_linear` into a single hardware-blended `rgba16float` accumulator (`accum_color`), and present via `fs_present_accum` (`tonemap_and_encode(accum.rgb / max(accum.a, 1.0))`).
- Eliminates boundary haloing and high-frequency palette aliasing while preserving instant 60fps theme scrubbing and color cycling on `g_buffer_0` with a zero-DOM `180ms` `dtMs` settle debounce before re-accumulating from `g_buffer_0` without recomputing Sample 0.
- Freezes Sample 0's histogram CDF across Samples `1..N`, exposes a configurable `4× / 8× / 16× / 32×` live AA selector in `ApeironSettingsPanel` (zero top-bar HUD chrome), and removes the legacy `blend_weight` schema field and G-Buffer `mix()` shader path.

---

## Track C — Camera Projections (2D Roll + Exponential Map)

**Goal:** Unify all 2D screen-to-complex-plane transforms in one clean projection seam.

### 1. 2D Viewport Roll (In-Plane Rotation)
- **Math:** Rotate normalized `(uv_x, uv_y)` by `camera.roll` before scaling in [`core_compute.wgsl`](../../src/engine/shaders/escape/core_compute.wgsl); rotate screen-space normals `(nx, ny)` by `-roll` in `core_render.wgsl` so 3D light direction stays fixed in screen space; rotate pan/box-zoom drag vectors in [`viewportStore.ts`](../../src/ui/stores/viewportStore.ts).
- **Value:** Essential for framing deep spirals and minibrots cleanly (especially for 4K/8K exports).

### 2. Exponential Map (Log-Polar / Mercator View)
- **Math:** Instead of linear offset $\Delta c = (x + iy) \cdot s$, map viewport coordinates conformally as $\Delta c = \exp(x + i y)$ around the active anchor (typically a minibrot nucleus or Misiurewicz spiral center).
  - Horizontal axis $x$ spans orders of magnitude of zoom ($\ln r$); vertical axis $y \in [0, 2\pi)$ wraps angle $\theta$.
  - Because $w \mapsto e^w$ is **holomorphic (conformal)**, local angles, DE, and 3D normals remain mathematically valid (with a simple chain-rule factor $|e^w|$ on DE).
  - Works natively with `ComplexExp` perturbation + BLA across hundreds of orders of magnitude.
- **Value:** Turns an entire deep-zoom tunnel (`1e0` → `1e-100`) into a single scrollable panoramic strip—and directly lays the mathematical groundwork for ultra-fast **exponential-map zoom movies** in [animation.md](animation.md).

**UI Footprint:** Moderate—needs a roll input/gesture (e.g., `Shift+Drag` or drawer scrub) and a projection toggle (`Planar` / `Exponential Map`). Flagged for the HUD budget review.

---

## Track D — Zero-Chrome Community Interop & Navigation History

**Goal:** High-value workflow features designed to add **zero permanent clutter** to the top HUD bar.

### 1. `.kfr` (Kalles Fraktaler) Drag-and-Drop Import & Export
- Parse plain-text `.kfr` files (`Re:`, `Im:`, `Zoom:`, optional `Iterations:`) via drag-and-drop onto the canvas or clipboard paste; add "Export `.kfr`" inside the existing Share/Export popover.
- Instantly unlocks thousands of community-curated `1e-50`–`1e-1000` deep-zoom locations from FractalForums and Reddit.

### 2. Metadata-Embedded PNG Exports (`tEXt` / `iTXt` Chunks)
- Inject Apeiron's serialized state (full-precision coordinates, zoom, palette, lighting, schema version) into a standard PNG `iTXt` chunk inside [`imageEncode.ts`](../../src/util/imageEncode.ts) during export.
- Dragging any Apeiron-exported PNG back onto the canvas reads the chunk and restores the exact viewport so users can resume zooming.

### 3. Navigation History (Back / Forward Stack)
- Record discrete navigation snapshots (wheel-zoom settle, pan settle, box-zoom, bookmark jump, nucleus snap) in a bounded ring stack inside [`viewportStore.ts`](../../src/ui/stores/viewportStore.ts).
- Backed by the existing [`OrbitLruCache.ts`](../../src/engine/math-workers/OrbitLruCache.ts) so stepping back across deep-zoom locations is near-instant.
- **UI Discipline:** Keyboard-first (`Alt+←` / `Alt+→`, `Cmd/Ctrl+Z`) and mouse back/forward buttons—no top-bar chrome required unless folded into a future HUD redesign.

---

## Track E — Mathematical Discovery Tools

**Goal:** Deepen Apeiron's identity as a precision mathematical explorer without turning the HUD into a cockpit.

### 1. Interactive Orbit / Cobweb Overlay
- A lightweight 2D `<canvas>` overlay (zero WebGPU pipeline impact, strictly adhering to the Zero-DOM-in-Hot-Path rule via `useRef` + `pointermove`) tracing $z_0 \to z_1 \to \dots \to z_k$ for the cursor position.
- Makes bulb periodicity visually obvious (period-3 triangles, period-5 stars) and pairs naturally with the Nucleus Finder.

### 2. Nucleus Finder Upgrades (`rust-math`)
- **"Dive to Minibrot" (Atom-Domain Size Estimation):** Extend `rust-math`'s Newton nucleus solver to evaluate the renormalization size estimate $r_{\text{atom}}$ alongside the nucleus period $p$ (per Claude Heiland-Allen's `mandelbrot-numerics`). Adds a single secondary action inside the existing Nucleus status pill ("Dive to Size") to frame the minibrot at ~25% viewport width instead of leaving it sub-pixel.
- **Misiurewicz Point Finder:** Arbitrary-precision Newton solver for pre-periodic points ($f^{q+p}(0) = f^q(0)$), letting users snap directly onto spiral centers.

**UI Budget Note:** Keep all discovery triggers consolidated under a single "Math Tools" popover/mode or keyboard palette rather than adding new standalone top-bar buttons.

---

## Track F — Ultra-Deep Engine Frontier

**Goal:** Push Apeiron's deep-zoom engine to native-class performance and broaden holomorphic deep-zoom coverage.

> [!IMPORTANT]
> **Sequencing Constraint:** Finalize **F1** (Integer Multibrot data model) and **F2** (whether BLA nodes stay linear or become quadratic BTA) *before* implementing **F3** (GPU-side BLA construction) so the GPU BLA builder is only written once.

### F1. Integer Multibrot Deep-Zoom ($z^d + c$, $d \in \{3, 4, \dots\}$)
- Currently [`viewportStore.ts`](../../src/ui/stores/viewportStore.ts) locks `exponent = 2.0` below `1e-12`.
- Integer multibrots are holomorphic: the perturbation step $\delta_{n+1} = \sum_{k=1}^{d} \binom{d}{k} Z_n^{d-k} \delta_n^k + \Delta c$ and scalar complex BLA/DE generalize cleanly in both `rust-math` and WGSL (`perturbation_f32.wgsl` / `perturbation_exp.wgsl`).

### F2. WASM `simd128` & Bivariate Taylor Approximation (BTA)
- **WASM `simd128`:** Vectorize limb multiply-accumulate loops in `rust-math/src/fixed.rs` (benchmarking Chrome/Firefox/Safari WASM SIMD support) to accelerate `1e-300`–`1e-1000+` reference orbits.
- **BTA (Quadratic BLA):** Building on [bta_whitepaper.md](../reference/bta_whitepaper.md), evaluate whether quadratic BLA yields meaningful wall-clock speedups around high-period minibrots relative to the added `DeepBLANode` memory footprint.

### F3. GPU-Side BLA Construction
- Upload only the reference orbit `Z_n` from the worker; build the hierarchical BLA table in a WebGPU compute reduction pass (as in *Imagina*).
- Cuts worker latency and roughly halves CPU→GPU upload bandwidth on deep zooms.

---

## Cross-Cutting: UI Complexity Budget & Future HUD Redesign

The docked top bar in [`ApeironHUD.tsx`](../../src/ui/components/ApeironHUD.tsx) is already near its visual density ceiling. To keep Apeiron's minimalist, viewport-first aesthetic intact:

- **Zero-Chrome / Drawer-Only tracks (safe to implement anytime):** Track A, Track B, Track D, Track F.
- **Surface-Area-Expanding tracks (require UI discipline):** Track C (Roll + Exponential Map toggle) and Track E (Orbit overlay + Misiurewicz / Dive-to-Minibrot).
- **Recommended Checkpoint:** Before implementing Track C or Track E's UI controls, run a dedicated **HUD / Top-Bar Redesign** pass to consolidate controls (e.g., grouping navigation/math tools into a compact command palette or floating tool rail) rather than appending more controls to the existing top bar.

---

## Deliberately Deferred / Out of Scope

- **Picture-in-Picture (PiP) Live Julia Preview:** Deferred for now.
- **Mini-Autopilot / Glide-to-Bookmark:** Deferred to the dedicated Animation phase ([animation.md](animation.md)).
- **Non-Holomorphic Formulas, Stop-Based Gradient Editor, Orbit Traps / Interior Coloring:** Remain explicitly out of scope per [roadmap.md](../roadmap.md).
