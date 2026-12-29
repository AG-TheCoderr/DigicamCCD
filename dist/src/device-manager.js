import { CameraEngineError, } from './types.js';
const STANDARD_RESOLUTIONS = [
    [4032, 3024],
    [3840, 2160],
    [2560, 1440],
    [1920, 1080],
    [1600, 1200],
    [1280, 720],
    [640, 480],
];
export class DeviceManager {
    env;
    activeStream = null;
    activeDevice = null;
    activeCapabilities = null;
    supportedResolutions = [];
    deviceChangeHandler = null;
    constructor(env = {}) {
        this.env = env;
    }
    get mediaDevices() {
        const md = this.env.mediaDevices ?? globalThis.navigator?.mediaDevices;
        if (!md) {
            throw new CameraEngineError('DEVICE_NOT_FOUND', 'MediaDevices API is not available in this environment');
        }
        return md;
    }
    get stream() {
        return this.activeStream;
    }
    get videoTrack() {
        return this.activeStream?.getVideoTracks()[0] ?? null;
    }
    get audioTrack() {
        return this.activeStream?.getAudioTracks?.()[0] ?? null;
    }
    get currentDevice() {
        return this.activeDevice;
    }
    get capabilities() {
        return this.activeCapabilities;
    }
    get resolutions() {
        return [...this.supportedResolutions];
    }
    get isTrackLive() {
        const t = this.videoTrack;
        return t !== null && t.readyState === 'live';
    }
    async discoverDevices() {
        const devices = await this.mediaDevices.enumerateDevices();
        return devices
            .filter((d) => d.kind === 'videoinput')
            .map((d, idx) => ({
            deviceId: d.deviceId,
            groupId: d.groupId,
            label: d.label || `Camera ${idx + 1}`,
            facingMode: inferFacingMode(d.label),
        }));
    }
    watchDeviceChanges(onChange) {
        const md = this.env.mediaDevices ?? globalThis.navigator?.mediaDevices;
        if (!md?.addEventListener || !md?.removeEventListener) {
            return () => { };
        }
        const listener = () => {
            void this.discoverDevices().then(onChange).catch(() => { });
        };
        this.deviceChangeHandler = listener;
        md.addEventListener('devicechange', listener);
        return () => {
            md.removeEventListener?.('devicechange', listener);
            if (this.deviceChangeHandler === listener) {
                this.deviceChangeHandler = null;
            }
        };
    }
    /**
     * Opens a camera stream transactionally. If `isStale()` returns true after `getUserMedia()`
     * resolves, every returned track is stopped immediately and `STALE_OPERATION` is thrown.
     */
    async openCamera(options = {}, isStale) {
        this.closeCamera();
        const videoConstraints = {};
        if (options.deviceId) {
            videoConstraints.deviceId = { exact: options.deviceId };
        }
        else if (options.facingMode && options.facingMode !== 'unknown') {
            videoConstraints.facingMode = { ideal: options.facingMode };
        }
        if (options.width)
            videoConstraints.width = { ideal: options.width };
        if (options.height)
            videoConstraints.height = { ideal: options.height };
        if (options.frameRate)
            videoConstraints.frameRate = { ideal: options.frameRate };
        let stream;
        try {
            stream = await this.mediaDevices.getUserMedia({
                video: Object.keys(videoConstraints).length > 0 ? videoConstraints : true,
                audio: Boolean(options.audio),
            });
        }
        catch (err) {
            if (isStale?.()) {
                throw new CameraEngineError('STALE_OPERATION', 'Camera open superseded while pending');
            }
            const name = err?.name ?? '';
            if (name === 'NotAllowedError' || name === 'SecurityError') {
                throw new CameraEngineError('PERMISSION_DENIED', 'Camera permission denied', undefined, err);
            }
            if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
                throw new CameraEngineError('DEVICE_NOT_FOUND', 'Requested camera device not found', undefined, err);
            }
            throw new CameraEngineError('UNKNOWN', `Failed to open camera: ${String(err)}`, undefined, err);
        }
        // Check staleness immediately before attaching anything
        if (isStale?.()) {
            stopAllTracks(stream);
            throw new CameraEngineError('STALE_OPERATION', 'Camera open became stale; tracks stopped');
        }
        const track = stream.getVideoTracks()[0];
        if (!track) {
            stopAllTracks(stream);
            throw new CameraEngineError('DEVICE_NOT_FOUND', 'Opened MediaStream contains no video track');
        }
        const caps = await this.readCapabilitiesWithPhoto(track);
        // Re-check staleness after async photo capability probe
        if (isStale?.()) {
            stopAllTracks(stream);
            throw new CameraEngineError('STALE_OPERATION', 'Camera open became stale during capability probe');
        }
        this.activeStream = stream;
        const settings = track.getSettings?.() ?? {};
        this.activeCapabilities = caps;
        const facing = settings.facingMode ??
            caps.facingMode[0] ??
            inferFacingMode(track.label);
        this.activeDevice = {
            deviceId: settings.deviceId ?? options.deviceId ?? track.id,
            groupId: settings.groupId ?? '',
            label: track.label || 'Active Camera',
            facingMode: facing,
        };
        this.supportedResolutions = estimateSupportedResolutions(caps, settings.width, settings.height);
        return {
            stream,
            track,
            device: this.activeDevice,
            capabilities: caps,
            supportedResolutions: this.resolutions,
        };
    }
    async readCapabilitiesWithPhoto(track) {
        const base = this.readCapabilities(track);
        if (this.env.takePhoto) {
            base.takePhotoSupported = true;
            return base;
        }
        const ImageCaptureCtor = globalThis.ImageCapture;
        if (typeof ImageCaptureCtor === 'function') {
            try {
                const ic = new ImageCaptureCtor(track);
                base.takePhotoSupported = true;
                if (typeof ic.getPhotoCapabilities === 'function') {
                    const pc = await ic.getPhotoCapabilities();
                    base.photoWidth = toRange(pc.imageWidth);
                    base.photoHeight = toRange(pc.imageHeight);
                }
            }
            catch {
                base.takePhotoSupported = false;
            }
        }
        else {
            base.takePhotoSupported = false;
        }
        return base;
    }
    readCapabilities(track) {
        const raw = (typeof track.getCapabilities === 'function'
            ? track.getCapabilities()
            : {});
        return {
            width: toRange(raw.width),
            height: toRange(raw.height),
            frameRate: toRange(raw.frameRate),
            facingMode: Array.isArray(raw.facingMode) ? raw.facingMode : [],
            focusMode: filterAllowed(raw.focusMode, ['continuous', 'single-shot', 'manual', 'none']),
            focusDistance: toRange(raw.focusDistance),
            zoom: toRange(raw.zoom),
            torch: Boolean(raw.torch),
            exposureMode: filterAllowed(raw.exposureMode, ['continuous', 'manual', 'none']),
            exposureCompensation: toRange(raw.exposureCompensation),
            exposureTime: toRange(raw.exposureTime),
            iso: toRange(raw.iso),
            whiteBalanceMode: filterAllowed(raw.whiteBalanceMode, ['continuous', 'manual', 'none']),
            colorTemperature: toRange(raw.colorTemperature),
        };
    }
    closeCamera() {
        if (this.activeStream) {
            stopAllTracks(this.activeStream);
        }
        this.activeStream = null;
        this.activeDevice = null;
        this.activeCapabilities = null;
        this.supportedResolutions = [];
    }
}
export function stopAllTracks(stream) {
    for (const track of stream.getTracks()) {
        try {
            track.stop();
        }
        catch {
            // Ignore already stopped track
        }
    }
}
function toRange(r) {
    if (!r || typeof r.min !== 'number' || typeof r.max !== 'number')
        return undefined;
    return {
        min: r.min,
        max: r.max,
        ...(typeof r.step === 'number' ? { step: r.step } : {}),
    };
}
function filterAllowed(values, allowed) {
    if (!Array.isArray(values))
        return [];
    return values.filter((v) => allowed.includes(v));
}
function inferFacingMode(label) {
    const lower = label.toLowerCase();
    if (lower.includes('front') || lower.includes('user') || lower.includes('selfie'))
        return 'user';
    if (lower.includes('back') || lower.includes('rear') || lower.includes('environment'))
        return 'environment';
    return 'unknown';
}
function estimateSupportedResolutions(caps, activeWidth, activeHeight) {
    const list = [];
    const minW = caps.width?.min ?? 160;
    const maxW = caps.width?.max ?? activeWidth ?? 1920;
    const minH = caps.height?.min ?? 120;
    const maxH = caps.height?.max ?? activeHeight ?? 1080;
    for (const [w, h] of STANDARD_RESOLUTIONS) {
        if (w >= minW && w <= maxW && h >= minH && h <= maxH) {
            list.push({
                width: w,
                height: h,
                aspectRatio: Number((w / h).toFixed(4)),
                estimated: true,
            });
        }
    }
    if (activeWidth && activeHeight) {
        const existing = list.find((r) => r.width === activeWidth && r.height === activeHeight);
        if (existing) {
            existing.estimated = false;
        }
        else {
            list.unshift({
                width: activeWidth,
                height: activeHeight,
                aspectRatio: Number((activeWidth / activeHeight).toFixed(4)),
                estimated: false,
            });
        }
    }
    return list;
}
