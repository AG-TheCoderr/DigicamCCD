import { DeviceManager } from './device-manager.js';
import { ExposureLensController } from './exposure-lens-controller.js';
import { FramePipeline } from './frame-pipeline.js';
import { ImagingEngine } from './imaging-engine.js';
import { SensorFusion } from './sensor-fusion.js';
import { BurstCaptureOptions, BurstCaptureResult, CameraEngineError, MediaEnvironment, OutputResolutionConfig, RecordingMode, RecordingOptions, RecordingResult, StillCaptureOptions, StillCaptureResult, TimerCaptureOptions } from './types.js';
import { WorkerHost } from './worker-host.js';
export interface CaptureCallbacks {
    onCaptureStart?: (opId: string, mode: 'still' | 'burst' | 'timer', total?: number) => void;
    onCapturePhase?: (opId: string, phase: 'acquiring' | 'developing' | 'encoding') => void;
    onBurstProgress?: (opId: string, completed: number, total: number) => void;
    onCaptureComplete?: (opId: string, mode: 'still' | 'burst' | 'timer', count: number) => void;
    onCaptureCancelled?: (opId: string, mode: 'still' | 'burst' | 'timer' | 'recording') => void;
    onCaptureFailed?: (opId: string, mode: 'still' | 'burst' | 'timer' | 'recording', error: CameraEngineError) => void;
    onTimerTick?: (opId: string, remainingMs: number, totalMs: number) => void;
    onRecordingStart?: (opId: string, mode: RecordingMode, mimeType: string, fellBackToOriginal: boolean) => void;
    onRecordingStop?: (result: RecordingResult) => void;
    onRecoveryNeeded?: (reason: string, sessionId: number) => Promise<void>;
    getSessionId: () => number;
    getOutputResolution?: () => OutputResolutionConfig;
    nextOperationId: () => string;
}
export declare class CaptureManager {
    private readonly devices;
    private readonly lens;
    private readonly sensors;
    private readonly pipeline;
    private readonly imaging;
    private readonly workerHost;
    private readonly env;
    private readonly callbacks;
    private activeAbort;
    private activeMode;
    private activeOpId;
    private recorder;
    private recordOpId;
    private recordMode;
    private recordRequestedMode;
    private recordFellBack;
    private recordChunks;
    private recordStartMs;
    private recordMimeType;
    private recordMaxTimer;
    private recordStopPromise;
    private recordFinalizeResolve;
    private recordFinalizeReject;
    private recordCancelled;
    private recordTerminalEmitted;
    private devVideoLoopTimer;
    private devVideoInFlight;
    private devVideoFramesProcessed;
    private devVideoFramesDropped;
    private devStreamCleanup;
    constructor(deps: {
        devices: DeviceManager;
        lens: ExposureLensController;
        sensors: SensorFusion;
        pipeline: FramePipeline;
        imaging: ImagingEngine;
        workerHost: WorkerHost;
    }, env: MediaEnvironment | undefined, callbacks: CaptureCallbacks);
    get isBusy(): boolean;
    get isRecording(): boolean;
    get activeOperationId(): string | null;
    get isDevelopedVideoSupported(): boolean;
    getSupportedVideoMimeTypes(): string[];
    captureStill(options?: StillCaptureOptions): Promise<StillCaptureResult>;
    captureBurst(options: BurstCaptureOptions): Promise<BurstCaptureResult>;
    captureTimer(options: TimerCaptureOptions): Promise<StillCaptureResult>;
    startRecording(options?: RecordingOptions): Promise<{
        operationId: string;
        mode: RecordingMode;
        mimeType: string;
        fellBackToOriginal: boolean;
    }>;
    /**
     * Idempotent recording stop: concurrent callers share the exact same finalization promise.
     */
    stopRecording(): Promise<RecordingResult>;
    /**
     * Cancels any active capture/timer/recording and waits for it to settle cleanly
     * (used by camera switching to prevent detached tracks or inconsistent lifecycle state).
     */
    cancelAndWait(): Promise<void>;
    cancel(): boolean;
    private finalizeRecording;
    private cleanupRecordingState;
    private createDevelopedVideoBridge;
    private startDevelopedVideoPump;
    private stopDevelopedVideoPump;
    private captureSingleInternal;
    private tryTakePhoto;
    private decodeBlobToRgba;
    private clearCaptureGuard;
    private ensureIdle;
}
