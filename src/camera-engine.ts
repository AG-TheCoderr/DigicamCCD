import { CaptureManager } from './capture-manager.js';
import { DeviceManager } from './device-manager.js';
import { ImageEncoder } from './encoder.js';
import { ExposureLensController } from './exposure-lens-controller.js';
import { FocusAnalyzer } from './focus-analyzer.js';
import { FramePipeline } from './frame-pipeline.js';
import { ImagingEngine } from './imaging-engine.js';
import {
  DEFAULT_OUTPUT_RESOLUTION,
  validateAspectRatio,
  validateResolutionPreset,
} from './resolutions.js';
import { SensorFusion, SensorFusionConfig } from './sensor-fusion.js';
import {
  AspectRatioPreset,
  BurstCaptureOptions,
  BurstCaptureResult,
  CameraCapabilitiesReport,
  CameraDeviceInfo,
  CameraEngineError,
  CameraProfileDefinition,
  CameraProfileId,
  CommandResponse,
  CommandStatus,
  ENGINE_API_VERSION,
  EngineCommand,
  EngineEventMap,
  EngineLifecycleState,
  EngineSnapshot,
  ExposureMode,
  FlashMode,
  FocusMode,
  FocusZoneMode,
  FrameListener,
  FramePipelineConfig,
  HalfPressResult,
  HalfPressState,
  ImagingConfig,
  LensControlApplyResult,
  LensControlPatch,
  MediaEnvironment,
  OpenCameraOptions,
  OutputResolutionConfig,
  RawFrame,
  RecordingMode,
  RecordingOptions,
  RecordingResult,
  ResolutionPresetId,
  ShutterState,
  StillCaptureOptions,
  StillCaptureResult,
  TimerCaptureOptions,
  WhiteBalanceMode,
} from './types.js';
import { detectWasmSimd, WasmBridge } from './wasm-bridge.js';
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

const VALID_TRANSITIONS: Record<EngineLifecycleState, ReadonlySet<EngineLifecycleState>> = {
  uninitialized: new Set(['idle', 'disposed']),
  idle: new Set(['opening', 'recovering', 'disposed']),
  opening: new Set(['running', 'idle', 'opening', 'error', 'disposed']),
  running: new Set(['capturing', 'recording', 'opening', 'recovering', 'idle', 'error', 'disposed']),
  capturing: new Set(['running', 'recovering', 'opening', 'idle', 'error', 'disposed']),
  recording: new Set(['running', 'recovering', 'opening', 'idle', 'error', 'disposed']),
  recovering: new Set(['running', 'opening', 'idle', 'error', 'disposed']),
  error: new Set(['opening', 'recovering', 'idle', 'disposed']),
  disposed: new Set([]),
};

export class CameraEngine {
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

  private readonly defaultWasmSource?: string | URL | ArrayBuffer | Uint8Array;
  private readonly maxRecoveryAttempts: number;
  private readonly simdSupported: boolean;
  private readonly listeners = new Map<EventKey, Set<EventListener<EventKey>>>();

  private state: EngineLifecycleState = 'uninitialized';
  private intentSeq = 0;
  private sessionId = 0;
  private opSeq = 1;
  private lastOpenOptions: OpenCameraOptions = {};
  private outputResolution: OutputResolutionConfig;
  private shutterGestureSeq = 0;
  private activeShutterGestureId = 0;
  private shutterState: ShutterState = 'idle';
  private halfPressState: HalfPressState = 'idle';
  private readonly cancelledGestureIds = new Set<number>();
  private readonly capturedGestureIds = new Set<number>();
  private pendingHalfPressPromise: Promise<HalfPressResult> | null = null;
  private activeFocusOwner: {
    gestureId: number;
    sessionId: number;
    track: MediaStreamTrack | null;
    savedFocusMode: FocusMode | null;
    cancelled: boolean;
  } | null = null;
  private latestFocusGestureId = 0;
  private activeRecoveryPromise: Promise<CameraCapabilitiesReport> | null = null;
  private activeTrackRef: MediaStreamTrack | null = null;
  private activeTrackEndedHandler: (() => void) | null = null;

  private stopDeviceWatch: (() => void) | null = null;
  private stopSensorSub: (() => void) | null = null;
  private stopFrameSub: (() => void) | null = null;
  private stopFocusSub: (() => void) | null = null;

