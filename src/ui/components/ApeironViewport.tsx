import React, { useEffect, useRef } from 'react';
import { initEngine } from '../../engine/initEngine';
import type { ApeironEngine } from '../../engine/initEngine';
import { readRuntimeCacheCapabilities, resolveLiveCacheLayers } from '../../engine/liveCacheBudget';
import { classifyWebGPUError } from '../../engine/webgpuSupport';

import mathAccumWgsl from '../../engine/generated/core_compute.bundled.wgsl?raw';
import resolvePresentWgsl from '../../engine/generated/core_render.bundled.wgsl?raw';
import histogramComputeWgsl from '../../engine/generated/histogram.bundled.wgsl?raw';
import {
  computeDiveTargetZoom,
  computeExpmapEffectiveZoom,
  DEEP_ZOOM_PERTURB_THRESHOLD,
  isPureMandelbrotPlane,
  isPurePlane,
  viewportStore,
} from '../stores/viewportStore';
import { renderStore } from '../stores/renderStore';
import { buildMathContext } from '../stores/mathContextAdapter';
import { RenderOrchestrator } from '../../engine/RenderOrchestrator';
import { DeepZoomOrchestrator } from '../../engine/DeepZoomOrchestrator';
import {
  engineBridge,
  type CaptureThumbnailOptions,
  type EngineBridgeHandlers,
  type ExportProgress,
  type ExportStillRequest,
  type LandmarkTargetNdc,
} from '../../engine/engineBridge';
import type { DeepZoomOrbitPayload } from '../../engine/PassManager';
import { isPerturbationMathMode, resolveEffectiveMathMode } from '../../engine/mathTier';

import { TelemetryRegistry } from '../../engine/debug/TelemetryRegistry';
import { FLOAT_EXP_ZERO, type FloatExp, floatExpCompare } from '../../util/floatExp';
import { buildExportFilename, encodeRgbaToBlob, triggerBlobDownload } from '../../util/imageEncode';
import { buildSerializedState } from '../../util/urlSync';
import {
  type BoxZoomRect,
  boxRectToViewportTransform,
  computeAspectLockedBox,
  getBoxZoomMinPx,
  meetsBoxZoomThreshold,
} from '../../util/boxZoom';
import {
  expMapDragToZoomAndRoll,
  normalizeRoll,
  rotateScreenNdcToWorld,
  screenNdcToComplexOffset,
} from '../../util/projection';
import { CanvasContextMenu, type CanvasContextMenuHandle } from './CanvasContextMenu';

const KEY_ROLL_SPEED_RAD_PER_SEC = (60 * Math.PI) / 180;
const KEY_ROLL_FINE_SPEED_RAD_PER_SEC = (15 * Math.PI) / 180;
const WHEEL_HISTORY_COALESCE_MS = 600;

