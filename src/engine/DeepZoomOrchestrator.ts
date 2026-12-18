import type {
  DeepZoomOrbitRequest,
  DeepZoomOrbitResponse,
  DeepZoomWorkerResponse,
  FindNucleusRequest,
} from './math-workers/deepZoom.worker';

export interface WorkerLike {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  terminate(): void;
  onmessage: ((ev: MessageEvent) => void) | null;
  onerror: ((ev: ErrorEvent) => void) | null;
}

export type DeepZoomRequestInput = Omit<DeepZoomOrbitRequest, 'type' | 'requestId'>;
export type FindNucleusInput = Omit<FindNucleusRequest, 'type' | 'requestId'>;

export interface FindNucleusResult {
  cr: string;
  ci: string;
  period: number;
  converged: boolean;
}

/**
 * Latest-Only Dispatch Buffer orchestrating the Rust/WASM deep-zoom WebWorker.
 *
 * Guarantees:
 * - At most 1 orbit calculation is in flight at any time (no backlog explosion during panning).
 * - Never caches stale `(anchor, panOffset)` snapshots while busy: instead records a
 *   `hasPendingOrbit` flag and queries `getLatestRequest()` *after* `onPayloadReady` has folded
 *   the completed anchor and subtracted `appliedPan`, eliminating stale-delta feedback loops.
 * - Multiplexes promise-based minibrot nucleus searches independently over the same WASM worker,
 *   superseding stale nucleus requests on repeated calls or user navigation.
 * - Zero GPU->CPU glitch readbacks and zero `REBASING_WAIT` stalls.
 */
export class DeepZoomOrchestrator {
  private worker: WorkerLike | null = null;
  private orbitInFlight = false;
  private nucleusInFlight = false;
  private reportedBusy = false;
  private nextRequestId = 1;
  private hasPendingOrbit = false;
  private activeNucleusRequestId: number | null = null;
  private pendingNucleusResolve: ((result: FindNucleusResult | null) => void) | null = null;
  private pendingNucleusReject: ((reason: Error) => void) | null = null;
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
    const nextBusy = this.orbitInFlight || this.nucleusInFlight;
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

        if (data.type === 'find-nucleus') {
          if (data.requestId !== this.activeNucleusRequestId) {
            return;
          }
          const resolve = this.pendingNucleusResolve;
          const reject = this.pendingNucleusReject;
          this.activeNucleusRequestId = null;
          this.pendingNucleusResolve = null;
          this.pendingNucleusReject = null;
          this.nucleusInFlight = false;
          this.syncBusy();

          if (data.error) {
            console.error('[DeepZoomOrchestrator] Nucleus search error:', data.error);
            reject?.(new Error(data.error));
          } else {
            resolve?.({
              cr: data.cr,
              ci: data.ci,
              period: data.period,
              converged: data.converged,
            });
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
        const reject = this.pendingNucleusReject;
        this.orbitInFlight = false;
        this.hasPendingOrbit = false;
        this.nucleusInFlight = false;
        this.activeNucleusRequestId = null;
        this.pendingNucleusResolve = null;
        this.pendingNucleusReject = null;
        this.syncBusy();
        reject?.(new Error(err.message || 'Worker fatal error'));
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

  /**
   * Dispatch an arbitrary-precision minibrot nucleus search over the shared WASM worker.
   * Repeated calls supersede any earlier in-flight request (resolving superseded requests to `null`).
   */
  public findNucleus(input: FindNucleusInput): Promise<FindNucleusResult | null> {
    if (this.pendingNucleusResolve) {
      const supersededResolve = this.pendingNucleusResolve;
      this.pendingNucleusResolve = null;
      this.pendingNucleusReject = null;
      this.activeNucleusRequestId = null;
      supersededResolve(null);
    }

    const worker = this.ensureWorker();
    const requestId = this.nextRequestId++;
    this.activeNucleusRequestId = requestId;
    this.nucleusInFlight = true;
    this.syncBusy();

    const req: FindNucleusRequest = {
      ...input,
      type: 'find-nucleus',
      requestId,
    };

    return new Promise<FindNucleusResult | null>((resolve, reject) => {
      this.pendingNucleusResolve = resolve;
      this.pendingNucleusReject = reject;
      worker.postMessage(req);
    });
  }

  /**
   * Cancel any pending nucleus search (e.g., when the user starts panning or zooming).
   * Resolves the pending promise to `null` and ignores any late worker reply.
   */
  public cancelPendingNucleus(): void {
    if (this.activeNucleusRequestId === null && !this.pendingNucleusResolve) {
      return;
    }
    const resolve = this.pendingNucleusResolve;
    this.activeNucleusRequestId = null;
    this.pendingNucleusResolve = null;
    this.pendingNucleusReject = null;
    this.nucleusInFlight = false;
    this.syncBusy();
    resolve?.(null);
  }

  public get busy(): boolean {
    return this.orbitInFlight || this.nucleusInFlight;
  }

  public destroy(): void {
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    const resolve = this.pendingNucleusResolve;
    this.orbitInFlight = false;
    this.hasPendingOrbit = false;
    this.nucleusInFlight = false;
    this.activeNucleusRequestId = null;
    this.pendingNucleusResolve = null;
    this.pendingNucleusReject = null;
    this.syncBusy();
    resolve?.(null);
  }
}
