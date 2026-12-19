import type { ImageExportFormat } from '../util/imageEncode';

export interface ExportProgress {
  completedTiles: number;
  totalTiles: number;
  phase: 'orbit' | 'histogram-prepass' | 'rendering' | 'encoding';
}

export interface ExportStillRequest {
  width: number;
  height: number;
  format: ImageExportFormat;
  quality?: number;
  samplesPerPixel: number;
  onProgress?: (progress: ExportProgress) => void;
  signal?: AbortSignal;
}

export interface ExportStillResponse {
  filename: string;
}

export interface LandmarkTargetNdc {
  x: number;
  y: number;
}

export interface EngineBridgeHandlers {
  findNucleus: (targetNdc?: LandmarkTargetNdc) => Promise<void>;
  findMisiurewicz: (targetNdc?: LandmarkTargetNdc) => Promise<void>;
  diveToMinibrot: () => Promise<void>;
  exportStill: (req: ExportStillRequest) => Promise<ExportStillResponse>;
  getViewportResolution: () => { width: number; height: number } | null;
}

let activeHandlers: EngineBridgeHandlers | null = null;

/**
 * Lightweight non-reactive bridge connecting sibling `ApeironViewport` and `ApeironHUD`
 * for imperative engine/worker actions without prop-drilling or React state in hot paths.
 */
export const engineBridge = {
  register(handlers: EngineBridgeHandlers): void {
    activeHandlers = handlers;
  },

  unregister(handlers?: EngineBridgeHandlers): void {
    if (!handlers || activeHandlers === handlers) {
      activeHandlers = null;
    }
  },

  findNucleus(targetNdc?: LandmarkTargetNdc): Promise<void> {
    if (!activeHandlers) {
      return Promise.resolve();
    }
    return activeHandlers.findNucleus(targetNdc);
  },

  findMisiurewicz(targetNdc?: LandmarkTargetNdc): Promise<void> {
    if (!activeHandlers) {
      return Promise.resolve();
    }
    return activeHandlers.findMisiurewicz(targetNdc);
  },

  diveToMinibrot(): Promise<void> {
    if (!activeHandlers) {
      return Promise.resolve();
    }
    return activeHandlers.diveToMinibrot();
  },

  exportStill(req: ExportStillRequest): Promise<ExportStillResponse> {
    if (!activeHandlers) {
      return Promise.reject(new Error('WebGPU viewport is not ready for export'));
    }
    return activeHandlers.exportStill(req);
  },

  getViewportResolution(): { width: number; height: number } | null {
    if (!activeHandlers) {
      return null;
    }
    return activeHandlers.getViewportResolution();
  },
};
