export declare const ENGINE_API_VERSION: "0.3.1";
export type EngineErrorCode = 'PERMISSION_DENIED' | 'DEVICE_NOT_FOUND' | 'UNSUPPORTED_CAPABILITY' | 'CAPTURE_ABORTED' | 'CAPTURE_BUSY' | 'TRACK_ENDED' | 'WASM_NOT_LOADED' | 'ENCODE_FAILED' | 'INVALID_STATE' | 'INVALID_PARAMS' | 'MEMORY_LIMIT_EXCEEDED' | 'WORKER_ERROR' | 'RECOVERY_FAILED' | 'STALE_OPERATION' | 'UNKNOWN';
export declare class CameraEngineError extends Error {
    readonly code: EngineErrorCode;
    readonly details?: Record<string, unknown>;
    constructor(code: EngineErrorCode, message: string, details?: Record<string, unknown>, cause?: unknown);
}
export interface NumericRange {
    min: number;
    max: number;
    step?: number;
}
export interface SupportedResolution {
    width: number;
    height: number;
    aspectRatio: number;
    /** True when inferred from capability min/max ranges rather than directly probed. */
    estimated?: boolean;
}
export type FacingMode = 'user' | 'environment' | 'left' | 'right' | 'unknown';
export interface CameraDeviceInfo {
    deviceId: string;
    groupId: string;
    label: string;
    facingMode: FacingMode;
}
export type FocusMode = 'continuous' | 'single-shot' | 'manual' | 'none';
export type ExposureMode = 'continuous' | 'manual' | 'none';
export type WhiteBalanceMode = 'continuous' | 'manual' | 'none';
export type FlashMode = 'off' | 'on' | 'auto' | 'torch';
export type ResolutionPresetId = '8mp' | '5mp' | '4mp' | '2mp' | '1mp' | '0.5mp' | 'vga' | 'qvga' | 'native';
export type AspectRatioPreset = '4:3' | '3:2' | '16:9' | '1:1' | 'native';
export interface ResolutionPresetSpec {
    id: ResolutionPresetId;
    label: string;
    approxMegapixels: number | null;
    width: number | null;
    height: number | null;
}
export interface OutputResolutionConfig {
    preset: ResolutionPresetId;
    aspectRatio: AspectRatioPreset;
}
export interface ResolutionPlan {
    preset: ResolutionPresetId;
    aspectRatio: AspectRatioPreset;
    requestedWidth: number | null;
    requestedHeight: number | null;
    aspectNum: number;
    aspectDen: number;
}
export type FocusZoneMode = 'grid-3x3' | 'grid-5x3' | 'center-weighted' | 'spot';
export type FocusAnalysisState = 'analyzing' | 'stable' | 'uncertain' | 'unavailable' | 'hardware-confirmed';
export interface FocusZoneResult {
    id: string;
    row: number;
    col: number;
    /** Normalized [0..1] bounding box in frame coordinates. */
    x: number;
    y: number;
    width: number;
    height: number;
    /** Noise-aware Tenengrad sharpness metric (normalized >= 0). */
    sharpness: number;
    /** Texture & highlight-clipped confidence in [0..1]. */
    confidence: number;
    /** True when this zone is the selected/peak active focus zone. */
    active: boolean;
    /** True when suppressed due to flat texture, high noise, motion blur, or clipped highlights. */
    suppressed: boolean;
}
export type MotionStatus = 'unknown' | 'stationary' | 'moving';
export interface FocusAnalysisFrame {
    sessionId: number;
    frameTimestampMs: number;
    mode: FocusZoneMode;
    state: FocusAnalysisState;
    motionStatus: MotionStatus;
    hardwareFocusSupported: boolean;
    /** Always false for contrast-only analysis; only true when hardware explicitly confirms AF lock. */
    hardwareFocusLockConfirmed: boolean;
    overallSharpness: number;
    overallConfidence: number;
    activeZoneIds: string[];
    zones: FocusZoneResult[];
}
export type ShutterState = 'idle' | 'preparing' | 'ready' | 'captured' | 'cancelled';
/** Legacy alias preserved for compatibility with V0.3 callers. */
export type HalfPressState = 'idle' | 'focusing' | 'locked' | 'cancelled';
export interface HalfPressResult {
    operationId: string;
    gestureId: number;
    state: HalfPressState;
    shutterState: ShutterState;
    focusState: FocusAnalysisState;
    hardwareFocusApplied: boolean;
    /** Always false when merely applying a single-shot constraint; contrast analysis != hardware AF lock. */
    hardwareFocusLockConfirmed: boolean;
    focusModeRestored?: FocusMode | null;
    analysis: FocusAnalysisFrame | null;
}
export interface HardwareCapabilities {
    width?: NumericRange;
    height?: NumericRange;
    frameRate?: NumericRange;
    facingMode: FacingMode[];
    focusMode: FocusMode[];
    focusDistance?: NumericRange;
    zoom?: NumericRange;
    torch: boolean;
    exposureMode: ExposureMode[];
    exposureCompensation?: NumericRange;
    exposureTime?: NumericRange;
    iso?: NumericRange;
    whiteBalanceMode: WhiteBalanceMode[];
    colorTemperature?: NumericRange;
    takePhotoSupported?: boolean;
    photoWidth?: NumericRange;
    photoHeight?: NumericRange;
}
export interface CameraCapabilitiesReport {
    apiVersion: typeof ENGINE_API_VERSION;
    device: CameraDeviceInfo | null;
    hardware: HardwareCapabilities | null;
    /** Candidate resolutions derived from hardware min/max ranges (not exhaustive proof of every mode). */
    supportedResolutions: SupportedResolution[];
    supportedVideoMimeTypes: string[];
    developedVideoSupported: boolean;
    takePhotoSupported: boolean;
    workerEnabled: boolean;
    simdSupported: boolean;
    sensors: {
        gyroscope: boolean;
        deviceMotion: boolean;
        deviceOrientation: boolean;
        screenOrientation: boolean;
    };
    wasmReady: boolean;
}
export interface LensControlState {
    focusMode?: FocusMode;
    focusDistance?: number;
    zoom?: number;
    flashMode: FlashMode;
    torch: boolean;
    exposureMode?: ExposureMode;
    exposureCompensation?: number;
    exposureTime?: number;
    iso?: number;
    whiteBalanceMode?: WhiteBalanceMode;
    colorTemperature?: number;
}
export type LensControlPatch = Partial<LensControlState>;
export interface LensControlApplyResult {
    requested: LensControlPatch;
    applied: LensControlPatch;
    unsupported: string[];
    clamped: Record<string, {
        requested: number;
        applied: number;
    }>;
    /** Controls accepted by applyConstraints() without throwing, but NOT reflected in track.getSettings(). */
    unconfirmed: Record<string, {
        requested: unknown;
        actual: unknown;
    }>;
    state: LensControlState;
}
export interface OrientationAngles {
    alpha: number;
    beta: number;
    gamma: number;
    screenAngle: 0 | 90 | 180 | 270;
}
export interface MotionMetrics {
    angularSpeedDegPerSec: number;
    linearAccelMps2: number;
    rmsJitter: number;
    timestamp: number;
}
export interface StabilityState {
    isStable: boolean;
    /** True only when at least one hardware motion/gyro sample has been measured. */
    motionMeasured: boolean;
    motionStatus: MotionStatus;
    stableDurationMs: number;
    captureRotationDeg: 0 | 90 | 180 | 270;
    orientation: OrientationAngles;
    motion: MotionMetrics;
}
export type CaptureSource = 'takePhoto' | 'grabFrame' | 'videoFrame' | 'canvas' | 'custom';
export interface RawFrame {
    id: number;
    sessionId: number;
    width: number;
    height: number;
    timestampMs: number;
    sourceTimestampMs: number;
    captureSource: CaptureSource;
    rotationDeg: 0 | 90 | 180 | 270;
    mirrored: boolean;
    byteLength: number;
    rgba: Uint8ClampedArray;
}
export interface FramePipelineConfig {
    ringBufferSize: number;
    /** Maximum total bytes kept in the frame ring buffer (default 24 MiB). */
    maxBufferBytes: number;
    /** Maximum age in ms before a buffered frame is considered stale (default 1000 ms). */
    maxFrameAgeMs: number;
    targetFps: number;
    autoOrient: boolean;
    mirrorFrontCamera: boolean;
}
export type FrameListener = (frame: RawFrame) => void;
export interface TonalCurvePoint {
    x: number;
    y: number;
}
export interface ImagingConfig {
    enabled: boolean;
    colorMatrix: [
        number,
        number,
        number,
        number,
        number,
        number,
        number,
        number,
        number
    ];
    exposureEv: number;
    contrast: number;
    whiteBalance?: {
        /** Kelvin-like shift: -1.0 (cool) to +1.0 (warm). */
        temperature: number;
        /** Green (-1.0) to Magenta (+1.0) tint. */
        tint: number;
    };
    color?: {
        saturation: number;
        vibrance: number;
        skinProtect: number;
        skyBlueBoost: number;
        redDepth: number;
    };
    tone?: {
        highlights: number;
        shadows: number;
        blacks: number;
        whites: number;
        highlightShoulder: number;
        shadowToe: number;
        ldrRollOff: number;
    };
    curves: {
        master?: TonalCurvePoint[];
        red?: TonalCurvePoint[];
        green?: TonalCurvePoint[];
        blue?: TonalCurvePoint[];
    };
    noise: {
        amount: number;
        chroma: number;
        readNoise?: number;
        fixedPatternNoise?: number;
        seed?: number;
    };
    bloom: {
        threshold: number;
        strength: number;
        radius: number;
    };
    halation?: {
        strength: number;
        radius: number;
    };
    diffusion: {
        strength: number;
        radius: number;
    };
    sharpen: {
        amount: number;
        radius: number;
        threshold: number;
    };
    lens: {
        distortionK1: number;
        chromaticAberration: number;
        vignetteStrength: number;
        vignetteSoftness: number;
    };
    smear?: {
        /** Disabled (0) by default; only affects extreme saturated highlights. */
        strength: number;
    };
    /** Controlled direct-flash look (center key + edge falloff); does not fake hardware flash. */
    flashLook?: number;
    /** Subtle lens MTF softness in [0..1]. */
    opticalSoftness?: number;
}
export type CameraProfileId = 'classic-ccd' | 'early-2000s-compact' | 'neutral-digital' | 'direct-flash-party' | 'soft-glamour-portrait' | 'rich-daylight' | 'warm-tungsten' | 'cool-night' | 'monochrome' | 'custom';
export type CalibrationStatus = 'aesthetic-approximation' | 'measured-reference';
export interface CameraProfileDefinition {
    id: CameraProfileId;
    name: string;
    description: string;
    calibrationStatus: CalibrationStatus;
    workingColorSpace: 'linear-srgb';
    inputProvenance: 'cmos-browser-processed';
    imaging: Partial<ImagingConfig>;
    defaultEncode: {
        format: EncodeFormat;
        quality: number;
    };
    /** Optional metadata for future reference-image calibration runs. */
    calibrationMeta?: {
        referenceCamera?: string;
        calibratedAtIso?: string;
        deltaE?: number;
    };
}
export type EncodeFormat = 'jpeg' | 'png';
export interface CaptureMetadata {
    /** Genuine camera manufacturer (only populate if provided by hardware/caller). */
    make?: string;
    /** Genuine camera model (only populate if provided by hardware/caller). */
    model?: string;
    software?: string;
    dateTime?: string;
    dateTimeOriginal?: string;
    orientation?: number;
    /** Exposure time in seconds (e.g. 0.01 for 1/100s) or rational string "1/100". */
    exposureTime?: string | number;
    /** Aperture f-number (e.g. 1.8). */
    fNumber?: number;
    /** Genuine ISO sensitivity value. */
    iso?: number;
    /** Focal length in mm. */
    focalLength?: string | number;
    imageDescription?: string;
    /** Processing profile stored separately from hardware capture metadata. */
    processingProfile?: Record<string, unknown>;
    custom?: Record<string, string>;
}
export interface EncodeOptions {
    format: EncodeFormat;
    quality?: number;
    metadata?: CaptureMetadata;
}
export interface EncodedImage {
    format: EncodeFormat;
    mimeType: 'image/jpeg' | 'image/png';
    width: number;
    height: number;
    bytes: Uint8Array;
    metadata: CaptureMetadata;
    encodeTimeMs: number;
}
export interface StillCaptureOptions {
    format?: EncodeFormat;
    quality?: number;
    applyImaging?: boolean;
    /** Prefer ImageCapture.takePhoto() when available (default true). */
    preferTakePhoto?: boolean;
    /** Explicit digicam preset override for this capture. */
    resolutionPreset?: ResolutionPresetId;
    /** Explicit aspect ratio override for this capture. */
    aspectRatio?: AspectRatioPreset;
    requestedWidth?: number;
    requestedHeight?: number;
    /** Horizontally mirror the saved output image (independent of preview mirror). */
    mirrorOutput?: boolean;
    /** Digital crop zoom factor (>= 1.0). Crops actual pixels without hidden upscaling. */
    digitalZoom?: number;
    metadata?: CaptureMetadata;
    signal?: AbortSignal;
}
export interface BurstCaptureOptions extends StillCaptureOptions {
    count: number;
    intervalMs?: number;
}
export interface TimerCaptureOptions extends StillCaptureOptions {
    delayMs: number;
    tickIntervalMs?: number;
}
export type RecordingMode = 'original' | 'developed';
export interface RecordingOptions {
    mode?: RecordingMode;
    fallbackToOriginal?: boolean;
    mimeType?: string;
    videoBitsPerSecond?: number;
    timesliceMs?: number;
    maxDurationMs?: number;
    targetFps?: number;
    maxQueueFrames?: number;
    includeAudio?: boolean;
}
export interface CaptureTimings {
    acquireMs: number;
    /** Time from shutter press until frame acquisition finished and shutter is ready for next action. */
    shutterReadyMs: number;
    orientMs: number;
    resizeMs: number;
    imagingMs: number;
    encodeMs: number;
    transferMs: number;
    totalMs: number;
}
export interface StillCaptureResult {
    operationId: string;
    image: EncodedImage;
    frameId: number;
    timestampMs: number;
    sourceTimestampMs: number;
    captureSource: CaptureSource;
    requestedResolution: {
        width: number;
        height: number;
    } | null;
    acquiredResolution: {
        width: number;
        height: number;
    };
    actualResolution: {
        width: number;
        height: number;
    };
    stability: StabilityState;
    processingTimeMs: number;
    timings: CaptureTimings;
}
export interface BurstCaptureResult {
    operationId: string;
    captures: StillCaptureResult[];
    requestedCount: number;
    completedCount: number;
    cancelled: boolean;
    durationMs: number;
}
export interface RecordingResult {
    operationId: string;
    mode: RecordingMode;
    requestedMode: RecordingMode;
    fellBackToOriginal: boolean;
    mimeType: string;
    bytes: Uint8Array;
    durationMs: number;
    chunks: number;
    framesProcessed: number;
    framesDropped: number;
    cancelled: boolean;
}
export type EngineLifecycleState = 'uninitialized' | 'idle' | 'opening' | 'running' | 'capturing' | 'recording' | 'recovering' | 'error' | 'disposed';
export type CommandStatus = 'applied' | 'active' | 'unsupported' | 'cancelled' | 'failed';
export interface CommandResponse<T = unknown> {
    apiVersion: typeof ENGINE_API_VERSION;
    operationId: string;
    command: EngineCommand['type'];
    status: CommandStatus;
    data?: T;
    error?: CameraEngineError;
    timingMs: number;
}
export interface EngineSnapshot {
    apiVersion: typeof ENGINE_API_VERSION;
    sessionId: number;
    lifecycleState: EngineLifecycleState;
    isBusy: boolean;
    isRecording: boolean;
    activeOperationId: string | null;
    device: CameraDeviceInfo | null;
    /** Hardware camera controls (strictly separated from digital imaging). */
    lens: LensControlState;
    /** Digital image-development settings & active profile. */
    profileId: CameraProfileId;
    imaging: ImagingConfig;
    outputResolution: OutputResolutionConfig;
    focusZoneMode: FocusZoneMode;
    shutterGestureId: number;
    shutterState: ShutterState;
    halfPressState: HalfPressState;
    capabilities: CameraCapabilitiesReport;
}
export interface OpenCameraOptions {
    deviceId?: string;
    facingMode?: FacingMode;
    width?: number;
    height?: number;
    frameRate?: number;
    audio?: boolean;
}
export interface EngineEventMap {
    state: {
        previous: EngineLifecycleState;
        current: EngineLifecycleState;
        sessionId: number;
    };
    devices: {
        devices: CameraDeviceInfo[];
    };
    capabilities: CameraCapabilitiesReport;
    frame: RawFrame;
    sensor: StabilityState;
    focus: FocusAnalysisFrame;
    'capture:start': {
        operationId: string;
        mode: 'still' | 'burst' | 'timer';
        total?: number;
    };
    'capture:phase': {
        operationId: string;
        phase: 'acquiring' | 'developing' | 'encoding';
    };
    'capture:progress': {
        operationId: string;
        mode: 'burst';
        completed: number;
        total: number;
    };
    'capture:complete': {
        operationId: string;
        mode: 'still' | 'burst' | 'timer';
        count: number;
    };
    'capture:cancelled': {
        operationId: string;
        mode: 'still' | 'burst' | 'timer' | 'recording';
    };
    'capture:failed': {
        operationId: string;
        mode: 'still' | 'burst' | 'timer' | 'recording';
        error: CameraEngineError;
    };
    'timer:tick': {
        operationId: string;
        remainingMs: number;
        totalMs: number;
    };
    'recording:start': {
        operationId: string;
        mode: RecordingMode;
        mimeType: string;
        fellBackToOriginal: boolean;
    };
    'recording:stop': {
        operationId: string;
        mode: RecordingMode;
        durationMs: number;
        bytes: number;
        framesProcessed: number;
        framesDropped: number;
        cancelled: boolean;
    };
    recovery: {
        attempt: number;
        succeeded: boolean;
        reason: string;
        sessionId: number;
    };
    error: CameraEngineError;
}
export type EngineCommand = {
    type: 'init';
    apiVersion?: string;
    wasmSource?: string | URL | ArrayBuffer | Uint8Array;
} | {
    type: 'discoverDevices';
    apiVersion?: string;
} | {
    type: 'openCamera';
    apiVersion?: string;
    options?: OpenCameraOptions;
} | {
    type: 'switchCamera';
    apiVersion?: string;
    options?: OpenCameraOptions;
} | {
    type: 'closeCamera';
    apiVersion?: string;
} | {
    type: 'getCapabilities';
    apiVersion?: string;
} | {
    type: 'getSnapshot';
    apiVersion?: string;
} | {
    type: 'setLensControls';
    apiVersion?: string;
    patch: LensControlPatch;
    strict?: boolean;
} | {
    type: 'setZoom';
    apiVersion?: string;
    zoom: number;
    strict?: boolean;
} | {
    type: 'setFlash';
    apiVersion?: string;
    flashMode: FlashMode;
    strict?: boolean;
} | {
    type: 'setExposure';
    apiVersion?: string;
    exposureCompensation?: number;
    exposureMode?: ExposureMode;
    strict?: boolean;
} | {
    type: 'setShutterSpeed';
    apiVersion?: string;
    exposureTime: number;
    strict?: boolean;
} | {
    type: 'setIso';
    apiVersion?: string;
    iso: number;
    strict?: boolean;
} | {
    type: 'setWhiteBalance';
    apiVersion?: string;
    mode?: WhiteBalanceMode;
    colorTemperature?: number;
    strict?: boolean;
} | {
    type: 'setResolutionPreset';
    apiVersion?: string;
    preset: ResolutionPresetId;
    aspectRatio?: AspectRatioPreset;
} | {
    type: 'setAspectRatio';
    apiVersion?: string;
    aspectRatio: AspectRatioPreset;
} | {
    type: 'setProfile';
    apiVersion?: string;
    profileId: CameraProfileId;
    customConfig?: Partial<ImagingConfig>;
} | {
    type: 'setImagingConfig';
    apiVersion?: string;
    config: Partial<ImagingConfig>;
} | {
    type: 'setFocusZones';
    apiVersion?: string;
    mode: FocusZoneMode;
    spotPoint?: {
        x: number;
        y: number;
    };
} | {
    type: 'halfPressFocus';
    apiVersion?: string;
    gestureId?: number;
} | {
    type: 'cancelHalfPress';
    apiVersion?: string;
    gestureId?: number;
} | {
    type: 'fullPressCapture';
    apiVersion?: string;
    options?: StillCaptureOptions;
    gestureId?: number;
} | {
    type: 'captureStill';
    apiVersion?: string;
    options?: StillCaptureOptions;
} | {
    type: 'captureBurst';
    apiVersion?: string;
    options: BurstCaptureOptions;
} | {
    type: 'captureTimer';
    apiVersion?: string;
    options: TimerCaptureOptions;
} | {
    type: 'startRecording';
    apiVersion?: string;
    options?: RecordingOptions;
} | {
    type: 'stopRecording';
    apiVersion?: string;
} | {
    type: 'cancelCapture';
    apiVersion?: string;
} | {
    type: 'recover';
    apiVersion?: string;
    reason?: string;
} | {
    type: 'dispose';
    apiVersion?: string;
};
export interface TakePhotoResultLike {
    blob?: Blob;
    width: number;
    height: number;
    rgba?: Uint8ClampedArray;
    orientationDeg?: 0 | 90 | 180 | 270;
}
export interface MediaEnvironment {
    mediaDevices?: Pick<MediaDevices, 'enumerateDevices' | 'getUserMedia'> & {
        addEventListener?: MediaDevices['addEventListener'];
        removeEventListener?: MediaDevices['removeEventListener'];
    };
    createMediaRecorder?: (stream: MediaStream, options?: MediaRecorderOptions) => MediaRecorder;
    isTypeSupported?: (mimeType: string) => boolean;
    extractFrame?: (track: MediaStreamTrack) => Promise<{
        width: number;
        height: number;
        rgba: Uint8ClampedArray;
        sourceTimestampMs?: number;
        captureSource?: CaptureSource;
    } | null>;
    takePhoto?: (track: MediaStreamTrack, options?: {
        width?: number;
        height?: number;
        imageWidth?: number;
        imageHeight?: number;
    }) => Promise<TakePhotoResultLike | null>;
    decodeImageBlob?: (blob: Blob) => Promise<{
        width: number;
        height: number;
        rgba: Uint8ClampedArray;
        orientationDeg?: 0 | 90 | 180 | 270;
    }>;
    createDevelopedStream?: (width: number, height: number, fps: number) => {
        stream: MediaStream;
        pushFrame: (rgba: Uint8ClampedArray, width: number, height: number, timestampMs?: number) => void;
        dispose: () => void;
    };
    sensorWindow?: Window & typeof globalThis;
}
