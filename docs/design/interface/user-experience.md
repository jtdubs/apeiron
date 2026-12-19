# Apeiron UI/UX Design

The application prioritizes the visual beauty and exploration of fractals through a sleek,
minimalist aesthetic. The interface should feel more like an unobstructed viewport than a
traditional application dashboard.

## 1. Visual Hierarchy

- **Non-Overlapping Docked Top Bar & Viewport:** The primary Heads-Up Display (HUD) is a sleek,
  opaque dark bar docked flush above the WebGPU canvas (`flex-direction: column`). The canvas fills
  100% of the remaining viewport height, avoiding wasted fractal compute/fragment pixels behind the
  bar, eliminating compositor `backdrop-filter` blur overhead over the live WebGPU swapchain, and
  keeping the mathematical center aligned with the visual center of the unobstructed canvas.
- **Clean Fullscreen (Zen Mode):** Pressing `H` or clicking the fullscreen toggle hides the docked
  top bar (and any docked telemetry pane) so the WebGPU canvas expands to fill 100% of the window.
  A minimal, low-opacity restore button in the top-right corner (or `H` / `Esc`) returns to the
  docked layout.
- **Overlay Popovers:** Secondary panels (Settings/Export drawer, Find Landmark popover,
  Full-Precision coordinates, landmark status pill, and expanded mobile details) float over the
  canvas from the bottom edge of the docked bar so opening them never resizes the canvas or
  triggers G-buffer rebuilds.

## 2. Navigation & Interaction (Canvas)

Exploration must feel tactile, immediate, and firmly rooted in mouse/trackpad events:

- **Pan:** Click-and-drag anywhere on the canvas to laterally move the camera view seamlessly.
- **Zoom:** Use the mouse wheel or trackpad scroll to perform deep zoom operations. The zoom should
  dynamically center on the cursor's physical location, allowing the user to precisely target
  interesting regions.
- **Right-Click Landmark Targeting:** In pure Mandelbrot ($z^2 + c$) planar mode, right-clicking
  anywhere on the canvas opens a compact glassmorphic context menu clamped to the viewport bounds
  (without initiating panning or ADRS downscaling):
  - **Snap to Minibrot Nucleus:** Runs arbitrary-precision Newton targeting around the clicked
    complex coordinate (accounting for viewport aspect ratio and 2D roll) and snaps dead-center
    onto the nearest minibrot nucleus.
  - **Snap to Spiral Center (Misiurewicz):** Runs the arbitrary-precision pre-periodic solver
    around the clicked coordinate and snaps onto the nearest spiral center.
  - Dismisses cleanly on `Esc`, outside click, wheel scroll, or pointer drag, and works seamlessly
    in Zen Mode (`H`). Outside pure Mandelbrot planar mode (Julia, multibrot, oblique 4D slices,
    or Exponential Map), the native browser context menu is left untouched.
- **Find Landmark Popover & Shortcuts (`N` / `M`):** The crosshair icon in the docked top bar opens
  a compact **Find Landmark** popover offering center-of-view **Find Minibrot Nucleus** (`N`) and
  **Find Spiral Center (Misiurewicz)** (`M`) without adding any extra top-bar buttons. Global
  `N` and `M` shortcuts remain active in Zen Mode and respect editable inputs and modifier keys.
- **Landmark Status Pill & Dive-to-Minibrot:** Landmark searches surface a floating status pill in
  the HUD overlay tray (`Nucleus P=<p> · ~<size>`, `Spiral q=<q>, p=<p>`, or not-found feedback).
  When a converged minibrot's estimated framing zoom (`~4 × size`) is deeper than the current
  viewport zoom, the pill reveals a **Dive** button that refines the nucleus to target precision
  and jumps straight to a ~25% viewport framing while recording navigation history.
- **Reset:** A floating, easily accessible "Home" or "Reset View" button to instantly snap the
  camera back to its default unzoomed rendering state.

## 3. Control Panel

A slim, horizontal docked opaque Heads-Up Display (HUD) anchored along the top edge of the window
houses the controls without overlapping the fractal viewport.

### Initial Essential Controls

1. **4D View Plane Crossfader:**
   - A clean visual crossfader horizontally blending the screen's mapping between the Mandelbrot
     (C-Plane) and Julia (Z-Plane) perspectives without exposing raw trigonometry.
2. **Coordinate Readouts (Rectangular / Polar):**
   - Consolidated panel for exploring 4D anchors/lock points.
   - A toggleable system allowing viewing of coordinates in standard Rectangular ($x + yi$) form or
     fluid Polar ($r, \theta$) vectors based on numerical preference.
3. **Exponent Operator ($n$):**
   - An input for the exponent $n$, potentially letting users morph between $z^2$, $z^3$, etc.
4. **Theming:**
   - A dropdown or palette selector for configurable color spectrums, exposing several highly
     attractive curated presets.
5. **Color Rendering Modes:**
   - A dropdown to alternate between Smooth (continuous gradients), Banded (stepped color bands),
     Histogram (pixel density coloring), and Stripe Average (Triangle Inequality Average) rendering
     strategies.
6. **Interior Shading:**
   - A dropdown controlling the coloring of bounded components (Black, Grayscale Periodicity, Themed
     Distance, or Stripe Average) driven by the distance estimation cycle multiplier.

## 4. Responsive Design & Mobile

- **Grid/Flexbox First:** UI components should preferentially leverage `display: grid` or
  `display: flex`. Avoid relying excessively on the `order` property or arbitrary React conditional
  renders for fundamental layout shifts.
- **Fluid Layouts:** Utilize modern CSS techniques like `clamp()`, `min()`, and `max()` to allow
  scaling cleanly down to restricted mobile viewports rather than brittle, rigid media queries.
- **Standardized State Reconciliation:** For mobile expanding menus, toggles, or slider components, utilize standard React state and `Zustand` selector subscriptions. By scoping the reactive subscriptions to the smallest possible leaf component, we leverage React's reconciliation safely for the UI layer without injecting overhead into the core WebGPU rendering cycle.
