# Controls Cheat Sheet

## Canvas Navigation

| Action | Mouse / Trackpad | Touch |
| :--- | :--- | :--- |
| **Pan** | Left-click + drag | 1-finger drag |
| **Zoom in / out (at cursor)** | Scroll wheel / trackpad pinch | 2-finger pinch |
| **Box-Zoom** | `Shift` + left-drag (or press `B` / toolbar toggle) | Box-Zoom toolbar toggle + drag |
| **4D Slice Rotation** | Middle-click + horizontal drag | Slice Angle control in Settings |
| **4D Slice Rotation (alt)** | `Alt` / `Ctrl` + left-drag | — |

## HUD Actions

- **Box-Zoom (`B`)**: Drag an aspect-locked rectangle to jump directly into a target region without repeated scrolling.
- **Find Minibrot Nucleus**: In Mandelbrot (`z² + c`) C-Plane mode, runs arbitrary-precision Newton's method in Rust/WASM to snap dead-center onto the nearest minibrot nucleus and display its period (`Nucleus P=…`).
- **Bookmarks**: Open the curated deep-zoom gallery (`Classic Mandelbrot`, `Seahorse Valley 5e-14`, `Needle Misiurewicz 1e-45`, `Misiurewicz Tip 1e-100`, `Abyssal Antenna 1e-400`, `Julia Spiral Vortex 1e-35`, `Deep Julia Spiral 1e-100`).
- **Coordinate Readout**: Below `1e-12`, click to expand and copy full arbitrary-precision `anchorCr`, `anchorCi`, `anchorZr`, and `anchorZi` strings.
- **Copy Share URL**: Copies the full `#...` deep link to your clipboard.
- **Settings & Export**: Adjust palette, coloring mode, surface lighting, exponent, render mode, or open the **Export** tab to render deterministic high-resolution stills (**1080p**, **4K**, **8K**, or **Current Viewport** in **PNG** / **WebP**) with supersampling.
- **Telemetry**: Toggle the real-time frame-time and GPU pass analyzer.
