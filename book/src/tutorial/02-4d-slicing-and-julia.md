# 2. 4D Slicing & Julia Sets

The Mandelbrot set and every Julia set live inside the same four-dimensional space $(z_r, z_i, c_r, c_i) \in \mathbb{C}^2$:

- **Mandelbrot plane (`sliceAngle = 0°`)**: Fixes $z_0 = (z_r, z_i)$ and varies $c$ across the screen.
- **Julia plane (`sliceAngle = 90°` / $\pi/2$)**: Fixes $c = (c_r, c_i)$ and varies $z_0$ across the screen.
- **Oblique 4D slices (`0° < sliceAngle < 90°`)**: Smoothly rotates the 2D viewing plane between $c$ and $z_0$, morphing the Mandelbrot set into the Julia set corresponding to the center point!

![Julia Spiral Vortex at 1e-35 for c = -0.8 + 0.156i](../assets/julia-spiral.png)

<a class="launch-link" href="https://jtdubs.github.io/apeiron/#eyJ2Ijp7ImF6ciI6Ii0wLjUyNzUwMzExODY0MzUzNDYxMDc4OTc0NjQwMjQ0NDkxNTMzNzU2Njc0NTk0NzgxMTcwODE2MDMzOTg3NTE5NzAwMzIwMzAxMTA5NzQ1MTM4NzE4OTIyNDA4NDE4NzIwOTcwMzYyODUyNzgxMTg0NDY0NzAyMTY1Njc2NzU1IiwiYXppIjoiMC4wNzU5MTIxNzgzNTIyODc4NjcwNzE4MTQxOTQ4MjYzNDgwNDYzNjY0MjIxOTQ4NDc5NzgwMjI1Mzk3MzI1OTM0NDkxODY4OTE1MDMwNzg5NTk5MDczMTgzODg1NTM2MjA4MzU3OTE1MjE3NzM2NzM1MDkyMzk0MDgxNDY5MCIsImFjciI6Ii0wLjgiLCJhY2kiOiIwLjE1NiIsImR6ciI6MCwiZHppIjowLCJkY3IiOjAsImRjaSI6MCwieiI6OS45OTk5OTk5OTk5OTk5MDFlLTM2LCJ6ZSI6WzAuODMwNzY3NDk3MzY1NTY0MiwtMTE2XSwic2EiOjEuNTcwNzk2MzI2Nzk0ODk2NiwiZSI6Mn0sInIiOnsicG4iOiJuZW9uIiwicm0iOiJhdXRvIiwiY20iOiJoaXN0b2dyYW0iLCJzbSI6IjNkLXRvcG9ncmFwaHkiLCJnZiI6MTAsImdzIjoxLCJjZiI6MTAsImN0IjowLjUsImNkIjoxLjUsImNwIjowLjIsImxhIjo0NSwibGUiOjQ1LCJkIjoxLCJzIjozMiwiaHMiOjAuMTIsImEiOjAuMn19">Open Julia Spiral Vortex (1e-35) in Apeiron →</a>

## Try It Yourself

1. Start on the Mandelbrot boundary (for example, near a spiral arm in Seahorse Valley or Elephant Valley).
2. Hold **`Shift`** (or middle-click) and **drag horizontally** across the canvas. Watch the Mandelbrot set twist smoothly through 4D space into the corresponding Julia set!
3. You can also explore higher-degree Multibrot sets ($z^d + c$) using the **Exponent** control in the Settings panel.

> **Note on Deep Zoom:** Below `1e-12`, Apeiron switches to its arbitrary-depth quadratic perturbation engine, which supports pure Mandelbrot (`0°`) and pure Julia (`90°`) planes at exponent `2.0`. Oblique 4D slices and variable exponents remain freely available above `1e-12`.

Next: [3. Coloring, Histogram Normalization & 3D Lighting](03-coloring-and-lighting.md).
