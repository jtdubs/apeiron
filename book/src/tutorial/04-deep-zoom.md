# 4. Going Beyond 1e-12: Deep Zoom & Bookmarks

Standard GPU `f32` arithmetic loses precision around `1e-6`, and even 64-bit `f64` bottoms out around `1e-13` (and underflows completely at `1e-308`). Apeiron's **Auto** render mode automatically escalates across four precision tiers as you zoom deeper:

| Math Tier Badge | Approximate Zoom Range | Engine Path |
| :--- | :--- | :--- |
| **`F32`** | `> 1e-5` | Native hardware `f32` GPU compute |
| **`DS`** | `1e-5` to `1e-12` | Double-Single (`DS`) emulated precision with Dekker's product |
| **`Perturb F32`** | `1e-12` to `1e-30` | Perturbation theory + BLA in native `f32` deltas with inline rebasing |
| **`Perturb Exp`** | `< 1e-30` (`1e-400+`) | Extended-exponent `ComplexExp` perturbation + BLA + Rust fixed-point reference orbits |

## Exploring Deep-Zoom Landmarks

Open the **Bookmarks** menu in the HUD to jump directly to verified deep-zoom coordinates, or try these live links:

### Needle Misiurewicz (`1e-45`)
A band-merging Misiurewicz star along the real antenna ($c^3 + 2c^2 + 2c + 2 = 0$), well past hardware `f32` underflow:

![Needle Misiurewicz star at 1e-45](../assets/deep-zoom-needle.png)

<a class="launch-link" href="https://jtdubs.github.io/apeiron/#eyJ2Ijp7ImF6ciI6IjAuMCIsImF6aSI6IjAuMCIsImFjciI6Ii0xLjU0MzY4OTAxMjY5MjA3NjM2MTU3MDg1NTk3MTgwMTc0Nzk4NjUyNTIwMzI5NzY1MDk4MzkzNTI0MDgwNDAzNzgzMTE2ODYiLCJhY2kiOiIwLjAiLCJkenIiOjAsImR6aSI6MCwiZGNyIjowLCJkY2kiOjAsInoiOjkuOTk5OTk5OTk5OTk5OTQ0ZS00NiwiemUiOlswLjcxMzYyMzg0NjM1Mjk3NTksLTE0OV0sInNhIjowLCJlIjoyfSwiciI6eyJwbiI6ImN5YmVycHVuayIsInJtIjoiYXV0byIsImNtIjoiaGlzdG9ncmFtIiwic20iOiJzb2Z0LWdsb3ciLCJnZiI6MTAsImdzIjoxLCJjZiI6MTAsImN0IjowLjUsImNkIjoxLjYsImNwIjowLjEsImxhIjo0NSwibGUiOjQ1LCJkIjoxLCJzIjozMiwiaHMiOjAuMSwiYSI6MC4yfX0=">Open Needle Misiurewicz (1e-45) in Apeiron →</a>

### Abyssal Antenna (`1e-400`)
Zoomed past JavaScript `Number` (`f64`) underflow (`1e-308`) at the exact real-axis tip $c = -2$:

![Abyssal Antenna tip at 1e-400](../assets/deep-zoom-abyssal.png)

<a class="launch-link" href="https://jtdubs.github.io/apeiron/#eyJ2Ijp7ImF6ciI6IjAuMCIsImF6aSI6IjAuMCIsImFjciI6Ii0yLjAiLCJhY2kiOiIwLjAiLCJkenIiOjAsImR6aSI6MCwiZGNyIjowLCJkY2kiOjAsInoiOjAsInplIjpbMC41ODU5MTQ0OTQ0MTk4MTA0LC0xMzI4XSwic2EiOjAsImUiOjJ9LCJyIjp7InBuIjoibWlkbmlnaHQiLCJybSI6ImF1dG8iLCJjbSI6Imhpc3RvZ3JhbSIsInNtIjoiM2QtdG9wb2dyYXBoeSIsImdmIjoxMCwiZ3MiOjEsImNmIjoxMCwiY3QiOjAuNSwiY2QiOjEuNSwiY3AiOjAuMDUsImxhIjo0NSwibGUiOjQ1LCJkIjoxLCJzIjozMiwiaHMiOjAuMTIsImEiOjAuMn19">Open Abyssal Antenna (1e-400) in Apeiron →</a>

## Minibrot Nucleus Finder & Full-Precision Coordinates

- **Minibrot Nucleus Finder**: When exploring deep spirals in Mandelbrot (`z² + c`) mode, click **Find Minibrot Nucleus** in the HUD to run arbitrary-precision Newton's method in Rust/WASM. Apeiron snaps dead-center onto the nearest minibrot nucleus and reports its exact cycle period (`Nucleus P=…`).
- **Full-Precision Coordinates**: Below `1e-12`, JavaScript's 15-digit floating-point numbers cannot represent your center coordinate. Click the coordinate readout in the HUD to expand and copy the full arbitrary-precision decimal strings (`anchorCr`, `anchorCi`, `anchorZr`, `anchorZi`) used by the Rust/WASM engine.

Next: [5. Adaptive Resolution & Telemetry](05-performance-and-telemetry.md).
