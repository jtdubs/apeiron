import type {
  DeepZoomOrbitRequest,
  DeepZoomOrbitResponse,
  DeepZoomWorkerResponse,
  FindMisiurewiczRequest,
  FindNucleusRequest,
  RefineNucleusRequest,
} from './math-workers/deepZoom.worker';
import type { FloatExp } from '../util/floatExp';

export interface WorkerLike {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  terminate(): void;
  onmessage: ((ev: MessageEvent) => void) | null;
  onerror: ((ev: ErrorEvent) => void) | null;
}

export type DeepZoomRequestInput = Omit<DeepZoomOrbitRequest, 'type' | 'requestId' | 'exportOnly'>;
export type FindNucleusInput = Omit<FindNucleusRequest, 'type' | 'requestId'>;
export type RefineNucleusInput = Omit<RefineNucleusRequest, 'type' | 'requestId'>;
export type FindMisiurewiczInput = Omit<FindMisiurewiczRequest, 'type' | 'requestId'>;

export interface FindNucleusResult {
  cr: string;
  ci: string;
  period: number;
  sizeExp: FloatExp;
  converged: boolean;
}

export type RefineNucleusResult = FindNucleusResult;

export interface FindMisiurewiczResult {
  cr: string;
  ci: string;
  preperiod: number;
  period: number;
  converged: boolean;
}

type LandmarkWorkerRequest = FindNucleusRequest | RefineNucleusRequest | FindMisiurewiczRequest;

/**
 * Latest-Only Dispatch Buffer orchestrating the Rust/WASM deep-zoom WebWorker.
 *
 * Guarantees:
 * - At most 1 orbit calculation is in flight at any time (no backlog explosion during panning).
 * - Never caches stale `(anchor, panOffset)` snapshots while busy: instead records a
 *   `hasPendingOrbit` flag and queries `getLatestRequest()` *after* `onPayloadReady` has folded
 *   the completed anchor and subtracted `appliedPan`, eliminating stale-delta feedback loops.
 * - Multiplexes promise-based landmark searches (`findNucleus`, `refineNucleus`, `findMisiurewicz`)
 *   independently over the same WASM worker, superseding stale landmark requests on repeated calls
 *   or user navigation.
 * - Zero GPU->CPU glitch readbacks and zero `REBASING_WAIT` stalls.
 */
export class DeepZoomOrchestrator {
  private worker: WorkerLike | null = null;
  private orbitInFlight = false;
  private landmarkInFlight = false;
  private reportedBusy = false;
  private nextRequestId = 1;
  private hasPendingOrbit = false;
  private activeLandmarkRequestId: number | null = null;
  private pendingLandmarkResolve: ((result: unknown) => void) | null = null;
  private pendingLandmarkReject: ((reason: Error) => void) | null = null;
  private pendingExportOrbits = new Map<
    number,
    {
      resolve: (response: DeepZoomOrbitResponse) => void;
      reject: (reason: Error) => void;
      cleanupAbort?: () => void;
    }
  >();
  private onPayloadReady: (response: DeepZoomOrbitResponse) => void;
  private getLatestRequest: () => DeepZoomRequestInput | null;
  private onBusyChange?: (busy: boolean) => void;
  private workerFactory: () => WorkerLike;

  constructor(
    onPayloadReady: (response: DeepZoomOrbitResponse) => void,
    getLatestRequest: () => DeepZoomRequestInput | null,
    onBusyChange?: (busy: boolean) => void,
    workerFactory?: () => WorkerLike,
  ) {
    this.onPayloadReady = onPayloadReady;
    this.getLatestRequest = getLatestRequest;
    this.onBusyChange = onBusyChange;
    this.workerFactory =
      workerFactory ??
      (() =>
        new Worker(new URL('./math-workers/deepZoom.worker.ts', import.meta.url), {
          type: 'module',
        }));
  }

  private syncBusy(): void {
    const nextBusy =
      this.orbitInFlight || this.landmarkInFlight || this.pendingExportOrbits.size > 0;
    if (nextBusy !== this.reportedBusy) {
      this.reportedBusy = nextBusy;
      this.onBusyChange?.(nextBusy);
    }
  }

