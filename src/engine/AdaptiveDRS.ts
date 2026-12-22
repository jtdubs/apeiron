export class AdaptiveDRSController {
  private renderScale: number;
  private recoveryFrames = 0;

  private readonly targetMs: number;
  private readonly minScale: number;
  private readonly maxScale: number;

  constructor(targetMs: number = 14.0, minScale: number = 0.125, maxScale: number = 1.0) {
    this.targetMs = targetMs;
    this.minScale = minScale;
    this.maxScale = maxScale;

    this.renderScale = this.maxScale;
  }

  reset(): void {
    this.renderScale = this.maxScale;
    this.recoveryFrames = 0;
  }

  getScale(): number {
    return this.renderScale;
  }

  /**
   * Adapts interactive `renderScale` based on measured GPU frame time (`gpuMs`).
   *
   * Load is shed exclusively via resolution scaling (down to `minScale`, default 0.125 = 1/64th
   * pixel count) rather than slashing `maxIter`, which would drop below the local escape floor in
   * deep/high-iteration regions (e.g. Feigenbaum point) and black out the viewport.
   */
  update(gpuMs: number): number {
    // If telemetry is unavailable, don't change state.
    if (gpuMs === -1) {
      return this.renderScale;
    }

    if (gpuMs > this.targetMs * 1.1) {
      // Shed load immediately via renderScale.
      // On severe spikes (> 2x targetMs), drop renderScale proportionally (pixel count scales
      // as scale^2) so heavy DS/mobile GPUs recover in 1-2 frames instead of stalling.
      if (this.renderScale > this.minScale) {
        const scaleStep =
          gpuMs > this.targetMs * 2.0
            ? Math.max(0.1, this.renderScale * (1.0 - Math.sqrt(this.targetMs / gpuMs)))
            : 0.1;
        this.renderScale = Math.max(this.minScale, this.renderScale - scaleStep);
      }
      this.recoveryFrames = 0;
    } else if (gpuMs < this.targetMs * 0.75) {
      this.recoveryFrames++;
      if (this.recoveryFrames >= 5) {
        if (this.renderScale < this.maxScale) {
          this.renderScale = Math.min(this.maxScale, this.renderScale + 0.1);
        }
        this.recoveryFrames = 0; // reset after stepping up
      }
    } else {
      // Within target ranges, maintain state.
      this.recoveryFrames = 0;
    }

    return this.renderScale;
  }
}