  constructor(options: CameraEngineOptions = {}) {
    const env = options.env ?? {};
    this.defaultWasmSource = options.wasmSource;
    this.maxRecoveryAttempts = options.maxRecoveryAttempts ?? 2;
    this.simdSupported = detectWasmSimd();

    const preset = options.outputResolution?.preset ?? DEFAULT_OUTPUT_RESOLUTION.preset;
    const aspectRatio = options.outputResolution?.aspectRatio ?? DEFAULT_OUTPUT_RESOLUTION.aspectRatio;
    validateResolutionPreset(preset);
    validateAspectRatio(aspectRatio);
    this.outputResolution = { preset, aspectRatio };

    this.wasm = new WasmBridge();
    this.workerHost = new WorkerHost(this.wasm, {
      useWorker: options.useWorker ?? true,
      ...(options.workerOptions ?? {}),
    });
    this.devices = new DeviceManager(env);
    this.lens = new ExposureLensController();
    this.sensors = new SensorFusion(options.sensors);
    this.pipeline = new FramePipeline(this.wasm, this.sensors, env, options.pipeline);
    this.imaging = new ImagingEngine(this.wasm, options.imaging);
    if (options.profileId) {
      this.imaging.setProfile(options.profileId, options.imaging);
    }
    this.focus = new FocusAnalyzer();
    this.encoder = new ImageEncoder(this.wasm);

    this.capture = new CaptureManager(
      {
        devices: this.devices,
        lens: this.lens,
        sensors: this.sensors,
        pipeline: this.pipeline,
        imaging: this.imaging,
        workerHost: this.workerHost,
      },
      env,
      {
        getSessionId: () => this.sessionId,
        nextOperationId: () => `op-${this.opSeq++}`,
        getOutputResolution: () => ({ ...this.outputResolution }),
        onCaptureStart: (operationId, mode, total) => {
          if (this.state === 'running') this.transition('capturing');
          this.emit('capture:start', { operationId, mode, total });
        },
        onBurstProgress: (operationId, completed, total) => {
          this.emit('capture:progress', { operationId, mode: 'burst', completed, total });
        },
        onCaptureComplete: (operationId, mode, count) => {
          this.reconcilePostCaptureState();
          this.emit('capture:complete', { operationId, mode, count });
        },
        onCaptureCancelled: (operationId, mode) => {
          if (mode !== 'recording') {
            this.reconcilePostCaptureState();
          }
          this.emit('capture:cancelled', { operationId, mode });
        },
        onCaptureFailed: (operationId, mode, error) => {
          this.reconcilePostCaptureState();
          this.emit('capture:failed', { operationId, mode, error });
        },
        onTimerTick: (operationId, remainingMs, totalMs) => {
          this.emit('timer:tick', { operationId, remainingMs, totalMs });
        },
        onRecordingStart: (operationId, mode, mimeType, fellBackToOriginal) => {
          if (this.state === 'running') this.transition('recording');
          this.emit('recording:start', { operationId, mode, mimeType, fellBackToOriginal });
        },
        onRecordingStop: (result) => {
          this.reconcilePostCaptureState();
          this.emit('recording:stop', {
            operationId: result.operationId,
            mode: result.mode,
            durationMs: result.durationMs,
            bytes: result.bytes.byteLength,
            framesProcessed: result.framesProcessed,
            framesDropped: result.framesDropped,
            cancelled: result.cancelled,
          });
        },
        onRecoveryNeeded: async (reason, failedSessionId) => {
          if (failedSessionId !== this.sessionId) {
            throw new CameraEngineError('STALE_OPERATION', 'Recovery skipped for stale session');
          }
          await this.recover(reason);
        },
      },
    );
  }

  get lifecycleState(): EngineLifecycleState {
    return this.state;
  }

  get currentSessionId(): number {
    return this.sessionId;
  }

  // ---- Typed Event Bus (with strict subscriber error isolation & lazy frame/focus polling) ----

  on<K extends EventKey>(event: K, listener: EventListener<K>): () => void {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(listener as EventListener<EventKey>);
    if (event === 'frame' || event === 'focus') {
      this.syncFrameForwarder();
    }
    return () => this.off(event, listener);
  }

  off<K extends EventKey>(event: K, listener: EventListener<K>): void {
    const set = this.listeners.get(event);
    set?.delete(listener as EventListener<EventKey>);
    if (event === 'frame' || event === 'focus') {
      this.syncFrameForwarder();
    }
  }

  private syncFrameForwarder(): void {
    const hasFrameListeners = (this.listeners.get('frame')?.size ?? 0) > 0;
    const hasFocusListeners = (this.listeners.get('focus')?.size ?? 0) > 0;
    const needForwarder = (hasFrameListeners || hasFocusListeners) && !this.isDisposed();

    if (needForwarder && !this.stopFrameSub) {
      this.stopFrameSub = this.pipeline.subscribe((f) => {
        if (f.sessionId !== this.sessionId) return;
        if ((this.listeners.get('frame')?.size ?? 0) > 0) {
          this.emit('frame', f);
        }
        if ((this.listeners.get('focus')?.size ?? 0) > 0) {
          const hwFocus = (this.devices.capabilities?.focusMode.length ?? 0) > 0;
          this.focus.ingestFrame(f, this.sensors.getState(), hwFocus, false);
        }
      });
    } else if (!needForwarder && this.stopFrameSub) {
      this.stopFrameSub();
      this.stopFrameSub = null;
    }

    if (hasFocusListeners && !this.stopFocusSub && !this.isDisposed()) {
      this.stopFocusSub = this.focus.subscribe((analysis) => {
        if (analysis.sessionId === this.sessionId) {
          this.emit('focus', analysis);
        }
      });
    } else if (!hasFocusListeners && this.stopFocusSub) {
      this.stopFocusSub();
      this.stopFocusSub = null;
    }
  }

  // ---- Optional Decoupled Frame Stream (for future preview modules) ----

  subscribeFrames(listener: FrameListener): () => void {
    return this.pipeline.subscribe(listener);
  }

