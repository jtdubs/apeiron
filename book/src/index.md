# Welcome to Apeiron

**Boundless fractal exploration in the browser.**

Apeiron is a real-time deep-zoom fractal explorer that runs entirely client-side on your GPU. Zoom smoothly from the full Mandelbrot overview down past `1e-400`, slice continuously through 4D `(z, c)` space into Julia sets, sculpt surfaces with 3D distance-estimation lighting, and share any view with a single URL.

<a class="launch-link" href="https://jtdubs.github.io/apeiron/">Launch Apeiron in Your Browser →</a>

![Seahorse Valley at 5e-14 with histogram coloring and 3D topography](assets/coloring-histogram.png)

## What Makes Apeiron Different?

- **Boundless Depth**: Most browser fractal viewers break down into blocky pixels around `1e-6` (`f32`) or `1e-13` (`f64`). Apeiron automatically escalates through `f32`, Double-Single (`DS`), and arbitrary-depth `ComplexExp` perturbation theory with inline Zhuoran rebasing and Bilinear Approximation (BLA), reaching `1e-400` and beyond.
- **Interactive 4D Slicing**: Hold `Shift` (or middle-click) and drag horizontally to rotate smoothly between the Mandelbrot set (`0°`) and Julia sets (`90°`) through every intermediate 4D cross-section.
- **Band-Free Deep-Zoom Coloring**: GPU-accelerated Histogram / CDF normalization adapts the color palette to the exact iteration range visible on screen—no manual range tweaking required.
- **Zero Installation, Instant Sharing**: Everything runs locally in your browser via WebGPU and Rust/WASM. Every coordinate, palette, and lighting setting is encoded in the URL hash.

## Where to Start

- New to Apeiron? Check [Browser & WebGPU Requirements](getting-started/browser-support.md) and [Controls & First Exploration](getting-started/first-exploration.md).
- Want a guided tour with live deep links? Jump into [Tutorial 1: Navigating the Mandelbrot Set](tutorial/01-mandelbrot-and-navigation.md).
- Curious about the math and engine? Read [Deep-Zoom Math](how-it-works/deep-zoom-math.md) and [Architecture & Headless Verification](how-it-works/architecture.md).
