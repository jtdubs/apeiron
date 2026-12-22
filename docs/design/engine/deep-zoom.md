# Deep Zoom Architecture (First-Principles Redesign)

This document defines Apeiron's deep-zoom architecture for arbitrarily deep exploration ($10^{-1000}+$), replacing the earlier multi-reference tree, GPU→CPU glitch readback, Double-Single perturbation (`f64p`), Series Approximation (SA), and BTA designs.

## 1. Scope & UX Boundaries

- **Deep Zoom Formulas (`zoom < 1e-12`):** Standard Mandelbrot ($z^2 + c$, $z_0 = 0$) and Julia ($z^2 + C$, fixed $C$).
- **Shallow / General Formulas (`zoom >= 1e-12`):** Full 4D parameter-space slicing (`sliceAngle`) and arbitrary exponents (`exponent`) remain supported on the existing brute-force `f32` and Double-Single (`ds`) pipelines.
- **UX Transition:** Zooming below `1e-12` locks `exponent = 2` and `sliceAngle ∈ {0, π/2}` (Mandelbrot or Julia) with a clear HUD indicator; zooming back out unlocks them.

## 2. Precision Escalation Ladder

Perturbation tracks relative pixel offsets ($\Delta z$), where `f32`'s 24-bit mantissa (~7 decimal digits) is already more than sufficient for 4K viewports. What limits `f32` perturbation is **exponent underflow** ($\sim 10^{-38}$, and $(\Delta z)^2$ at $\sim 10^{-19}$), not mantissa width. Therefore, Double-Single perturbation (`f64p`) is unnecessary.

| Tier                     | Zoom Range                                        | Formula Scope                  | Math Kernel                                                               |
| :----------------------- | :------------------------------------------------ | :----------------------------- | :------------------------------------------------------------------------ |
| **Tier 1 (Shallow)**     | `zoom >= 1e-5` (or 4D / `d != 2` down to `1e-12`) | All 4D slices & exponents      | Brute-force `f32` / `ds` (zero worker latency)                            |
| **Tier 2 (Medium-Deep)** | Mandelbrot: `1e-28 <= zoom < 1e-11` (`exp >= -93`); Julia: `~1e-17 <= zoom < 1e-11` (`exp >= -55`) | Mandelbrot / Julia ($z^2 + c$) | Single-ref `f32` perturbation + inline rebasing + `f32` BLA               |
| **Tier 3 (Ultra-Deep)**  | Mandelbrot: `zoom < 1e-28`; Julia: `zoom < ~1e-17`; or ExpMap `< 1e-8` (unbounded) | Mandelbrot / Julia ($z^2 + c$) | Single-ref `ComplexExp` perturbation + inline rebasing + `ComplexExp` BLA |

Tier 2 and Tier 3 share the exact same algorithm, orbit layout, and BLA structure; Tier 2 is simply the hardware-`f32` fast path. Julia escalates from Tier 2 to Tier 3 earlier (`exp < -55`, $\sim 1.4 \times 10^{-17}$) so `f32` perturbation never hits $(\Delta z)^2$ flush-to-zero collapse below $\sim 10^{-19}$.

## 3. Numeric Representations

### 3.1 `FloatExp` & Shared-Exponent `ComplexExp`

To prevent exponent underflow at $10^{-38}$ (GPU `f32`) and $10^{-308}$ (JS `f64`), all deep-zoom scales, deltas, reference orbit points, and BLA coefficients use an explicit binary exponent:

- **Scalar `FloatExp`:** `(m: f32, exp: i32)` representing $m \cdot 2^{\text{exp}}$, normalized so $|m| \in [0.5, 1.0)$ (or $m = 0, \text{exp} = 0$).
- **Complex `ComplexExp`:** `(re: f32, im: f32, exp: i32)` representing $(re + i \cdot im) \cdot 2^{\text{exp}}$, normalized so $\max(|re|, |im|) \in [0.5, 1.0)$ (or $0$).
  - Fits cleanly in **16 bytes** (`re`, `im`, `exp`, `pad`) on the GPU.
  - Using one shared exponent per complex number halves register pressure, storage bandwidth, and normalization work in WGSL.
  - Storing reference orbit points $Z_n$ as `ComplexExp` avoids underflow when a reference orbit passes near a periodic critical point ($|Z_p| \sim 10^{-100}$).

### 3.2 Top-Level Coordinate State (`viewportStore` → `CameraParams`)

