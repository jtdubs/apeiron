import React, { useEffect, useRef } from 'react';
import { initEngine } from '../../engine/initEngine';
import type { ApeironEngine } from '../../engine/initEngine';
// Import removed

import mathAccumWgsl from '../../engine/generated/core_compute.bundled.wgsl?raw';
import resolvePresentWgsl from '../../engine/generated/core_render.bundled.wgsl?raw';
import histogramComputeWgsl from '../../engine/generated/histogram.bundled.wgsl?raw';
import { DEEP_ZOOM_PERTURB_THRESHOLD, isPurePlane, viewportStore } from '../stores/viewportStore';
import { renderStore } from '../stores/renderStore';
import { RenderOrchestrator } from '../../engine/RenderOrchestrator';
import { DeepZoomOrchestrator } from '../../engine/DeepZoomOrchestrator';

import { TelemetryRegistry } from '../../engine/debug/TelemetryRegistry';
import { floatExpCompare } from '../../util/floatExp';

export const ApeironViewport: React.FC = () => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const engineRef = useRef<ApeironEngine | null>(null);
  const requestRef = useRef<number | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    let isMounted = true;
    const activePointers = new Map<number, { x: number; y: number }>();
    let isMiddleMouseDragging = false;
    let lastCentroid = { x: 0, y: 0 };
    let lastDistance = 0;
    let wheelTimeoutId: number | null = null;
    let cssWidth = window.innerWidth;
    let cssHeight = window.innerHeight;
    let canvasSizeVersion = 0;

    // Set canvas to full native resolution immediately on mount.
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.max(1, Math.floor(cssWidth * dpr));
    canvas.height = Math.max(1, Math.floor(cssHeight * dpr));

    const getPointersMetrics = () => {
      if (activePointers.size === 0) return null;
      let cx = 0;
      let cy = 0;
      for (const p of activePointers.values()) {
        cx += p.x;
        cy += p.y;
      }
      cx /= activePointers.size;
      cy /= activePointers.size;

      let distance = 0;
      if (activePointers.size === 2) {
        const pts = Array.from(activePointers.values());
        distance = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      }
      return { cx, cy, distance };
    };

    const onPointerDown = (e: PointerEvent) => {
      activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      const metrics = getPointersMetrics();
      if (metrics) {
        lastCentroid = { x: metrics.cx, y: metrics.cy };
        lastDistance = metrics.distance;
      }
      if (e.pointerType === 'mouse' && (e.button === 1 || e.shiftKey || e.altKey || e.ctrlKey)) {
        isMiddleMouseDragging = true;
      }
      viewportStore.getState().setInteractionState('INTERACT_SAFE');
      canvas.setPointerCapture(e.pointerId);
    };

    const onPointerMove = (e: PointerEvent) => {
      if (!activePointers.has(e.pointerId)) return;
      activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

      const metrics = getPointersMetrics();
      if (!metrics) return;

      const dx = metrics.cx - lastCentroid.x;
      const dy = metrics.cy - lastCentroid.y;

      const rect = canvas.getBoundingClientRect();

      if (activePointers.size === 2) {
        const distDelta = metrics.distance - lastDistance;
        const zoomFactor = Math.pow(0.995, distDelta);

        const ndcX = ((metrics.cx - rect.left) / rect.width) * 2.0 - 1.0;
        const ndcY = -(((metrics.cy - rect.top) / rect.height) * 2.0 - 1.0);
        const aspect = rect.width / rect.height;

        const ndcDx = ndcX * aspect * (1.0 - zoomFactor);
        const ndcDy = ndcY * (1.0 - zoomFactor);

        viewportStore.getState().panAndZoom(ndcDx, ndcDy, zoomFactor, 0.0);
      } else if (isMiddleMouseDragging) {
        const sliceAngleDelta = (dx / rect.width) * Math.PI;
        viewportStore.getState().panAndZoom(0, 0, 1.0, sliceAngleDelta);
      } else if (activePointers.size === 1) {
        const ndcDx = -2.0 * (dx / rect.width) * (rect.width / rect.height);
        const ndcDy = 2.0 * (dy / rect.height);
        viewportStore.getState().panAndZoom(ndcDx, ndcDy, 1.0, 0.0);
      }

      lastCentroid = { x: metrics.cx, y: metrics.cy };
      lastDistance = metrics.distance;
    };

    const onPointerUp = (e: PointerEvent) => {
      activePointers.delete(e.pointerId);
      const metrics = getPointersMetrics();
      if (metrics) {
        lastCentroid = { x: metrics.cx, y: metrics.cy };
        lastDistance = metrics.distance;
      }
      if (activePointers.size === 0) {
        viewportStore.getState().setInteractionState('STATIC');
      }
      if (e.pointerType === 'mouse') {
        isMiddleMouseDragging = false;
      }
      try {
        canvas.releasePointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
    };

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const deltaZoom = Math.pow(10, e.deltaY > 0 ? 0.1 : -0.1);

      const rect = canvas.getBoundingClientRect();
      const ndcX = ((e.clientX - rect.left) / rect.width) * 2.0 - 1.0;
      const ndcY = -(((e.clientY - rect.top) / rect.height) * 2.0 - 1.0);

      const aspect = rect.width / rect.height;
      const ndcDx = ndcX * aspect * (1.0 - deltaZoom);
      const ndcDy = ndcY * (1.0 - deltaZoom);

      viewportStore.getState().setInteractionState('INTERACT_SAFE');
      if (wheelTimeoutId) window.clearTimeout(wheelTimeoutId);
      wheelTimeoutId = window.setTimeout(() => {
        viewportStore.getState().setInteractionState('STATIC');
      }, 150);

      viewportStore.getState().panAndZoom(ndcDx, ndcDy, deltaZoom, 0.0);
    };

    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('pointermove', onPointerMove);
    canvas.addEventListener('pointerup', onPointerUp);
    canvas.addEventListener('pointercancel', onPointerUp);
    canvas.addEventListener('wheel', onWheel, { passive: false });

    const initialize = async () => {
      try {
        const compiledMathShader = mathAccumWgsl;

        const engine = await initEngine(
          canvas,
          compiledMathShader,
          resolvePresentWgsl,
          histogramComputeWgsl,
        );
        if (!isMounted) return;
        engineRef.current = engine;

        // Kick off immediately now that engineRef is ready (handles initial deep-zoom URLs).
        deepZoomOrchestrator.notifyStateChanged();

        // ── Render Orchestration Loop ───────────────────────────────────────
        const orchestrator = new RenderOrchestrator();
        let lastFrameTime = performance.now();

        const registry = TelemetryRegistry.getInstance();
        const devChannels = {
          frametime: registry.register({
            id: 'engine.frametime',
            label: 'Frame Time (ms)',
            group: 'System',
            type: 'analog',
            retention: 'latch',
            smoothingAlpha: 0.1,
          }),
          framerate: registry.register({
            id: 'engine.framerate',
            label: 'Overall FPS',
            group: 'System',
            type: 'analog',
            retention: 'latch',
            smoothingAlpha: 0.05,
          }),
          renderms: registry.register({
            id: 'webgpu.renderms',
            label: 'GPU Math Pass',
            group: 'WebGPU',
            type: 'analog',
            retention: 'lapse',
            smoothingAlpha: 0.1,
          }),
        };

        const loop = () => {
          if (!isMounted) return;

          const registry = TelemetryRegistry.getInstance();
          registry.beginFrame();

          const now = performance.now();
          const dt = Math.max(0.1, now - lastFrameTime); // prevent divide by zero
          lastFrameTime = now;

          devChannels.frametime.set(dt);
          devChannels.framerate.set(1000 / dt);

          const state = viewportStore.getState();
          const theme = renderStore.getState();

          const descriptor = orchestrator.tick(
            state,
            theme,
            engine.getMathPassMs(),
            engine.isIterationTargetMet(),
            canvas?.width ?? 1,
            canvas?.height ?? 1,
            canvasSizeVersion,
            engine.didLastFrameDispatch(),
          );

          if (!descriptor) {
            registry.commitFrame();
            requestRef.current = requestAnimationFrame(loop);
            return;
          }

          engine.renderFrame(descriptor);

          const ms = engine.getMathPassMs();
          if (ms !== -1) {
            devChannels.renderms.set(ms);
          }

          registry.commitFrame();
          requestRef.current = requestAnimationFrame(loop);
        };
        requestRef.current = requestAnimationFrame(loop);
      } catch (err) {
        console.error('Failed to initialize WebGPU engine:', err);
      }
    };

    let lastOrbitMaxIter = 0;
    let lastOrbitZoomExp = 0;

    const getLatestDeepOrbitRequest = () => {
      const s = viewportStore.getState();
      const r = renderStore.getState();
      if (s.exponent !== 2.0 || !isPurePlane(s.sliceAngle)) return null;
      const wantsPerturb =
        r.renderMode === 'perturbation' ||
        (r.renderMode === 'auto' && floatExpCompare(s.zoomExp, DEEP_ZOOM_PERTURB_THRESHOLD) < 0);
      if (!wantsPerturb) return null;

      const hasResidualPan = s.panOffsetX.mantissa !== 0 || s.panOffsetY.mantissa !== 0;
      const needsMoreIter = s.paletteMaxIter > lastOrbitMaxIter;
      const zoomShifted = Math.abs(s.zoomExp.exp - lastOrbitZoomExp) >= 4;

      if (
        !s.hasDeepOrbit ||
        (s.interactionState === 'STATIC' && (hasResidualPan || needsMoreIter || zoomShifted))
      ) {
        lastOrbitMaxIter = s.paletteMaxIter;
        lastOrbitZoomExp = s.zoomExp.exp;
        const aspect = cssHeight > 0 ? cssWidth / cssHeight : 1.0;
        const isJulia = Math.abs(s.sliceAngle - Math.PI / 2) < 1e-4;
        return {
          anchorCr: s.anchorCr,
          anchorCi: s.anchorCi,
          anchorZr: s.anchorZr,
          anchorZi: s.anchorZi,
          panOffsetX: s.panOffsetX,
          panOffsetY: s.panOffsetY,
          zoomExp: s.zoomExp,
          maxIter: s.paletteMaxIter,
          isJulia,
          aspect,
        };
      }
      return null;
    };

    const deepZoomOrchestrator = new DeepZoomOrchestrator(
      (res) => {
        if (!isMounted || !engineRef.current) return;
        engineRef.current.setDeepZoomOrbits(
          res.primaryOrbit,
          res.primaryLen,
          res.criticalOrbit,
          res.criticalLen,
          res.primaryBla,
          res.primaryBlaOffsets,
          res.criticalBla,
          res.criticalBlaOffsets,
        );
        viewportStore
          .getState()
          .applyDeepOrbitAnchor(
            res.newAnchorCr,
            res.newAnchorCi,
            res.newAnchorZr,
            res.newAnchorZi,
            res.appliedPanX,
            res.appliedPanY,
            res.refOffsetX,
            res.refOffsetY,
          );
      },
      getLatestDeepOrbitRequest,
      (busy) => {
        viewportStore.getState().setIsWorkerBusy(busy);
      },
    );

    const onStoreChange = () => deepZoomOrchestrator.notifyStateChanged();
    const unsubViewport = viewportStore.subscribe(onStoreChange);
    const unsubRender = renderStore.subscribe(onStoreChange);

    initialize();

    let resizeTimeoutId: number | null = null;

    const resizeObserver = new ResizeObserver((entries) => {
      if (!canvas) return;
      for (const entry of entries) {
        if (entry.target === canvas) {
          const rect = canvas.getBoundingClientRect();
          cssWidth = rect.width;
          cssHeight = rect.height;

          if (resizeTimeoutId) window.clearTimeout(resizeTimeoutId);

          resizeTimeoutId = window.setTimeout(() => {
            // Resize canvas to new native resolution and rebuild G-Buffers.
            const newDpr = window.devicePixelRatio || 1;
            canvas.width = Math.max(1, Math.floor(cssWidth * newDpr));
            canvas.height = Math.max(1, Math.floor(cssHeight * newDpr));
            engineRef.current?.resize();
            canvasSizeVersion++;
          }, 150);
        }
      }
    });

    resizeObserver.observe(canvas);

    return () => {
      isMounted = false;
      if (requestRef.current) {
        cancelAnimationFrame(requestRef.current);
      }
      if (wheelTimeoutId) window.clearTimeout(wheelTimeoutId);
      if (resizeTimeoutId) window.clearTimeout(resizeTimeoutId);

      unsubViewport();
      unsubRender();
      deepZoomOrchestrator.destroy();
      resizeObserver.disconnect();
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerup', onPointerUp);
      canvas.removeEventListener('pointercancel', onPointerUp);
      canvas.removeEventListener('wheel', onWheel);
    };
  }, []);

  return (
    <>
      <canvas
        ref={canvasRef}
        style={{
          width: '100%',
          height: '100%',
          display: 'block',
          touchAction: 'none',
        }}
      />
    </>
  );
};
