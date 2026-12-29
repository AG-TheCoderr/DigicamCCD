import { CameraDeviceInfo, HardwareCapabilities, MediaEnvironment, OpenCameraOptions, SupportedResolution } from './types.js';
export declare class DeviceManager {
    private readonly env;
    private activeStream;
    private activeDevice;
    private activeCapabilities;
    private supportedResolutions;
    private deviceChangeHandler;
    constructor(env?: MediaEnvironment);
    private get mediaDevices();
    get stream(): MediaStream | null;
    get videoTrack(): MediaStreamTrack | null;
    get audioTrack(): MediaStreamTrack | null;
    get currentDevice(): CameraDeviceInfo | null;
    get capabilities(): HardwareCapabilities | null;
    get resolutions(): SupportedResolution[];
    get isTrackLive(): boolean;
    discoverDevices(): Promise<CameraDeviceInfo[]>;
    watchDeviceChanges(onChange: (devices: CameraDeviceInfo[]) => void): () => void;
    /**
     * Opens a camera stream transactionally. If `isStale()` returns true after `getUserMedia()`
     * resolves, every returned track is stopped immediately and `STALE_OPERATION` is thrown.
     */
    openCamera(options?: OpenCameraOptions, isStale?: () => boolean): Promise<{
        stream: MediaStream;
        track: MediaStreamTrack;
        device: CameraDeviceInfo;
        capabilities: HardwareCapabilities;
        supportedResolutions: SupportedResolution[];
    }>;
    readCapabilitiesWithPhoto(track: MediaStreamTrack): Promise<HardwareCapabilities>;
    readCapabilities(track: MediaStreamTrack): HardwareCapabilities;
    closeCamera(): void;
}
export declare function stopAllTracks(stream: MediaStream): void;
