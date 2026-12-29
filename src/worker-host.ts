import { CameraEngineError } from './types.js';
import { resolveWasmBytes, WasmBridge } from './wasm-bridge.js';
import type { WorkerResponse } from './imaging-worker.js';

interface WorkerLike {
  postMessage(msg: unknown, transfer?: Transferable[]): void;
  terminate(): Promise<unknown> | void;
  onMessage(handler: (data: WorkerResponse) => void): void;
  onError(handler: (err: Error) => void): void;
}

interface PendingJob {
  id: number;
  bytes: number;
  resolve: (value: unknown) => void;
  reject: (err: unknown) => void;
  cleanupAbort?: () => void;
}

export interface WorkerHostOptions {
  useWorker?: boolean;
  /** Maximum concurrent in-flight worker jobs (default 3). */
  maxQueueJobs?: number;
  /** Maximum queued bytes across all active worker jobs (default 96 MiB). */
  maxQueueBytes?: number;
  /** Maximum single input frame byte size allowed (default 64 MiB ~ 16 MP RGBA8). */
  maxSingleFrameBytes?: number;
  /** Recycle idle worker automatically when WASM linear memory exceeds this threshold (default 64 MiB). */
  recycleMemoryThresholdBytes?: number;
}

/**
 * Manages off-main-thread WASM imaging & encoding via Web Worker (browser) or
 * `node:worker_threads` (Node), with byte-capped queues, transferable ownership,
 * cancellation checkpoints, and idle worker recycling to reclaim WASM linear memory.
 */
export class WorkerHost {
  private readonly fallbackBridge: WasmBridge;
  private readonly preferWorker: boolean;
  private readonly maxQueueJobs: number;
  private readonly maxQueueBytes: number;
  private readonly maxSingleFrameBytes: number;
  private readonly recycleThresholdBytes: number;
  private wasmBytes: ArrayBuffer | null = null;
  private worker: WorkerLike | null = null;
  private workerReady = false;
  private disposed = false;
  private reqSeq = 1;
  private queuedBytes = 0;
  private lastWasmMemoryBytes = 0;
  private pending = new Map<number, PendingJob>();
  private recycleScheduled = false;

  constructor(fallbackBridge: WasmBridge, options: WorkerHostOptions = {}) {
    this.fallbackBridge = fallbackBridge;
    this.preferWorker = options.useWorker ?? true;
    this.maxQueueJobs = options.maxQueueJobs ?? 3;
    this.maxQueueBytes = options.maxQueueBytes ?? 96 * 1024 * 1024;
    this.maxSingleFrameBytes = options.maxSingleFrameBytes ?? 64 * 1024 * 1024;
    this.recycleThresholdBytes = options.recycleMemoryThresholdBytes ?? 64 * 1024 * 1024;
  }

  get isWorkerActive(): boolean {
    return this.worker !== null && this.workerReady && !this.disposed;
  }

  get inFlightCount(): number {
    return this.pending.size;
  }

  get inFlightBytes(): number {
    return this.queuedBytes;
  }

  get wasmMemoryBytes(): number {
    return this.lastWasmMemoryBytes || this.fallbackBridge.memoryBytes;
  }

  async init(wasmSource: string | URL | ArrayBuffer | Uint8Array): Promise<void> {
    if (this.disposed) {
      throw new CameraEngineError('INVALID_STATE', 'WorkerHost has been disposed');
    }
    if (this.wasmBytes && this.fallbackBridge.isReady) {
      return; // Idempotent init
    }
    const bytes = await resolveWasmBytes(wasmSource);
    this.wasmBytes = bytes;
    await this.fallbackBridge.load(bytes.slice(0));

    if (!this.preferWorker) return;
    try {
      await this.spawnWorker();
    } catch {
      this.worker = null;
      this.workerReady = false;
    }
  }

