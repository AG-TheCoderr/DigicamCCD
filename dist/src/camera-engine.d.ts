import { CaptureManager } from './capture-manager.js';
import { DeviceManager } from './device-manager.js';
import { ImageEncoder } from './encoder.js';
import { ExposureLensController } from './exposure-lens-controller.js';
import { FocusAnalyzer } from './focus-analyzer.js';
import { FramePipeline } from './frame-pipeline.js';
import { ImagingEngine } from './imaging-engine.js';
import { SensorFusion, SensorFusionConfig } from './sensor-fusion.js';
import { AspectRatioPreset, BurstCaptureOptions, BurstCaptureResult, CameraCapabilitiesReport, CameraDeviceInfo, CameraProfileDefinition, CameraProfileId, CommandResponse, EngineCommand, EngineEventMap, EngineLifecycleState, EngineSnapshot, ExposureMode, FlashMode, FocusZoneMode, FrameListener, FramePipelineConfig, HalfPressResult, ImagingConfig, LensControlApplyResult, LensControlPatch, MediaEnvironment, OpenCameraOptions, OutputResolutionConfig, RawFrame, RecordingMode, RecordingOptions, RecordingResult, ResolutionPresetId, StillCaptureOptions, StillCaptureResult, TimerCaptureOptions, WhiteBalanceMode } from './types.js';
import { WasmBridge } from './wasm-bridge.js';
import { WorkerHost, WorkerHostOptions } from './worker-host.js';
type EventKey = keyof EngineEventMap;
type EventListener<K extends EventKey> = (payload: EngineEventMap[K]) => void;
export interface CameraEngineOptions {
    wasmSource?: string | URL | ArrayBuffer | Uint8Array;
    env?: MediaEnvironment;
    pipeline?: Partial<FramePipelineConfig>;
    sensors?: Partial<SensorFusionConfig>;
    imaging?: Partial<ImagingConfig>;
    profileId?: CameraProfileId;
    outputResolution?: Partial<OutputResolutionConfig>;
    maxRecoveryAttempts?: number;
    useWorker?: boolean;
    workerOptions?: WorkerHostOptions;
}
export declare class CameraEngine {
    readonly wasm: WasmBridge;
    readonly workerHost: WorkerHost;
    readonly devices: DeviceManager;
    readonly lens: ExposureLensController;
    readonly sensors: SensorFusion;
    readonly pipeline: FramePipeline;
    readonly imaging: ImagingEngine;
    readonly focus: FocusAnalyzer;
    readonly encoder: ImageEncoder;
    readonly capture: CaptureManager;
    private readonly defaultWasmSource?;
    private readonly maxRecoveryAttempts;
    private readonly simdSupported;
    private readonly listeners;
    private state;
    private intentSeq;
    private sessionId;
    private opSeq;
    private lastOpenOptions;
    private outputResolution;
    private shutterGestureSeq;
    private activeShutterGestureId;
    private shutterState;
    private halfPressState;
    private readonly cancelledGestureIds;
    private readonly capturedGestureIds;
    private pendingHalfPressPromise;
    private activeFocusOwner;
    private latestFocusGestureId;
    private activeRecoveryPromise;
    private activeTrackRef;
    private activeTrackEndedHandler;
    private stopDeviceWatch;
    private stopSensorSub;
    private stopFrameSub;
    private stopFocusSub;
    constructor(options?: CameraEngineOptions);
    get lifecycleState(): EngineLifecycleState;
    get currentSessionId(): number;
    on<K extends EventKey>(event: K, listener: EventListener<K>): () => void;
    off<K extends EventKey>(event: K, listener: EventListener<K>): void;
    private syncFrameForwarder;
    subscribeFrames(listener: FrameListener): () => void;
    createFrameStream(): ReadableStream<RawFrame>;
    executeCommand<T = unknown>(command: EngineCommand): Promise<CommandResponse<T>>;
    execute(command: EngineCommand): Promise<unknown>;
    /** Idempotent initialization. */
    init(wasmSource?: string | URL | ArrayBuffer | Uint8Array): Promise<void>;
    discoverDevices(): Promise<CameraDeviceInfo[]>;
    /**
     * Transactional camera open/switch. Safely cancels and settles any active timer,
     * capture, recording, or half-press before bumping sessionId and opening the new session.
     */
    openCamera(options?: OpenCameraOptions): Promise<CameraCapabilitiesReport>;
    /** Semantic alias for switching camera devices safely even mid-capture or mid-recording. */
    switchCamera(options?: OpenCameraOptions): Promise<CameraCapabilitiesReport>;
    /** Idempotent camera close. Immediately invalidates all in-flight open/switch/capture/recovery/focus intents. */
    closeCamera(): void;
    getCapabilities(): CameraCapabilitiesReport;
    getSnapshot(): EngineSnapshot;
    setLensControls(patch: LensControlPatch, strict?: boolean): Promise<LensControlApplyResult>;
    setZoom(zoom: number, strict?: boolean): Promise<LensControlApplyResult>;
    setFlash(flashMode: FlashMode, strict?: boolean): Promise<LensControlApplyResult>;
    setExposure(opts: {
        exposureCompensation?: number;
        exposureMode?: ExposureMode;
    }, strict?: boolean): Promise<LensControlApplyResult>;
    setShutterSpeed(exposureTime: number, strict?: boolean): Promise<LensControlApplyResult>;
    setIso(iso: number, strict?: boolean): Promise<LensControlApplyResult>;
    setWhiteBalance(opts: {
        mode?: WhiteBalanceMode;
        colorTemperature?: number;
    }, strict?: boolean): Promise<LensControlApplyResult>;
    setResolutionPreset(preset: ResolutionPresetId, aspectRatio?: AspectRatioPreset): OutputResolutionConfig;
    setAspectRatio(aspectRatio: AspectRatioPreset): OutputResolutionConfig;
    listProfiles(): CameraProfileDefinition[];
    setProfile(profileId: CameraProfileId, customConfig?: Partial<ImagingConfig>): ImagingConfig;
    setImagingConfig(patch: Partial<ImagingConfig>): ImagingConfig;
    setFocusZones(mode: FocusZoneMode, spotPoint?: {
        x: number;
        y: number;
    }): FocusZoneMode;
    halfPressFocus(gestureId?: number): Promise<HalfPressResult>;
    /**
     * Cancels only the active (or specified) half-press gesture and restores continuous focus if owned.
     * Never poisons subsequent fresh shutter gestures.
     */
    cancelHalfPress(gestureId?: number): boolean;
    /**
     * Full-press shutter capture with explicit gesture ownership:
     * - Direct press from idle allocates a fresh gesture and captures exactly once.
     * - Cancelled half-press invalidates only its own gestureId, never a fresh press.
     * - Duplicate full presses with the same gestureId are rejected cleanly.
     * - Full press while focus is pending waits up to a bounded timeout (250 ms), then captures.
     */
    fullPressCapture(options?: StillCaptureOptions, gestureId?: number): Promise<StillCaptureResult>;
    captureStill(options?: StillCaptureOptions): Promise<StillCaptureResult>;
    captureBurst(options: BurstCaptureOptions): Promise<BurstCaptureResult>;
    captureTimer(options: TimerCaptureOptions): Promise<StillCaptureResult>;
    startRecording(options?: RecordingOptions): Promise<{
        operationId: string;
        mode: RecordingMode;
        mimeType: string;
        fellBackToOriginal: boolean;
    }>;
    stopRecording(): Promise<RecordingResult>;
    cancelCapture(): boolean;
    /**
     * Deduplicated transactional recovery guarded across every await boundary by sessionId.
     */
    recover(reason?: string): Promise<CameraCapabilitiesReport>;
    /** Idempotent disposal releasing all listeners, tracks, timers, worker, and WASM buffers. */
    dispose(): void;
    private reconcilePostCaptureState;
    private attachTrackEndedListener;
    private detachTrackEndedListener;
    private resetShutterToIdle;
    private invalidateActiveFocusOwner;
    private recordCancelledGesture;
    private recordCapturedGesture;
    private isDisposed;
    private ensureNotDisposed;
    private ensureRunning;
    private transition;
    private emit;
}
export {};
