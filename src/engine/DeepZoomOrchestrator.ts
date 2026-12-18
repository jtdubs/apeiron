import type {
  DeepZoomWorkerRequest,
  DeepZoomWorkerResponse,
} from './math-workers/deepZoom.worker';

export interface WorkerLike {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  terminate(): void;
  onmessage: ((ev: MessageEvent) => void) | null;
  onerror: ((ev: ErrorEvent) => void) | null;
}

export type DeepZoomRequestInput = Omit<DeepZoomWorkerRequest, 'requestId'>;

/**
 * Latest-Only Dispatch Buffer orchestrating the Rust/WASM deep-zoom WebWorker.
 *
 * Guarantees:
 * - At most 1 calculation is in flight at any time (no backlog explosion during panning).
 * - Never caches stale `(anchor, panOffset)` snapshots while busy: instead records a
 *   `hasPending` flag and queries `getLatestRequest()` *after* `onPayloadReady` has folded
 *   the completed anchor and subtracted `appliedPan`, eliminating stale-delta feedback loops.
 * - Zero GPU->CPU glitch readbacks and zero `REBASING_WAIT` stalls.
 */
export class DeepZoomOrchestrator {
  private worker: WorkerLike | null = null;
  private isBusy = false;
  private nextRequestId = 1;
  private hasPending = false;
  private onPayloadReady: (response: DeepZoomWorkerResponse) => void;
  private getLatestRequest: () => DeepZoomRequestInput | null;
  private onBusyChange?: (busy: boolean) => void;
  private workerFactory: () => WorkerLike;

  constructor(
    onPayloadReady: (response: DeepZoomWorkerResponse) => void,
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

  private ensureWorker(): WorkerLike {
    if (!this.worker) {
      this.worker = this.workerFactory();
      this.worker.onmessage = (event: MessageEvent) => {
        const data = event.data as DeepZoomWorkerResponse & { error?: string };

        // Apply payload BEFORE clearing busy / notifying subscribers so store state
        // (anchor + residual panOffset) is already reconciled before any follow-up check.
        if (data.error) {
          console.error('[DeepZoomOrchestrator] Worker error:', data.error);
        } else {
          this.onPayloadReady(data);
        }

        this.isBusy = false;
        this.onBusyChange?.(false);

        if (this.hasPending) {
          this.hasPending = false;
          const fresh = this.getLatestRequest();
          if (fresh) {
            this.dispatch(fresh);
          }
        }
      };
      this.worker.onerror = (err: ErrorEvent) => {
        console.error('[DeepZoomOrchestrator] Worker fatal error:', err.message);
        this.isBusy = false;
        this.hasPending = false;
        this.onBusyChange?.(false);
      };
    }
    return this.worker;
  }

  /**
   * Notify the orchestrator that viewport/render state changed.
   * If idle, immediately queries `getLatestRequest()` and dispatches if needed.
   * If busy, marks `hasPending = true` so fresh post-rebase state is checked on completion.
   */
  public notifyStateChanged(): void {
    if (this.isBusy) {
      this.hasPending = true;
      return;
    }
    const req = this.getLatestRequest();
    if (req) {
      this.dispatch(req);
    }
  }

  private dispatch(input: DeepZoomRequestInput): void {
    const worker = this.ensureWorker();
    this.isBusy = true;
    this.onBusyChange?.(true);
    const req: DeepZoomWorkerRequest = {
      ...input,
      requestId: this.nextRequestId++,
    };
    worker.postMessage(req);
  }

  public get busy(): boolean {
    return this.isBusy;
  }

  public destroy(): void {
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    this.isBusy = false;
    this.hasPending = false;
  }
}
