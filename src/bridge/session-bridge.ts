import { CameraEngineError, type CameraCapabilitiesReport, type CameraDeviceInfo, type OpenCameraOptions } from '../types.js';
import type { EngineAdapter } from './engine-adapter.js';
import { BRIDGE_API_VERSION, type SessionState, type StreamHealth } from './types.js';

/**
 * Module 2: Central Camera Session Bridge
 *
 * Single authoritative session controller guaranteeing:
 * - Exactly one active camera stream regardless of UI module subscribers or skin swaps.
 * - Distinction between temporary track mute (recoverable without closing) vs permanent track ended.
 * - Clean suspend/resume (e.g. backgrounding) preserving last open options.
 * - Monotonic intent tokens preventing stale async callbacks from mutating a newer session.
 */
export class SessionBridge {
  private readonly adapter: EngineAdapter;
  private readonly onChange: (state: SessionState) => void;

  private initialized = false;
  private intentSeq = 0;
  private streamHealth: StreamHealth = 'inactive';
  private availableDevices: CameraDeviceInfo[] = [];
  private lastOpenOptions: OpenCameraOptions = {};
  private suspended = false;
  private lastError: { code: string; message: string } | null = null;
  private watchedTrack: MediaStreamTrack | null = null;
  private onMuteHandler: (() => void) | null = null;
  private onUnmuteHandler: (() => void) | null = null;
  private onEndedHandler: (() => void) | null = null;
  private unsubEngine: Array<() => void> = [];

  constructor(adapter: EngineAdapter, onChange: (state: SessionState) => void) {
    this.adapter = adapter;
    this.onChange = onChange;

    this.unsubEngine.push(
      this.adapter.on('state', ({ current }) => {
        if (current === 'running') {
          this.streamHealth = 'live';
          this.lastError = null;
          this.bindTrackHealthListeners();
        } else if (current === 'opening' || current === 'recovering') {
          this.streamHealth = 'starting';
        } else if (current === 'idle' || current === 'disposed') {
          this.unbindTrackHealthListeners();
          this.streamHealth = this.suspended ? 'suspended' : 'inactive';
        } else if (current === 'error') {
          this.streamHealth = 'error';
        }
        this.notify();
      }),
      this.adapter.on('devices', ({ devices }) => {
        this.availableDevices = devices.map((d) => ({ ...d }));
        this.notify();
      }),
      this.adapter.on('error', (err) => {
        this.lastError = { code: err.code, message: err.message };
        this.notify();
      }),
    );
  }

  get currentIntentId(): number {
    return this.intentSeq;
  }

  get currentSessionId(): number {
    return this.adapter.sessionId;
  }

  getState(): SessionState {
    const caps = this.initialized ? this.adapter.getCapabilities() : null;
    const lifecycleState = this.adapter.lifecycleState;
    const operationalReady =
      this.initialized &&
      (lifecycleState === 'running' || lifecycleState === 'capturing' || lifecycleState === 'recording') &&
      this.streamHealth === 'live';

    return {
      apiVersion: BRIDGE_API_VERSION,
      initialized: this.initialized,
      lifecycleState,
      streamHealth: this.streamHealth,
      sessionId: this.adapter.sessionId,
      intentId: this.intentSeq,
      activeDevice: caps?.device ? { ...caps.device } : null,
      availableDevices: this.availableDevices.map((d) => ({ ...d })),
      capabilities: caps,
      operationalReady,
      lastError: this.lastError ? { ...this.lastError } : null,
    };
  }

  async init(wasmSource?: string | URL | ArrayBuffer | Uint8Array): Promise<SessionState> {
    if (this.initialized && this.adapter.isWasmReady) {
      return this.getState();
    }
    const myIntent = ++this.intentSeq;
    try {
      await this.adapter.init(wasmSource);
      if (this.intentSeq !== myIntent) return this.getState();
      this.initialized = true;
      this.lastError = null;
      this.notify();
      return this.getState();
    } catch (err) {
      this.recordError(err);
      throw err;
    }
  }

  async discoverDevices(): Promise<CameraDeviceInfo[]> {
    const list = await this.adapter.discoverDevices();
    this.availableDevices = list.map((d) => ({ ...d }));
    this.notify();
    return this.availableDevices;
  }