- Center coordinates (`anchorCr`, `anchorCi`, `anchorZr`, `anchorZi`) are stored as arbitrary-precision decimal strings.
- `zoom` (pixel spacing) is represented as a `FloatExp` (`zoomMantissa: number`, `zoomExp: number`) from `viewportStore` all the way to `CameraParams`, removing the `1e-308` JS `f64` limit and `1e-38` WGSL `f32` limit.
- Screen-space pan deltas are tracked relative to current pixel spacing and folded into the arbitrary-precision anchor in Rust.

## 4. Rust Arbitrary-Precision Core (`rust-math`)

The previous `bigdecimal` backend (base-10, hardcoded `.with_prec(100)`, per-op heap allocations) is replaced with a **dynamic-precision binary fixed-point** engine:

- **Fixed-Point Format (`Q32.N`):** Because non-escaped Mandelbrot/Julia orbits satisfy $|Z_n| < 16$ (supporting escape radii up to $R = 16$, $R^2 = 256$ for smooth coloring), signed fixed-point binary limbs (`u32` slices of length `total_limbs = frac_limbs + 1`, where `limbs[frac_limbs]` is the 32-bit integer limb) with $N = 32 \cdot \text{frac\_limbs} \ge \lceil -\log_2(\text{zoom}) + 64 \rceil$ scale dynamically to the exact zoom depth.
- **Zero Inner-Loop Allocations & Scratch Contract:** Callers of `Fixed::mul_into` allocate a reusable `Vec<u32>` once per orbit/search via `Fixed::mul_scratch_len(total_limbs)` (`2 * total_limbs` below the Karatsuba cutoff; `2 * total_limbs + karatsuba_work_len(total_limbs) <= 6 * total_limbs` above it) and reuse it across every iteration with zero heap allocations.
- **Multiplication:** Schoolbook $O(n^2)$ below `KARATSUBA_THRESHOLD = 24` `u32` limbs (768 bits / ~230 decimal digits); recursive zero-allocation Karatsuba $O(n^{\log_2 3})$ at and above `24` limbs (`1e-300`..`1e-1000+`), partitioning the caller's `scratch` slice across recursion levels and handling odd splits (`lo = n / 2`, `hi = n - lo`) plus `(a_lo + a_hi)` / `(b_lo + b_hi)` carry bits via conditional limb-adds so results are bit-for-bit identical to schoolbook multiplication.

## 5. Single-Reference Inline Zhuoran Rebasing

Multi-reference trees, GPU→CPU `GlitchRecord` readbacks, K-means clustering, and `REBASING_WAIT` stalls are eliminated. Every pixel heals itself inline inside the WGSL compute loop:

### 5.1 Mandelbrot ($z_0 = 0$, varying $c$)

- Compute **one** reference orbit $Z_0 = 0, Z_{n+1} = Z_n^2 + C$ in Rust.
- **Smart Reference Selection:** When zoomed into deep perturbation range (`zoom.exp <= -17`) and the viewport center escapes below `max_iter`, `rust-math` probes an inner-to-outer 5×5 dyadic NDC grid using fast $O(1)$ `ComplexExp` perturbation + inline rebasing (early-exiting on the first non-escaping point). If a deeper/bounded reference is found, it computes the exact `Fixed` orbit at that offset, widens BLA's `max_dc`, and returns `refOffsetX/Y: FloatExp`. `viewportStore` keeps `refOffset` separate from user `panOffset`, and `mathContextAdapter` folds `panOffset - refOffset` into `CameraParams` with zero shader changes.
- **Rotation-Safe & Exponential Map `max_dc` Bounds (`rust-math/src/orbit.rs`):**
  - **Planar (Roll-Safe):** Under arbitrary 2D viewport roll, every pixel lies within distance $\text{hypot}(\text{aspect} \cdot \text{zoom}, \text{zoom})$ of the viewport center. `compute_max_dc_for_offset` therefore bounds $|\Delta c|_{\max} = |\text{ref\_offset}| + \text{hypot}(\text{aspect} \cdot \text{zoom}, \text{zoom})$ in `FloatExp` arithmetic so rotating the viewport never invalidates the cached BLA table.
  - **Exponential Map Pole Lock & Strip Sizing:** When `is_expmap == true`, Smart Reference Selection is bypassed so the reference orbit stays locked to the exact log-polar pole (`ref_offset = (0, 0)`), and `compute_max_dc_expmap(zoom, aspect)` sizes $|\Delta c|_{\max} = |\text{zoom}| \cdot e^{\pi \cdot \text{aspect}}$ via `exp2` decomposition (`u_nat / ln(2) = floor + frac`) so the full log-polar strip is covered without `f64` overflow or underflow even at $10^{-1000}+$. `OrbitLruCache` keys planar and Exponential Map orbits separately and validates cached entries against the matching `max_dc` bound.