  createFrameStream(): ReadableStream<RawFrame> {
    return this.pipeline.createReadableStream();
  }

  // ---- Versioned Structured Command API (Future UI Bridge Contract) ----

  async executeCommand<T = unknown>(command: EngineCommand): Promise<CommandResponse<T>> {
    const operationId = `cmd-${this.opSeq++}`;
    const t0 = performance.now();
    try {
      const data = (await this.execute(command)) as T;
      let status: CommandStatus = 'applied';
      if (command.type === 'startRecording') status = 'active';
      else if (
        command.type === 'captureBurst' &&
        (data as unknown as BurstCaptureResult)?.cancelled
      ) {
        status = 'cancelled';
      } else if (
        command.type === 'halfPressFocus' &&
        (data as unknown as HalfPressResult)?.state === 'cancelled'
      ) {
        status = 'cancelled';
      }
      return {
        apiVersion: ENGINE_API_VERSION,
        operationId,
        command: command.type,
        status,
        data,
        timingMs: Number((performance.now() - t0).toFixed(2)),
      };
    } catch (err) {
      const wrapped =
        err instanceof CameraEngineError
          ? err
          : new CameraEngineError('UNKNOWN', String(err), undefined, err);
      const status: CommandStatus =
        wrapped.code === 'UNSUPPORTED_CAPABILITY'
          ? 'unsupported'
          : wrapped.code === 'CAPTURE_ABORTED'
            ? 'cancelled'
            : 'failed';
      return {
        apiVersion: ENGINE_API_VERSION,
        operationId,
        command: command.type,
        status,
        error: wrapped,
        timingMs: Number((performance.now() - t0).toFixed(2)),
      };
    }
  }

  async execute(command: EngineCommand): Promise<unknown> {
    try {
      switch (command.type) {
        case 'init':
          return await this.init(command.wasmSource);
        case 'discoverDevices':
          return await this.discoverDevices();
        case 'openCamera':
          return await this.openCamera(command.options);
        case 'switchCamera':
          return await this.switchCamera(command.options);
        case 'closeCamera':
          return this.closeCamera();
        case 'getCapabilities':
          return this.getCapabilities();
        case 'getSnapshot':
          return this.getSnapshot();
        case 'setLensControls':
          return await this.setLensControls(command.patch, command.strict);
        case 'setZoom':
          return await this.setZoom(command.zoom, command.strict);
        case 'setFlash':
          return await this.setFlash(command.flashMode, command.strict);
        case 'setExposure':
          return await this.setExposure(
            { exposureCompensation: command.exposureCompensation, exposureMode: command.exposureMode },
            command.strict,
          );
        case 'setShutterSpeed':
          return await this.setShutterSpeed(command.exposureTime, command.strict);
        case 'setIso':
          return await this.setIso(command.iso, command.strict);
        case 'setWhiteBalance':
          return await this.setWhiteBalance(
            { mode: command.mode, colorTemperature: command.colorTemperature },
            command.strict,
          );
        case 'setResolutionPreset':
          return this.setResolutionPreset(command.preset, command.aspectRatio);
        case 'setAspectRatio':
          return this.setAspectRatio(command.aspectRatio);
        case 'setProfile':
          return this.setProfile(command.profileId, command.customConfig);
        case 'setImagingConfig':
          return this.setImagingConfig(command.config);
        case 'setFocusZones':
          return this.setFocusZones(command.mode, command.spotPoint);
        case 'halfPressFocus':
          return await this.halfPressFocus(command.gestureId);
        case 'cancelHalfPress':
          return this.cancelHalfPress(command.gestureId);
        case 'fullPressCapture':
          return await this.fullPressCapture(command.options, command.gestureId);
        case 'captureStill':
          return await this.captureStill(command.options);
        case 'captureBurst':
          return await this.captureBurst(command.options);
        case 'captureTimer':
          return await this.captureTimer(command.options);
        case 'startRecording':
          return await this.startRecording(command.options);
        case 'stopRecording':
          return await this.stopRecording();
        case 'cancelCapture':
          return this.cancelCapture();
        case 'recover':
          return await this.recover(command.reason ?? 'manual');
        case 'dispose':
          return this.dispose();
      }
    } catch (err) {
      const wrapped =
        err instanceof CameraEngineError
          ? err
          : new CameraEngineError('UNKNOWN', String(err), undefined, err);
      this.emit('error', wrapped);
      throw wrapped;
    }
  }

  // ---- Direct Engine Operations ----

  /** Idempotent initialization. */
  async init(wasmSource?: string | URL | ArrayBuffer | Uint8Array): Promise<void> {
    if (this.isDisposed()) {
      throw new CameraEngineError('INVALID_STATE', 'Cannot initialize a disposed CameraEngine');
    }
    if (this.state !== 'uninitialized' && this.wasm.isReady) {
      return; // Idempotent
    }
    const src = wasmSource ?? this.defaultWasmSource;
    if (!src) {
      throw new CameraEngineError('WASM_NOT_LOADED', 'No wasmSource provided to init()');
    }
    await this.workerHost.init(src);

    this.sensors.start();
    this.stopSensorSub ??= this.sensors.subscribe((s) => this.emit('sensor', s));
    this.stopDeviceWatch ??= this.devices.watchDeviceChanges((devices) => {
      this.emit('devices', { devices });
    });
    this.syncFrameForwarder();

    if (this.state === 'uninitialized') {
      this.transition('idle');
    }
  }

