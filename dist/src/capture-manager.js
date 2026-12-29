import { normalizeMetadata, serializeMetadataKv } from './encoder.js';
import { buildResolutionPlan, DEFAULT_OUTPUT_RESOLUTION } from './resolutions.js';
import { CameraEngineError, } from './types.js';
const CANDIDATE_VIDEO_MIMES = [
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm;codecs=h264,opus',
    'video/webm',
    'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
    'video/mp4',
];
export class CaptureManager {
    devices;
    lens;
    sensors;
    pipeline;
    imaging;
    workerHost;
    env;
    callbacks;
    activeAbort = null;
    activeMode = null;
    activeOpId = null;
    // Recording state
    recorder = null;
    recordOpId = null;
    recordMode = 'original';
    recordRequestedMode = 'original';
    recordFellBack = false;
    recordChunks = [];
    recordStartMs = 0;
    recordMimeType = 'video/webm';
    recordMaxTimer = null;
    recordStopPromise = null;
    recordFinalizeResolve = null;
    recordFinalizeReject = null;
    recordCancelled = false;
    recordTerminalEmitted = false;
    // Developed video pipeline state
    devVideoLoopTimer = null;
    devVideoInFlight = false;
    devVideoFramesProcessed = 0;
    devVideoFramesDropped = 0;
    devStreamCleanup = null;
    constructor(deps, env = {}, callbacks) {
        this.devices = deps.devices;
        this.lens = deps.lens;
        this.sensors = deps.sensors;
        this.pipeline = deps.pipeline;
        this.imaging = deps.imaging;
        this.workerHost = deps.workerHost;
        this.env = env;
        this.callbacks = callbacks;
    }
    get isBusy() {
        return this.activeMode !== null;
    }
    get isRecording() {
        return this.activeMode === 'recording';
    }
    get activeOperationId() {
        return this.activeOpId;
    }
    get isDevelopedVideoSupported() {
        if (this.env.createDevelopedStream)
            return true;
        return (typeof document !== 'undefined' &&
            typeof HTMLCanvasElement !== 'undefined' &&
            typeof HTMLCanvasElement.prototype.captureStream === 'function');
    }
    getSupportedVideoMimeTypes() {
        const checker = this.env.isTypeSupported ??
            (typeof MediaRecorder !== 'undefined' && typeof MediaRecorder.isTypeSupported === 'function'
                ? (m) => MediaRecorder.isTypeSupported(m)
                : null);
        if (!checker)
            return [];
        return CANDIDATE_VIDEO_MIMES.filter((m) => {
            try {
                return checker(m);
            }
            catch {
                return false;
            }
        });
    }
    async captureStill(options = {}) {
        this.ensureIdle();
        const opId = this.callbacks.nextOperationId();
        const sessionId = this.callbacks.getSessionId();
        this.activeMode = 'still';
        this.activeOpId = opId;
        this.activeAbort = new AbortController();
        const signal = combineSignals(this.activeAbort.signal, options.signal);
        this.callbacks.onCaptureStart?.(opId, 'still', 1);
        let terminalEmitted = false;
        try {
            const result = await this.captureSingleInternal(opId, sessionId, options, signal);
            this.clearCaptureGuard();
            terminalEmitted = true;
            this.callbacks.onCaptureComplete?.(opId, 'still', 1);
            return result;
        }
        catch (err) {
            const wrapped = toEngineError(err);
            this.clearCaptureGuard();
            if (!terminalEmitted) {
                terminalEmitted = true;
                if (wrapped.code === 'CAPTURE_ABORTED') {
                    this.callbacks.onCaptureCancelled?.(opId, 'still');
                }
                else {
                    this.callbacks.onCaptureFailed?.(opId, 'still', wrapped);
                }
            }
            throw wrapped;
        }
    }
    async captureBurst(options) {
        this.ensureIdle();
        if (!Number.isFinite(options.count) || options.count < 1) {
            throw new CameraEngineError('INVALID_PARAMS', `Burst count must be >= 1, got ${options.count}`);
        }
        const count = Math.floor(options.count);
        const intervalMs = Math.max(0, options.intervalMs ?? 0);
        const opId = this.callbacks.nextOperationId();
        const sessionId = this.callbacks.getSessionId();
        this.activeMode = 'burst';
        this.activeOpId = opId;
        this.activeAbort = new AbortController();
        const signal = combineSignals(this.activeAbort.signal, options.signal);
        const t0 = performance.now();
        const captures = [];
        let cancelled = false;
        this.callbacks.onCaptureStart?.(opId, 'burst', count);
        let terminalEmitted = false;
        try {
            for (let i = 0; i < count; i++) {
                if (signal.aborted || this.callbacks.getSessionId() !== sessionId) {
                    cancelled = true;
                    break;
                }
                try {
                    const cap = await this.captureSingleInternal(opId, sessionId, options, signal);
                    captures.push(cap);
                    this.callbacks.onBurstProgress?.(opId, captures.length, count);
                }
                catch (err) {
                    const wrapped = toEngineError(err);
                    if (wrapped.code === 'CAPTURE_ABORTED' || wrapped.code === 'STALE_OPERATION') {
                        cancelled = true;
                        break;
                    }
                    throw wrapped;
                }
                if (i < count - 1 && intervalMs > 0) {
                    const ok = await sleepCancellable(intervalMs, signal);
                    if (!ok || this.callbacks.getSessionId() !== sessionId) {
                        cancelled = true;
                        break;
                    }
                }
            }
            this.clearCaptureGuard();
            terminalEmitted = true;
            if (cancelled) {
                this.callbacks.onCaptureCancelled?.(opId, 'burst');
            }
            else {
                this.callbacks.onCaptureComplete?.(opId, 'burst', captures.length);
            }
            return {
                operationId: opId,
                captures,
                requestedCount: count,
                completedCount: captures.length,
                cancelled,
                durationMs: Number((performance.now() - t0).toFixed(2)),
            };
        }
        catch (err) {
            const wrapped = toEngineError(err);
            this.clearCaptureGuard();
            if (!terminalEmitted) {
                terminalEmitted = true;
                this.callbacks.onCaptureFailed?.(opId, 'burst', wrapped);
            }
            throw wrapped;
        }
    }
    async captureTimer(options) {
        this.ensureIdle();
        if (!Number.isFinite(options.delayMs) || options.delayMs < 0) {
            throw new CameraEngineError('INVALID_PARAMS', `Timer delayMs must be >= 0, got ${options.delayMs}`);
        }
        const delayMs = options.delayMs;
        const tickMs = Math.max(25, Math.min(1000, options.tickIntervalMs ?? 1000));
        const opId = this.callbacks.nextOperationId();
        const sessionId = this.callbacks.getSessionId();
        this.activeMode = 'timer';
        this.activeOpId = opId;
        this.activeAbort = new AbortController();
        const signal = combineSignals(this.activeAbort.signal, options.signal);
        this.callbacks.onCaptureStart?.(opId, 'timer', 1);
        let terminalEmitted = false;
        try {
            let remaining = delayMs;
            while (remaining > 0) {
                this.callbacks.onTimerTick?.(opId, remaining, delayMs);
                const step = Math.min(tickMs, remaining);
                const ok = await sleepCancellable(step, signal);
                if (!ok || this.callbacks.getSessionId() !== sessionId) {
                    throw new CameraEngineError('CAPTURE_ABORTED', 'Timer capture cancelled during countdown');
                }
                remaining -= step;
            }
            this.callbacks.onTimerTick?.(opId, 0, delayMs);
            const result = await this.captureSingleInternal(opId, sessionId, options, signal);
            this.clearCaptureGuard();
            terminalEmitted = true;
            this.callbacks.onCaptureComplete?.(opId, 'timer', 1);
            return result;
        }
        catch (err) {
            const wrapped = toEngineError(err);
            this.clearCaptureGuard();
            if (!terminalEmitted) {
                terminalEmitted = true;
                if (wrapped.code === 'CAPTURE_ABORTED') {
                    this.callbacks.onCaptureCancelled?.(opId, 'timer');
                }
                else {
                    this.callbacks.onCaptureFailed?.(opId, 'timer', wrapped);
                }
            }
            throw wrapped;
        }
    }
    async startRecording(options = {}) {
        this.ensureIdle();
        const hwStream = this.devices.stream;
        const videoTrack = this.devices.videoTrack;
        if (!hwStream || !videoTrack || videoTrack.readyState !== 'live') {
            throw new CameraEngineError('INVALID_STATE', 'Cannot start recording without a live camera track');
        }
        const opId = this.callbacks.nextOperationId();
        const sessionId = this.callbacks.getSessionId();
        const requestedMode = options.mode ?? 'original';
        let effectiveMode = requestedMode;
        let fellBackToOriginal = false;
        let recordStream = hwStream;
        this.devVideoFramesProcessed = 0;
        this.devVideoFramesDropped = 0;
        this.devStreamCleanup = null;
        if (requestedMode === 'developed') {
            const settings = videoTrack.getSettings?.() ?? {};
            const w = settings.width ?? 640;
            const h = settings.height ?? 480;
            const fps = options.targetFps ?? settings.frameRate ?? 24;
            const devBridge = this.createDevelopedVideoBridge(w, h, fps);
            if (devBridge) {
                recordStream = devBridge.stream;
                // Optionally attach hardware audio track for microphone sync
                const audioTrack = options.includeAudio !== false ? this.devices.audioTrack : null;
                if (audioTrack && typeof recordStream.addTrack === 'function') {
                    try {
                        recordStream.addTrack(audioTrack);
                    }
                    catch {
                        // Audio mux optional
                    }
                }
                this.devStreamCleanup = () => devBridge.dispose();
                this.startDevelopedVideoPump(devBridge.pushFrame, fps, sessionId);
            }
            else if (options.fallbackToOriginal !== false) {
                effectiveMode = 'original';
                fellBackToOriginal = true;
            }
            else {
                throw new CameraEngineError('UNSUPPORTED_CAPABILITY', 'Developed video recording is not supported in this environment');
            }
        }
        const supported = this.getSupportedVideoMimeTypes();
        if (options.mimeType && supported.length > 0 && !supported.includes(options.mimeType)) {
            this.stopDevelopedVideoPump();
            throw new CameraEngineError('UNSUPPORTED_CAPABILITY', `Requested video MIME type "${options.mimeType}" is not supported`, { supported });
        }
        const mimeType = options.mimeType ?? supported[0] ?? 'video/webm';
        const recorderOpts = {};
        if (mimeType)
            recorderOpts.mimeType = mimeType;
        if (options.videoBitsPerSecond)
            recorderOpts.videoBitsPerSecond = options.videoBitsPerSecond;
        let recorder;
        try {
            if (this.env.createMediaRecorder) {
                recorder = this.env.createMediaRecorder(recordStream, recorderOpts);
            }
            else if (typeof MediaRecorder !== 'undefined') {
                recorder = new MediaRecorder(recordStream, recorderOpts);
            }
            else {
                throw new CameraEngineError('UNSUPPORTED_CAPABILITY', 'MediaRecorder is not available in this environment');
            }
        }
        catch (err) {
            this.stopDevelopedVideoPump();
            throw toEngineError(err);
        }
        this.activeMode = 'recording';
        this.activeOpId = opId;
        this.recordOpId = opId;
        this.recordMode = effectiveMode;
        this.recordRequestedMode = requestedMode;
        this.recordFellBack = fellBackToOriginal;
        this.recorder = recorder;
        this.recordChunks = [];
        this.recordStartMs = performance.now();
        this.recordMimeType = recorder.mimeType || mimeType;
        this.recordCancelled = false;
        this.recordTerminalEmitted = false;
        this.recordStopPromise = new Promise((resolve, reject) => {
            this.recordFinalizeResolve = resolve;
            this.recordFinalizeReject = reject;
        });
        // Prevent unhandledRejection if recorder.start() throws or onerror fires before stopRecording() is awaited
        this.recordStopPromise.catch(() => { });
        recorder.ondataavailable = (ev) => {
            if (ev.data && ev.data.size > 0) {
                this.recordChunks.push(ev.data);
            }
        };
        recorder.onerror = (ev) => {
            const err = new CameraEngineError('UNKNOWN', `MediaRecorder error: ${ev.type}`);
            const reject = this.recordFinalizeReject;
            const emitFail = !this.recordTerminalEmitted;
            this.recordTerminalEmitted = true;
            this.cleanupRecordingState();
            if (emitFail) {
                this.callbacks.onCaptureFailed?.(opId, 'recording', err);
            }
            reject?.(err);
        };
        recorder.onstop = () => {
            void this.finalizeRecording();
        };
        try {
            recorder.start(options.timesliceMs);
        }
        catch (err) {
            const wrapped = toEngineError(err);
            const reject = this.recordFinalizeReject;
            this.recordTerminalEmitted = true;
            this.cleanupRecordingState();
            this.callbacks.onCaptureFailed?.(opId, 'recording', wrapped);
            reject?.(wrapped);
            throw wrapped;
        }
        if (options.maxDurationMs && options.maxDurationMs > 0) {
            this.recordMaxTimer = setTimeout(() => {
                if (this.isRecording) {
                    void this.stopRecording().catch(() => { });
                }
            }, options.maxDurationMs);
        }
        this.callbacks.onRecordingStart?.(opId, effectiveMode, this.recordMimeType, fellBackToOriginal);
        return {
            operationId: opId,
            mode: effectiveMode,
            mimeType: this.recordMimeType,
            fellBackToOriginal,
        };
    }
    /**
     * Idempotent recording stop: concurrent callers share the exact same finalization promise.
     */
    async stopRecording() {
        if (!this.recordStopPromise) {
            throw new CameraEngineError('INVALID_STATE', 'No active recording to stop');
        }
        const promise = this.recordStopPromise;
        if (this.recorder && this.recorder.state !== 'inactive') {
            try {
                this.recorder.stop();
            }
            catch (err) {
                const wrapped = toEngineError(err);
                const reject = this.recordFinalizeReject;
                const opId = this.recordOpId ?? 'op-unknown';
                const emitFail = !this.recordTerminalEmitted;
                this.recordTerminalEmitted = true;
                this.cleanupRecordingState();
                if (emitFail) {
                    this.callbacks.onCaptureFailed?.(opId, 'recording', wrapped);
                }
                reject?.(wrapped);
            }
        }
        return promise;
    }
    /**
     * Cancels any active capture/timer/recording and waits for it to settle cleanly
     * (used by camera switching to prevent detached tracks or inconsistent lifecycle state).
     */
    async cancelAndWait() {
        if (!this.isBusy)
            return;
        if (this.activeMode === 'recording' && this.recordStopPromise) {
            const p = this.recordStopPromise;
            this.cancel();
            await p.catch(() => { });
            return;
        }
        this.cancel();
        // Yield microtasks so abort handlers and finally blocks run before next session opens
        await new Promise((r) => setTimeout(r, 0));
    }
    cancel() {
        if (this.activeMode === 'recording' && this.recorder) {
            this.recordCancelled = true;
            try {
                if (this.recorder.state !== 'inactive') {
                    this.recorder.stop();
                }
                else {
                    void this.finalizeRecording();
                }
            }
            catch {
                void this.finalizeRecording();
            }
            return true;
        }
        if (this.activeAbort) {
            this.activeAbort.abort();
            return true;
        }
        return false;
    }
    async finalizeRecording() {
        if (this.recordTerminalEmitted)
            return;
        this.recordTerminalEmitted = true;
        const opId = this.recordOpId ?? 'op-unknown';
        const mode = this.recordMode;
        const requestedMode = this.recordRequestedMode;
        const fellBackToOriginal = this.recordFellBack;
        const durationMs = Number((performance.now() - this.recordStartMs).toFixed(2));
        const chunks = this.recordChunks;
        const mimeType = this.recordMimeType;
        const cancelled = this.recordCancelled;
        const framesProcessed = this.devVideoFramesProcessed;
        const framesDropped = this.devVideoFramesDropped;
        const resolve = this.recordFinalizeResolve;
        this.cleanupRecordingState();
        const blob = new Blob(chunks, { type: mimeType });
        const bytes = new Uint8Array(await blob.arrayBuffer());
        const result = {
            operationId: opId,
            mode,
            requestedMode,
            fellBackToOriginal,
            mimeType,
            bytes,
            durationMs,
            chunks: chunks.length,
            framesProcessed,
            framesDropped,
            cancelled,
        };
        if (cancelled) {
            this.callbacks.onCaptureCancelled?.(opId, 'recording');
        }
        this.callbacks.onRecordingStop?.(result);
        resolve?.(result);
    }
    cleanupRecordingState() {
        this.stopDevelopedVideoPump();
        if (this.recordMaxTimer !== null) {
            clearTimeout(this.recordMaxTimer);
            this.recordMaxTimer = null;
        }
        if (this.recorder) {
            this.recorder.ondataavailable = null;
            this.recorder.onstop = null;
            this.recorder.onerror = null;
        }
        this.recorder = null;
        this.recordChunks = [];
        this.recordStopPromise = null;
        this.recordFinalizeResolve = null;
        this.recordFinalizeReject = null;
        this.recordCancelled = false;
        this.recordOpId = null;
        if (this.activeMode === 'recording') {
            this.activeMode = null;
            this.activeOpId = null;
        }
    }
    createDevelopedVideoBridge(width, height, fps) {
        if (this.env.createDevelopedStream) {
            return this.env.createDevelopedStream(width, height, fps);
        }
        if (typeof document !== 'undefined' &&
            typeof HTMLCanvasElement !== 'undefined' &&
            typeof HTMLCanvasElement.prototype.captureStream === 'function') {
            const canvas = document.createElement('canvas');
            canvas.width = width;
            canvas.height = height;
            const ctx = canvas.getContext('2d');
            if (!ctx)
                return null;
            const stream = canvas.captureStream(fps);
            return {
                stream,
                pushFrame(rgba, w, h) {
                    if (canvas.width !== w || canvas.height !== h) {
                        canvas.width = w;
                        canvas.height = h;
                    }
                    const imgData = new ImageData(new Uint8ClampedArray(rgba), w, h);
                    ctx.putImageData(imgData, 0, 0);
                },
                dispose() {
                    stream.getTracks().forEach((t) => t.stop());
                },
            };
        }
        return null;
    }
    startDevelopedVideoPump(pushFrame, fps, sessionId) {
        const intervalMs = Math.max(16, Math.round(1000 / Math.max(1, fps)));
        this.devVideoInFlight = false;
        const tick = async () => {
            if (this.activeMode !== 'recording' || this.callbacks.getSessionId() !== sessionId)
                return;
            if (this.devVideoInFlight) {
                // Bounded backpressure: drop frame if previous develop pass is still running
                this.devVideoFramesDropped++;
            }
            else {
                this.devVideoInFlight = true;
                try {
                    const frame = await this.pipeline.acquireFrame(sessionId);
                    if (this.activeMode === 'recording' && this.callbacks.getSessionId() === sessionId) {
                        const exec = this.imaging.prepareExecution();
                        const developed = exec.enabled
                            ? await this.workerHost.processImaging(frame.rgba, frame.width, frame.height, exec.params, exec.curveLut)
                            : frame.rgba;
                        pushFrame(developed, frame.width, frame.height);
                        this.devVideoFramesProcessed++;
                    }
                }
                catch {
                    this.devVideoFramesDropped++;
                }
                finally {
                    this.devVideoInFlight = false;
                }
            }
            if (this.activeMode === 'recording' && this.callbacks.getSessionId() === sessionId) {
                this.devVideoLoopTimer = setTimeout(tick, intervalMs);
            }
        };
        this.devVideoLoopTimer = setTimeout(tick, 0);
    }
    stopDevelopedVideoPump() {
        if (this.devVideoLoopTimer !== null) {
            clearTimeout(this.devVideoLoopTimer);
            this.devVideoLoopTimer = null;
        }
        this.devVideoInFlight = false;
        this.devStreamCleanup?.();
        this.devStreamCleanup = null;
    }
    async captureSingleInternal(opId, sessionId, options, signal) {
        if (signal.aborted) {
            throw new CameraEngineError('CAPTURE_ABORTED', 'Capture cancelled');
        }
        if (this.callbacks.getSessionId() !== sessionId) {
            throw new CameraEngineError('STALE_OPERATION', 'Camera session changed before capture');
        }
        const tStart = performance.now();
        const defaultRes = this.callbacks.getOutputResolution?.() ?? DEFAULT_OUTPUT_RESOLUTION;
        const preset = options.resolutionPreset ?? defaultRes.preset;
        const aspectRatio = options.aspectRatio ??
            (options.requestedWidth && options.requestedHeight ? 'native' : defaultRes.aspectRatio);
        const plan = buildResolutionPlan(preset, aspectRatio, options.requestedWidth, options.requestedHeight);
        const requestedResolution = plan.requestedWidth && plan.requestedHeight
            ? { width: plan.requestedWidth, height: plan.requestedHeight }
            : null;
        let effectiveSessionId = sessionId;
        // Validate digitalZoom & format/quality up front before acquisition
        const digitalZoom = options.digitalZoom ?? 1;
        if (typeof digitalZoom !== 'number' || !Number.isFinite(digitalZoom) || digitalZoom < 1) {
            throw new CameraEngineError('INVALID_PARAMS', `digitalZoom must be finite >= 1, got ${String(digitalZoom)}`);
        }
        if (options.format !== undefined && options.format !== 'jpeg' && options.format !== 'png') {
            throw new CameraEngineError('INVALID_PARAMS', `Unsupported encode format: ${String(options.format)}`);
        }
        if (options.quality !== undefined && (typeof options.quality !== 'number' || !Number.isFinite(options.quality) || options.quality < 1 || options.quality > 100)) {
            throw new CameraEngineError('INVALID_PARAMS', `JPEG quality must be finite in [1, 100], got ${String(options.quality)}`);
        }
        // Snapshot imaging execution & active profile at shutter initiation (immutable for this capture)
        const shouldProcess = options.applyImaging !== false;
        const exec = this.imaging.prepareExecution();
        const profileDef = this.imaging.getActiveProfile();
        // 1. Acquire frame: prefer real ImageCapture.takePhoto() when available & permitted
        this.callbacks.onCapturePhase?.(opId, 'acquiring');
        const tAcq = performance.now();
        let rawWidth = 0;
        let rawHeight = 0;
        let rawRgba = null;
        let frameId = 0;
        let sourceTimestampMs = performance.now();
        let captureSource = 'grabFrame';
        let alreadyOriented = false;
        let explicitRot;
        const track = this.devices.videoTrack;
        if (options.preferTakePhoto !== false && track && track.readyState === 'live') {
            const photo = await this.tryTakePhoto(track, requestedResolution);
            if (photo) {
                rawWidth = photo.width;
                rawHeight = photo.height;
                rawRgba = photo.rgba;
                captureSource = 'takePhoto';
                sourceTimestampMs = performance.now();
                explicitRot = photo.orientationDeg;
                alreadyOriented = false; // Normalize orientation exactly once in worker
            }
        }
        if (!rawRgba) {
            let frame;
            try {
                frame = await this.pipeline.acquireFrame(sessionId);
            }
            catch (err) {
                if (err instanceof CameraEngineError &&
                    err.code === 'TRACK_ENDED' &&
                    this.callbacks.onRecoveryNeeded) {
                    await this.callbacks.onRecoveryNeeded('track_ended_during_capture', sessionId);
                    if (signal.aborted) {
                        throw new CameraEngineError('CAPTURE_ABORTED', 'Capture cancelled during recovery');
                    }
                    // After recovery, sessionId has advanced — re-acquire on the new live session
                    effectiveSessionId = this.callbacks.getSessionId();
                    frame = await this.pipeline.acquireFrame(effectiveSessionId);
                }
                else {
                    throw err;
                }
            }
            rawWidth = frame.width;
            rawHeight = frame.height;
            rawRgba = frame.rgba;
            frameId = frame.id;
            sourceTimestampMs = frame.sourceTimestampMs;
            captureSource = frame.captureSource;
            alreadyOriented = true; // FramePipeline already applied orientation once
        }
        const acquireMs = Number((performance.now() - tAcq).toFixed(2));
        const shutterReadyMs = Number((performance.now() - tStart).toFixed(2));
        if (signal.aborted) {
            throw new CameraEngineError('CAPTURE_ABORTED', 'Capture cancelled after frame acquisition');
        }
        if (this.callbacks.getSessionId() !== effectiveSessionId) {
            throw new CameraEngineError('STALE_OPERATION', 'Camera session changed during frame acquisition');
        }
        // 2. Build genuine metadata + separate processing profile (using shutter-time snapshot)
        const stability = this.sensors.getState();
        const lensState = this.lens.getState();
        // Genuine hardware values ONLY — never fabricate camera make/model/aperture/ISO/shutter
        const genuineHardwareMeta = {};
        if (lensState.iso !== undefined && lensState.iso > 0) {
            genuineHardwareMeta.iso = lensState.iso;
        }
        // W3C MediaTrackSettings.exposureTime is in 100-microsecond (1e-4 s) units
        if (lensState.exposureTime !== undefined && lensState.exposureTime > 0) {
            genuineHardwareMeta.exposureTime = Number((lensState.exposureTime * 1e-4).toPrecision(6));
        }
        const mergedMeta = normalizeMetadata({
            ...genuineHardwareMeta,
            ...options.metadata,
            processingProfile: shouldProcess ? exec.profile : { enabled: false },
        });
        const metaKv = serializeMetadataKv(mergedMeta);
        // 3. Single-pass orient (only if not already oriented) + imaging + encode in WorkerHost
        const rotationDeg = alreadyOriented
            ? 0
            : explicitRot !== undefined
                ? explicitRot
                : stability.captureRotationDeg;
        const format = options.format ?? profileDef.defaultEncode.format ?? 'jpeg';
        const quality = options.quality ?? profileDef.defaultEncode.quality ?? 92;
        // Orient target crop/downsample envelope to match post-orientation portrait vs landscape frame
        const postW = rotationDeg === 90 || rotationDeg === 270 ? rawHeight : rawWidth;
        const postH = rotationDeg === 90 || rotationDeg === 270 ? rawWidth : rawHeight;
        const isPortrait = postH > postW;
        let maxWidth = plan.requestedWidth ?? 0;
        let maxHeight = plan.requestedHeight ?? 0;
        let aspectNum = plan.aspectNum;
        let aspectDen = plan.aspectDen;
        if (isPortrait && maxWidth > maxHeight) {
            [maxWidth, maxHeight] = [maxHeight, maxWidth];
        }
        if (isPortrait && aspectNum > aspectDen) {
            [aspectNum, aspectDen] = [aspectDen, aspectNum];
        }
        this.callbacks.onCapturePhase?.(opId, 'developing');
        // Apply genuine digital zoom pixel crop BEFORE development (preserving exact aspect ratio, never upscaling)
        let workRgba = rawRgba;
        let workW = rawWidth;
        let workH = rawHeight;
        let transferWork = captureSource === 'takePhoto';
        if (digitalZoom > 1.0001) {
            // Compute aspect-cropped region in oriented space, then divide by digitalZoom
            let orientedCropW = postW;
            let orientedCropH = postH;
            if (aspectNum > 0 && aspectDen > 0) {
                const targetRatio = aspectNum / aspectDen;
                const srcRatio = postW / postH;
                if (Math.abs(srcRatio - targetRatio) >= 1e-4) {
                    if (srcRatio > targetRatio) {
                        orientedCropW = Math.max(2, Math.min(postW, Math.round(postH * targetRatio)));
                    }
                    else {
                        orientedCropH = Math.max(2, Math.min(postH, Math.round(postW / targetRatio)));
                    }
                }
            }
            let zoomOrientedW = Math.max(2, Math.min(orientedCropW, Math.floor(orientedCropW / digitalZoom)));
            let zoomOrientedH = Math.max(2, Math.min(orientedCropH, Math.floor(orientedCropH / digitalZoom)));
            if (zoomOrientedW > 2 && zoomOrientedW % 2 === 1)
                zoomOrientedW -= 1;
            if (zoomOrientedH > 2 && zoomOrientedH % 2 === 1)
                zoomOrientedH -= 1;
            // Map centered crop back to pre-rotation raw coordinates (symmetric around center)
            const preW = rotationDeg === 90 || rotationDeg === 270 ? zoomOrientedH : zoomOrientedW;
            const preH = rotationDeg === 90 || rotationDeg === 270 ? zoomOrientedW : zoomOrientedH;
            const cropX = Math.max(0, Math.floor((rawWidth - preW) / 2));
            const cropY = Math.max(0, Math.floor((rawHeight - preH) / 2));
            const cropped = new Uint8ClampedArray(preW * preH * 4);
            const rowBytes = preW * 4;
            for (let y = 0; y < preH; y++) {
                const srcOff = ((cropY + y) * rawWidth + cropX) * 4;
                cropped.set(rawRgba.subarray(srcOff, srcOff + rowBytes), y * rowBytes);
            }
            workRgba = cropped;
            workW = preW;
            workH = preH;
            transferWork = true;
        }
        this.callbacks.onCapturePhase?.(opId, 'encoding');
        const developed = await this.workerHost.developAndEncode(workRgba, workW, workH, {
            rotationDeg,
            flipH: Boolean(options.mirrorOutput),
            flipV: false,
            maxWidth,
            maxHeight,
            aspectNum,
            aspectDen,
            applyImaging: shouldProcess && exec.enabled,
            params: exec.params,
            curveLut: exec.curveLut,
            format,
            quality,
            metaKv,
            transferOwnership: transferWork,
            signal,
        });
        if (signal.aborted) {
            throw new CameraEngineError('CAPTURE_ABORTED', 'Capture cancelled after encoding');
        }
        const totalMs = Number((performance.now() - tStart).toFixed(2));
        return {
            operationId: opId,
            image: {
                format,
                mimeType: format === 'png' ? 'image/png' : 'image/jpeg',
                width: developed.width,
                height: developed.height,
                bytes: developed.bytes,
                metadata: mergedMeta,
                encodeTimeMs: developed.encodeMs,
            },
            frameId,
            timestampMs: performance.now(),
            sourceTimestampMs,
            captureSource,
            requestedResolution,
            acquiredResolution: { width: rawWidth, height: rawHeight },
            actualResolution: { width: developed.width, height: developed.height },
            stability,
            processingTimeMs: totalMs,
            timings: {
                acquireMs,
                shutterReadyMs,
                orientMs: developed.orientMs,
                resizeMs: developed.resizeMs,
                imagingMs: developed.imagingMs,
                encodeMs: developed.encodeMs,
                transferMs: developed.transferMs,
                totalMs,
            },
        };
    }
    async tryTakePhoto(track, requested) {
        if (this.env.takePhoto) {
            try {
                const res = await this.env.takePhoto(track, requested ?? undefined);
                if (!res)
                    return null;
                if (res.rgba) {
                    return {
                        width: res.width,
                        height: res.height,
                        rgba: res.rgba,
                        orientationDeg: res.orientationDeg,
                    };
                }
                if (res.blob) {
                    const decoded = await this.decodeBlobToRgba(res.blob);
                    if (decoded) {
                        return { ...decoded, orientationDeg: res.orientationDeg };
                    }
                }
            }
            catch {
                return null;
            }
            return null;
        }
        const ImageCaptureCtor = globalThis.ImageCapture;
        if (typeof ImageCaptureCtor !== 'function')
            return null;
        try {
            const ic = new ImageCaptureCtor(track);
            const photoSettings = requested
                ? { imageWidth: requested.width, imageHeight: requested.height }
                : undefined;
            const blob = await ic.takePhoto(photoSettings);
            return await this.decodeBlobToRgba(blob);
        }
        catch {
            return null;
        }
    }
    async decodeBlobToRgba(blob) {
        if (this.env.decodeImageBlob) {
            return this.env.decodeImageBlob(blob);
        }
        if (typeof createImageBitmap === 'function' && typeof OffscreenCanvas !== 'undefined') {
            const bitmap = await createImageBitmap(blob);
            try {
                const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
                const ctx = canvas.getContext('2d', { willReadFrequently: true });
                if (!ctx)
                    return null;
                ctx.drawImage(bitmap, 0, 0);
                const rgba = ctx.getImageData(0, 0, bitmap.width, bitmap.height).data;
                return { width: bitmap.width, height: bitmap.height, rgba };
            }
            finally {
                bitmap.close();
            }
        }
        return null;
    }
    clearCaptureGuard() {
        this.activeAbort = null;
        if (this.activeMode !== 'recording') {
            this.activeMode = null;
            this.activeOpId = null;
        }
    }
    ensureIdle() {
        if (this.activeMode !== null) {
            throw new CameraEngineError('CAPTURE_BUSY', `Capture manager is busy with active operation: ${this.activeMode}`);
        }
    }
}
function toEngineError(err) {
    if (err instanceof CameraEngineError)
        return err;
    return new CameraEngineError('UNKNOWN', err instanceof Error ? err.message : String(err), undefined, err);
}
function combineSignals(a, b) {
    if (!b)
        return a;
    if (a.aborted)
        return a;
    if (b.aborted)
        return b;
    const ctrl = new AbortController();
    const onAbort = () => ctrl.abort();
    a.addEventListener('abort', onAbort, { once: true });
    b.addEventListener('abort', onAbort, { once: true });
    return ctrl.signal;
}
function sleepCancellable(ms, signal) {
    if (signal.aborted)
        return Promise.resolve(false);
    return new Promise((resolve) => {
        const onAbort = () => {
            clearTimeout(timer);
            resolve(false);
        };
        const timer = setTimeout(() => {
            signal.removeEventListener('abort', onAbort);
            resolve(true);
        }, ms);
        signal.addEventListener('abort', onAbort, { once: true });
    });
}