  async openCamera(options: OpenCameraOptions = {}): Promise<CameraCapabilitiesReport> {
    const myIntent = ++this.intentSeq;
    this.suspended = false;
    this.lastOpenOptions = { ...options };
    this.streamHealth = 'starting';
    this.notify();

    try {
      const report = await this.adapter.openCamera(options);
      if (this.intentSeq !== myIntent) {
        throw new CameraEngineError('STALE_OPERATION', 'Session open superseded by newer intent');
      }
      this.streamHealth = 'live';
      this.lastError = null;
      this.bindTrackHealthListeners();
      this.notify();
      return report;
    } catch (err) {
      if (this.intentSeq === myIntent) {
        this.recordError(err);
      }
      throw err;
    }
  }

  async switchCamera(options: OpenCameraOptions = {}): Promise<CameraCapabilitiesReport> {
    return this.openCamera(options);
  }

  closeCamera(): void {
    this.intentSeq++;
    this.suspended = false;
    this.unbindTrackHealthListeners();
    this.adapter.closeCamera();
    this.streamHealth = 'inactive';
    this.notify();
  }

  /** Suspends active camera stream (e.g. app backgrounded) while preserving open options for resume. */
  suspend(): void {
    if (this.suspended) return;
    this.intentSeq++;
    this.suspended = true;
    this.unbindTrackHealthListeners();
    this.adapter.closeCamera();
    this.streamHealth = 'suspended';
    this.notify();
  }

  /** Resumes a previously suspended camera session using its saved open options. */
  async resume(): Promise<CameraCapabilitiesReport | null> {
    if (!this.suspended) return this.initialized ? this.adapter.getCapabilities() : null;
    this.suspended = false;
    return this.openCamera(this.lastOpenOptions);
  }

  async recover(reason = 'manual'): Promise<CameraCapabilitiesReport> {
    const myIntent = ++this.intentSeq;
    this.streamHealth = 'starting';
    this.notify();
    try {
      const report = await this.adapter.recover(reason);
      if (this.intentSeq !== myIntent) {
        throw new CameraEngineError('STALE_OPERATION', 'Recovery superseded by newer session intent');
      }
      this.streamHealth = 'live';
      this.bindTrackHealthListeners();
      this.notify();
      return report;
    } catch (err) {
      if (this.intentSeq === myIntent) {
        this.recordError(err);
      }
      throw err;
    }
  }

  dispose(): void {
    this.intentSeq++;
    this.unbindTrackHealthListeners();
    for (const fn of this.unsubEngine) fn();
    this.unsubEngine = [];
  }

  private bindTrackHealthListeners(): void {
    const track = this.adapter.getActiveTrack();
    if (track === this.watchedTrack) return;
    this.unbindTrackHealthListeners();
    if (!track || typeof track.addEventListener !== 'function') return;

    const boundSession = this.adapter.sessionId;
    const onMute = () => {
      if (this.adapter.sessionId !== boundSession) return;
      // Temporary interruption: keep session alive, report muted health
      this.streamHealth = 'muted';
      this.notify();
    };
    const onUnmute = () => {
      if (this.adapter.sessionId !== boundSession) return;
      if (track.readyState === 'live') {
        this.streamHealth = 'live';
        this.notify();
      }
    };
    const onEnded = () => {
      if (this.adapter.sessionId !== boundSession) return;
      // Permanent track termination (engine's recovery handler may also run)
      this.streamHealth = 'ended';
      this.notify();
    };

    this.watchedTrack = track;
    this.onMuteHandler = onMute;
    this.onUnmuteHandler = onUnmute;
    this.onEndedHandler = onEnded;
    track.addEventListener('mute', onMute);
    track.addEventListener('unmute', onUnmute);
    track.addEventListener('ended', onEnded);
  }

  private unbindTrackHealthListeners(): void {
    if (this.watchedTrack && typeof this.watchedTrack.removeEventListener === 'function') {
      if (this.onMuteHandler) this.watchedTrack.removeEventListener('mute', this.onMuteHandler);
      if (this.onUnmuteHandler) this.watchedTrack.removeEventListener('unmute', this.onUnmuteHandler);
      if (this.onEndedHandler) this.watchedTrack.removeEventListener('ended', this.onEndedHandler);
    }
    this.watchedTrack = null;
    this.onMuteHandler = null;
    this.onUnmuteHandler = null;
    this.onEndedHandler = null;
  }

  private recordError(err: unknown): void {
    if (err instanceof CameraEngineError) {
      this.lastError = { code: err.code, message: err.message };
    } else {
      this.lastError = { code: 'UNKNOWN', message: err instanceof Error ? err.message : String(err) };
    }
    this.notify();
  }

  private notify(): void {
    this.onChange(this.getState());
  }
}