  async discoverDevices(): Promise<CameraDeviceInfo[]> {
    const list = await this.devices.discoverDevices();
    this.emit('devices', { devices: list });
    return list;
  }

  /**
   * Transactional camera open/switch. Safely cancels and settles any active timer,
   * capture, recording, or half-press before bumping sessionId and opening the new session.
   */
  async openCamera(options: OpenCameraOptions = {}): Promise<CameraCapabilitiesReport> {
    this.ensureNotDisposed();
    if (!this.wasm.isReady) {
      throw new CameraEngineError('WASM_NOT_LOADED', 'Call init() before openCamera()');
    }

    // Allocate intent & session token BEFORE the first await so close/switch races are impossible.
    const myIntent = ++this.intentSeq;
    const mySession = ++this.sessionId;
    this.invalidateActiveFocusOwner();
    this.resetShutterToIdle();
    this.focus.setForceActive(false);

    if (this.capture.isBusy) {
      await this.capture.cancelAndWait();
    }

    if (this.intentSeq !== myIntent || this.sessionId !== mySession || this.isDisposed()) {
      throw new CameraEngineError('STALE_OPERATION', 'Camera open superseded before getUserMedia');
    }

    this.lastOpenOptions = { ...options };
    this.detachTrackEndedListener();
    this.pipeline.stop();
    this.focus.resetTemporal();
    this.lens.detach();
    this.transition('opening');

    try {
      const opened = await this.devices.openCamera(
        options,
        () => this.intentSeq !== myIntent || this.sessionId !== mySession || this.isDisposed(),
      );

      if (this.intentSeq !== myIntent || this.sessionId !== mySession || this.isDisposed()) {
        opened.track.stop();
        opened.stream.getTracks().forEach((t) => t.stop());
        throw new CameraEngineError('STALE_OPERATION', 'Camera open superseded by newer operation');
      }

      this.lens.attach(opened.track, opened.capabilities, mySession);
      this.pipeline.start(opened.track, opened.device.facingMode, mySession);
      this.attachTrackEndedListener(opened.track, mySession);
      this.resetShutterToIdle();
      this.transition('running');

      const report = this.getCapabilities();
      this.emit('capabilities', report);
      return report;
    } catch (err) {
      if (this.intentSeq === myIntent && this.sessionId === mySession && !this.isDisposed()) {
        const wrapped =
          err instanceof CameraEngineError ? err : new CameraEngineError('UNKNOWN', String(err), undefined, err);
        if (wrapped.code !== 'STALE_OPERATION') {
          this.transition('error');
        }
      }
      throw err;
    }
  }

  /** Semantic alias for switching camera devices safely even mid-capture or mid-recording. */
  async switchCamera(options: OpenCameraOptions = {}): Promise<CameraCapabilitiesReport> {
    return this.openCamera(options);
  }

  /** Idempotent camera close. Immediately invalidates all in-flight open/switch/capture/recovery/focus intents. */
  closeCamera(): void {
    this.intentSeq++;
    this.sessionId++;
    this.invalidateActiveFocusOwner();
    this.resetShutterToIdle();
    this.focus.setForceActive(false);
    if (this.capture.isBusy) {
      this.capture.cancel();
    }
    this.detachTrackEndedListener();
    this.pipeline.stop();
    this.focus.resetTemporal();
    this.lens.detach();
    this.devices.closeCamera();
    if (!this.isDisposed() && this.state !== 'uninitialized') {
      this.transition('idle');
    }
  }

  getCapabilities(): CameraCapabilitiesReport {
    return {
      apiVersion: ENGINE_API_VERSION,
      device: this.devices.currentDevice,
      hardware: this.devices.capabilities,
      supportedResolutions: this.devices.resolutions,
      supportedVideoMimeTypes: this.capture.getSupportedVideoMimeTypes(),
      developedVideoSupported: this.capture.isDevelopedVideoSupported,
      takePhotoSupported: Boolean(this.devices.capabilities?.takePhotoSupported),
      workerEnabled: this.workerHost.isWorkerActive,
      simdSupported: this.simdSupported,
      sensors: this.sensors.availability,
      wasmReady: this.wasm.isReady,
    };
  }

  getSnapshot(): EngineSnapshot {
    return {
      apiVersion: ENGINE_API_VERSION,
      sessionId: this.sessionId,
      lifecycleState: this.state,
      isBusy: this.capture.isBusy,
      isRecording: this.capture.isRecording,
      activeOperationId: this.capture.activeOperationId,
      device: this.devices.currentDevice ? { ...this.devices.currentDevice } : null,
      lens: this.lens.getState(),
      profileId: this.imaging.profileId,
      imaging: this.imaging.getConfig(),
      outputResolution: { ...this.outputResolution },
      focusZoneMode: this.focus.zoneMode,
      shutterGestureId: this.activeShutterGestureId,
      shutterState: this.shutterState,
      halfPressState: this.halfPressState,
      capabilities: this.getCapabilities(),
    };
  }