- Per-pixel perturbation step: $\Delta z_{n+1} = 2 Z_n \Delta z_n + \Delta z_n^2 + \Delta c$.
- **Inline Rebase Condition:** After stepping, let $z = Z_n + \Delta z_n$. If $|z|^2 < |\Delta z_n|^2$ (or $n = N_{\text{ref}}$):
  $$\Delta z \leftarrow z, \quad n \leftarrow 0$$
  Because $Z_0 = 0$, $Z_0 + \Delta z_{\text{new}} = z$ is an exact identity.

### 5.2 Julia ($c = C$ fixed, varying $z_0$)

- Compute **at most two** orbits up front in Rust:
  1. Primary reference orbit $Z$: $Z_0 = Z_{\text{ref}}, Z_{n+1} = Z_n^2 + C$.
  2. Critical orbit $W$: $W_0 = 0, W_{n+1} = W_n^2 + C$.
- Per-pixel perturbation step has $\Delta c = 0$: $\Delta z_{n+1} = 2 Z_n \Delta z_n + \Delta z_n^2$.
- **Inline Rebase Condition:** Track a single flag `on_critical`:
  - While `!on_critical`: step against $Z$; if $|Z_n + \Delta z|^2 < |\Delta z|^2$ or $n = N_Z$, set $\Delta z \leftarrow Z_n + \Delta z$, `on_critical = true`, $n \leftarrow 0$.
  - While `on_critical`: step against $W$; if $|W_n + \Delta z|^2 < |\Delta z|^2$ or $n = N_W$, set $\Delta z \leftarrow W_n + \Delta z$, $n \leftarrow 0$.

### 5.3 Distance Estimation (DE) & Derivatives

- Track running derivative $d_n$ in `ComplexExp`:
  - Mandelbrot: $d_{n+1} = 2 (Z_n + \Delta z_n) d_n + 1$, $d_0 = 0$.
  - Julia: $d_{n+1} = 2 (Z_n + \Delta z_n) d_n$, $d_0 = 1$.
- Because $d_n$ depends only on the true orbit value $z_n = Z_n + \Delta z_n$, **rebasing does not disturb $d_n$**.

## 6. Linear Bilinear Approximation (BLA)

SA and BTA are replaced with a single linear BLA binary tree built in $O(N)$ time in Rust alongside the reference orbit:

- Each BLA node represents a skip of $l$ iterations from reference index $n$:
  $$\Delta z_{n+l} \approx A \Delta z_n + B \Delta c \quad (\text{with } B = 0 \text{ for Julia})$$
  valid whenever $|\Delta z_n|^2 < R^2$.
- **Leaf ($l = 1$):** $A = 2 Z_n$, $B = 1$ (Mandelbrot) or $0$ (Julia), $R = \epsilon |Z_n|$ (scaled by machine epsilon so the nonlinear $\Delta z^2$ error is negligible).
- **Merge ($x$ followed by $y$):**
  $$A_{xy} = A_y A_x, \quad B_{xy} = A_y B_x + B_y, \quad R_{xy} = \min\!\left(R_x,\; \max\!\left(0, \frac{R_y - |B_x||\Delta c|_{\max}}{|A_x|}\right)\right)$$
- **Derivative Update Across BLA Skip:**
  - Mandelbrot: $d_{n+l} = A \cdot d_n + B$
  - Julia: $d_{n+l} = A \cdot d_n$