  private ensureWorker(): WorkerLike {
    if (!this.worker) {
      this.worker = this.workerFactory();
      this.worker.onmessage = (event: MessageEvent) => {
        const data = event.data as DeepZoomWorkerResponse;

        if (
          data.type === 'find-nucleus' ||
          data.type === 'refine-nucleus' ||
          data.type === 'find-misiurewicz'
        ) {
          if (data.requestId !== this.activeLandmarkRequestId) {
            return;
          }
          const resolve = this.pendingLandmarkResolve;
          const reject = this.pendingLandmarkReject;
          this.activeLandmarkRequestId = null;
          this.pendingLandmarkResolve = null;
          this.pendingLandmarkReject = null;
          this.landmarkInFlight = false;
          this.syncBusy();

          if (data.error) {
            console.error(`[DeepZoomOrchestrator] Landmark (${data.type}) error:`, data.error);
            reject?.(new Error(data.error));
          } else if (data.type === 'find-misiurewicz') {
            resolve?.({
              cr: data.cr,
              ci: data.ci,
              preperiod: data.preperiod,
              period: data.period,
              converged: data.converged,
            } satisfies FindMisiurewiczResult);
          } else {
            resolve?.({
              cr: data.cr,
              ci: data.ci,
              period: data.period,
              sizeExp: data.sizeExp,
              converged: data.converged,
            } satisfies FindNucleusResult);
          }
          return;
        }

        if (
          data.type === 'deep-zoom' &&
          (data.exportOnly || this.pendingExportOrbits.has(data.requestId))
        ) {
          const pending = this.pendingExportOrbits.get(data.requestId);
          if (!pending) {
            return;
          }
          this.pendingExportOrbits.delete(data.requestId);
          pending.cleanupAbort?.();
          this.syncBusy();

          if (data.error) {
            console.error('[DeepZoomOrchestrator] Export orbit error:', data.error);
            pending.reject(new Error(data.error));
          } else {
            pending.resolve(data);
          }
          return;
        }

        // Apply payload BEFORE clearing busy / notifying subscribers so store state
        // (anchor + residual panOffset) is already reconciled before any follow-up check.
        if (data.error) {
          console.error('[DeepZoomOrchestrator] Worker error:', data.error);
        } else {
          this.onPayloadReady(data);
        }

        this.orbitInFlight = false;

        if (this.hasPendingOrbit) {
          this.hasPendingOrbit = false;
          const fresh = this.getLatestRequest();
          if (fresh) {
            this.dispatchOrbit(fresh);
          }
        }

        this.syncBusy();
      };
      this.worker.onerror = (err: ErrorEvent) => {
        console.error('[DeepZoomOrchestrator] Worker fatal error:', err.message);
        const fatalError = new Error(err.message || 'Worker fatal error');
        const reject = this.pendingLandmarkReject;
        const exportEntries = Array.from(this.pendingExportOrbits.values());
        this.pendingExportOrbits.clear();
        this.orbitInFlight = false;
        this.hasPendingOrbit = false;
        this.landmarkInFlight = false;
        this.activeLandmarkRequestId = null;
        this.pendingLandmarkResolve = null;
        this.pendingLandmarkReject = null;
        this.syncBusy();
        reject?.(fatalError);
        for (const entry of exportEntries) {
          entry.cleanupAbort?.();
          entry.reject(fatalError);
        }
      };
    }
    return this.worker;
  }

  /**
   * Notify the orchestrator that viewport/render state changed.
   * If idle, immediately queries `getLatestRequest()` and dispatches if needed.
   * If busy, marks `hasPendingOrbit = true` so fresh post-rebase state is checked on completion.
   */
  public notifyStateChanged(): void {
    if (this.orbitInFlight) {
      this.hasPendingOrbit = true;
      return;
    }
    const req = this.getLatestRequest();
    if (req) {
      this.dispatchOrbit(req);
    }
  }

  private dispatchOrbit(input: DeepZoomRequestInput): void {
    const worker = this.ensureWorker();
    this.orbitInFlight = true;
    this.syncBusy();
    const req: DeepZoomOrbitRequest = {
      ...input,
      type: 'deep-zoom',
      requestId: this.nextRequestId++,
    };
    worker.postMessage(req);
  }

  private dispatchLandmark<TResult>(
    buildRequest: (requestId: number) => LandmarkWorkerRequest,
  ): Promise<TResult | null> {
    if (this.pendingLandmarkResolve) {
      const supersededResolve = this.pendingLandmarkResolve;
      this.pendingLandmarkResolve = null;
      this.pendingLandmarkReject = null;
      this.activeLandmarkRequestId = null;
      supersededResolve(null);
    }

    const worker = this.ensureWorker();
    const requestId = this.nextRequestId++;
    this.activeLandmarkRequestId = requestId;
    this.landmarkInFlight = true;
    this.syncBusy();

    const req = buildRequest(requestId);

    return new Promise<TResult | null>((resolve, reject) => {
      this.pendingLandmarkResolve = resolve as (result: unknown) => void;
      this.pendingLandmarkReject = reject;
      worker.postMessage(req);
    });
  }