export const ApeironViewport: React.FC = () => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const contextMenuRef = useRef<CanvasContextMenuHandle>(null);
  const engineRef = useRef<ApeironEngine | null>(null);
  const requestRef = useRef<number | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    let isMounted = true;
    const activePointers = new Map<number, { x: number; y: number }>();
    let isMiddleMouseDragging = false;
    let boxZoomActive = false;
    let boxZoomPointerId: number | null = null;
    let boxZoomPointerType = 'mouse';
    let boxZoomStartX = 0;
    let boxZoomStartY = 0;
    let boxZoomCurrentX = 0;
    let boxZoomCurrentY = 0;
    let boxZoomRect: BoxZoomRect | null = null;
    let lastCentroid = { x: 0, y: 0 };
    let lastDistance = 0;
    let lastAngle = 0;
    let pointerDidMutateViewport = false;
    let wheelTimeoutId: number | null = null;
    let wheelHistoryTimeoutId: number | null = null;
    const heldRollKeys = new Set<'q' | 'e'>();
    let rollShiftHeld = false;
    const initialRect = canvas.getBoundingClientRect();
    let cssWidth = initialRect.width > 0 ? initialRect.width : window.innerWidth;
    let cssHeight = initialRect.height > 0 ? initialRect.height : window.innerHeight;
    let canvasSizeVersion = 0;
    let lastLiveCacheMode = renderStore.getState().liveCacheMode;

    const syncLiveCacheLayers = (
      engine: ApeironEngine,
      width: number,
      height: number,
      isResize: boolean,
    ) => {
      const caps = readRuntimeCacheCapabilities(engine.device);
      const targetLayers = resolveLiveCacheLayers(
        renderStore.getState().liveCacheMode,
        width,
        height,
        caps,
      );
      const prevLayers = engine.getCacheLayers();
      if (isResize) {
        engine.resize(targetLayers);
        renderStore.getState().setResolvedLiveCacheLayers(engine.getCacheLayers());
        canvasSizeVersion++;
      } else if (targetLayers !== prevLayers) {
        engine.setCacheLayers(targetLayers);
        renderStore.getState().setResolvedLiveCacheLayers(engine.getCacheLayers());
        canvasSizeVersion++;
      } else {
        renderStore.getState().setResolvedLiveCacheLayers(prevLayers);
      }
    };

    // Set canvas to full native resolution immediately on mount.
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.max(1, Math.floor(cssWidth * dpr));
    canvas.height = Math.max(1, Math.floor(cssHeight * dpr));

    const syncCursor = () => {
      const s = viewportStore.getState();
      const desired =
        s.projectionMode !== 'expmap' && (boxZoomActive || s.interactionTool === 'box-zoom')
          ? 'crosshair'
          : '';
      if (canvas.style.cursor !== desired) {
        canvas.style.cursor = desired;
      }
    };
    syncCursor();

    const scheduleInteractionSettle = () => {
      viewportStore.getState().setInteractionState('INTERACT_SAFE');
      if (wheelTimeoutId !== null) window.clearTimeout(wheelTimeoutId);
      wheelTimeoutId = window.setTimeout(() => {
        wheelTimeoutId = null;
        if (heldRollKeys.size === 0 && activePointers.size === 0) {
          viewportStore.getState().setInteractionState('STATIC');
        }
      }, 150);
    };

    const scheduleWheelHistoryCommit = () => {
      if (wheelHistoryTimeoutId !== null) window.clearTimeout(wheelHistoryTimeoutId);
      wheelHistoryTimeoutId = window.setTimeout(() => {
        wheelHistoryTimeoutId = null;
        viewportStore.getState().recordNavigationSnapshot();
      }, WHEEL_HISTORY_COALESCE_MS);
    };

    const isEditableTarget = (target: EventTarget | null): boolean => {
      const el = target as HTMLElement | null;
      const tag = el?.tagName;
      return (
        tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || Boolean(el?.isContentEditable)
      );
    };

    const hideBoxOverlay = () => {
      const overlay = overlayRef.current;
      if (overlay) {
        overlay.style.display = 'none';
      }
    };

    const updateBoxOverlay = (box: BoxZoomRect, meetsThreshold: boolean) => {
      const overlay = overlayRef.current;
      if (!overlay) return;
      overlay.style.display = 'block';
      overlay.style.left = `${box.left}px`;
      overlay.style.top = `${box.top}px`;
      overlay.style.width = `${box.width}px`;
      overlay.style.height = `${box.height}px`;
      overlay.style.opacity = meetsThreshold ? '1' : '0.45';
    };

    const cancelBoxZoom = (releaseActivePointer = false) => {
      if (!boxZoomActive) return;
      const pid = boxZoomPointerId;
      boxZoomActive = false;
      boxZoomPointerId = null;
      boxZoomRect = null;
      hideBoxOverlay();
      if (releaseActivePointer && pid !== null) {
        activePointers.delete(pid);
        try {
          canvas.releasePointerCapture(pid);
        } catch {
          /* ignore */
        }
      }
      syncCursor();
    };

    const LONG_PRESS_DELAY_MS = 450;
    const LONG_PRESS_MOVE_TOLERANCE_PX = 8;
    let longPressTimerId: number | null = null;
    let longPressPointerId: number | null = null;
    let longPressStartX = 0;
    let longPressStartY = 0;
    let longPressTriggered = false;

    const clearLongPressTimer = () => {
      if (longPressTimerId !== null) {
        window.clearTimeout(longPressTimerId);
        longPressTimerId = null;
      }
      longPressPointerId = null;
    };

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
      let angle = 0;
      if (activePointers.size === 2) {
        const pts = Array.from(activePointers.values());
        const pdx = pts[1].x - pts[0].x;
        const pdy = pts[1].y - pts[0].y;
        distance = Math.hypot(pdx, pdy);
        angle = Math.atan2(pdy, pdx);
      }
      return { cx, cy, distance, angle };
    };

    const onPointerDown = (e: PointerEvent) => {
      if ((e.pointerType === 'mouse' || !e.pointerType) && e.button === 2) {
        return;
      }
      contextMenuRef.current?.close();

      activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      const metrics = getPointersMetrics();
      if (metrics) {
        lastCentroid = { x: metrics.cx, y: metrics.cy };
        lastDistance = metrics.distance;
        lastAngle = metrics.angle;
      }

      // Touching a second finger cancels any pending long-press or box-zoom
      // and hands off cleanly to 2-finger pinch-zoom.
      if (activePointers.size >= 2) {
        clearLongPressTimer();
      }
      if (boxZoomActive && activePointers.size >= 2) {
        cancelBoxZoom(false);
        viewportStore.getState().setInteractionState('INTERACT_SAFE');
        canvas.setPointerCapture(e.pointerId);
        return;
      }

      if (activePointers.size === 1) {
        pointerDidMutateViewport = false;
        longPressTriggered = false;
        clearLongPressTimer();
        const s = viewportStore.getState();
        const isExpmap = s.projectionMode === 'expmap';
        const isSliceRotate =
          e.pointerType === 'mouse' && (e.button === 1 || e.altKey || e.ctrlKey);
        const isShiftBoxZoom =
          !isExpmap &&
          e.pointerType === 'mouse' &&
          e.button === 0 &&
          e.shiftKey &&
          !e.altKey &&
          !e.ctrlKey;
        const isToolBoxZoom =
          !isExpmap &&
          s.interactionTool === 'box-zoom' &&
          (e.pointerType !== 'mouse' || (e.button === 0 && !e.altKey && !e.ctrlKey));

        if (!isSliceRotate && (isShiftBoxZoom || isToolBoxZoom)) {
          const rect = canvas.getBoundingClientRect();
          boxZoomActive = true;
          boxZoomPointerId = e.pointerId;
          boxZoomPointerType = e.pointerType || 'mouse';
          boxZoomStartX = e.clientX - rect.left;
          boxZoomStartY = e.clientY - rect.top;
          boxZoomCurrentX = boxZoomStartX;
          boxZoomCurrentY = boxZoomStartY;
          boxZoomRect = null;
          // Keep interactionState at STATIC so ADRS does not downscale while aiming.
          syncCursor();
          canvas.setPointerCapture(e.pointerId);
          return;
        }

        if (isSliceRotate) {
          isMiddleMouseDragging = true;
        }

        if (
          e.pointerType === 'touch' &&
          isPureMandelbrotPlane(s.exponent, s.sliceAngle) &&
          s.projectionMode === 'planar'
        ) {
          longPressPointerId = e.pointerId;
          longPressStartX = e.clientX;
          longPressStartY = e.clientY;
          longPressTimerId = window.setTimeout(() => {
            longPressTimerId = null;
            if (
              !isMounted ||
              activePointers.size !== 1 ||
              longPressPointerId === null ||
              !activePointers.has(longPressPointerId) ||
              pointerDidMutateViewport
            ) {
              longPressPointerId = null;
              return;
            }
            const cur = viewportStore.getState();
            if (
              !isPureMandelbrotPlane(cur.exponent, cur.sliceAngle) ||
              cur.projectionMode !== 'planar'
            ) {
              longPressPointerId = null;
              return;
            }
            const rect = canvas.getBoundingClientRect();
            if (rect.width <= 0 || rect.height <= 0) {
              longPressPointerId = null;
              return;
            }
            const pid = longPressPointerId;
            longPressPointerId = null;
            longPressTriggered = true;
            activePointers.delete(pid);
            try {
              canvas.releasePointerCapture(pid);
            } catch {
              /* ignore */
            }
            if (heldRollKeys.size === 0) {
              cur.setInteractionState('STATIC');
            }
            const ndcX = ((longPressStartX - rect.left) / rect.width) * 2.0 - 1.0;
            const ndcY = -(((longPressStartY - rect.top) / rect.height) * 2.0 - 1.0);
            contextMenuRef.current?.open(longPressStartX, longPressStartY, ndcX, ndcY);
          }, LONG_PRESS_DELAY_MS);
        }
      }

      viewportStore.getState().setInteractionState('INTERACT_SAFE');
      canvas.setPointerCapture(e.pointerId);
    };

    const onPointerMove = (e: PointerEvent) => {
      if (!activePointers.has(e.pointerId)) return;
      activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (longPressTimerId !== null && e.pointerId === longPressPointerId) {
        if (
          Math.hypot(e.clientX - longPressStartX, e.clientY - longPressStartY) <=
          LONG_PRESS_MOVE_TOLERANCE_PX
        ) {
          return;
        }
        clearLongPressTimer();
      }

      if (boxZoomActive) {
        if (e.pointerId !== boxZoomPointerId) return;
        const rect = canvas.getBoundingClientRect();
        boxZoomCurrentX = e.clientX - rect.left;
        boxZoomCurrentY = e.clientY - rect.top;
        const box = computeAspectLockedBox(
          boxZoomStartX,
          boxZoomStartY,
          boxZoomCurrentX,
          boxZoomCurrentY,
          rect.width,
          rect.height,
        );
        boxZoomRect = box;
        const minPx = getBoxZoomMinPx(boxZoomPointerType);
        const meetsThreshold = meetsBoxZoomThreshold(
          boxZoomStartX,
          boxZoomStartY,
          boxZoomCurrentX,
          boxZoomCurrentY,
          minPx,
        );
        updateBoxOverlay(box, meetsThreshold);

        const metrics = getPointersMetrics();
        if (metrics) {
          lastCentroid = { x: metrics.cx, y: metrics.cy };
          lastDistance = metrics.distance;
          lastAngle = metrics.angle;
        }
        return;
      }

      const metrics = getPointersMetrics();
      if (!metrics) return;

      const dx = metrics.cx - lastCentroid.x;
      const dy = metrics.cy - lastCentroid.y;

      const rect = canvas.getBoundingClientRect();
      const s = viewportStore.getState();
      const isExpmap = s.projectionMode === 'expmap';

      if (activePointers.size === 2) {
        const distDelta = metrics.distance - lastDistance;
        const zoomFactor = Math.pow(0.995, distDelta);
        const deltaAngle = normalizeRoll(metrics.angle - lastAngle);

        if (isExpmap) {
          s.panAndZoom(0, 0, zoomFactor, 0.0);
        } else {
          const ndcX = ((metrics.cx - rect.left) / rect.width) * 2.0 - 1.0;
          const ndcY = -(((metrics.cy - rect.top) / rect.height) * 2.0 - 1.0);
          const aspect = rect.width / rect.height;

          const rawNdcDx = ndcX * aspect * (1.0 - zoomFactor);
          const rawNdcDy = ndcY * (1.0 - zoomFactor);
          const { dx: ndcDx, dy: ndcDy } = rotateScreenNdcToWorld(rawNdcDx, rawNdcDy, s.roll);

          s.panAndZoom(ndcDx, ndcDy, zoomFactor, 0.0);
        }

        if (deltaAngle !== 0) {
          s.adjustRoll(deltaAngle);
        }
        pointerDidMutateViewport = true;
      } else if (isMiddleMouseDragging) {
        const sliceAngleDelta = (dx / rect.width) * Math.PI;
        if (sliceAngleDelta !== 0) {
          s.panAndZoom(0, 0, 1.0, sliceAngleDelta);
          pointerDidMutateViewport = true;
        }
      } else if (activePointers.size === 1) {
        if (isExpmap) {
          const { zoomFactor, deltaRoll } = expMapDragToZoomAndRoll(dx, dy, rect.height);
          if (zoomFactor !== 1) {
            s.panAndZoom(0, 0, zoomFactor, 0.0);
            pointerDidMutateViewport = true;
          }
          if (deltaRoll !== 0) {
            s.adjustRoll(deltaRoll);
            pointerDidMutateViewport = true;
          }
        } else if (dx !== 0 || dy !== 0) {
          const rawNdcDx = -2.0 * (dx / rect.width) * (rect.width / rect.height);
          const rawNdcDy = 2.0 * (dy / rect.height);
          const { dx: ndcDx, dy: ndcDy } = rotateScreenNdcToWorld(rawNdcDx, rawNdcDy, s.roll);
          s.panAndZoom(ndcDx, ndcDy, 1.0, 0.0);
          pointerDidMutateViewport = true;
        }
      }

      lastCentroid = { x: metrics.cx, y: metrics.cy };
      lastDistance = metrics.distance;
      lastAngle = metrics.angle;
    };

    const finishPointer = (e: PointerEvent, commitBoxZoom: boolean) => {
      if (e.pointerId === longPressPointerId) {
        clearLongPressTimer();
      }
      if (longPressTriggered) {
        longPressTriggered = false;
        activePointers.delete(e.pointerId);
        return;
      }
      if (boxZoomActive && e.pointerId === boxZoomPointerId) {
        if (commitBoxZoom) {
          const minPx = getBoxZoomMinPx(boxZoomPointerType);
          const meetsThreshold = meetsBoxZoomThreshold(
            boxZoomStartX,
            boxZoomStartY,
            boxZoomCurrentX,
            boxZoomCurrentY,
            minPx,
          );
          if (meetsThreshold && boxZoomRect && boxZoomRect.width > 0 && boxZoomRect.height > 0) {
            const rect = canvas.getBoundingClientRect();
            const s = viewportStore.getState();
            const { ndcDx, ndcDy, zoomFactor } = boxRectToViewportTransform(
              boxZoomRect,
              rect.width,
              rect.height,
              s.roll,
            );
            s.panAndZoom(ndcDx, ndcDy, zoomFactor, 0.0);
            if (boxZoomPointerType === 'touch') {
              s.setInteractionTool('pan');
            }
            viewportStore.getState().recordNavigationSnapshot();
          }
        }
        cancelBoxZoom(false);
        activePointers.delete(e.pointerId);
        try {
          canvas.releasePointerCapture(e.pointerId);
        } catch {
          /* ignore */
        }
        return;
      }

      activePointers.delete(e.pointerId);
      const metrics = getPointersMetrics();
      if (metrics) {
        lastCentroid = { x: metrics.cx, y: metrics.cy };
        lastDistance = metrics.distance;
        lastAngle = metrics.angle;
      }
      if (activePointers.size === 0 && heldRollKeys.size === 0) {
        viewportStore.getState().setInteractionState('STATIC');
      }
      if (activePointers.size === 0 && pointerDidMutateViewport) {
        pointerDidMutateViewport = false;
        viewportStore.getState().recordNavigationSnapshot();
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

    const onPointerUp = (e: PointerEvent) => finishPointer(e, true);
    const onPointerCancel = (e: PointerEvent) => finishPointer(e, false);

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && boxZoomActive) {
        e.preventDefault();
        cancelBoxZoom(true);
        return;
      }

      if (e.key === 'Shift') {
        rollShiftHeld = true;
        return;
      }

      if (e.ctrlKey || e.metaKey || e.altKey || isEditableTarget(e.target)) {
        return;
      }

      if (e.key === 'q' || e.key === 'Q' || e.key === 'e' || e.key === 'E') {
        e.preventDefault();
        const rollKey: 'q' | 'e' = e.key === 'q' || e.key === 'Q' ? 'q' : 'e';
        heldRollKeys.add(rollKey);
        rollShiftHeld = e.shiftKey;
        if (!e.repeat) {
          if (wheelTimeoutId !== null) {
            window.clearTimeout(wheelTimeoutId);
            wheelTimeoutId = null;
          }
          viewportStore.getState().setInteractionState('INTERACT_SAFE');
        }
      } else if (e.key === 'r' || e.key === 'R') {
        e.preventDefault();
        const s = viewportStore.getState();
        s.resetRoll();
        s.recordNavigationSnapshot();
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'Shift') {
        rollShiftHeld = false;
        return;
      }

      if (e.key === 'q' || e.key === 'Q' || e.key === 'e' || e.key === 'E') {
        const rollKey: 'q' | 'e' = e.key === 'q' || e.key === 'Q' ? 'q' : 'e';
        if (heldRollKeys.delete(rollKey)) {
          rollShiftHeld = e.shiftKey;
          if (heldRollKeys.size === 0 && activePointers.size === 0) {
            const s = viewportStore.getState();
            s.setInteractionState('STATIC');
            s.recordNavigationSnapshot();
          }
        }
      }
    };

    const onWindowBlur = () => {
      const hadHeldKeys = heldRollKeys.size > 0;
      heldRollKeys.clear();
      rollShiftHeld = false;
      if (hadHeldKeys && activePointers.size === 0) {
        const s = viewportStore.getState();
        s.setInteractionState('STATIC');
        s.recordNavigationSnapshot();
      }
    };

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      contextMenuRef.current?.close();
      const s = viewportStore.getState();
      scheduleWheelHistoryCommit();

      if (e.shiftKey) {
        const delta = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
        if (delta !== 0) {
          const rollStep = Math.sign(delta) * ((5 * Math.PI) / 180);
          scheduleInteractionSettle();
          s.adjustRoll(rollStep);
        }
        return;
      }

      const deltaZoom = Math.pow(10, e.deltaY > 0 ? 0.1 : -0.1);
      scheduleInteractionSettle();

      if (s.projectionMode === 'expmap') {
        s.panAndZoom(0, 0, deltaZoom, 0.0);
        return;
      }

      const rect = canvas.getBoundingClientRect();
      const ndcX = ((e.clientX - rect.left) / rect.width) * 2.0 - 1.0;
      const ndcY = -(((e.clientY - rect.top) / rect.height) * 2.0 - 1.0);

      const aspect = rect.width / rect.height;
      const rawNdcDx = ndcX * aspect * (1.0 - deltaZoom);
      const rawNdcDy = ndcY * (1.0 - deltaZoom);
      const { dx: ndcDx, dy: ndcDy } = rotateScreenNdcToWorld(rawNdcDx, rawNdcDy, s.roll);

      s.panAndZoom(ndcDx, ndcDy, deltaZoom, 0.0);
    };

    const onContextMenu = (e: MouseEvent) => {
      const s = viewportStore.getState();
      if (!isPureMandelbrotPlane(s.exponent, s.sliceAngle) || s.projectionMode !== 'planar') {
        contextMenuRef.current?.close();
        return;
      }
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) {
        contextMenuRef.current?.close();
        return;
      }
      const ndcX = ((e.clientX - rect.left) / rect.width) * 2.0 - 1.0;
      const ndcY = -(((e.clientY - rect.top) / rect.height) * 2.0 - 1.0);
      contextMenuRef.current?.open(e.clientX, e.clientY, ndcX, ndcY);
    };

    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('pointermove', onPointerMove);
    canvas.addEventListener('pointerup', onPointerUp);
    canvas.addEventListener('pointercancel', onPointerCancel);
    canvas.addEventListener('wheel', onWheel, { passive: false });
    canvas.addEventListener('contextmenu', onContextMenu);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp, true);
    window.addEventListener('blur', onWindowBlur);

    const orchestrator = new RenderOrchestrator();

    const initialize = async () => {
      try {
        const compiledMathShader = mathAccumWgsl;
        let isDeviceLost = false;

        const engine = await initEngine(
          canvas,
          compiledMathShader,
          resolvePresentWgsl,
          histogramComputeWgsl,
          {
            onDeviceLost: (info) => {
              if (!isMounted) return;
              isDeviceLost = true;
              if (requestRef.current !== null) {
                cancelAnimationFrame(requestRef.current);
                requestRef.current = null;
              }
              engineRef.current?.destroy();
              engineRef.current = null;
              viewportStore.getState().setEngineError(info);
            },
            onCacheLayersChanged: (layers) => {
              if (!isMounted) return;
              renderStore.getState().setResolvedLiveCacheLayers(layers);
              canvasSizeVersion++;
            },
          },
        );
        if (!isMounted || isDeviceLost) {
          engine.destroy();
          return;
        }
        engineRef.current = engine;
        syncLiveCacheLayers(engine, canvas.width, canvas.height, false);
        if (viewportStore.getState().engineError !== null) {
          viewportStore.getState().setEngineError(null);
        }

        // Kick off immediately now that engineRef is ready (handles initial deep-zoom URLs).
        deepZoomOrchestrator.notifyStateChanged();

        // ── Render Orchestration Loop ───────────────────────────────────────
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

          if (heldRollKeys.size > 0) {
            const dir = (heldRollKeys.has('e') ? 1 : 0) - (heldRollKeys.has('q') ? 1 : 0);
            if (dir !== 0) {
              const speed = rollShiftHeld
                ? KEY_ROLL_FINE_SPEED_RAD_PER_SEC
                : KEY_ROLL_SPEED_RAD_PER_SEC;
              viewportStore.getState().adjustRoll(dir * speed * (Math.min(dt, 100) / 1000));
            }
          }

          // GPU queue backpressure: wait for the active compute pass to complete before
          // scheduling another so slow/mobile GPUs never pile up multi-second command backlogs
          // and IterationBudgetController / ADRS always receive fresh timing before the next slice.
          if (engine.isComputeInFlight()) {
            registry.commitFrame();
            requestRef.current = requestAnimationFrame(loop);
            return;
          }

          const state = viewportStore.getState();
          const theme = renderStore.getState();

          const descriptor = orchestrator.tick(
            state,
            theme,
            engine.getMathPassTiming(),
            engine.isIterationTargetMet(),
            canvas?.width ?? 1,
            canvas?.height ?? 1,
            canvasSizeVersion,
            engine.didLastFrameDispatch(),
            dt,
            engine.getCacheLayers(),
          );

          const pausedPhase = orchestrator.consumePausedColorPhase();
          if (pausedPhase !== null) {
            renderStore.getState().setColorPhase(pausedPhase);
          }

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
        if (!isMounted) return;
        console.error('Failed to initialize WebGPU engine:', err);
        viewportStore.getState().setEngineError(classifyWebGPUError(err));
      }
    };

    interface OrbitMeta {
      isJulia: boolean;
      isExpmap: boolean;
      aspect: number;
      zoomExp: FloatExp;
      maxIter: number;
    }

    let dispatchedOrbitMeta: OrbitMeta | null = null;
    let liveOrbitMeta: OrbitMeta | null = null;

    const getLatestDeepOrbitRequest = () => {
      const s = viewportStore.getState();
      const r = renderStore.getState();
      if (s.exponent !== 2.0 || !isPurePlane(s.sliceAngle)) return null;
      const isExpmap = s.projectionMode === 'expmap';
      const aspect = cssHeight > 0 ? cssWidth / cssHeight : 1.0;
      const effectiveZoomExp = isExpmap ? computeExpmapEffectiveZoom(s.zoomExp, aspect) : s.zoomExp;
      const wantsPerturb =
        r.renderMode === 'perturbation' ||
        (r.renderMode === 'auto' &&
          floatExpCompare(effectiveZoomExp, DEEP_ZOOM_PERTURB_THRESHOLD) < 0);
      if (!wantsPerturb) return null;

      const isJulia = Math.abs(s.sliceAngle - Math.PI / 2) < 1e-4;
      const hasResidualPan = s.panOffsetX.mantissa !== 0 || s.panOffsetY.mantissa !== 0;

      const needsImmediateOrbit =
        !s.hasDeepOrbit ||
        !liveOrbitMeta ||
        isJulia !== liveOrbitMeta.isJulia ||
        isExpmap !== liveOrbitMeta.isExpmap;

      const needsStaticRefresh =
        s.interactionState === 'STATIC' &&
        liveOrbitMeta !== null &&
        (hasResidualPan ||
          s.paletteMaxIter > liveOrbitMeta.maxIter ||
          aspect > liveOrbitMeta.aspect + 1e-4 ||
          floatExpCompare(s.zoomExp, liveOrbitMeta.zoomExp) > 0 ||
          Math.abs(s.zoomExp.exp - liveOrbitMeta.zoomExp.exp) >= 4);

      if (needsImmediateOrbit || needsStaticRefresh) {
        dispatchedOrbitMeta = {
          isJulia,
          isExpmap,
          aspect,
          zoomExp: s.zoomExp,
          maxIter: s.paletteMaxIter,
        };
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
          isExpmap,
        };
      }
      return null;
    };

    const deepZoomOrchestrator = new DeepZoomOrchestrator(
      (res) => {
        if (!isMounted || !engineRef.current) return;
        liveOrbitMeta = dispatchedOrbitMeta;
        engineRef.current.setDeepZoomOrbits({
          primaryOrbit: res.primaryOrbit,
          primaryLen: res.primaryLen,
          criticalOrbit: res.criticalOrbit,
          criticalLen: res.criticalLen,
          primaryBla: res.primaryBla,
          primaryBlaOffsets: res.primaryBlaOffsets,
          criticalBla: res.criticalBla,
          criticalBlaOffsets: res.criticalBlaOffsets,
          primaryCycleStart: res.primaryCycleStart,
          primaryCyclePeriod: res.primaryCyclePeriod,
          primaryTrapRSqM: res.primaryTrapRSqM,
          primaryTrapRSqExp: res.primaryTrapRSqExp,
          primaryTrapDcSqM: res.primaryTrapDcSqM,
          primaryTrapDcSqExp: res.primaryTrapDcSqExp,
          criticalCycleStart: res.criticalCycleStart,
          criticalCyclePeriod: res.criticalCyclePeriod,
          primaryCycleBlaOffset: res.primaryCycleBlaOffset,
          primaryCycleBlaLevels: res.primaryCycleBlaLevels,
          criticalCycleBlaOffset: res.criticalCycleBlaOffset,
          criticalCycleBlaLevels: res.criticalCycleBlaLevels,
          blaMaxDcM: res.blaMaxDcM,
          blaMaxDcExp: res.blaMaxDcExp,
        });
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

    let navigationGeneration = 0;
    const captureNavSnapshot = () => {
      const s = viewportStore.getState();
      return {
        anchorCr: s.anchorCr,
        anchorCi: s.anchorCi,
        anchorZr: s.anchorZr,
        anchorZi: s.anchorZi,
        deltaCr: s.deltaCr,
        deltaCi: s.deltaCi,
        panOffsetX: s.panOffsetX,
        panOffsetY: s.panOffsetY,
        zoomExp: s.zoomExp,
        sliceAngle: s.sliceAngle,
        exponent: s.exponent,
        projectionMode: s.projectionMode,
        orbitVersion: s.orbitVersion,
        anchorResetVersion: s.anchorResetVersion,
      };
    };
    let prevNavSnapshot = captureNavSnapshot();

    const throwIfAborted = (signal: AbortSignal | undefined, message: string) => {
      if (signal?.aborted) {
        const abortErr =
          typeof DOMException !== 'undefined'
            ? new DOMException(message, 'AbortError')
            : Object.assign(new Error(message), { name: 'AbortError' });
        throw abortErr;
      }
    };

    const prepareOffscreenRender = async (
      width: number,
      height: number,
      signal?: AbortSignal,
      onProgress?: (progress: ExportProgress) => void,
    ) => {
      const s = viewportStore.getState();
      const theme = renderStore.getState();
      const targetAspect = height > 0 ? width / height : 1.0;
      const exportMathMode = resolveEffectiveMathMode(
        { ...s, hasDeepOrbit: true },
        theme,
        targetAspect,
      );
      const isPerturbExport = isPerturbationMathMode(exportMathMode);

      let exportViewportSnapshot = s;
      let exportOrbits: DeepZoomOrbitPayload | undefined;
      let exportContext = buildMathContext(
        { ...exportViewportSnapshot, interactionState: 'STATIC' },
        theme,
        exportMathMode,
      );

      if (isPerturbExport) {
        const isJulia = Math.abs(s.sliceAngle - Math.PI / 2) < 1e-4;
        const isExpmap = s.projectionMode === 'expmap';
        const hasResidualPan = s.panOffsetX.mantissa !== 0 || s.panOffsetY.mantissa !== 0;
        const needsExportOrbit =
          !s.hasDeepOrbit ||
          !liveOrbitMeta ||
          isJulia !== liveOrbitMeta.isJulia ||
          isExpmap !== liveOrbitMeta.isExpmap ||
          hasResidualPan ||
          s.paletteMaxIter > liveOrbitMeta.maxIter ||
          targetAspect > liveOrbitMeta.aspect + 1e-4 ||
          floatExpCompare(s.zoomExp, liveOrbitMeta.zoomExp) > 0 ||
          Math.abs(s.zoomExp.exp - liveOrbitMeta.zoomExp.exp) >= 4;

        if (needsExportOrbit) {
          onProgress?.({
            completedTiles: 0,
            totalTiles: 1,
            phase: 'orbit',
          });
          const orbitRes = await deepZoomOrchestrator.computeExportOrbit(
            {
              anchorCr: s.anchorCr,
              anchorCi: s.anchorCi,
              anchorZr: s.anchorZr,
              anchorZi: s.anchorZi,
              panOffsetX: s.panOffsetX,
              panOffsetY: s.panOffsetY,
              zoomExp: s.zoomExp,
              maxIter: s.paletteMaxIter,
              isJulia,
              aspect: targetAspect,
              isExpmap,
            },
            signal,
          );
          exportOrbits = {
            primaryOrbit: orbitRes.primaryOrbit,
            primaryLen: orbitRes.primaryLen,
            criticalOrbit: orbitRes.criticalOrbit,
            criticalLen: orbitRes.criticalLen,
            primaryBla: orbitRes.primaryBla,
            primaryBlaOffsets: orbitRes.primaryBlaOffsets,
            criticalBla: orbitRes.criticalBla,
            criticalBlaOffsets: orbitRes.criticalBlaOffsets,
            primaryCycleStart: orbitRes.primaryCycleStart,
            primaryCyclePeriod: orbitRes.primaryCyclePeriod,
            primaryTrapRSqM: orbitRes.primaryTrapRSqM,
            primaryTrapRSqExp: orbitRes.primaryTrapRSqExp,
            primaryTrapDcSqM: orbitRes.primaryTrapDcSqM,
            primaryTrapDcSqExp: orbitRes.primaryTrapDcSqExp,
            criticalCycleStart: orbitRes.criticalCycleStart,
            criticalCyclePeriod: orbitRes.criticalCyclePeriod,
            primaryCycleBlaOffset: orbitRes.primaryCycleBlaOffset,
            primaryCycleBlaLevels: orbitRes.primaryCycleBlaLevels,
            criticalCycleBlaOffset: orbitRes.criticalCycleBlaOffset,
            criticalCycleBlaLevels: orbitRes.criticalCycleBlaLevels,
            blaMaxDcM: orbitRes.blaMaxDcM,
            blaMaxDcExp: orbitRes.blaMaxDcExp,
          };
          exportViewportSnapshot = {
            ...s,
            anchorCr: orbitRes.newAnchorCr,
            anchorCi: orbitRes.newAnchorCi,
            anchorZr: orbitRes.newAnchorZr,
            anchorZi: orbitRes.newAnchorZi,
            deltaCr: 0,
            deltaCi: 0,
            deltaZr: 0,
            deltaZi: 0,
            panOffsetX: FLOAT_EXP_ZERO,
            panOffsetY: FLOAT_EXP_ZERO,
            refOffsetX: orbitRes.refOffsetX,
            refOffsetY: orbitRes.refOffsetY,
            hasDeepOrbit: true,
          };
          exportContext = buildMathContext(
            { ...exportViewportSnapshot, interactionState: 'STATIC' },
            theme,
            exportMathMode,
          );
        }
      }

      const effectivePhase = orchestrator.getEffectiveColorPhase(theme);
      const exportTheme = { ...theme, colorPhase: effectivePhase };

      return {
        exportViewportSnapshot,
        exportOrbits,
        exportContext,
        exportTheme,
        zoomExp: s.zoomExp,
      };
    };

    const bridgeHandlers: EngineBridgeHandlers = {
      findNucleus: async (targetNdc?: LandmarkTargetNdc) => {
        const s = viewportStore.getState();
        if (!isPureMandelbrotPlane(s.exponent, s.sliceAngle) || s.projectionMode !== 'planar') {
          return;
        }
        const startGen = navigationGeneration;
        const aspect = cssHeight > 0 ? cssWidth / cssHeight : 1.0;
        const targetOffset = targetNdc
          ? screenNdcToComplexOffset(targetNdc.x, targetNdc.y, aspect, s.roll, s.zoomExp)
          : null;

        try {
          const result = await deepZoomOrchestrator.findNucleus({
            anchorCr: s.anchorCr,
            anchorCi: s.anchorCi,
            panOffsetX: s.panOffsetX,
            panOffsetY: s.panOffsetY,
            targetOffsetX: targetOffset?.offsetX,
            targetOffsetY: targetOffset?.offsetY,
            zoomExp: s.zoomExp,
            aspect,
            maxIter: s.paletteMaxIter,
            searchRadiusScale: targetNdc ? 0.25 : undefined,
          });

          if (!isMounted || !result || navigationGeneration !== startGen) {
            return;
          }

          if (result.converged) {
            const store = viewportStore.getState();
            const sizeExp = result.sizeExp.mantissa > 0 ? result.sizeExp : null;
            store.snapToLandmark(result.cr, result.ci, {
              kind: 'nucleus',
              period: result.period,
              preperiod: 0,
              sizeExp,
            });
            store.recordNavigationSnapshot();
          } else {
            viewportStore.getState().setLastLandmarkResult({
              kind: 'nucleus',
              period: 0,
              preperiod: 0,
              sizeExp: null,
              converged: false,
              cr: null,
              ci: null,
            });
          }
        } catch (err) {
          if (!isMounted || navigationGeneration !== startGen) {
            return;
          }
          console.error('[ApeironViewport] Nucleus search failed:', err);
          viewportStore.getState().setLastLandmarkResult({
            kind: 'nucleus',
            period: 0,
            preperiod: 0,
            sizeExp: null,
            converged: false,
            cr: null,
            ci: null,
          });
        }
      },

      findMisiurewicz: async (targetNdc?: LandmarkTargetNdc) => {
        const s = viewportStore.getState();
        if (!isPureMandelbrotPlane(s.exponent, s.sliceAngle) || s.projectionMode !== 'planar') {
          return;
        }
        const startGen = navigationGeneration;
        const aspect = cssHeight > 0 ? cssWidth / cssHeight : 1.0;
        const targetOffset = targetNdc
          ? screenNdcToComplexOffset(targetNdc.x, targetNdc.y, aspect, s.roll, s.zoomExp)
          : null;

        try {
          const result = await deepZoomOrchestrator.findMisiurewicz({
            anchorCr: s.anchorCr,
            anchorCi: s.anchorCi,
            panOffsetX: s.panOffsetX,
            panOffsetY: s.panOffsetY,
            targetOffsetX: targetOffset?.offsetX,
            targetOffsetY: targetOffset?.offsetY,
            zoomExp: s.zoomExp,
            aspect,
            maxIter: s.paletteMaxIter,
            searchRadiusScale: targetNdc ? 0.25 : undefined,
          });

          if (!isMounted || !result || navigationGeneration !== startGen) {
            return;
          }

          if (result.converged) {
            const store = viewportStore.getState();
            store.snapToLandmark(result.cr, result.ci, {
              kind: 'misiurewicz',
              period: result.period,
              preperiod: result.preperiod,
              sizeExp: null,
            });
            store.recordNavigationSnapshot();
          } else {
            viewportStore.getState().setLastLandmarkResult({
              kind: 'misiurewicz',
              period: 0,
              preperiod: 0,
              sizeExp: null,
              converged: false,
              cr: null,
              ci: null,
            });
          }
        } catch (err) {
          if (!isMounted || navigationGeneration !== startGen) {
            return;
          }
          console.error('[ApeironViewport] Misiurewicz search failed:', err);
          viewportStore.getState().setLastLandmarkResult({
            kind: 'misiurewicz',
            period: 0,
            preperiod: 0,
            sizeExp: null,
            converged: false,
            cr: null,
            ci: null,
          });
        }
      },

      diveToMinibrot: async () => {
        const s = viewportStore.getState();
        if (!isPureMandelbrotPlane(s.exponent, s.sliceAngle) || s.projectionMode !== 'planar') {
          return;
        }
        const landmark = s.lastLandmarkResult;
        if (
          !landmark ||
          landmark.kind !== 'nucleus' ||
          !landmark.converged ||
          landmark.period <= 0 ||
          !landmark.cr ||
          !landmark.ci
        ) {
          return;
        }

        const targetZoomExp = computeDiveTargetZoom(landmark.sizeExp);
        if (!targetZoomExp) {
          return;
        }

        let finalCr = landmark.cr;
        let finalCi = landmark.ci;
        let finalPeriod = landmark.period;
        let finalSizeExp = landmark.sizeExp;

        if (floatExpCompare(targetZoomExp, s.zoomExp) < 0) {
          const startGen = navigationGeneration;
          try {
            const refined = await deepZoomOrchestrator.refineNucleus({
              cr: landmark.cr,
              ci: landmark.ci,
              period: landmark.period,
              targetZoomExp,
            });

            if (!isMounted || !refined || navigationGeneration !== startGen) {
              return;
            }

            if (refined.converged) {
              finalCr = refined.cr;
              finalCi = refined.ci;
              finalPeriod = refined.period;
              if (refined.sizeExp.mantissa > 0) {
                finalSizeExp = refined.sizeExp;
              }
            }
          } catch (err) {
            if (!isMounted || navigationGeneration !== startGen) {
              return;
            }
            console.error('[ApeironViewport] Nucleus dive refinement failed:', err);
            return;
          }
        }

        const store = viewportStore.getState();
        store.diveToMinibrot(finalCr, finalCi, targetZoomExp, finalPeriod, finalSizeExp);
        store.recordNavigationSnapshot();
      },

      rebaseAnchor: (input) => deepZoomOrchestrator.rebaseAnchor(input),

      getViewportResolution: () => ({
        width: Math.max(1, canvas.width),
        height: Math.max(1, canvas.height),
      }),

      exportStill: async (req: ExportStillRequest) => {
        const engine = engineRef.current;
        if (!engine) {
          throw new Error('WebGPU engine is not ready');
        }
        throwIfAborted(req.signal, 'Export aborted');

        const prepared = await prepareOffscreenRender(
          req.width,
          req.height,
          req.signal,
          req.onProgress,
        );

        const rendered = await engine.exportStill(
          req.width,
          req.height,
          prepared.exportContext,
          prepared.exportTheme,
          prepared.exportOrbits,
          {
            samplesPerPixel: req.samplesPerPixel,
            onProgress: req.onProgress,
            signal: req.signal,
          },
        );

        throwIfAborted(req.signal, 'Export aborted');

        req.onProgress?.({
          completedTiles: rendered.tilesRendered,
          totalTiles: rendered.tilesRendered,
          phase: 'encoding',
        });

        const pngMetadata =
          req.format === 'png'
            ? buildSerializedState(prepared.exportViewportSnapshot, prepared.exportTheme)
            : undefined;

        const blob = await encodeRgbaToBlob(
          rendered.pixels,
          rendered.width,
          rendered.height,
          req.format,
          req.quality,
          pngMetadata,
        );

        throwIfAborted(req.signal, 'Export aborted');

        const filename = buildExportFilename(
          rendered.width,
          rendered.height,
          prepared.zoomExp,
          req.format,
        );
        triggerBlobDownload(blob, filename);
        return { filename };
      },

      captureThumbnail: async (options?: CaptureThumbnailOptions) => {
        const engine = engineRef.current;
        if (!engine) {
          throw new Error('WebGPU engine is not ready');
        }
        throwIfAborted(options?.signal, 'Thumbnail capture aborted');

        const width = Math.max(1, Math.floor(options?.width ?? 320));
        const height = Math.max(1, Math.floor(options?.height ?? 200));
        const quality = options?.quality ?? 0.82;

        const prepared = await prepareOffscreenRender(width, height, options?.signal);

        const rendered = await engine.exportStill(
          width,
          height,
          prepared.exportContext,
          prepared.exportTheme,
          prepared.exportOrbits,
          {
            samplesPerPixel: 2,
            signal: options?.signal,
          },
        );

        throwIfAborted(options?.signal, 'Thumbnail capture aborted');

        let blob: Blob | null = null;
        try {
          const webpBlob = await encodeRgbaToBlob(
            rendered.pixels,
            rendered.width,
            rendered.height,
            'webp',
            quality,
          );
          if (webpBlob.type === 'image/webp') {
            blob = webpBlob;
          }
        } catch {
          blob = null;
        }

        throwIfAborted(options?.signal, 'Thumbnail capture aborted');

        if (!blob) {
          blob = await encodeRgbaToBlob(rendered.pixels, rendered.width, rendered.height, 'png');
        }

        throwIfAborted(options?.signal, 'Thumbnail capture aborted');

        return {
          blob,
          width: rendered.width,
          height: rendered.height,
        };
      },
    };
    engineBridge.register(bridgeHandlers);

    const onViewportStoreChange = () => {
      if (viewportStore.getState().projectionMode === 'expmap' && boxZoomActive) {
        cancelBoxZoom(true);
      }
      syncCursor();
      const next = captureNavSnapshot();
      // Only invalidate in-flight live orbits on discrete anchor/plane/mode resets
      // (never on continuous pan/zoom, which relies on in-flight orbit folding).
      if (next.anchorResetVersion !== prevNavSnapshot.anchorResetVersion) {
        deepZoomOrchestrator.invalidateInFlightOrbit();
      }
      // Ignore orbit-rebase anchor folding (which increments orbitVersion) so an
      // in-flight deep-zoom orbit finishing does not cancel an active nucleus search.
      if (next.orbitVersion === prevNavSnapshot.orbitVersion) {
        const navChanged =
          next.anchorCr !== prevNavSnapshot.anchorCr ||
          next.anchorCi !== prevNavSnapshot.anchorCi ||
          next.anchorZr !== prevNavSnapshot.anchorZr ||
          next.anchorZi !== prevNavSnapshot.anchorZi ||
          next.deltaCr !== prevNavSnapshot.deltaCr ||
          next.deltaCi !== prevNavSnapshot.deltaCi ||
          next.panOffsetX !== prevNavSnapshot.panOffsetX ||
          next.panOffsetY !== prevNavSnapshot.panOffsetY ||
          next.zoomExp !== prevNavSnapshot.zoomExp ||
          next.sliceAngle !== prevNavSnapshot.sliceAngle ||
          next.exponent !== prevNavSnapshot.exponent ||
          next.projectionMode !== prevNavSnapshot.projectionMode;
        if (navChanged) {
          navigationGeneration++;
          deepZoomOrchestrator.cancelPendingLandmark();
          contextMenuRef.current?.close();
        }
      }
      prevNavSnapshot = next;
      deepZoomOrchestrator.notifyStateChanged();
    };
    const onRenderStoreChange = () => {
      syncCursor();
      const nextLiveCacheMode = renderStore.getState().liveCacheMode;
      if (nextLiveCacheMode !== lastLiveCacheMode) {
        lastLiveCacheMode = nextLiveCacheMode;
        if (engineRef.current) {
          syncLiveCacheLayers(engineRef.current, canvas.width, canvas.height, false);
        }
      }
      deepZoomOrchestrator.notifyStateChanged();
    };
    const unsubViewport = viewportStore.subscribe(onViewportStoreChange);
    const unsubRender = renderStore.subscribe(onRenderStoreChange);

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
            if (engineRef.current) {
              syncLiveCacheLayers(engineRef.current, canvas.width, canvas.height, true);
            } else {
              canvasSizeVersion++;
            }
            deepZoomOrchestrator.notifyStateChanged();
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
      if (wheelHistoryTimeoutId !== null) window.clearTimeout(wheelHistoryTimeoutId);
      if (resizeTimeoutId) window.clearTimeout(resizeTimeoutId);
      clearLongPressTimer();

      unsubViewport();
      unsubRender();
      engineBridge.unregister(bridgeHandlers);
      deepZoomOrchestrator.destroy();
      engineRef.current?.destroy();
      engineRef.current = null;
      resizeObserver.disconnect();
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerup', onPointerUp);
      canvas.removeEventListener('pointercancel', onPointerCancel);
      canvas.removeEventListener('wheel', onWheel);
      canvas.removeEventListener('contextmenu', onContextMenu);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', onKeyUp, true);
      window.removeEventListener('blur', onWindowBlur);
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
      <div
        ref={overlayRef}
        data-testid="box-zoom-overlay"
        aria-hidden="true"
        style={{
          display: 'none',
          position: 'absolute',
          pointerEvents: 'none',
          zIndex: 1000,
          boxSizing: 'border-box',
          border: '1.5px solid rgba(129, 140, 248, 0.95)',
          backgroundColor: 'rgba(79, 70, 229, 0.16)',
          boxShadow: '0 0 0 1px rgba(0, 0, 0, 0.45), inset 0 0 0 1px rgba(255, 255, 255, 0.25)',
        }}
      >
        <div
          style={{
            position: 'absolute',
            left: '50%',
            top: '50%',
            width: '12px',
            height: '1px',
            transform: 'translate(-50%, -50%)',
            backgroundColor: 'rgba(255, 255, 255, 0.85)',
            boxShadow: '0 0 2px rgba(0, 0, 0, 0.8)',
          }}
        />
        <div
          style={{
            position: 'absolute',
            left: '50%',
            top: '50%',
            width: '1px',
            height: '12px',
            transform: 'translate(-50%, -50%)',
            backgroundColor: 'rgba(255, 255, 255, 0.85)',
            boxShadow: '0 0 2px rgba(0, 0, 0, 0.8)',
          }}
        />
      </div>
      <CanvasContextMenu ref={contextMenuRef} />
    </>
  );
};