- **Zero Silent Overshoot & `bla_max_dc` Guard:** A pixel only takes a BLA skip when $|\Delta z|^2 < R^2$, $n + l \le N_{\text{ref}}$, $\text{iter} + l \le \text{maxIter}$, and (for Mandelbrot when `bla_max_dc_m > 0`) $|\Delta c| \le |\Delta c|_{\max}$ (`CameraParams.bla_max_dc_{m,exp}`). Gating Mandelbrot BLA skips on $|\Delta c| \le |\Delta c|_{\max}$ guarantees that interactive panning before a reference rebase never applies a BLA table outside the $|\Delta c|_{\max}$ bound used to merge its validity radii. In Tier 2 (`perturbation_f32.wgsl`), BLA skips additionally require `node.a_exp < 70 && node.a_exp > -40 && node.b_exp < 110` so `a * der` never overflows `FLT_MAX` and contracting cycles never underflow `a * dz`.
- **Periodic Cycle-Doubling BLA Ladder:** When a reference orbit terminates in a non-zero limit cycle (`cycle_period > 0` and $Z_i \neq 0$ for all $i \in [\text{cycle\_start}, \text{cycle\_start} + p)$, e.g. repelling Julia fixed points or Misiurewicz points), `build_bla_table` composes one full cycle traversal $M_0$ ($p$ steps) and repeatedly squares $M_k = \text{merge}(M_{k-1}, M_{k-1})$ ($p \cdot 2^k$ steps, up to `MAX_BLA_LEVELS` and `max_iter`). The resulting $O(\log \text{maxIter})$ ladder is appended to `primary_bla` / `critical_bla` with its offset and level count packed into `bla_offsets` (`BLA_OFFSETS_WORDS` in `schema/MemoryLayout.json`). When `ref_iter == active_cycle_start`, both `perturbation_exp.wgsl` and `perturbation_f32.wgsl` (and Rust Layer 2) scan the cycle ladder first, skipping $p \cdot 2^k$ iterations in $O(1)$ while keeping `ref_iter` invariant at `active_cycle_start`. Cycles containing $Z_i = 0$ (superattracting nuclei) intentionally emit 0 cycle-ladder levels.

## 7. Reference-Orbit Periodicity, GPU Cycle Wrapping & Interior Early-Out

When the reference orbit lands inside a hyperbolic component (a minibrot interior or attracting Julia Fatou component), iterating the arbitrary-precision `Fixed` orbit to `maxIter` is redundant once the orbit converges to a limit cycle of period $p$:

- **Brent's Limit-Cycle Detection (`rust-math/src/orbit.rs`):** Inside `compute_reference_orbit`, a fast `f64` pre-filter followed by an exact `Fixed` tolerance check (`|Z_n - Z_m| <= 2^(-32 * frac_limbs + 16)`, strictly tighter than perturbation precision so near-misses at $10^{-100}+$ never false-trigger) detects when $Z_n$ repeats $Z_m$. The loop halts immediately so `points.len() == cycle_start + cycle_period`, recording `cycle_start` and `cycle_period` (`0` if non-periodic) on `ReferenceOrbit`.
- **Banach Contraction Interior Trap (`rust-math/src/bla.rs`):** `compute_interior_trap` derives a provably forward-invariant contraction ball `InteriorTrap { r_sq, max_dc_sq }` at `ref_iter == cycle_start` covering both cycle classes without collapsing on mixed interior+boundary viewports:
  1. **Non-zero attracting cycles** ($Z_i \neq 0$ for all $i \in [\text{cycle\_start}, \text{cycle\_start} + p)$): composes the pure-$A$ linear cycle $(A_{\text{cycle}}, B_{\text{cycle}}, R_{\text{pure}})$ while tracking intermediate $\Delta c$ sensitivity $\max_k(|B_{0..k}| / R_k)$. When $|A_{\text{cycle}}| < 0.9$ and $R_{\text{pure}} > 0$, sets $R_{\text{trap}} = 0.5 R_{\text{pure}}$ and solves $\Delta c_{\max}$ so the entire cycle stays strictly inside the linear region and contracts back into $|\Delta z| < R_{\text{trap}}$.
  2. **Superattracting cycles containing $Z_k = 0$** (e.g. Mandelbrot minibrot nuclei with `cycle_start == 0`, $Z_0 = 0$, $A_0 = 0$): composes the linear BLA over the $p - 1$ non-zero steps $[1, p)$ and analytically bounds the exact quadratic step $\Delta z_1 = \Delta z_0^2 + \Delta c$ so $|\Delta z_0| < R_0$ and $|\Delta c| \le \Delta c_{\max}$ is strictly forward-invariant.
