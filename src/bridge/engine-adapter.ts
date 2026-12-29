import { CameraEngine, CameraEngineOptions } from '../camera-engine.js';
import type {
  AspectRatioPreset,
  BurstCaptureOptions,
  BurstCaptureResult,
  CameraCapabilitiesReport,
  CameraDeviceInfo,
  CameraProfileDefinition,
  CameraProfileId,
  EngineEventMap,
  EngineLifecycleState,
  EngineSnapshot,
  FocusMode,
  FocusZoneMode,
  FrameListener,
  HalfPressResult,
  ImagingConfig,
  LensControlApplyResult,
  LensControlPatch,
  OpenCameraOptions,
  OutputResolutionConfig,
  RecordingOptions,
  RecordingResult,
  ResolutionPresetId,
  StabilityState,
  StillCaptureOptions,
  StillCaptureResult,
  TimerCaptureOptions,
} from '../types.js';

/**
 * Layer 1: Engine Adapter
 *
 * Isolates Bridge 01 from direct coupling to CameraEngine V0.3.1 internals.
 * Skins never receive this adapter or raw MediaStreamTracks.
 */
export class EngineAdapter {
  private readonly engine: CameraEngine;

  constructor(engineOrOptions: CameraEngine | CameraEngineOptions = {}) {
    this.engine =
      engineOrOptions instanceof CameraEngine
        ? engineOrOptions
        : new CameraEngine(engineOrOptions);
  }

  get lifecycleState(): EngineLifecycleState {
    return this.engine.lifecycleState;
  }

  get sessionId(): number {
    return this.engine.currentSessionId;
  }

  get isBusy(): boolean {
    return this.engine.capture.isBusy;
  }

  get isRecording(): boolean {
    return this.engine.capture.isRecording;
  }

  get isWasmReady(): boolean {
    return this.engine.wasm.isReady;
  }

  getActiveTrack(): MediaStreamTrack | null {
    return this.engine.devices.videoTrack;
  }

  getSnapshot(): EngineSnapshot {
    return this.engine.getSnapshot();
  }

  getCapabilities(): CameraCapabilitiesReport {
    return this.engine.getCapabilities();
  }

  on<K extends keyof EngineEventMap>(
    event: K,
    listener: (payload: EngineEventMap[K]) => void,
  ): () => void {
    return this.engine.on(event, listener);
  }

  subscribeFrames(listener: FrameListener): () => void {
    return this.engine.subscribeFrames(listener);
  }

  init(wasmSource?: string | URL | ArrayBuffer | Uint8Array): Promise<void> {
    return this.engine.init(wasmSource);
  }

  discoverDevices(): Promise<CameraDeviceInfo[]> {
    return this.engine.discoverDevices();
  }

  openCamera(options?: OpenCameraOptions): Promise<CameraCapabilitiesReport> {
    return this.engine.openCamera(options);
  }

  switchCamera(options?: OpenCameraOptions): Promise<CameraCapabilitiesReport> {
    return this.engine.switchCamera(options);
  }

  closeCamera(): void {
    this.engine.closeCamera();
  }

  recover(reason?: string): Promise<CameraCapabilitiesReport> {
    return this.engine.recover(reason);
  }

  setLensControls(patch: LensControlPatch, strict = false): Promise<LensControlApplyResult> {
    return this.engine.setLensControls(patch, strict);
  }

  snapshotFocusMode(): FocusMode | null {
    return this.engine.lens.snapshotFocusMode(this.engine.lens.getActiveTrack(), this.engine.currentSessionId);
  }

  setFocusZones(mode: FocusZoneMode, spotPoint?: { x: number; y: number }): FocusZoneMode {
    return this.engine.setFocusZones(mode, spotPoint);
  }

  halfPressFocus(gestureId?: number): Promise<HalfPressResult> {
    return this.engine.halfPressFocus(gestureId);
  }

  cancelHalfPress(gestureId?: number): boolean {
    return this.engine.cancelHalfPress(gestureId);
  }

  fullPressCapture(options?: StillCaptureOptions, gestureId?: number): Promise<StillCaptureResult> {
    return this.engine.fullPressCapture(options, gestureId);
  }

  captureStill(options?: StillCaptureOptions): Promise<StillCaptureResult> {
    return this.engine.captureStill(options);
  }

  captureBurst(options: BurstCaptureOptions): Promise<BurstCaptureResult> {
    return this.engine.captureBurst(options);
  }

  captureTimer(options: TimerCaptureOptions): Promise<StillCaptureResult> {
    return this.engine.captureTimer(options);
  }

  cancelCapture(): boolean {
    return this.engine.cancelCapture();
  }

  startRecording(options?: RecordingOptions) {
    return this.engine.startRecording(options);
  }

  stopRecording(): Promise<RecordingResult> {
    return this.engine.stopRecording();
  }

  setResolutionPreset(preset: ResolutionPresetId, aspectRatio?: AspectRatioPreset): OutputResolutionConfig {
    return this.engine.setResolutionPreset(preset, aspectRatio);
  }

  setAspectRatio(aspectRatio: AspectRatioPreset): OutputResolutionConfig {
    return this.engine.setAspectRatio(aspectRatio);
  }

  listProfiles(): CameraProfileDefinition[] {
    return this.engine.listProfiles();
  }

  getActiveProfile(): CameraProfileDefinition {
    return this.engine.imaging.getActiveProfile();
  }

  getImagingConfig(): ImagingConfig {
    return this.engine.imaging.getConfig();
  }

  setProfile(profileId: CameraProfileId, customConfig?: Partial<ImagingConfig>): ImagingConfig {
    return this.engine.setProfile(profileId, customConfig);
  }

  setImagingConfig(patch: Partial<ImagingConfig>): ImagingConfig {
    return this.engine.setImagingConfig(patch);
  }

  getSensorState(): StabilityState {
    return this.engine.sensors.getState();
  }

  getSensorAvailability() {
    return this.engine.sensors.availability;
  }

  pushMotionSample(sample: Parameters<CameraEngine['sensors']['pushMotionSample']>[0]): StabilityState {
    return this.engine.sensors.pushMotionSample(sample);
  }

  pushOrientationSample(sample: Parameters<CameraEngine['sensors']['pushOrientationSample']>[0]): StabilityState {
    return this.engine.sensors.pushOrientationSample(sample);
  }

  dispose(): void {
    this.engine.dispose();
  }
}