  async developAndEncode(
    rgba: Uint8ClampedArray,
    width: number,
    height: number,
    opts: {
      rotationDeg: 0 | 90 | 180 | 270;
      flipH: boolean;
      flipV: boolean;
      maxWidth?: number;
      maxHeight?: number;
      aspectNum?: number;
      aspectDen?: number;
      applyImaging: boolean;
      params: Float32Array;
      curveLut: Uint8Array | null;
      format: 'jpeg' | 'png';
      quality: number;
      metaKv: string;
      /** When true, transfers ownership of rgba.buffer directly (zero-copy) if unshared. */
      transferOwnership?: boolean;
      signal?: AbortSignal;
    },
  ): Promise<{
    bytes: Uint8Array;
    width: number;
    height: number;
    orientMs: number;
    resizeMs: number;
    imagingMs: number;
    encodeMs: number;
    transferMs: number;
  }> {
    if (opts.signal?.aborted) {
      throw new CameraEngineError('CAPTURE_ABORTED', 'Capture cancelled before worker dispatch');
    }

    const frameBytes = width * height * 4;
    if (!Number.isFinite(frameBytes) || frameBytes <= 0 || rgba.byteLength < frameBytes) {
      throw new CameraEngineError('INVALID_PARAMS', `Invalid RGBA frame buffer for ${width}x${height}`);
    }
    if (frameBytes > this.maxSingleFrameBytes) {
      throw new CameraEngineError(
        'MEMORY_LIMIT_EXCEEDED',
        `Single frame (${(frameBytes / (1024 * 1024)).toFixed(1)} MiB) exceeds memory cap (${(this.maxSingleFrameBytes / (1024 * 1024)).toFixed(1)} MiB)`,
        { frameBytes, maxSingleFrameBytes: this.maxSingleFrameBytes },
      );
    }

    if (!this.isWorkerActive) {
      const res = this.fallbackBridge.developAndEncode(rgba, width, height, opts);
      this.lastWasmMemoryBytes = res.wasmMemoryBytes;
      return {
        bytes: res.bytes,
        width: res.width,
        height: res.height,
        orientMs: res.orientMs,
        resizeMs: res.resizeMs,
        imagingMs: res.imagingMs,
        encodeMs: res.encodeMs,
        transferMs: 0,
      };
    }

    const tTransferStart = performance.now();
    let rgbaBuf: ArrayBuffer;
    if (
      opts.transferOwnership &&
      rgba.byteOffset === 0 &&
      rgba.byteLength === rgba.buffer.byteLength &&
      rgba.buffer instanceof ArrayBuffer
    ) {
      rgbaBuf = rgba.buffer;
    } else {
      const copy = new Uint8ClampedArray(frameBytes);
      copy.set(rgba.subarray(0, frameBytes));
      rgbaBuf = copy.buffer;
    }

    const result = (await this.dispatch(
      {
        type: 'developAndEncode',
        rgba: rgbaBuf,
        width,
        height,
        rotationDeg: opts.rotationDeg,
        flipH: opts.flipH,
        flipV: opts.flipV,
        maxWidth: opts.maxWidth,
        maxHeight: opts.maxHeight,
        aspectNum: opts.aspectNum,
        aspectDen: opts.aspectDen,
        applyImaging: opts.applyImaging,
        params: new Float32Array(opts.params),
        curveLut: opts.curveLut ? new Uint8Array(opts.curveLut) : null,
        format: opts.format,
        quality: opts.quality,
        metaKv: opts.metaKv,
      },
      frameBytes,
      [rgbaBuf],
      opts.signal,
    )) as {
      bytes: ArrayBuffer;
      width: number;
      height: number;
      orientMs: number;
      resizeMs: number;
      imagingMs: number;
      encodeMs: number;
      wasmMemoryBytes: number;
    };

    const totalWall = performance.now() - tTransferStart;
    const wasmWork = result.orientMs + result.resizeMs + result.imagingMs + result.encodeMs;
    const transferMs = Number(Math.max(0, totalWall - wasmWork).toFixed(2));
    this.lastWasmMemoryBytes = result.wasmMemoryBytes ?? this.lastWasmMemoryBytes;

    // Safely recycle idle worker if WASM linear memory grew past threshold (cannot shrink in-place)
    if (
      this.pending.size === 0 &&
      this.lastWasmMemoryBytes > this.recycleThresholdBytes &&
      !this.recycleScheduled &&
      !this.disposed
    ) {
      this.recycleScheduled = true;
      void this.recycleIdleWorker().finally(() => {
        this.recycleScheduled = false;
      });
    }

    return {
      bytes: new Uint8Array(result.bytes),
      width: result.width,
      height: result.height,
      orientMs: result.orientMs,
      resizeMs: result.resizeMs,
      imagingMs: result.imagingMs,
      encodeMs: result.encodeMs,
      transferMs,
    };
  }

