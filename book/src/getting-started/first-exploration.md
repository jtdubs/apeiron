# Controls & First Exploration

Open **[Apeiron](https://jtdubs.github.io/apeiron/)** in your browser. You will start at the classic Mandelbrot set overview (`c = -0.5 + 0i`, zoom `1.5`).

## Essential Controls

| Action | Mouse / Trackpad | Touch |
| :--- | :--- | :--- |
| **Pan** | Left-click + drag | One-finger drag |
| **Zoom (cursor-anchored)** | Scroll wheel / trackpad pinch | Two-finger pinch |
| **4D Slice Rotation (Mandelbrot ↔ Julia)** | Middle-click + horizontal drag, *or* `Shift` / `Alt` / `Ctrl` + drag | Slice Angle slider in Settings |

## Reading the HUD

- **Coordinate & Zoom Readout**: Displays your current center (`c` / `z`), zoom scale, and active **Math Tier** badge (`F32`, `DS`, `Perturb F32`, or `Perturb Exp`). Below `1e-12`, you can expand and copy full arbitrary-precision coordinates.
- **Bookmarks Gallery**: Jump directly to curated landmarks from `1.5` down to `1e-400` (both Mandelbrot and Julia).
- **Copy Share URL**: Copies the exact URL hash encoding your viewport, arbitrary-precision anchor, palette, coloring mode, and lighting.
- **Settings Panel**: Switch palettes, coloring modes (`iteration`, `stripe`, `banded`, `histogram`), surface lighting (`off`, `3d-topography`, `soft-glow`, `contours`), exponent, and render mode.
- **Telemetry Drawer**: Inspect real-time frame time, FPS, GPU math pass duration, and adaptive resolution scaling.

Ready for a guided tour? Continue to [1. Navigating the Mandelbrot Set & Share URLs](../tutorial/01-mandelbrot-and-navigation.md).
