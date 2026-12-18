# Deep-Zoom Math: ComplexExp, Rebasing & BLA

Standard WebGPU shaders only have 32-bit floats (`f32`), whose mantissa runs out of precision around `1e-6` and whose exponent underflows around `1e-38`. Even JavaScript's 64-bit `f64` loses precision around `1e-13` and underflows at `1e-308`. Here is how Apeiron reaches `1e-400` and beyond in real time.

## 1. Dynamic Binary Fixed-Point Reference Orbits (Rust/WASM)

Instead of evaluating every pixel at arbitrary precision, **perturbation theory** computes a single high-precision **reference orbit** $Z_n$ for a reference point $C$ on the CPU (inside our `rust-math` WebAssembly worker) using a dynamic binary fixed-point engine whose limb count scales automatically with zoom depth.

Each GPU pixel then tracks only its tiny offset $\Delta c$ from the reference point and iterates the perturbation delta $\Delta z_n$:

$$\Delta z_{n+1} = 2 Z_n \Delta z_n + \Delta z_n^2 + \Delta c$$

Because $\Delta z_n$ is tiny relative to $Z_n$, the GPU can evaluate millions of pixels in parallel using fast `f32` mantissas.

## 2. Smart Reference Selection (5×5 Viewport Probing)

If the viewport center escapes early, nearby deep pixels would need to rebase repeatedly. Before generating the full reference orbit, `rust-math` probes a 5×5 grid across the viewport and selects the **deepest-escaping** (or interior) candidate as the reference anchor, minimizing rebasing overhead across the frame.

## 3. Extended-Exponent Arithmetic (`ComplexExp`)

Below `1e-30`, $\Delta c$ and $\Delta z$ underflow `f32` (`~1e-38`). Apeiron represents deep-zoom deltas using **`ComplexExp`**: a pair of `f32` mantissas `(re, im)` sharing a single `i32` binary exponent (`2^exp`). This extends dynamic range beyond `10^-600,000,000` with minimal register pressure in WGSL.

## 4. Inline Zhuoran Rebasing

Perturbation loses accuracy whenever $|Z_n + \Delta z_n| < |\Delta z_n|$ (a "glitch" where the true orbit passes closer to the origin than the delta). Rather than halting the GPU and requesting new reference orbits from the CPU, Apeiron applies **Zhuoran's inline rebasing** right inside the WGSL loop:

1. Absorb the reference into the delta: $\Delta z \leftarrow Z_n + \Delta z_n$.
2. Reset the reference orbit index back to $n = 0$ (or the critical orbit for Julia sets).
3. Keep iterating seamlessly on the GPU with zero CPU round-trips.

## 5. Linear Bilinear Approximation (BLA)

Near deep minibrots, pixels often spend thousands of consecutive iterations following nearly linear paths. `rust-math` precomputes a hierarchical **Bilinear Approximation (BLA)** table of $(A, B, r)$ linear steps:

$$\Delta z_{n+l} \approx A \cdot \Delta z_n + B \cdot \Delta c \quad \text{whenever } |\Delta z_n| < r$$

In WGSL, each pixel leaps forward by powers-of-two steps (`2, 4, 8, ..., 2^k`) whenever its delta stays safely within the validity radius $r$, accelerating deep zooms by orders of magnitude.

For the full engineering specification, see [docs/design/engine/deep-zoom.md](https://github.com/jtdubs/apeiron/blob/main/docs/design/engine/deep-zoom.md).