  /**
   * Dispatch an arbitrary-precision minibrot nucleus search over the shared WASM worker.
   * Repeated calls supersede any earlier in-flight landmark request (resolving superseded requests to `null`).
   */
  public findNucleus(input: FindNucleusInput): Promise<FindNucleusResult | null> {
    return this.dispatchLandmark<FindNucleusResult>((requestId) => ({
      ...input,
      type: 'find-nucleus',
      requestId,
    }));
  }

  /**
   * Refine a known minibrot nucleus to high precision for a deeper target zoom before diving.
   * Supersedes any earlier in-flight landmark request.
   */
  public refineNucleus(input: RefineNucleusInput): Promise<RefineNucleusResult | null> {
    return this.dispatchLandmark<RefineNucleusResult>((requestId) => ({
      ...input,
      type: 'refine-nucleus',
      requestId,
    }));
  }

  /**
   * Dispatch an arbitrary-precision Misiurewicz spiral-center search over the shared WASM worker.
   * Supersedes any earlier in-flight landmark request.
   */
  public findMisiurewicz(input: FindMisiurewiczInput): Promise<FindMisiurewiczResult | null> {
    return this.dispatchLandmark<FindMisiurewiczResult>((requestId) => ({
      ...input,
      type: 'find-misiurewicz',
      requestId,
    }));
  }

  /**
   * Cancel any pending landmark request (e.g., when the user starts panning or zooming).
   * Resolves the pending promise to `null` and ignores any late worker reply.
   */
  public cancelPendingLandmark(): void {
    if (this.activeLandmarkRequestId === null && !this.pendingLandmarkResolve) {
      return;
    }
    const resolve = this.pendingLandmarkResolve;
    this.activeLandmarkRequestId = null;
    this.pendingLandmarkResolve = null;
    this.pendingLandmarkReject = null;
    this.landmarkInFlight = false;
    this.syncBusy();
    resolve?.(null);
  }

  /**
   * One-shot orbit + BLA computation for offscreen still exports.
   * Reuses the shared WASM worker without invoking `onPayloadReady` or mutating live viewport state.
   */
  public computeExportOrbit(
    input: DeepZoomRequestInput,
    signal?: AbortSignal,
  ): Promise<DeepZoomOrbitResponse> {
    if (signal?.aborted) {
      const err =
        typeof DOMException !== 'undefined'
          ? new DOMException('Export orbit computation aborted', 'AbortError')
          : Object.assign(new Error('Export orbit computation aborted'), { name: 'AbortError' });
      return Promise.reject(err);
    }

    const worker = this.ensureWorker();
    const requestId = this.nextRequestId++;
    const req: DeepZoomOrbitRequest = {
      ...input,
      type: 'deep-zoom',
      requestId,
      exportOnly: true,
    };

    return new Promise<DeepZoomOrbitResponse>((resolve, reject) => {
      let cleanupAbort: (() => void) | undefined;
      if (signal) {
        const onAbort = () => {
          const pending = this.pendingExportOrbits.get(requestId);
          if (!pending) return;
          this.pendingExportOrbits.delete(requestId);
          pending.cleanupAbort?.();
          this.syncBusy();
          const err =
            typeof DOMException !== 'undefined'
              ? new DOMException('Export orbit computation aborted', 'AbortError')
              : Object.assign(new Error('Export orbit computation aborted'), {
                  name: 'AbortError',
                });
          reject(err);
        };
        signal.addEventListener('abort', onAbort, { once: true });
        cleanupAbort = () => signal.removeEventListener('abort', onAbort);
      }

      this.pendingExportOrbits.set(requestId, { resolve, reject, cleanupAbort });
      this.syncBusy();
      worker.postMessage(req);
    });
  }

  public get busy(): boolean {
    return this.orbitInFlight || this.landmarkInFlight || this.pendingExportOrbits.size > 0;
  }

  public destroy(): void {
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    const resolve = this.pendingLandmarkResolve;
    const exportEntries = Array.from(this.pendingExportOrbits.values());
    this.pendingExportOrbits.clear();
    this.orbitInFlight = false;
    this.hasPendingOrbit = false;
    this.landmarkInFlight = false;
    this.activeLandmarkRequestId = null;
    this.pendingLandmarkResolve = null;
    this.pendingLandmarkReject = null;
    this.syncBusy();
    resolve?.(null);
    const destroyError = new Error('DeepZoomOrchestrator destroyed');
    for (const entry of exportEntries) {
      entry.cleanupAbort?.();
      entry.reject(destroyError);
    }
  }
}
