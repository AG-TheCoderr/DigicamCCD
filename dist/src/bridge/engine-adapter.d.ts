import { CameraEngine, CameraEngineOptions } from '../camera-engine.js';
import type { AspectRatioPreset, BurstCaptureOptions, BurstCaptureResult, CameraCapabilitiesReport, CameraDeviceInfo, CameraProfileDefinition, CameraProfileId, EngineEventMap, EngineLifecycleState, EngineSnapshot, FocusMode, FocusZoneMode, FrameListener, HalfPressResult, ImagingConfig, LensControlApplyResult, LensControlPatch, OpenCameraOptions, OutputResolutionConfig, RecordingOptions, RecordingResult, ResolutionPresetId, StabilityState, StillCaptureOptions, StillCaptureResult, TimerCaptureOptions } from '../types.js';
/**
 * Layer 1: Engine Adapter
 *
 * Isolates Bridge 01 from direct coupling to CameraEngine V0.3.1 internals.
 * Skins never receive this adapter or raw MediaStreamTracks.
 */
export declare class EngineAdapter {
    private readonly engine;
    constructor(engineOrOptions?: CameraEngine | CameraEngineOptions);
    get lifecycleState(): EngineLifecycleState;
    get sessionId(): number;
    get isBusy(): boolean;
    get isRecording(): boolean;
    get isWasmReady(): boolean;
    getActiveTrack(): MediaStreamTrack | null;
    getSnapshot(): EngineSnapshot;
    getCapabilities(): CameraCapabilitiesReport;
    on<K extends keyof EngineEventMap>(event: K, listener: (payload: EngineEventMap[K]) => void): () => void;
    subscribeFrames(listener: FrameListener): () => void;
    init(wasmSource?: string | URL | ArrayBuffer | Uint8Array): Promise<void>;
    discoverDevices(): Promise<CameraDeviceInfo[]>;
    openCamera(options?: OpenCameraOptions): Promise<CameraCapabilitiesReport>;
    switchCamera(options?: OpenCameraOptions): Promise<CameraCapabilitiesReport>;
    closeCamera(): void;
    recover(reason?: string): Promise<CameraCapabilitiesReport>;
    setLensControls(patch: LensControlPatch, strict?: boolean): Promise<LensControlApplyResult>;
    snapshotFocusMode(): FocusMode | null;
    setFocusZones(mode: FocusZoneMode, spotPoint?: {
        x: number;
        y: number;
    }): FocusZoneMode;
    halfPressFocus(gestureId?: number): Promise<HalfPressResult>;
    cancelHalfPress(gestureId?: number): boolean;
    fullPressCapture(options?: StillCaptureOptions, gestureId?: number): Promise<StillCaptureResult>;
    captureStill(options?: StillCaptureOptions): Promise<StillCaptureResult>;
    captureBurst(options: BurstCaptureOptions): Promise<BurstCaptureResult>;
    captureTimer(options: TimerCaptureOptions): Promise<StillCaptureResult>;
    cancelCapture(): boolean;
    startRecording(options?: RecordingOptions): Promise<{
        operationId: string;
        mode: import("../types.js").RecordingMode;
        mimeType: string;
        fellBackToOriginal: boolean;
    }>;
    stopRecording(): Promise<RecordingResult>;
    setResolutionPreset(preset: ResolutionPresetId, aspectRatio?: AspectRatioPreset): OutputResolutionConfig;
    setAspectRatio(aspectRatio: AspectRatioPreset): OutputResolutionConfig;
    listProfiles(): CameraProfileDefinition[];
    getActiveProfile(): CameraProfileDefinition;
    getImagingConfig(): ImagingConfig;
    setProfile(profileId: CameraProfileId, customConfig?: Partial<ImagingConfig>): ImagingConfig;
    setImagingConfig(patch: Partial<ImagingConfig>): ImagingConfig;
    getSensorState(): StabilityState;
    getSensorAvailability(): {
        gyroscope: boolean;
        deviceMotion: boolean;
        deviceOrientation: boolean;
        screenOrientation: boolean;
    };
    pushMotionSample(sample: Parameters<CameraEngine['sensors']['pushMotionSample']>[0]): StabilityState;
    pushOrientationSample(sample: Parameters<CameraEngine['sensors']['pushOrientationSample']>[0]): StabilityState;
    dispose(): void;
}