- **GPU Cycle Wrapping & Interior Early-Out (`CameraParams` + WGSL):** `CameraParams` carries the 8 periodicity & trap fields (`primary_cycle_start`, `primary_cycle_period`, `primary_trap_r_sq_{m,exp}`, `primary_trap_dc_sq_{m,exp}`, `critical_cycle_start`, `critical_cycle_period`) via `schema/MemoryLayout.json`.
  - **Interior Trap Before BLA:** At the top of the WGSL loop (before the BLA fast-path), when `(!is_julia || !on_critical) && ref_iter == primary_cycle_start`, pixels satisfying $|\Delta z| < R_{\text{trap}}$ and (`is_julia` or $|\Delta c| \le \Delta c_{\max}$) immediately finalize as interior (`max_iter`) and write the completed checkpoint. Tier 2 (`perturbation_f32.wgsl`) compares unsquared $L_\infty$ bounds (`fe_sqrt_to_f32`) rather than `dot(dz, dz)` so `f32` squaring underflow below $10^{-19}$ can never cause false positives.
  - **Cycle Wrapping:** Whenever `active_cycle_period > 0u`, the end-of-orbit rebase trigger (`ref_iter + 1u >= active_len`) is suppressed (while keeping $|z_{\text{full}}|^2 < |\Delta z|^2$ Zhuoran rebasing active for escaping pixels), BLA skips may reach `ref_iter + steps <= active_len`, and both BLA skips and single steps wrap `ref_iter >= active_len` back to `active_cycle_start`.
  - **Exponent Floor Guard:** Both `rust-math/src/float_exp.rs` and `src/engine/shaders/math/complex_exp.wgsl` flush `FloatExp`/`ComplexExp` products below `MIN_FINITE_EXP = -500_000_000` to zero, preventing `i32` exponent wraparound on superattracting quadratic convergence when the trap is disabled.

## 8. Arbitrary-Precision Minibrot Nucleus Finder

To snap dead-center onto a minibrot nucleus at arbitrary zoom depth (`rust-math/src/nucleus.rs`), Apeiron combines ball-arithmetic period detection with a hybrid `Fixed` + `FloatExp64` Newton solver:

- **Ball-Arithmetic Period Detection:** Starting from $z_0 = 0$, $r_0 = 0$, and viewport search radius $R = \text{zoom} \cdot \max(\text{aspect}, 1)$, iterate $r_n = r_{n-1}(2|z_{n-1}| + r_{n-1}) + R$ in `FloatExp` alongside exact $z_n = z_{n-1}^2 + c$ in `Fixed`. Any iteration $n \le \text{maxIter}$ where $|z_n| < r_n$ (before $|z_n| > 4$ or $r_n > 4$) is recorded as a candidate period (capped to keep worst-case search bounded).
- **Hybrid `Fixed` + `ComplexExp64` Newton Iteration:** Because $|dz_p/dc| \sim 1/\text{zoom}$ can reach $10^{+1000}$ and overflow both `f64` and `Fixed`'s 32-bit integer limb, the orbit $z_p(c)$ is evaluated in arbitrary-precision `Fixed` while the derivative $dz_{n+1}/dc = 2 z_n (dz_n/dc) + 1$ and Newton step $\Delta c = z_p / (dz_p/dc)$ are computed in 64-bit extended-exponent `ComplexExp64` (extracted from `Fixed::to_f64_exp` across up to 3 limbs for full 53-bit quadratic convergence).
- **Guards & Primitive Period Verification:** Each converged root must remain within $2R$ of the starting viewport center and pass primitive-period verification (rejecting proper divisors $d \mid p$ where $|z_d(c) / (dz_d/dc)|$ already vanishes to fixed-point precision, so multiples such as $P = 4$ on a $P = 2$ nucleus are rejected without falsely rejecting deep period-doubling satellites).

## 9. Three-Layer Deterministic Verification Architecture

Because inline rebasing makes deep zoom a pure GPU function `(RefOrbit, BLATable, CameraParams) -> GBuffer`, correctness is verified deterministically without browser mocks:

1. **Layer 1 — Rust Arbitrary-Precision Oracle (`cargo test`):**
   - A curated suite of hard deep-zoom viewports (minibrot edges, escaping references, Julia critical spirals) at $10^{-15}$, $10^{-40}$, $10^{-100}$, and $10^{-500}$.
   - Computes exact ground-truth `(iter, de)` grids (e.g., 16×16 / 32×32) directly in arbitrary precision.
2. **Layer 2 — Rust CPU Mirror of the GPU Kernel (`cargo test`):**
   - A 1:1 Rust mirror of the WGSL `f32`/`ComplexExp` perturbation + inline rebasing + BLA loop.
   - Asserted pixel-for-pixel against Layer 1, providing instant per-iteration traces if any pixel diverges.
3. **Layer 3 — Headless Deno WebGPU Differential Tests (`npm run test:engine`):**
   - Feeds Rust-generated `(RefOrbit, BLATable)` directly into the real WGSL compute shader via `PassManager`.
   - Verifies **Oracle vs. GPU (BLA off)** and **GPU (BLA off) vs. GPU (BLA on)** pixel-for-pixel, reporting the exact worst-diverging `(x, y)` coordinate on failure.
