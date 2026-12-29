import { SensorFusion } from './sensor-fusion.js';
import { CaptureSource, FacingMode, FrameListener, FramePipelineConfig, MediaEnvironment, RawFrame } from './types.js';
import { WasmBridge } from './wasm-bridge.js';
export declare class FramePipeline {
    private readonly cfg;
    private readonly wasm;
    private readonly sensors;
    private readonly env;
    private track;
    private hiddenVideo;
    private hiddenCanvas;
    private facingMode;
    private sessionId;
    private ring;
    private ringBytes;
    private nextFrameId;
    private running;
    private loopTimer;
    private readerAbort;
    private activeExtractPromise;
    private listeners;
    private canvas;
    private ctx;
    constructor(wasm: WasmBridge, sensors: SensorFusion, env?: MediaEnvironment, config?: Partial<FramePipelineConfig>);
    get isRunning(): boolean;
    get bufferCount(): number;
    get bufferedBytes(): number;
    getLatestFrame(maxAgeMs?: number): RawFrame | null;
    getBufferedFrames(): RawFrame[];
    subscribe(listener: FrameListener): () => void;
    /**
     * Backpressure-aware ReadableStream<RawFrame> using latest-frame-wins (drop-oldest) policy.
     * Respects `controller.desiredSize` so slow consumers always receive the newest frame
     * without unbounded queue growth.
     */
    createReadableStream(): ReadableStream<RawFrame>;
    start(track: MediaStreamTrack, facingMode?: FacingMode, sessionId?: number): void;
    stop(): void;
    /**
     * Acquire a single guaranteed-fresh frame on demand. Never silently returns a stale cached frame.
     * Deduplicates concurrent in-flight extractions to avoid competing readbacks.
     */
    acquireFrame(expectedSessionId?: number): Promise<RawFrame>;
    /**
     * Commit an externally acquired frame (e.g. from ImageCapture.takePhoto()) with optional
     * single-pass orientation normalization.
     */
    normalizeExternalFrame(width: number, height: number, rawRgba: Uint8ClampedArray, captureSource: CaptureSource, sourceTimestampMs: number, explicitRotationDeg?: 0 | 90 | 180 | 270): RawFrame;
    private schedulePollLoop;
    private runTrackProcessorLoop;
    private extractOnce;
    private drawToRgba;
    private commitFrame;
}
