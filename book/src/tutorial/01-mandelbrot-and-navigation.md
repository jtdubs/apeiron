# 1. Navigating the Mandelbrot Set & Share URLs

The Mandelbrot set is the collection of complex parameters $c$ for which the orbit

$$z_{n+1} = z_n^2 + c, \quad z_0 = 0$$

remains bounded as $n \to \infty$. Points inside the set are rendered in black; points outside escape to infinity and are colored by how smoothly and rapidly they escape.

![Classic Mandelbrot overview rendered with 3D topography](../assets/classic-mandelbrot.png)

<a class="launch-link" href="https://jtdubs.github.io/apeiron/#eyJ2Ijp7ImF6ciI6IjAuMCIsImF6aSI6IjAuMCIsImFjciI6Ii0wLjUiLCJhY2kiOiIwLjAiLCJkenIiOjAsImR6aSI6MCwiZGNyIjowLCJkY2kiOjAsInoiOjEuNSwiemUiOlswLjc1LDFdLCJzYSI6MCwiZSI6Mn0sInIiOnsicG4iOiJ3YXRlcm1lbG9uIiwicm0iOiJhdXRvIiwiY20iOiJpdGVyYXRpb24iLCJzbSI6IjNkLXRvcG9ncmFwaHkiLCJnZiI6MTAsImdzIjoxLCJjZiI6MTAsImN0IjowLjUsImNkIjoxLCJjcCI6MCwibGEiOjQ1LCJsZSI6NDUsImQiOjEsInMiOjMyLCJocyI6MC4xMiwiYSI6MC4yfX0=">Open Classic Mandelbrot in Apeiron →</a>

## Exploring & Zooming

1. **Aim with your cursor**: Hover over the pinch between the main cardioid and the period-2 bulb to the left (*Seahorse Valley*, around `c ≈ -0.7436 + 0.1318i`) and scroll in. Zooming is anchored to the point under your cursor. For rapid dives, hold `Shift` + drag (or press `B`) to use **Box-Zoom** and frame your target region directly.
2. **Watch progressive refinement**: While you drag or scroll, Apeiron drops render resolution dynamically so navigation stays fluid. As soon as you pause, it refines to native resolution and accumulates jittered supersamples to remove aliasing along fine filaments.
3. **Share or export your discovery**: Every time you pause, Apeiron updates the `#...` URL hash in your browser's address bar. Click **Copy Share URL** in the HUD to bookmark or share the exact coordinates, palette, and lighting, or open **Settings → Export** to render a deterministic **1080p / 4K / 8K** PNG or WebP still independent of your browser window size.

Next: [2. 4D Slicing & Julia Sets](02-4d-slicing-and-julia.md).