  // ---- Hardware Camera Controls (Strictly Separated from Digital Imaging) ----

  async setLensControls(patch: LensControlPatch, strict = false): Promise<LensControlApplyResult> {
    return this.lens.apply(patch, strict, this.sessionId);
  }

  async setZoom(zoom: number, strict = false): Promise<LensControlApplyResult> {
    return this.setLensControls({ zoom }, strict);
  }

  async setFlash(flashMode: FlashMode, strict = false): Promise<LensControlApplyResult> {
    return this.setLensControls({ flashMode }, strict);
  }

  async setExposure(
    opts: { exposureCompensation?: number; exposureMode?: ExposureMode },
    strict = false,
  ): Promise<LensControlApplyResult> {
    return this.setLensControls(opts, strict);
  }

  async setShutterSpeed(exposureTime: number, strict = false): Promise<LensControlApplyResult> {
    return this.setLensControls({ exposureTime }, strict);
  }

  async setIso(iso: number, strict = false): Promise<LensControlApplyResult> {
    return this.setLensControls({ iso }, strict);
  }

  async setWhiteBalance(
    opts: { mode?: WhiteBalanceMode; colorTemperature?: number },
    strict = false,
  ): Promise<LensControlApplyResult> {
    return this.setLensControls(
      { whiteBalanceMode: opts.mode, colorTemperature: opts.colorTemperature },
      strict,
    );
  }

  // ---- Digital Image-Development & Resolution Settings ----

  setResolutionPreset(
    preset: ResolutionPresetId,
    aspectRatio?: AspectRatioPreset,
  ): OutputResolutionConfig {
    const validPreset = validateResolutionPreset(preset);
    const validAspect = aspectRatio !== undefined ? validateAspectRatio(aspectRatio) : this.outputResolution.aspectRatio;
    this.outputResolution = { preset: validPreset, aspectRatio: validAspect };
    return { ...this.outputResolution };
  }

  setAspectRatio(aspectRatio: AspectRatioPreset): OutputResolutionConfig {
    const validAspect = validateAspectRatio(aspectRatio);
    this.outputResolution = { ...this.outputResolution, aspectRatio: validAspect };
    return { ...this.outputResolution };
  }

  listProfiles(): CameraProfileDefinition[] {
    return this.imaging.profiles.list();
  }

  setProfile(profileId: CameraProfileId, customConfig?: Partial<ImagingConfig>): ImagingConfig {
    return this.imaging.setProfile(profileId, customConfig);
  }

  setImagingConfig(patch: Partial<ImagingConfig>): ImagingConfig {
    return this.imaging.updateConfig(patch);
  }

  // ---- Multi-Zone Focus Analysis & Semantic Half/Full Shutter ----

  setFocusZones(mode: FocusZoneMode, spotPoint?: { x: number; y: number }): FocusZoneMode {
    this.focus.setMode(mode, spotPoint);
    return this.focus.zoneMode;
  }

