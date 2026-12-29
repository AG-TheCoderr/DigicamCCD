import { WasmBridge } from './wasm-bridge.js';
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
export declare class WorkerHost {
    private readonly fallbackBridge;
    private readonly preferWorker;
    private readonly maxQueueJobs;
    private readonly maxQueueBytes;
    private readonly maxSingleFrameBytes;
    private readonly recycleThresholdBytes;
    private wasmBytes;
    private worker;
    private workerReady;
    private disposed;
    private reqSeq;
    private queuedBytes;
    private lastWasmMemoryBytes;
    private pending;
    private recycleScheduled;
    constructor(fallbackBridge: WasmBridge, options?: WorkerHostOptions);
    get isWorkerActive(): boolean;
    get inFlightCount(): number;
    get inFlightBytes(): number;
    get wasmMemoryBytes(): number;
    init(wasmSource: string | URL | ArrayBuffer | Uint8Array): Promise<void>;
    developAndEncode(rgba: Uint8ClampedArray, width: number, height: number, opts: {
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
    }): Promise<{
        bytes: Uint8Array;
        width: number;
        height: number;
        orientMs: number;
        resizeMs: number;
        imagingMs: number;
        encodeMs: number;
        transferMs: number;
    }>;
    processImaging(rgba: Uint8ClampedArray, width: number, height: number, params: Float32Array, curveLut: Uint8Array | null, signal?: AbortSignal): Promise<Uint8ClampedArray>;
    /**
     * Safely recycle the worker when idle to reclaim grown WASM linear memory without losing engine state.
     */
    recycleIdleWorker(): Promise<void>;
    /**
     * Force-terminate and respawn the worker (used on crash recovery or hard cancellation).
     */
    resetWorker(): Promise<void>;
    dispose(): void;
    private spawnWorker;
    private dispatch;
    private handleWorkerMessage;
    private handleWorkerCrash;
    private terminateWorker;
    private rejectAllPending;
}