  async processImaging(
    rgba: Uint8ClampedArray,
    width: number,
    height: number,
    params: Float32Array,
    curveLut: Uint8Array | null,
    signal?: AbortSignal,
  ): Promise<Uint8ClampedArray> {
    if (signal?.aborted) {
      throw new CameraEngineError('CAPTURE_ABORTED', 'Imaging cancelled before worker dispatch');
    }
    const frameBytes = width * height * 4;
    if (frameBytes > this.maxSingleFrameBytes) {
      throw new CameraEngineError('MEMORY_LIMIT_EXCEEDED', `Frame exceeds memory cap (${this.maxSingleFrameBytes} bytes)`);
    }
    if (!this.isWorkerActive) {
      return this.fallbackBridge.processImaging(rgba, width, height, params, curveLut);
    }

    const copy = new Uint8ClampedArray(frameBytes);
    copy.set(rgba.subarray(0, frameBytes));
    const rgbaBuf = copy.buffer;

    const result = (await this.dispatch(
      {
        type: 'processImaging',
        rgba: rgbaBuf,
        width,
        height,
        params: new Float32Array(params),
        curveLut: curveLut ? new Uint8Array(curveLut) : null,
      },
      frameBytes,
      [rgbaBuf],
      signal,
    )) as { rgba: ArrayBuffer };

    return new Uint8ClampedArray(result.rgba);
  }

  /**
   * Safely recycle the worker when idle to reclaim grown WASM linear memory without losing engine state.
   */
  async recycleIdleWorker(): Promise<void> {
    if (this.disposed || this.pending.size > 0 || !this.wasmBytes || !this.preferWorker) {
      return;
    }
    await this.terminateWorker();
    try {
      await this.spawnWorker();
    } catch {
      this.worker = null;
      this.workerReady = false;
    }
  }

