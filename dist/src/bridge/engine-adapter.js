import { CameraEngine } from '../camera-engine.js';
/**
 * Layer 1: Engine Adapter
 *
 * Isolates Bridge 01 from direct coupling to CameraEngine V0.3.1 internals.
 * Skins never receive this adapter or raw MediaStreamTracks.
 */
export class EngineAdapter {
    engine;
    constructor(engineOrOptions = {}) {
        this.engine =
            engineOrOptions instanceof CameraEngine
                ? engineOrOptions
                : new CameraEngine(engineOrOptions);
    }
    get lifecycleState() {
        return this.engine.lifecycleState;
    }
    get sessionId() {
        return this.engine.currentSessionId;
    }
    get isBusy() {
        return this.engine.capture.isBusy;
    }
    get isRecording() {
        return this.engine.capture.isRecording;
    }
    get isWasmReady() {
        return this.engine.wasm.isReady;
    }
    getActiveTrack() {
        return this.engine.devices.videoTrack;
    }
    getSnapshot() {
        return this.engine.getSnapshot();
    }
    getCapabilities() {
        return this.engine.getCapabilities();
    }
    on(event, listener) {
        return this.engine.on(event, listener);
    }
    subscribeFrames(listener) {
        return this.engine.subscribeFrames(listener);
    }
    init(wasmSource) {
        return this.engine.init(wasmSource);
    }
    discoverDevices() {
        return this.engine.discoverDevices();
    }
    openCamera(options) {
        return this.engine.openCamera(options);
    }
    switchCamera(options) {
        return this.engine.switchCamera(options);
    }
    closeCamera() {
        this.engine.closeCamera();
    }
    recover(reason) {
        return this.engine.recover(reason);
    }
    setLensControls(patch, strict = false) {
        return this.engine.setLensControls(patch, strict);
    }
    snapshotFocusMode() {
        return this.engine.lens.snapshotFocusMode(this.engine.lens.getActiveTrack(), this.engine.currentSessionId);
    }
    setFocusZones(mode, spotPoint) {
        return this.engine.setFocusZones(mode, spotPoint);
    }
    halfPressFocus(gestureId) {
        return this.engine.halfPressFocus(gestureId);
    }
    cancelHalfPress(gestureId) {
        return this.engine.cancelHalfPress(gestureId);
    }
    fullPressCapture(options, gestureId) {
        return this.engine.fullPressCapture(options, gestureId);
    }
    captureStill(options) {
        return this.engine.captureStill(options);
    }
    captureBurst(options) {
        return this.engine.captureBurst(options);
    }
    captureTimer(options) {
        return this.engine.captureTimer(options);
    }
    cancelCapture() {
        return this.engine.cancelCapture();
    }
    startRecording(options) {
        return this.engine.startRecording(options);
    }
    stopRecording() {
        return this.engine.stopRecording();
    }
    setResolutionPreset(preset, aspectRatio) {
        return this.engine.setResolutionPreset(preset, aspectRatio);
    }
    setAspectRatio(aspectRatio) {
        return this.engine.setAspectRatio(aspectRatio);
    }
    listProfiles() {
        return this.engine.listProfiles();
    }
    getActiveProfile() {
        return this.engine.imaging.getActiveProfile();
    }
    getImagingConfig() {
        return this.engine.imaging.getConfig();
    }
    setProfile(profileId, customConfig) {
        return this.engine.setProfile(profileId, customConfig);
    }
    setImagingConfig(patch) {
        return this.engine.setImagingConfig(patch);
    }
    getSensorState() {
        return this.engine.sensors.getState();
    }
    getSensorAvailability() {
        return this.engine.sensors.availability;
    }
    pushMotionSample(sample) {
        return this.engine.sensors.pushMotionSample(sample);
    }
    pushOrientationSample(sample) {
        return this.engine.sensors.pushOrientationSample(sample);
    }
    dispose() {
        this.engine.dispose();
    }
}