  async halfPressFocus(gestureId?: number): Promise<HalfPressResult> {
    this.ensureRunning();
    const opId = `af-${this.opSeq++}`;
    const myGestureId = gestureId ?? ++this.shutterGestureSeq;
    if (myGestureId > this.shutterGestureSeq) this.shutterGestureSeq = myGestureId;
    const mySession = this.sessionId;
    const myTrack = this.lens.getActiveTrack();
    const caps = this.devices.capabilities;

    // Supersede any prior active focus owner cleanly
    if (this.activeFocusOwner) {
      this.activeFocusOwner.cancelled = true;
    }

    // Snapshot verified hardware focus mode BEFORE requesting single-shot
    const snapshotMode = this.lens.snapshotFocusMode(myTrack, mySession);
    const savedFocusMode: FocusMode | null =
      snapshotMode === 'continuous'
        ? 'continuous'
        : snapshotMode ?? (caps?.focusMode.includes('continuous') ? 'continuous' : null);

    const owner = {
      gestureId: myGestureId,
      sessionId: mySession,
      track: myTrack,
      savedFocusMode,
      cancelled: false,
    };
    this.activeFocusOwner = owner;
    this.latestFocusGestureId = myGestureId;
    this.activeShutterGestureId = myGestureId;
    this.shutterState = 'preparing';
    this.halfPressState = 'focusing';
    this.focus.setForceActive(true);

    const isStale = () =>
      owner.cancelled ||
      this.cancelledGestureIds.has(myGestureId) ||
      this.latestFocusGestureId !== myGestureId ||
      this.sessionId !== mySession ||
      this.isDisposed();

    let hwApplied = false;
    let restoredMode: FocusMode | null = null;

    const run = async (): Promise<HalfPressResult> => {
      try {
        if (caps?.focusMode.includes('single-shot')) {
          const res = await this.lens.apply({ focusMode: 'single-shot' }, false, mySession).catch(() => null);
          hwApplied = Boolean(res?.applied.focusMode === 'single-shot');
        }

        if (isStale()) {
          if (this.activeShutterGestureId === myGestureId) {
            this.shutterState = 'cancelled';
            this.halfPressState = 'cancelled';
          }
          return {
            operationId: opId,
            gestureId: myGestureId,
            state: 'cancelled',
            shutterState: 'cancelled',
            focusState: 'unavailable',
            hardwareFocusApplied: false,
            hardwareFocusLockConfirmed: false,
            focusModeRestored: restoredMode,
            analysis: null,
          };
        }

        const frame = await this.pipeline.acquireFrame(mySession);
        if (isStale()) {
          if (this.activeShutterGestureId === myGestureId) {
            this.shutterState = 'cancelled';
            this.halfPressState = 'cancelled';
          }
          return {
            operationId: opId,
            gestureId: myGestureId,
            state: 'cancelled',
            shutterState: 'cancelled',
            focusState: 'unavailable',
            hardwareFocusApplied: false,
            hardwareFocusLockConfirmed: false,
            focusModeRestored: restoredMode,
            analysis: null,
          };
        }

        const hwSupported = (caps?.focusMode.length ?? 0) > 0;
        const analysis = this.focus.ingestFrame(frame, this.sensors.getState(), hwSupported, true);
        if (analysis) {
          this.emit('focus', analysis);
        }

        // Only mutate state if this gesture is still the active one
        if (this.activeShutterGestureId === myGestureId && !isStale()) {
          this.shutterState = 'ready';
          this.halfPressState = 'locked';
        }

        return {
          operationId: opId,
          gestureId: myGestureId,
          state: 'locked',
          shutterState: 'ready',
          focusState: analysis?.state ?? 'unavailable',
          hardwareFocusApplied: hwApplied,
          // Never claim hardware AF lock merely from applying a single-shot constraint
          hardwareFocusLockConfirmed: false,
          focusModeRestored: restoredMode,
          analysis,
        };
      } finally {
        if (this.activeFocusOwner === owner) {
          this.activeFocusOwner = null;
        }
        if (this.latestFocusGestureId === myGestureId) {
          this.focus.setForceActive(false);
        }
        // Restore continuous focus if we switched to single-shot and this gesture still owns the track
        if (
          hwApplied &&
          owner.savedFocusMode === 'continuous' &&
          this.latestFocusGestureId === myGestureId &&
          this.sessionId === mySession &&
          this.lens.getActiveTrack() === myTrack &&
          !this.isDisposed()
        ) {
          restoredMode = await this.lens.restoreFocusMode(
            'continuous',
            myTrack,
            mySession,
            () => this.latestFocusGestureId !== myGestureId || this.sessionId !== mySession || this.isDisposed(),
          );
        }
      }
    };

    const p = run();
    this.pendingHalfPressPromise = p;
    try {
      return await p;
    } finally {
      if (this.pendingHalfPressPromise === p) {
        this.pendingHalfPressPromise = null;
      }
    }
  }

  /**
   * Cancels only the active (or specified) half-press gesture and restores continuous focus if owned.
   * Never poisons subsequent fresh shutter gestures.
   */
  cancelHalfPress(gestureId?: number): boolean {
    const targetId = gestureId ?? this.activeShutterGestureId;
    if (!targetId) {
      return false;
    }
    if (
      gestureId === undefined &&
      this.shutterState !== 'preparing' &&
      this.shutterState !== 'ready'
    ) {
      return false;
    }

    this.recordCancelledGesture(targetId);
    const owner = this.activeFocusOwner;
    if (owner && owner.gestureId === targetId) {
      owner.cancelled = true;
      this.activeFocusOwner = null;
      this.focus.setForceActive(false);
      // Restore continuous focus asynchronously with strict ownership guard
      if (owner.savedFocusMode === 'continuous' && owner.track) {
        void this.lens.restoreFocusMode(
          'continuous',
          owner.track,
          owner.sessionId,
          () => this.latestFocusGestureId !== targetId || this.sessionId !== owner.sessionId || this.isDisposed(),
        );
      }
    }

    if (this.activeShutterGestureId === targetId) {
      this.shutterState = 'cancelled';
      this.halfPressState = 'cancelled';
    }
    return true;
  }

