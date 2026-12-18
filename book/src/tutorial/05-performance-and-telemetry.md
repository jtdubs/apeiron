# 5. Adaptive Resolution & Telemetry

Deep-zoom fractals can easily require tens of thousands of iterations per pixel. To keep interaction smooth without sacrificing final image quality, Apeiron separates **interactive exploration** from **progressive refinement** via a finite state machine (`ProgressiveRenderScheduler`).

## How Adaptive Rendering Works

1. **Interactive Phase (`INTERACT`)**: While you pan or zoom, **Adaptive Dynamic Resolution Scaling (ADRS)** dynamically adjusts the internal render scale (`0.25×` to `1.0×`) to target 60 FPS without reallocating GPU textures.
2. **Convergence Phase (`CONVERGING`)**: The moment you release the mouse or stop scrolling, Apeiron steps back to `1.0×` native resolution and splits high-iteration workloads across frames using GPU execution checkpointing so the browser never freezes or hits GPU watchdog (TDR) limits.
3. **Supersampling Phase (`SUPERSAMPLING`)**: Once the base frame converges, Apeiron accumulates subpixel-jittered passes into the G-Buffer, producing crisp anti-aliased filaments.
4. **Idle (`IDLE`)**: When supersampling finishes, compute passes stop completely—using zero GPU power until you move again or tweak lighting/palettes (which only re-run the lightweight resolve pass).

## Using the Telemetry Drawer

Toggle the **Telemetry** button in the HUD to open the built-in GTKWave-style frame analyzer:
- **Frame Time (ms) & Overall FPS**: Track end-to-end pacing.
- **GPU Math Pass (ms)**: Measure compute-shader cost separately from UI/compositing.
- **Pause / Record**: Freeze the timeline to inspect individual frame spikes or state transitions (`INTERACT` → `CONVERGING` → `SUPERSAMPLING` → `IDLE`).

Want to understand the math powering all of this? Continue to [Deep-Zoom Math](../how-it-works/deep-zoom-math.md).
