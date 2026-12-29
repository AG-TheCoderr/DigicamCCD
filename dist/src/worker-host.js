import { CameraEngineError } from './types.js';
import { resolveWasmBytes } from './wasm-bridge.js';
/**
 * Manages off-main-thread WASM imaging & encoding via Web Worker (browser) or
 * `node:worker_threads` (Node), with byte-capped queues, transferable ownership,
 * cancellation checkpoints, and idle worker recycling to reclaim WASM linear memory.
 */
export class WorkerHost {
    fallbackBridge;
    preferWorker;
    maxQueueJobs;
    maxQueueBytes;
    maxSingleFrameBytes;
    recycleThresholdBytes;
    wasmBytes = null;
    worker = null;
    workerReady = false;
    disposed = false;
    reqSeq = 1;
    queuedBytes = 0;
    lastWasmMemoryBytes = 0;
    pending = new Map();
    recycleScheduled = false;
    constructor(fallbackBridge, options = {}) {
        this.fallbackBridge = fallbackBridge;
        this.preferWorker = options.useWorker ?? true;
        this.maxQueueJobs = options.maxQueueJobs ?? 3;
        this.maxQueueBytes = options.maxQueueBytes ?? 96 * 1024 * 1024;
        this.maxSingleFrameBytes = options.maxSingleFrameBytes ?? 64 * 1024 * 1024;
        this.recycleThresholdBytes = options.recycleMemoryThresholdBytes ?? 64 * 1024 * 1024;
    }
    get isWorkerActive() {
        return this.worker !== null && this.workerReady && !this.disposed;
    }
    get inFlightCount() {
        return this.pending.size;
    }
    get inFlightBytes() {
        return this.queuedBytes;
    }
    get wasmMemoryBytes() {
        return this.lastWasmMemoryBytes || this.fallbackBridge.memoryBytes;
    }
    async init(wasmSource) {
        if (this.disposed) {
            throw new CameraEngineError('INVALID_STATE', 'WorkerHost has been disposed');
        }
        if (this.wasmBytes && this.fallbackBridge.isReady) {
            return; // Idempotent init
        }
        const bytes = await resolveWasmBytes(wasmSource);
        this.wasmBytes = bytes;
        await this.fallbackBridge.load(bytes.slice(0));
        if (!this.preferWorker)
            return;
        try {
            await this.spawnWorker();
        }
        catch {
            this.worker = null;
            this.workerReady = false;
        }
    }
    async developAndEncode(rgba, width, height, opts) {
        if (opts.signal?.aborted) {
            throw new CameraEngineError('CAPTURE_ABORTED', 'Capture cancelled before worker dispatch');
        }
        const frameBytes = width * height * 4;
        if (!Number.isFinite(frameBytes) || frameBytes <= 0 || rgba.byteLength < frameBytes) {
            throw new CameraEngineError('INVALID_PARAMS', `Invalid RGBA frame buffer for ${width}x${height}`);
        }
        if (frameBytes > this.maxSingleFrameBytes) {
            throw new CameraEngineError('MEMORY_LIMIT_EXCEEDED', `Single frame (${(frameBytes / (1024 * 1024)).toFixed(1)} MiB) exceeds memory cap (${(this.maxSingleFrameBytes / (1024 * 1024)).toFixed(1)} MiB)`, { frameBytes, maxSingleFrameBytes: this.maxSingleFrameBytes });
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
        let rgbaBuf;
        if (opts.transferOwnership &&
            rgba.byteOffset === 0 &&
            rgba.byteLength === rgba.buffer.byteLength &&
            rgba.buffer instanceof ArrayBuffer) {
            rgbaBuf = rgba.buffer;
        }
        else {
            const copy = new Uint8ClampedArray(frameBytes);
            copy.set(rgba.subarray(0, frameBytes));
            rgbaBuf = copy.buffer;
        }
        const result = (await this.dispatch({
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
        }, frameBytes, [rgbaBuf], opts.signal));
        const totalWall = performance.now() - tTransferStart;
        const wasmWork = result.orientMs + result.resizeMs + result.imagingMs + result.encodeMs;
        const transferMs = Number(Math.max(0, totalWall - wasmWork).toFixed(2));
        this.lastWasmMemoryBytes = result.wasmMemoryBytes ?? this.lastWasmMemoryBytes;
        // Safely recycle idle worker if WASM linear memory grew past threshold (cannot shrink in-place)
        if (this.pending.size === 0 &&
            this.lastWasmMemoryBytes > this.recycleThresholdBytes &&
            !this.recycleScheduled &&
            !this.disposed) {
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
    async processImaging(rgba, width, height, params, curveLut, signal) {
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
        const result = (await this.dispatch({
            type: 'processImaging',
            rgba: rgbaBuf,
            width,
            height,
            params: new Float32Array(params),
            curveLut: curveLut ? new Uint8Array(curveLut) : null,
        }, frameBytes, [rgbaBuf], signal));
        return new Uint8ClampedArray(result.rgba);
    }
    /**
     * Safely recycle the worker when idle to reclaim grown WASM linear memory without losing engine state.
     */
    async recycleIdleWorker() {
        if (this.disposed || this.pending.size > 0 || !this.wasmBytes || !this.preferWorker) {
            return;
        }
        await this.terminateWorker();
        try {
            await this.spawnWorker();
        }
        catch {
            this.worker = null;
            this.workerReady = false;
        }
    }
    /**
     * Force-terminate and respawn the worker (used on crash recovery or hard cancellation).
     */
    async resetWorker() {
        if (this.disposed)
            return;
        this.rejectAllPending(new CameraEngineError('CAPTURE_ABORTED', 'Worker reset cancelled pending jobs'));
        await this.terminateWorker();
        if (this.wasmBytes && this.preferWorker) {
            try {
                await this.spawnWorker();
            }
            catch {
                this.worker = null;
                this.workerReady = false;
            }
        }
    }
    dispose() {
        if (this.disposed)
            return;
        this.disposed = true;
        this.rejectAllPending(new CameraEngineError('INVALID_STATE', 'WorkerHost disposed'));
        void this.terminateWorker();
        this.wasmBytes = null;
    }
    async spawnWorker() {
        if (!this.wasmBytes)
            return;
        await this.terminateWorker();
        const workerUrl = new URL('./imaging-worker.js', import.meta.url);
        let w;
        if (typeof Worker !== 'undefined') {
            const native = new Worker(workerUrl, { type: 'module' });
            w = {
                postMessage: (msg, transfer) => native.postMessage(msg, transfer ?? []),
                terminate: () => native.terminate(),
                onMessage: (fn) => {
                    native.onmessage = (ev) => fn(ev.data);
                },
                onError: (fn) => {
                    native.onerror = (ev) => fn(new Error(ev.message || 'Worker error'));
                },
            };
        }
        else {
            const wt = await import('node:worker_threads');
            const native = new wt.Worker(workerUrl);
            native.unref();
            w = {
                postMessage: (msg, transfer) => native.postMessage(msg, transfer),
                terminate: () => native.terminate(),
                onMessage: (fn) => {
                    native.on('message', (data) => fn(data));
                },
                onError: (fn) => {
                    native.on('error', (err) => fn(err));
                    native.on('exit', (code) => {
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
        const initRes = (await this.dispatch({ type: 'init', wasmBytes: wasmCopy }, 0, [wasmCopy]));
        this.lastWasmMemoryBytes = initRes?.wasmMemoryBytes ?? 0;
        this.workerReady = true;
    }
    dispatch(payload, jobBytes, transfer = [], signal) {
        if (!this.worker) {
            return Promise.reject(new CameraEngineError('WORKER_ERROR', 'Worker is not running'));
        }
        if (signal?.aborted) {
            return Promise.reject(new CameraEngineError('CAPTURE_ABORTED', 'Worker job aborted'));
        }
        if (this.pending.size >= this.maxQueueJobs || this.queuedBytes + jobBytes > this.maxQueueBytes) {
            return Promise.reject(new CameraEngineError('MEMORY_LIMIT_EXCEEDED', `Worker queue limit exceeded (${this.pending.size}/${this.maxQueueJobs} jobs, ${this.queuedBytes + jobBytes}/${this.maxQueueBytes} bytes)`));
        }
        const id = this.reqSeq++;
        this.queuedBytes += jobBytes;
        return new Promise((resolve, reject) => {
            const job = { id, bytes: jobBytes, resolve, reject };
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
                this.worker.postMessage({ ...payload, id }, transfer);
            }
            catch (err) {
                this.pending.delete(id);
                this.queuedBytes = Math.max(0, this.queuedBytes - job.bytes);
                job.cleanupAbort?.();
                reject(new CameraEngineError('WORKER_ERROR', 'Failed to post message to imaging worker', undefined, err));
            }
        });
    }
    handleWorkerMessage(res) {
        const job = this.pending.get(res.id);
        if (!job)
            return;
        this.pending.delete(res.id);
        this.queuedBytes = Math.max(0, this.queuedBytes - job.bytes);
        job.cleanupAbort?.();
        if (res.ok) {
            job.resolve(res.result);
        }
        else {
            job.reject(new CameraEngineError(res.code, res.message));
        }
    }
    handleWorkerCrash(crashedWorker, err) {
        if (this.worker !== crashedWorker)
            return;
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
    async terminateWorker() {
        const w = this.worker;
        this.worker = null;
        this.workerReady = false;
        if (w) {
            try {
                await w.terminate();
            }
            catch {
                // Ignore termination errors
            }
        }
    }
    rejectAllPending(err) {
        for (const job of this.pending.values()) {
            job.cleanupAbort?.();
            job.reject(err);
        }
        this.pending.clear();
        this.queuedBytes = 0;
    }
}