  /**
   * Full-press shutter capture with explicit gesture ownership:
   * - Direct press from idle allocates a fresh gesture and captures exactly once.
   * - Cancelled half-press invalidates only its own gestureId, never a fresh press.
   * - Duplicate full presses with the same gestureId are rejected cleanly.
   * - Full press while focus is pending waits up to a bounded timeout (250 ms), then captures.
   */
  async fullPressCapture(
    options?: StillCaptureOptions,
    gestureId?: number,
  ): Promise<StillCaptureResult> {
    this.ensureRunning();
    const mySession = this.sessionId;
    const myIntent = this.intentSeq;
    const myGestureId = gestureId ?? ++this.shutterGestureSeq;
    if (myGestureId > this.shutterGestureSeq) this.shutterGestureSeq = myGestureId;

    if (this.capturedGestureIds.has(myGestureId)) {
      throw new CameraEngineError(
        'CAPTURE_BUSY',
        `Duplicate full-press ignored for gesture ${myGestureId}`,
        { gestureId: myGestureId },
      );
    }

    if (this.cancelledGestureIds.has(myGestureId)) {
      throw new CameraEngineError(
        'CAPTURE_ABORTED',
        `Full-press aborted because gesture ${myGestureId} was cancelled`,
        { gestureId: myGestureId },
      );
    }

    // Bounded wait policy if a half-press focus operation is currently in flight
    if (this.pendingHalfPressPromise) {
      await Promise.race([
        this.pendingHalfPressPromise.catch(() => null),
        new Promise((r) => setTimeout(r, 250)),
      ]);
      // Validate session & intent IMMEDIATELY after awaiting focus (prevents capture on reopened camera)
      if (this.sessionId !== mySession || this.intentSeq !== myIntent || this.isDisposed()) {
        throw new CameraEngineError(
          'STALE_OPERATION',
          'Full-press superseded by camera close, switch, or reopen while waiting for focus',
          { gestureId: myGestureId, sessionId: mySession },
        );
      }
      this.ensureRunning();
      if (this.cancelledGestureIds.has(myGestureId)) {
        throw new CameraEngineError(
          'CAPTURE_ABORTED',
          `Full-press aborted because gesture ${myGestureId} was cancelled while waiting for focus`,
          { gestureId: myGestureId },
        );
      }
      if (this.capturedGestureIds.has(myGestureId)) {
        throw new CameraEngineError(
          'CAPTURE_BUSY',
          `Duplicate full-press ignored for gesture ${myGestureId}`,
          { gestureId: myGestureId },
        );
      }
    }

    // Re-validate session & intent right before acquisition
    if (this.sessionId !== mySession || this.intentSeq !== myIntent || this.isDisposed()) {
      throw new CameraEngineError(
        'STALE_OPERATION',
        'Full-press superseded before frame acquisition',
        { gestureId: myGestureId, sessionId: mySession },
      );
    }

    this.recordCapturedGesture(myGestureId);
    this.activeShutterGestureId = myGestureId;
    this.shutterState = 'captured';
    this.halfPressState = 'idle';

    try {
      return await this.captureStill(options);
    } finally {
      if (
        this.sessionId === mySession &&
        this.activeShutterGestureId === myGestureId &&
        this.shutterState === 'captured'
      ) {
        this.shutterState = 'idle';
      }
    }
  }

  // ---- Capture & Recording ----

  async captureStill(options?: StillCaptureOptions): Promise<StillCaptureResult> {
    this.ensureRunning();
    return this.capture.captureStill(options);
  }

  async captureBurst(options: BurstCaptureOptions): Promise<BurstCaptureResult> {
    this.ensureRunning();
    return this.capture.captureBurst(options);
  }

  async captureTimer(options: TimerCaptureOptions): Promise<StillCaptureResult> {
    this.ensureRunning();
    return this.capture.captureTimer(options);
  }

  async startRecording(options?: RecordingOptions): Promise<{
    operationId: string;
    mode: RecordingMode;
    mimeType: string;
    fellBackToOriginal: boolean;
  }> {
    this.ensureRunning();
    return this.capture.startRecording(options);
  }

  async stopRecording(): Promise<RecordingResult> {
    return this.capture.stopRecording();
  }

  cancelCapture(): boolean {
    return this.capture.cancel();
  }

  /**
   * Deduplicated transactional recovery guarded across every await boundary by sessionId.
   */
  async recover(reason = 'unexpected_track_end'): Promise<CameraCapabilitiesReport> {
    this.ensureNotDisposed();
    if (this.activeRecoveryPromise) {
      return this.activeRecoveryPromise;
    }

    const myIntent = ++this.intentSeq;
    const mySession = ++this.sessionId;
    const prevLens = this.lens.getState();
    this.invalidateActiveFocusOwner();
    this.resetShutterToIdle();
    this.transition('recovering');

    const run = async (): Promise<CameraCapabilitiesReport> => {
      let lastError: unknown;

      for (let attempt = 1; attempt <= this.maxRecoveryAttempts; attempt++) {
        if (this.intentSeq !== myIntent || this.sessionId !== mySession || this.isDisposed()) {
          throw new CameraEngineError('STALE_OPERATION', 'Recovery interrupted by newer session');
        }

        try {
          this.detachTrackEndedListener();
          this.pipeline.stop();
          this.lens.detach();
          this.devices.closeCamera();

          const opened = await this.devices.openCamera(
            this.lastOpenOptions,
            () => this.intentSeq !== myIntent || this.sessionId !== mySession || this.isDisposed(),
          );

          if (this.intentSeq !== myIntent || this.sessionId !== mySession || this.isDisposed()) {
            opened.track.stop();
            opened.stream.getTracks().forEach((t) => t.stop());
            throw new CameraEngineError('STALE_OPERATION', 'Recovery superseded after getUserMedia');
          }

          this.lens.attach(opened.track, opened.capabilities, mySession);
          await this.lens.apply(prevLens, false, mySession).catch(() => {});
          if (this.intentSeq !== myIntent || this.sessionId !== mySession || this.isDisposed()) {
            throw new CameraEngineError('STALE_OPERATION', 'Recovery superseded after lens restore');
          }

          this.pipeline.start(opened.track, opened.device.facingMode, mySession);
          this.attachTrackEndedListener(opened.track, mySession);
          this.transition('running');

          this.emit('recovery', { attempt, succeeded: true, reason, sessionId: mySession });
          const report = this.getCapabilities();
          this.emit('capabilities', report);
          return report;
        } catch (err) {
          lastError = err;
          if (err instanceof CameraEngineError && err.code === 'STALE_OPERATION') {
            throw err;
          }
          this.emit('recovery', { attempt, succeeded: false, reason, sessionId: mySession });
        }
      }

      if (this.sessionId === mySession && !this.isDisposed()) {
        this.transition('error');
      }
      throw new CameraEngineError(
        'RECOVERY_FAILED',
        `Camera recovery failed after ${this.maxRecoveryAttempts} attempts (${reason})`,
        { reason, attempts: this.maxRecoveryAttempts },
        lastError,
      );
    };

    this.activeRecoveryPromise = run().finally(() => {
      this.activeRecoveryPromise = null;
    });
    return this.activeRecoveryPromise;
  }