  /**
   * Force-terminate and respawn the worker (used on crash recovery or hard cancellation).
   */
  async resetWorker(): Promise<void> {
    if (this.disposed) return;
    this.rejectAllPending(new CameraEngineError('CAPTURE_ABORTED', 'Worker reset cancelled pending jobs'));
    await this.terminateWorker();
    if (this.wasmBytes && this.preferWorker) {
      try {
        await this.spawnWorker();
      } catch {
        this.worker = null;
        this.workerReady = false;
      }
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.rejectAllPending(new CameraEngineError('INVALID_STATE', 'WorkerHost disposed'));
    void this.terminateWorker();
    this.wasmBytes = null;
  }

  private async spawnWorker(): Promise<void> {
    if (!this.wasmBytes) return;
    await this.terminateWorker();

    const workerUrl = new URL('./imaging-worker.js', import.meta.url);
    let w: WorkerLike;

    if (typeof Worker !== 'undefined') {
      const native = new Worker(workerUrl, { type: 'module' });
      w = {
        postMessage: (msg, transfer) => native.postMessage(msg, transfer ?? []),
        terminate: () => native.terminate(),
        onMessage: (fn) => {
          native.onmessage = (ev: MessageEvent<WorkerResponse>) => fn(ev.data);
        },
        onError: (fn) => {
          native.onerror = (ev: ErrorEvent) => fn(new Error(ev.message || 'Worker error'));
        },
      };
    } else {
      const wt = await import('node:worker_threads');
      const native = new wt.Worker(workerUrl);
      native.unref();
      w = {
        postMessage: (msg, transfer) =>
          native.postMessage(
            msg,
            transfer as unknown as Array<import('node:worker_threads').TransferListItem>,
          ),
        terminate: () => native.terminate(),
        onMessage: (fn) => {
          native.on('message', (data: WorkerResponse) => fn(data));
        },
        onError: (fn) => {
          native.on('error', (err: Error) => fn(err));
          native.on('exit', (code: number) => {
            if (code !== 0 && this.worker === w) {
              fn(new Error(`Worker exited unexpectedly with code ${code}`));
            }
          });
        },
      };
    }

    w.onMessage((res) => this.handleWorkerMessage(res));
    w.onError((err) => this.handleWorkerCrash(w, err));

    this.worker = w;
    const wasmCopy = this.wasmBytes.slice(0);
    const initRes = (await this.dispatch({ type: 'init', wasmBytes: wasmCopy }, 0, [wasmCopy])) as {
      ready: boolean;
      wasmMemoryBytes?: number;
    };
    this.lastWasmMemoryBytes = initRes?.wasmMemoryBytes ?? 0;
    this.workerReady = true;
  }

  private dispatch(
    payload: Record<string, unknown>,
    jobBytes: number,
    transfer: Transferable[] = [],
    signal?: AbortSignal,
  ): Promise<unknown> {
    if (!this.worker) {
      return Promise.reject(new CameraEngineError('WORKER_ERROR', 'Worker is not running'));
    }
    if (signal?.aborted) {
      return Promise.reject(new CameraEngineError('CAPTURE_ABORTED', 'Worker job aborted'));
    }
    if (this.pending.size >= this.maxQueueJobs || this.queuedBytes + jobBytes > this.maxQueueBytes) {
      return Promise.reject(
        new CameraEngineError(
          'MEMORY_LIMIT_EXCEEDED',
          `Worker queue limit exceeded (${this.pending.size}/${this.maxQueueJobs} jobs, ${this.queuedBytes + jobBytes}/${this.maxQueueBytes} bytes)`,
        ),
      );
    }

    const id = this.reqSeq++;
    this.queuedBytes += jobBytes;

    return new Promise((resolve, reject) => {
      const job: PendingJob = { id, bytes: jobBytes, resolve, reject };
      if (signal) {
        const onAbort = () => {
          if (this.pending.delete(id)) {
            this.queuedBytes = Math.max(0, this.queuedBytes - job.bytes);
            reject(new CameraEngineError('CAPTURE_ABORTED', 'Worker job cancelled'));
          }
        };
        signal.addEventListener('abort', onAbort, { once: true });
        job.cleanupAbort = () => signal.removeEventListener('abort', onAbort);
      }

      this.pending.set(id, job);
      try {
        this.worker!.postMessage({ ...payload, id }, transfer);
      } catch (err) {
        this.pending.delete(id);
        this.queuedBytes = Math.max(0, this.queuedBytes - job.bytes);
        job.cleanupAbort?.();
        reject(new CameraEngineError('WORKER_ERROR', 'Failed to post message to imaging worker', undefined, err));
      }
    });
  }

  private handleWorkerMessage(res: WorkerResponse): void {
    const job = this.pending.get(res.id);
    if (!job) return;
    this.pending.delete(res.id);
    this.queuedBytes = Math.max(0, this.queuedBytes - job.bytes);
    job.cleanupAbort?.();

    if (res.ok) {
      job.resolve(res.result);
    } else {
      job.reject(new CameraEngineError(res.code as CameraEngineError['code'], res.message));
    }
  }

  private handleWorkerCrash(crashedWorker: WorkerLike, err: Error): void {
    if (this.worker !== crashedWorker) return;
    this.worker = null;
    this.workerReady = false;
    this.rejectAllPending(new CameraEngineError('WORKER_ERROR', `Imaging worker crashed: ${err.message}`, undefined, err));
    if (!this.disposed && this.wasmBytes && this.preferWorker) {
      void this.spawnWorker().catch(() => {
        this.worker = null;
        this.workerReady = false;
      });
    }
  }

  private async terminateWorker(): Promise<void> {
    const w = this.worker;
    this.worker = null;
    this.workerReady = false;
    if (w) {
      try {
        await w.terminate();
      } catch {
        // Ignore termination errors
      }
    }
  }

  private rejectAllPending(err: CameraEngineError): void {
    for (const job of this.pending.values()) {
      job.cleanupAbort?.();
      job.reject(err);
    }
    this.pending.clear();
    this.queuedBytes = 0;
  }
}
