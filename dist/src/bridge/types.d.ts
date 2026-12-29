import type { AspectRatioPreset, CameraCapabilitiesReport, CameraDeviceInfo, CameraProfileDefinition, CameraProfileId, CaptureMetadata, CaptureSource, EncodeFormat, EngineLifecycleState, ExposureMode, FlashMode, FocusAnalysisFrame, FocusAnalysisState, FocusMode, FocusZoneMode, ImagingConfig, LensControlPatch, LensControlState, MotionStatus, NumericRange, OpenCameraOptions, OutputResolutionConfig, RecordingMode, RecordingOptions, RecordingResult, ResolutionPresetId, ShutterState, StabilityState, StillCaptureOptions, StillCaptureResult, WhiteBalanceMode } from '../types.js';
export declare const BRIDGE_API_VERSION: "1.1.0";
export declare const SETTINGS_SCHEMA_VERSION: 2;
export type StreamHealth = 'inactive' | 'starting' | 'live' | 'muted' | 'suspended' | 'ended' | 'error';
export interface SessionState {
    apiVersion: typeof BRIDGE_API_VERSION;
    initialized: boolean;
    lifecycleState: EngineLifecycleState;
    streamHealth: StreamHealth;
    sessionId: number;
    intentId: number;
    activeDevice: CameraDeviceInfo | null;
    availableDevices: CameraDeviceInfo[];
    capabilities: CameraCapabilitiesReport | null;
    operationalReady: boolean;
    lastError: {
        code: string;
        message: string;
    } | null;
}
export type ViewfinderPreviewMode = 'unprocessed' | 'ccd-approx';
export type ViewfinderGridMode = 'off' | 'rule-of-thirds' | 'golden' | 'crosshair';
export interface CropRectPx {
    x: number;
    y: number;
    width: number;
    height: number;
}
export interface NormalizedRect {
    x: number;
    y: number;
    width: number;
    height: number;
}
export interface ViewfinderGeometry {
    sourceWidth: number;
    sourceHeight: number;
    orientedWidth: number;
    orientedHeight: number;
    cropPx: CropRectPx;
    cropNormalized: NormalizedRect;
    outputAspectRatio: AspectRatioPreset;
    effectiveAspect: number;
    /** Applied digital crop zoom factor (>= 1.0). Never labeled optical zoom. */
    digitalZoom: number;
    rotationDeg: 0 | 90 | 180 | 270;
    mirroredPreview: boolean;
    mirroredOutput: boolean;
    /** True only when still capture framing is verified to match preview framing. */
    stillFramingVerified: boolean;
}
export interface ViewfinderFocusBracket {
    id: string;
    /** Normalized [0..1] inside the cropped & mirrored viewfinder viewport. */
    x: number;
    y: number;
    width: number;
    height: number;
    active: boolean;
    suppressed: boolean;
    sharpness: number;
    confidence: number;
}
export interface ViewfinderFramePacket {
    sessionId: number;
    frameId: number;
    timestampMs: number;
    width: number;
    height: number;
    rgba: Uint8ClampedArray;
    previewMode: ViewfinderPreviewMode;
    previewQuality: 'native-preview' | 'ccd-approx-fast';
    geometry: ViewfinderGeometry;
    preservedLastFrame: boolean;
    histogram?: Uint16Array;
}
export interface ViewfinderSurface {
    id: string;
    onFrame(packet: ViewfinderFramePacket): void;
    onGeometry?(geometry: ViewfinderGeometry): void;
}
export interface ViewfinderState {
    active: boolean;
    hidden: boolean;
    surfaceCount: number;
    previewMode: ViewfinderPreviewMode;
    previewQuality: 'native-preview' | 'ccd-approx-fast';
    maxPreviewEdge: number;
    targetFps: number;
    gridMode: ViewfinderGridMode;
    showHorizon: boolean;
    showHistogram: boolean;
    mirrorFrontPreview: boolean;
    mirrorFrontOutput: boolean;
    preservingLastFrame: boolean;
    geometry: ViewfinderGeometry | null;
    focusBrackets: ViewfinderFocusBracket[];
    histogram: number[] | null;
}
export type CapturePipelinePhase = 'idle' | 'acquiring' | 'developing' | 'encoding' | 'saving' | 'saved' | 'cancelled' | 'failed';
export interface BurstOutcomeSummary {
    operationId: string;
    requested: number;
    acquired: number;
    developed: number;
    saved: number;
    failed: number;
    cancelled: number;
    failedMediaIds: string[];
}
export interface ShutterStatus {
    activeOperationId: string | null;
    activeSessionId: number | null;
    gestureId: number;
    shutterState: ShutterState;
    capturePhase: CapturePipelinePhase;
    /** True ONLY when the camera stream is live/unmuted and the pipeline can immediately admit a new capture. */
    readyForNextCapture: boolean;
    isBusy: boolean;
    isRecording: boolean;
    timerActive: boolean;
    timerRemainingMs: number;
    timerTotalMs: number;
    burstActive: boolean;
    burstCompleted: number;
    burstRequested: number;
    lastBurstSummary: BurstOutcomeSummary | null;
    lastShutterAcquireMs: number | null;
    lastTotalCaptureMs: number | null;
}
export interface BridgeCaptureOutcome {
    operationId: string;
    gestureId: number;
    sessionId: number;
    still: StillCaptureResult;
    mediaId: string | null;
    persisted: boolean;
    persistenceError?: string;
    fallbackDownloadId?: string;
}
export interface BridgeVideoOutcome {
    operationId: string;
    recording: RecordingResult;
    mediaId: string | null;
    persisted: boolean;
    persistenceError?: string;
    fallbackDownloadId?: string;
}
export interface FocusBridgeState {
    mode: FocusZoneMode;
    spotPoint: {
        x: number;
        y: number;
    };
    analysisState: FocusAnalysisState;
    motionStatus: MotionStatus;
    hardwareFocusSupported: boolean;
    hardwareFocusLockConfirmed: boolean;
    activeZoneIds: string[];
    overallSharpness: number;
    overallConfidence: number;
    hardwareFocusMode: FocusMode | null;
    hardwareFocusDistance: number | null;
    manualFocusSupported: boolean;
    focusDistanceRange: NumericRange | null;
    latestAnalysis: FocusAnalysisFrame | null;
}
export type ControlVerificationStatus = 'applied' | 'clamped' | 'unconfirmed' | 'unsupported' | 'pending';
export interface LensControlDescriptor<T = unknown> {
    key: keyof LensControlState;
    supported: boolean;
    status: ControlVerificationStatus;
    requested: T | undefined;
    applied: T | undefined;
    range?: NumericRange;
    choices?: readonly string[];
    reason?: string;
}
export interface ExposureLensState {
    zoom: LensControlDescriptor<number>;
    /** Software crop zoom (>= 1.0). Kept strictly separate from hardware optical zoom. */
    digitalZoom: number;
    exposureMode: LensControlDescriptor<ExposureMode>;
    exposureCompensation: LensControlDescriptor<number>;
    iso: LensControlDescriptor<number>;
    exposureTime: LensControlDescriptor<number>;
    whiteBalanceMode: LensControlDescriptor<WhiteBalanceMode>;
    colorTemperature: LensControlDescriptor<number>;
    focusMode: LensControlDescriptor<FocusMode>;
    focusDistance: LensControlDescriptor<number>;
    flashMode: LensControlDescriptor<FlashMode>;
    torch: LensControlDescriptor<boolean>;
    aeLockSupported: boolean;
    aeLocked: boolean;
    afLockSupported: boolean;
    afLocked: boolean;
}
export type ShootingModeId = 'auto' | 'program' | 'manual' | 'portrait' | 'landscape' | 'night' | 'macro' | 'sports' | 'monochrome' | 'video' | 'custom';
export interface ShootingModeDefinition {
    id: ShootingModeId;
    label: string;
    defaultProfileId: CameraProfileId;
    allowedControls: readonly string[];
    hardwareIntent: LensControlPatch;
    approximationNote?: string;
    isDigitalApproximation: boolean;
    defaultTimerSec?: number;
    preferBurst?: boolean;
}
export interface ShootingModeState {
    activeMode: ShootingModeId;
    availableModes: ShootingModeDefinition[];
    userOverrides: Record<string, unknown>;
}
export interface DevelopmentParamDescriptor {
    key: string;
    label: string;
    group: 'tone' | 'color' | 'optics' | 'grain' | 'whiteBalance';
    min: number;
    max: number;
    step: number;
    defaultValue: number;
    unit?: string;
}
export interface SavedCustomProfile {
    id: string;
    name: string;
    baseProfileId: CameraProfileId;
    config: ImagingConfig;
    createdAtIso: string;
}
export interface DevelopmentState {
    activeProfileId: CameraProfileId;
    activeCustomProfileId: string | null;
    calibrationStatus: 'aesthetic-approximation' | 'measured-reference';
    inputProvenance: 'cmos-browser-processed';
    neutralBypass: boolean;
    config: ImagingConfig;
    profiles: CameraProfileDefinition[];
    customProfiles: SavedCustomProfile[];
    parameters: DevelopmentParamDescriptor[];
}
export interface ResolutionFormatState {
    outputResolution: OutputResolutionConfig;
    stillFormat: EncodeFormat;
    jpegQuality: number;
    videoMode: RecordingMode;
    videoMimeType: string;
    supportedVideoMimeTypes: string[];
    lastRequestedResolution: {
        width: number;
        height: number;
    } | null;
    lastAcquiredResolution: {
        width: number;
        height: number;
    } | null;
    lastActualResolution: {
        width: number;
        height: number;
    } | null;
}
export type MediaKind = 'photo' | 'video';
export type StorageDurability = 'durable-indexeddb' | 'temporary-memory';
export type ThumbnailStatus = 'ready' | 'placeholder' | 'pending';
export interface GalleryPageCursor {
    createdAtMs: number;
    id: string;
}
export interface GalleryItemSummary {
    id: string;
    kind: MediaKind;
    createdAtMs: number;
    mimeType: string;
    format: string;
    width: number;
    height: number;
    byteLength: number;
    favorite: boolean;
    profileId?: string;
    captureSource?: CaptureSource;
    metadata?: CaptureMetadata;
    thumbnailStatus?: ThumbnailStatus;
    thumbnailBytes?: Uint8Array;
    thumbnailMimeType?: string;
    corrupted?: boolean;
}
export interface GalleryStoredRecord extends GalleryItemSummary {
    bytes: Uint8Array;
}
export interface GalleryThumbnailRecord {
    id: string;
    bytes: Uint8Array;
    mimeType: string;
    status: 'ready' | 'placeholder';
}
export interface FailedSaveSummary {
    id: string;
    kind: MediaKind;
    mimeType: string;
    byteLength: number;
    createdAtMs: number;
    reason: string;
}
export interface GalleryStorageBackend {
    readonly kind: 'indexeddb' | 'opfs' | 'memory';
    readonly durability?: StorageDurability;
    put(record: GalleryStoredRecord): Promise<void>;
    get(id: string): Promise<GalleryStoredRecord | null>;
    getMeta?(id: string): Promise<GalleryItemSummary | null>;
    getOriginal?(id: string): Promise<{
        id: string;
        bytes: Uint8Array;
        mimeType: string;
    } | null>;
    getThumbnail?(id: string): Promise<GalleryThumbnailRecord | null>;
    putThumbnail?(id: string, bytes: Uint8Array, mimeType: string, status: 'ready' | 'placeholder'): Promise<boolean>;
    listSummaries(offset: number, limit: number): Promise<{
        items: GalleryItemSummary[];
        total: number;
    }>;
    listPage?(cursor: GalleryPageCursor | null, limit: number): Promise<{
        items: GalleryItemSummary[];
        nextCursor: GalleryPageCursor | null;
        total: number;
    }>;
    getIndexOf?(id: string): Promise<{
        index: number;
        total: number;
        item: GalleryItemSummary;
    } | null>;
    getAtIndex?(index: number): Promise<GalleryItemSummary | null>;
    updateFavorite(id: string, favorite: boolean): Promise<boolean>;
    delete(id: string): Promise<boolean>;
    count(): Promise<number>;
}
export interface PlaybackState {
    active: boolean;
    currentMediaId: string | null;
    currentIndex: number;
    totalCount: number;
    /** Isolated playback magnification (>= 1.0). Never mutates camera hardware or digital zoom. */
    zoom: number;
    panX: number;
    panY: number;
}
export interface GalleryState {
    storageBackend: 'indexeddb' | 'opfs' | 'memory';
    storageDurability: StorageDurability;
    totalCount: number;
    latestThumbnail: GalleryItemSummary | null;
    unsavedFallbackCount: number;
    unsavedFallbackBytes: number;
    unsavedFallbackLimitBytes: number;
    nativeShareSupported: boolean;
    playback: PlaybackState;
    lastError: string | null;
}
export type MenuCategoryId = 'shooting' | 'focus' | 'flash' | 'resolution' | 'quality' | 'profile' | 'processing' | 'video' | 'timer' | 'burst' | 'gallery' | 'general';
export type MenuControlType = 'choice' | 'range' | 'toggle' | 'action' | 'submenu';
export interface MenuItemChoice {
    value: string | number | boolean;
    label: string;
}
export interface MenuItem {
    id: string;
    category: MenuCategoryId;
    label: string;
    iconKey: string;
    value: string | number | boolean | null;
    controlType: MenuControlType;
    choices?: MenuItemChoice[];
    range?: {
        min: number;
        max: number;
        step: number;
        unit?: string;
    };
    enabled: boolean;
    availabilityReason?: string;
    action?: string;
    submenu?: MenuItem[];
}
export type DpadDirection = 'up' | 'down' | 'left' | 'right' | 'confirm' | 'back';
export interface MenuNavigationState {
    open: boolean;
    activeCategory: MenuCategoryId;
    focusedIndex: number;
    breadcrumb: string[];
    items: MenuItem[];
}
export interface PersistedSettingsV2 {
    schemaVersion: typeof SETTINGS_SCHEMA_VERSION;
    shootingMode: ShootingModeId;
    profileId: CameraProfileId;
    activeCustomProfileId: string | null;
    customProfiles: SavedCustomProfile[];
    developmentParams: Record<string, number>;
    outputResolution: OutputResolutionConfig;
    stillFormat: EncodeFormat;
    jpegQuality: number;
    focusZoneMode: FocusZoneMode;
    gridMode: ViewfinderGridMode;
    showHorizon: boolean;
    showHistogram: boolean;
    mirrorFrontPreview: boolean;
    mirrorFrontOutput: boolean;
    previewMode: ViewfinderPreviewMode;
    feedbackMuted: boolean;
    reducedMotion: boolean;
    hapticsEnabled: boolean;
    timerSeconds: number;
    burstCount: number;
}
/** Backward-compatible alias for settings type. */
export type PersistedSettingsV1 = PersistedSettingsV2;
export interface SettingsStorageAdapter {
    getItem(key: string): string | null;
    setItem(key: string, value: string): void;
    removeItem(key: string): void;
}
export type FeedbackCue = 'shutter' | 'focus-ready' | 'focus-uncertain' | 'button-click' | 'timer-tick' | 'capture-flash' | 'error';
export interface FeedbackState {
    muted: boolean;
    reducedMotion: boolean;
    hapticsEnabled: boolean;
    audioUnlocked: boolean;
    vibrationSupported: boolean;
    lastCue: {
        cue: FeedbackCue;
        timestampMs: number;
    } | null;
}
export interface SensorBridgeState {
    stability: StabilityState;
    horizonRollDeg: number;
    pitchDeg: number;
    motionStatus: MotionStatus;
    availability: {
        gyroscope: boolean;
        deviceMotion: boolean;
        deviceOrientation: boolean;
        screenOrientation: boolean;
    };
}
export interface SkinManifest {
    id: string;
    name: string;
    version: string;
    bridgeApiVersion: typeof BRIDGE_API_VERSION;
    supportedOrientations: readonly ('portrait' | 'landscape')[];
    viewfinder: {
        regionId: string;
        aspectHandling: 'shared-geometry';
        supportsHistogram?: boolean;
        supportsHorizon?: boolean;
    };
    requiredBindings: readonly string[];
    optionalControls: readonly string[];
    menuStrategy: 'paginated-digicam' | 'panel' | 'custom';
    focusBracketStyle: 'y2k-corners' | 'full-box' | 'crosshair' | 'custom';
    presentation: {
        themeTokens?: Record<string, string>;
        typography?: string;
        animations?: 'minimal' | 'none' | 'reduced-motion-aware';
        feedbackPreferences?: {
            shutterSound?: boolean;
            buttonClicks?: boolean;
            haptics?: boolean;
        };
    };
}
export interface SkinContext {
    readonly bridgeApiVersion: typeof BRIDGE_API_VERSION;
    getSnapshot(): Readonly<BridgeSnapshot>;
    subscribe(listener: (snapshot: Readonly<BridgeSnapshot>) => void): () => void;
    on<K extends keyof BridgeEventMap>(event: K, listener: (payload: BridgeEventMap[K]) => void): () => void;
    dispatch<T = unknown>(command: BridgeCommand): Promise<T>;
    attachViewfinder(surface: ViewfinderSurface): () => void;
    allocateGestureId(): number;
    getCapabilities(): CameraCapabilitiesReport | null;
}
export interface SkinAdapter {
    readonly manifest: SkinManifest;
    mount(ctx: SkinContext): void;
    unmount(): void;
}
export interface BridgeSnapshot {
    bridgeApiVersion: typeof BRIDGE_API_VERSION;
    activeSkinId: string | null;
    session: SessionState;
    viewfinder: ViewfinderState;
    shutter: ShutterStatus;
    focus: FocusBridgeState;
    exposureLens: ExposureLensState;
    shootingMode: ShootingModeState;
    development: DevelopmentState;
    resolutionFormat: ResolutionFormatState;
    gallery: GalleryState;
    menu: MenuNavigationState;
    sensor: SensorBridgeState;
    feedback: FeedbackState;
}
export interface BridgeEventMap {
    snapshot: BridgeSnapshot;
    'session:changed': SessionState;
    'viewfinder:geometry': ViewfinderGeometry;
    'shutter:phase': {
        phase: CapturePipelinePhase;
        gestureId: number;
        operationId?: string;
    };
    'shutter:captured': BridgeCaptureOutcome;
    'focus:updated': FocusBridgeState;
    'gallery:updated': GalleryState;
    'menu:updated': MenuNavigationState;
    'feedback:cue': {
        cue: FeedbackCue;
        timestampMs: number;
        playedAudio: boolean;
        vibrated: boolean;
    };
    'skin:changed': {
        previousSkinId: string | null;
        activeSkinId: string | null;
    };
    error: {
        code: string;
        message: string;
        source: string;
    };
}
export type BridgeCommand = {
    type: 'init';
    wasmSource?: string | URL | ArrayBuffer | Uint8Array;
} | {
    type: 'discoverDevices';
} | {
    type: 'openCamera';
    options?: OpenCameraOptions;
} | {
    type: 'switchCamera';
    options?: OpenCameraOptions;
} | {
    type: 'closeCamera';
} | {
    type: 'suspendCamera';
} | {
    type: 'resumeCamera';
} | {
    type: 'recoverCamera';
    reason?: string;
} | {
    type: 'prepareFocus';
    gestureId?: number;
} | {
    type: 'releaseFocus';
    gestureId?: number;
} | {
    type: 'cancelShutter';
    gestureId?: number;
} | {
    type: 'capturePhoto';
    gestureId?: number;
    options?: StillCaptureOptions;
} | {
    type: 'startTimer';
    seconds: number;
    options?: StillCaptureOptions;
} | {
    type: 'cancelTimer';
} | {
    type: 'startBurst';
    count: number;
    intervalMs?: number;
    options?: StillCaptureOptions;
} | {
    type: 'stopBurst';
} | {
    type: 'startVideo';
    options?: RecordingOptions;
} | {
    type: 'stopVideo';
} | {
    type: 'setFocusZoneMode';
    mode: FocusZoneMode;
    spotPoint?: {
        x: number;
        y: number;
    };
} | {
    type: 'touchFocus';
    x: number;
    y: number;
} | {
    type: 'setManualFocusDistance';
    distance: number;
} | {
    type: 'setLensControl';
    patch: LensControlPatch;
    strict?: boolean;
} | {
    type: 'stepLensControl';
    key: 'zoom' | 'exposureCompensation' | 'iso' | 'exposureTime' | 'colorTemperature' | 'focusDistance';
    direction: 1 | -1;
} | {
    type: 'setDigitalZoom';
    zoom: number;
} | {
    type: 'setAeLock';
    locked: boolean;
} | {
    type: 'setAfLock';
    locked: boolean;
} | {
    type: 'setShootingMode';
    mode: ShootingModeId;
} | {
    type: 'setProfile';
    profileId: CameraProfileId;
} | {
    type: 'setDevelopmentParam';
    key: string;
    value: number;
} | {
    type: 'resetDevelopmentParam';
    key: string;
} | {
    type: 'setNeutralBypass';
    enabled: boolean;
} | {
    type: 'saveCustomProfile';
    name: string;
} | {
    type: 'loadCustomProfile';
    customProfileId: string;
} | {
    type: 'duplicateCustomProfile';
    customProfileId: string;
    name: string;
} | {
    type: 'setResolution';
    preset: ResolutionPresetId;
    aspectRatio?: AspectRatioPreset;
} | {
    type: 'setStillFormat';
    format: EncodeFormat;
    quality?: number;
} | {
    type: 'setVideoFormat';
    mode?: RecordingMode;
    mimeType?: string;
} | {
    type: 'setViewfinderOptions';
    patch: Partial<Pick<ViewfinderState, 'previewMode' | 'gridMode' | 'showHorizon' | 'showHistogram' | 'mirrorFrontPreview' | 'mirrorFrontOutput' | 'hidden' | 'maxPreviewEdge' | 'targetFps'>>;
} | {
    type: 'listMedia';
    offset?: number;
    limit?: number;
    cursor?: GalleryPageCursor | null;
} | {
    type: 'getMediaItem';
    mediaId: string;
} | {
    type: 'getThumbnail';
    mediaId: string;
} | {
    type: 'getPlaybackUrl';
    mediaId: string;
} | {
    type: 'createDownloadUrl';
    mediaId: string;
} | {
    type: 'revokeManagedUrl';
    url: string;
} | {
    type: 'retryFailedSave';
    mediaId: string;
} | {
    type: 'discardFailedSave';
    mediaId: string;
} | {
    type: 'listFailedSaves';
} | {
    type: 'shareMedia';
    mediaId: string;
} | {
    type: 'openPlayback';
    mediaId?: string;
} | {
    type: 'closePlayback';
} | {
    type: 'playbackStep';
    direction: 1 | -1;
} | {
    type: 'playbackZoom';
    zoom: number;
    panX?: number;
    panY?: number;
} | {
    type: 'toggleFavorite';
    mediaId: string;
} | {
    type: 'deleteMedia';
    mediaId: string;
} | {
    type: 'openMenu';
    category?: MenuCategoryId;
} | {
    type: 'closeMenu';
} | {
    type: 'menuNavigate';
    direction: DpadDirection;
} | {
    type: 'menuSelect';
    itemId: string;
    value?: string | number | boolean;
} | {
    type: 'resetSettings';
} | {
    type: 'setFeedbackOptions';
    patch: Partial<Pick<FeedbackState, 'muted' | 'reducedMotion' | 'hapticsEnabled'>>;
} | {
    type: 'dispose';
};