  /** Idempotent disposal releasing all listeners, tracks, timers, worker, and WASM buffers. */
  dispose(): void {
    if (this.isDisposed()) return;
    this.intentSeq++;
    this.sessionId++;
    this.invalidateActiveFocusOwner();
    this.resetShutterToIdle();
    if (this.capture.isBusy) {
      this.capture.cancel();
    }
    this.detachTrackEndedListener();
    this.pipeline.stop();
    this.lens.detach();
    this.devices.closeCamera();
    this.stopDeviceWatch?.();
    this.stopSensorSub?.();
    this.stopFrameSub?.();
    this.stopFocusSub?.();
    this.stopDeviceWatch = null;
    this.stopSensorSub = null;
    this.stopFrameSub = null;
    this.stopFocusSub = null;
    this.sensors.stop();
    this.workerHost.dispose();
    this.wasm.dispose();
    this.transition('disposed');
    this.listeners.clear();
  }

  private reconcilePostCaptureState(): void {
    if (this.state !== 'capturing' && this.state !== 'recording') return;
    if (this.devices.isTrackLive) {
      this.transition('running');
    } else {
      this.transition('error');
    }
  }

  private attachTrackEndedListener(track: MediaStreamTrack, sid: number): void {
    const handler = () => {
      if (this.sessionId !== sid || this.isDisposed()) return;
      if (this.state === 'running' || this.state === 'capturing' || this.state === 'recording') {
        void this.recover('track_ended_event').catch((err) => {
          if (err instanceof CameraEngineError && err.code !== 'STALE_OPERATION') {
            this.emit('error', err);
          }
        });
      }
    };
    this.activeTrackRef = track;
    this.activeTrackEndedHandler = handler;
    track.addEventListener?.('ended', handler);
  }

  private detachTrackEndedListener(): void {
    if (this.activeTrackRef && this.activeTrackEndedHandler) {
      this.activeTrackRef.removeEventListener?.('ended', this.activeTrackEndedHandler);
    }
    this.activeTrackRef = null;
    this.activeTrackEndedHandler = null;
  }

  private resetShutterToIdle(): void {
    this.activeShutterGestureId = 0;
    this.shutterState = 'idle';
    this.halfPressState = 'idle';
  }

  private invalidateActiveFocusOwner(): void {
    if (this.activeFocusOwner) {
      this.activeFocusOwner.cancelled = true;
      this.activeFocusOwner = null;
    }
    this.latestFocusGestureId = ++this.shutterGestureSeq;
    this.focus.setForceActive(false);
  }

  private recordCancelledGesture(gestureId: number): void {
    this.cancelledGestureIds.add(gestureId);
    if (this.cancelledGestureIds.size > 64) {
      const first = this.cancelledGestureIds.values().next().value;
      if (first !== undefined) this.cancelledGestureIds.delete(first);
    }
  }

  private recordCapturedGesture(gestureId: number): void {
    this.capturedGestureIds.add(gestureId);
    if (this.capturedGestureIds.size > 64) {
      const first = this.capturedGestureIds.values().next().value;
      if (first !== undefined) this.capturedGestureIds.delete(first);
    }
  }

  private isDisposed(): boolean {
    return this.state === 'disposed';
  }

  private ensureNotDisposed(): void {
    if (this.isDisposed()) {
      throw new CameraEngineError('INVALID_STATE', 'CameraEngine has been disposed');
    }
  }

  private ensureRunning(): void {
    this.ensureNotDisposed();
    if (this.state !== 'running') {
      throw new CameraEngineError(
        'INVALID_STATE',
        `Operation requires engine state "running", current state is "${this.state}"`,
      );
    }
  }

  private transition(next: EngineLifecycleState): void {
    if (this.state === next) return;
    const allowed = VALID_TRANSITIONS[this.state];
    if (!allowed.has(next)) {
      throw new CameraEngineError(
        'INVALID_STATE',
        `Invalid lifecycle transition: "${this.state}" -> "${next}"`,
      );
    }
    const previous = this.state;
    this.state = next;
    this.emit('state', { previous, current: next, sessionId: this.sessionId });
  }

  private emit<K extends EventKey>(event: K, payload: EngineEventMap[K]): void {
    const set = this.listeners.get(event);
    if (!set) return;
    for (const listener of [...set]) {
      try {
        listener(payload);
      } catch {
        // Isolate subscriber exceptions so engine state machine stays intact
      }
    }
  }
}
