# 3. Coloring, Histogram Normalization & 3D Lighting

Apeiron uses a **deferred G-Buffer pipeline**: the compute pass stores smooth escape iteration, exterior distance estimate (DE), and surface normal direction per pixel, and the resolve pass turns that raw math data into color and lighting instantaneously—so changing palettes, coloring modes, or light angles never recomputes the fractal.

![Seahorse Valley at 5e-14 with histogram coloring and 3D distance-estimation topography](../assets/coloring-histogram.png)

<a class="launch-link" href="https://jtdubs.github.io/apeiron/#eyJ2Ijp7ImF6ciI6IjAuMCIsImF6aSI6IjAuMCIsImFjciI6Ii0wLjc0MzY0Mzg4NzAzNzE1ODcwNDc1MjE5MTUwNjExNDc3NCIsImFjaSI6IjAuMTMxODI1OTA0MjA1MzExOTcwNDkzMTMyMDU2Mzg1MTM5IiwiZHpyIjowLCJkemkiOjAsImRjciI6MCwiZGNpIjowLCJ6Ijo0Ljk5OTk5OTk5OTk5OTk4ZS0xNCwiemUiOlswLjg3OTYwOTMwMjIyMDc5NjUsLTQ0XSwic2EiOjAsImUiOjJ9LCJyIjp7InBuIjoiZmllcnkiLCJybSI6ImF1dG8iLCJjbSI6Imhpc3RvZ3JhbSIsInNtIjoiM2QtdG9wb2dyYXBoeSIsImdmIjoxMCwiZ3MiOjEsImNmIjoxMCwiY3QiOjAuNSwiY2QiOjEuNCwiY3AiOjAuMTUsImxhIjo0NSwibGUiOjQ1LCJkIjoxLCJzIjozMiwiaHMiOjAuMTQsImEiOjAuMn19">Open Histogram + 3D Topography View in Apeiron →</a>

## Coloring Modes

- **`iteration`** — Smooth continuous escape-time coloring using cosine palettes. Great for shallow views.
- **`histogram` (Recommended for deep zooms)** — Runs a fast GPU compute histogram and Cumulative Distribution Function (CDF) pass over the active viewport before shading. Even if every visible pixel falls in a narrow band like iterations `20,000..20,500`, histogram normalization stretches the full palette smoothly across the visible detail, eliminating washed-out gradients and Moiré banding.
- **`stripe`** — Triangle Inequality Average (TIA) stripe coloring, adding organic radial filaments along escape trajectories.
- **`banded`** — Crisp quantized iteration bands for analytical inspection.

## Surface & Lighting Modes

- **`3d-topography`** — Uses the analytical exterior distance-estimation gradient as a 3D surface normal with configurable azimuth, elevation, diffuse, specular shininess, and height scale.
- **`soft-glow`** — Highlights fine filaments near the fractal boundary with a distance-based glow falloff.
- **`contours`** — Draws topographic equipotential contour rings along the distance field.
- **`off`** — Pure flat 2D palette coloring.

Next: [4. Going Beyond 1e-12: Deep Zoom & Bookmarks](04-deep-zoom.md).
