import { CameraEngine, type CameraEngineOptions } from '../camera-engine.js';
import type {
  AspectRatioPreset,
  CameraCapabilitiesReport,
  CameraProfileId,
  EncodeFormat,
  FocusZoneMode,
  RecordingMode,
  ResolutionPresetId,
} from '../types.js';
import { DevelopmentBridge } from './development-bridge.js';
import { EngineAdapter } from './engine-adapter.js';
import { ExposureLensBridge } from './exposure-lens-bridge.js';
import { FocusBridge } from './focus-bridge.js';
import { GalleryBridge, type GalleryBridgeOptions } from './gallery-bridge.js';
import { MenuBridge } from './menu-bridge.js';
import { ResolutionFormatBridge } from './resolution-bridge.js';
import { FeedbackBridge, SensorBridge } from './sensor-feedback-bridge.js';
import { SessionBridge } from './session-bridge.js';
import { ShootingModeBridge } from './shooting-mode-bridge.js';
import { ShutterBridge } from './shutter-bridge.js';
import { SkinHost } from './skin-contract.js';
import {
  BRIDGE_API_VERSION,
  SETTINGS_SCHEMA_VERSION,
  type BridgeCommand,
  type BridgeEventMap,
  type BridgeSnapshot,
  type GalleryStorageBackend,
  type PersistedSettingsV2,
  type SettingsStorageAdapter,
  type ShootingModeId,
  type SkinAdapter,
  type ViewfinderGridMode,
  type ViewfinderPreviewMode,
  type ViewfinderSurface,
} from './types.js';
import { ViewfinderBridge } from './viewfinder-bridge.js';

export interface CameraControllerOptions {
  engine?: CameraEngine | CameraEngineOptions;
  galleryBackend?: GalleryStorageBackend;
  galleryOptions?: GalleryBridgeOptions;
  settingsStorage?: SettingsStorageAdapter;
}

/**
 * Bridge 01.1 — Shared Camera Controller
 *
 * Authoritative single-instance coordinator connecting CameraEngine V0.3.1
 * (via EngineAdapter) to all 12 modular bridges and the Universal Skin Host.
 *
 * Skins interact ONLY via SkinContext (snapshot, events, semantic commands,
 * viewfinder surface attachment). They never touch MediaStreamTracks, WASM,
 * or storage internals directly.
 */
export class CameraController {
  readonly adapter: EngineAdapter;
  readonly session: SessionBridge;
  readonly viewfinder: ViewfinderBridge;
  readonly shutter: ShutterBridge;
  readonly focus: FocusBridge;
  readonly exposureLens: ExposureLensBridge;
  readonly shootingMode: ShootingModeBridge;
  readonly development: DevelopmentBridge;
  readonly resolutionFormat: ResolutionFormatBridge;
  readonly gallery: GalleryBridge;
  readonly menu: MenuBridge;
  readonly sensor: SensorBridge;
  readonly feedback: FeedbackBridge;
  readonly skinHost: SkinHost;

  private readonly snapshotListeners = new Set<(snapshot: BridgeSnapshot) => void>();
  private readonly eventListeners = new Map<
    keyof BridgeEventMap,
    Set<(payload: unknown) => void>
  >();
  private timerSeconds = 0;
  private burstCount = 3;
  private disposed = false;

  constructor(options: CameraControllerOptions = {}) {
    this.adapter = new EngineAdapter(options.engine);

    this.feedback = new FeedbackBridge(
      () => this.emitSnapshot(),
      (payload) => this.emit('feedback:cue', payload),
    );

    this.sensor = new SensorBridge(this.adapter, () => this.emitSnapshot());

    this.development = new DevelopmentBridge(this.adapter, () => this.emitSnapshot());

    this.exposureLens = new ExposureLensBridge(this.adapter, () => {
      this.viewfinder?.refreshGeometryForAspect();
      this.emitSnapshot();
    });

    this.resolutionFormat = new ResolutionFormatBridge(this.adapter, () => {
      this.viewfinder.refreshGeometryForAspect();
      this.emitSnapshot();
    });

    this.viewfinder = new ViewfinderBridge(this.adapter, {
      getAspectRatio: () => this.resolutionFormat.getState().outputResolution.aspectRatio,
      getDigitalZoom: () => this.exposureLens.getState().digitalZoom,
      getImagingConfig: () => this.adapter.getImagingConfig(),
      onChange: () => this.emitSnapshot(),
      onGeometry: (geom) => this.emit('viewfinder:geometry', geom),
    });

    this.focus = new FocusBridge(this.adapter, {
      getGeometry: () => this.viewfinder.getState().geometry,
      onAnalysis: (analysis) => this.viewfinder.updateFocusAnalysis(analysis),
      onChange: (state) => {
        this.emit('focus:updated', state);
        this.emitSnapshot();
      },
    });

    this.shootingMode = new ShootingModeBridge({
      applyProfile: (profileId) => {
        this.development.setProfile(profileId);
      },
      applyHardwareIntent: async (patch) => {
        if (this.adapter.lifecycleState === 'running') {
          await this.exposureLens.apply(patch, false);
        }
      },
      onChange: () => this.emitSnapshot(),
    });

    const galleryInit: GalleryBridgeOptions | GalleryStorageBackend | undefined =
      options.galleryOptions ?? options.galleryBackend;
    this.gallery = new GalleryBridge(galleryInit, () => {
      this.emit('gallery:updated', this.gallery.getState());
      this.emitSnapshot();
    });

    this.session = new SessionBridge(this.adapter, (state) => {
      this.emit('session:changed', state);
      this.emitSnapshot();
    });

    this.shutter = new ShutterBridge(this.adapter, {
      isStreamLive: () => {
        const s = this.session.getState();
        return s.streamHealth === 'live' && s.operationalReady;
      },
      hasRecoveryCapacity: () => this.gallery.hasRecoveryCapacity(),
      getDefaultCaptureOptions: () => {
        const res = this.resolutionFormat.getState();
        const vf = this.viewfinder.getState();
        const lens = this.exposureLens.getState();
        const isFront = this.session.getState().activeDevice?.facingMode === 'user';
        return {
          format: res.stillFormat,
          quality: this.resolutionFormat.getEncoderQuality100(),
          mirrorOutput: isFront ? vf.mirrorFrontOutput : false,
          digitalZoom: lens.digitalZoom,
        };
      },
      persistPhoto: async (still, profileId, preferredMediaId) => {
        this.resolutionFormat.recordCaptureDimensions(
          still.requestedResolution ?? undefined,
          still.acquiredResolution,
          still.actualResolution,
        );
        const saved = await this.gallery.saveStill(still, profileId, preferredMediaId);
        return {
          mediaId: saved.mediaId,
          persisted: saved.persisted,
          error: saved.error,
          fallbackId: saved.fallbackDownloadId,
        };
      },
      persistVideo: async (recording, preferredMediaId) => {
        const saved = await this.gallery.saveVideo(recording, preferredMediaId);
        return {
          mediaId: saved.mediaId,
          persisted: saved.persisted,
          error: saved.error,
          fallbackId: saved.fallbackDownloadId,
        };
      },
      getActiveProfileId: () => this.development.getState().activeProfileId,
      setViewfinderHold: (active) => this.viewfinder.setCapturingHold(active),
      onFeedback: (cue) => {
        this.feedback.trigger(cue);
      },
      onPhase: (phase, gestureId, operationId) => {
        this.emit('shutter:phase', { phase, gestureId, operationId });
      },
      onCaptured: (outcome) => {
        this.emit('shutter:captured', outcome);
      },
      onChange: () => this.emitSnapshot(),
    });

    this.menu = new MenuBridge(options.settingsStorage, {
      getSettingsSnapshot: () => this.buildPersistedSettings(),
      applySettings: async (settings) => {
        await this.applyPersistedSettings(settings);
      },
      getDynamicState: () => {
        const lens = this.exposureLens.getState();
        const res = this.resolutionFormat.getState();
        const dev = this.development.getState();
        const gal = this.gallery.getState();
        return {
          playbackActive: gal.playback.active,
          flashSupported: lens.flashMode.supported,
          flashMode: lens.flashMode.applied ?? lens.flashMode.requested ?? 'off',
          videoMode: res.videoMode,
          videoMimeType: res.videoMimeType,
          supportedVideoMimeTypes: res.supportedVideoMimeTypes,
          profiles: dev.profiles.map((p) => ({ id: p.id, name: p.name })),
          neutralBypass: dev.neutralBypass,
          galleryCount: gal.totalCount,
        };
      },
      onMenuAction: async (itemId, value) => {
        await this.handleMenuAction(itemId, value);
      },
      onPlaybackNavigate: async (dir) => {
        await this.gallery.stepPlayback(dir);
      },
      onPlaybackClose: () => {
        this.gallery.closePlayback();
      },
      onChange: (state) => {
        this.emit('menu:updated', state);
        this.emitSnapshot();
      },
    });

    this.skinHost = new SkinHost({
      getSnapshot: () => this.getSnapshot(),
      subscribe: (listener) => this.subscribe(listener),
      on: (event, listener) => this.on(event, listener),
      dispatch: (command) => this.dispatch(command),
      attachViewfinder: (surface) => this.attachViewfinder(surface),
      allocateGestureId: () => this.shutter.allocateGestureId(),
      getCapabilities: () => this.getCapabilities(),
      revokeManagedUrl: (url) => this.gallery.revokeObjectUrl(url),
      cancelPendingFocusOnly: () => {
        this.shutter.cancelPendingFocusOnly();
      },
      onSkinChanged: (previousSkinId, activeSkinId) => {
        this.emit('skin:changed', { previousSkinId, activeSkinId });
        this.emitSnapshot();
      },
    });

    // Load persisted settings synchronously on construction (recovers cleanly if corrupted)
    const loaded = this.menu.loadSettings();
    void this.applyPersistedSettings(loaded.settings);
  }

  getSnapshot(): BridgeSnapshot {
    return {
      bridgeApiVersion: BRIDGE_API_VERSION,
      activeSkinId: this.skinHost.activeSkinId,
      session: this.session.getState(),
      viewfinder: this.viewfinder.getState(),
      shutter: this.shutter.getState(),
      focus: this.focus.getState(),
      exposureLens: this.exposureLens.getState(),
      shootingMode: this.shootingMode.getState(),
      development: this.development.getState(),
      resolutionFormat: this.resolutionFormat.getState(),
      gallery: this.gallery.getState(),
      menu: this.menu.getState(),
      sensor: this.sensor.getState(),
      feedback: this.feedback.getState(),
    };
  }

  getCapabilities(): CameraCapabilitiesReport | null {
    return this.session.getState().capabilities;
  }

  subscribe(listener: (snapshot: BridgeSnapshot) => void): () => void {
    this.snapshotListeners.add(listener);
    return () => {
      this.snapshotListeners.delete(listener);
    };
  }

  on<K extends keyof BridgeEventMap>(
    event: K,
    listener: (payload: BridgeEventMap[K]) => void,
  ): () => void {
    let set = this.eventListeners.get(event);
    if (!set) {
      set = new Set();
      this.eventListeners.set(event, set);
    }
    set.add(listener as (payload: unknown) => void);
    return () => {
      set!.delete(listener as (payload: unknown) => void);
    };
  }

  attachViewfinder(surface: ViewfinderSurface): () => void {
    return this.viewfinder.attachSurface(surface);
  }

  mountSkin(adapter: SkinAdapter): void {
    this.skinHost.mountSkin(adapter);
  }

  unmountSkin(): void {
    this.skinHost.unmountSkin();
  }

  async dispatch<T = unknown>(command: BridgeCommand): Promise<T> {
    if (this.disposed && command.type !== 'dispose') {
      throw new Error(`CameraController is disposed; cannot execute '${command.type}'`);
    }

    try {
      switch (command.type) {
        case 'init':
          await this.session.init(command.wasmSource);
          await this.gallery.refreshSummary();
          return undefined as T;
        case 'discoverDevices':
          return (await this.session.discoverDevices()) as T;
        case 'openCamera':
          return (await this.session.openCamera(command.options)) as T;
        case 'switchCamera':
          this.shutter.onSessionClosing();
          return (await this.session.switchCamera(command.options)) as T;
        case 'closeCamera':
          this.shutter.onSessionClosing();
          this.session.closeCamera();
          return undefined as T;
        case 'suspendCamera':
          this.shutter.onSessionClosing();
          this.session.suspend();
          return undefined as T;
        case 'resumeCamera':
          return (await this.session.resume()) as T;
        case 'recoverCamera':
          return (await this.session.recover(command.reason)) as T;
        case 'prepareFocus':
          return (await this.shutter.prepareFocus(command.gestureId)) as T;
        case 'releaseFocus':
          return this.shutter.releaseFocus(command.gestureId) as T;
        case 'cancelShutter':
          return this.shutter.cancelShutter(command.gestureId) as T;
        case 'capturePhoto':
          return (await this.shutter.capturePhoto(command.gestureId, command.options)) as T;
        case 'startTimer':
          return (await this.shutter.startTimer(command.seconds, command.options)) as T;
        case 'cancelTimer':
          return this.shutter.cancelTimer() as T;
        case 'startBurst':
          return (await this.shutter.startBurst(
            command.count,
            command.intervalMs,
            command.options,
          )) as T;
        case 'stopBurst':
          return this.shutter.stopBurst() as T;
        case 'startVideo': {
          const res = this.resolutionFormat.getState();
          return (await this.shutter.startVideo({
            mode: res.videoMode,
            mimeType: res.videoMimeType,
            ...(command.options ?? {}),
          })) as T;
        }
        case 'stopVideo':
          return (await this.shutter.stopVideo()) as T;
        case 'setFocusZoneMode': {
          const state = this.focus.setZoneMode(command.mode, command.spotPoint);
          this.menu.saveSettings();
          return state as T;
        }
        case 'touchFocus':
          return (await this.focus.touchToFocus(command.x, command.y)) as T;
        case 'setManualFocusDistance':
          return (await this.focus.setManualFocusDistance(command.distance)) as T;
        case 'setLensControl':
          return (await this.exposureLens.apply(command.patch, command.strict)) as T;
        case 'stepLensControl':
          return (await this.exposureLens.stepControl(command.key, command.direction)) as T;
        case 'setDigitalZoom': {
          const z = this.exposureLens.setDigitalZoom(command.zoom);
          this.viewfinder.refreshGeometryForAspect();
          return z as T;
        }
        case 'setAeLock':
          return (await this.exposureLens.setAeLock(command.locked)) as T;
        case 'setAfLock':
          return (await this.exposureLens.setAfLock(command.locked)) as T;
        case 'setShootingMode': {
          const state = await this.shootingMode.setMode(command.mode);
          this.menu.saveSettings();
          return state as T;
        }
        case 'setProfile': {
          const state = this.development.setProfile(command.profileId);
          this.menu.saveSettings();
          return state as T;
        }
        case 'setDevelopmentParam': {
          const state = this.development.setParameter(command.key, command.value);
          this.menu.saveSettings();
          return state as T;
        }
        case 'resetDevelopmentParam': {
          const state = this.development.resetParameter(command.key);
          this.menu.saveSettings();
          return state as T;
        }
        case 'setNeutralBypass':
          return this.development.setNeutralBypass(command.enabled) as T;
        case 'saveCustomProfile': {
          const saved = this.development.saveCustomProfile(command.name);
          this.menu.saveSettings();
          return saved as T;
        }
        case 'loadCustomProfile': {
          const state = this.development.loadCustomProfile(command.customProfileId);
          this.menu.saveSettings();
          return state as T;
        }
        case 'duplicateCustomProfile': {
          const dup = this.development.duplicateCustomProfile(command.customProfileId, command.name);
          this.menu.saveSettings();
          return dup as T;
        }
        case 'setResolution': {
          const cfg = this.resolutionFormat.setResolution(command.preset, command.aspectRatio);
          this.menu.saveSettings();
          return cfg as T;
        }
        case 'setStillFormat': {
          const state = this.resolutionFormat.setStillFormat(command.format, command.quality);
          this.menu.saveSettings();
          return state as T;
        }
        case 'setVideoFormat':
          return this.resolutionFormat.setVideoFormat(command.mode, command.mimeType) as T;
        case 'setViewfinderOptions': {
          const state = this.viewfinder.setOptions(command.patch);
          this.menu.saveSettings();
          return state as T;
        }
        case 'listMedia':
          if (command.cursor !== undefined) {
            return (await this.gallery.listMediaPage(command.cursor, command.limit)) as T;
          }
          return (await this.gallery.listMedia(command.offset, command.limit)) as T;
        case 'getMediaItem':
          return (await this.gallery.getMediaRecord(command.mediaId)) as T;
        case 'getThumbnail':
          return (await this.gallery.getThumbnail(command.mediaId)) as T;
        case 'getPlaybackUrl':
          return (await this.gallery.getPlaybackObjectUrl(command.mediaId)) as T;
        case 'createDownloadUrl':
          return (await this.gallery.createDownloadObjectUrl(command.mediaId)) as T;
        case 'revokeManagedUrl':
          return this.gallery.revokeObjectUrl(command.url) as T;
        case 'retryFailedSave':
          return (await this.gallery.retryFailedSave(command.mediaId)) as T;
        case 'discardFailedSave':
          return this.gallery.discardFailedSave(command.mediaId) as T;
        case 'listFailedSaves':
          return this.gallery.listFailedSaves() as T;
        case 'shareMedia':
          return (await this.gallery.shareMedia(command.mediaId)) as T;
        case 'openPlayback':
          return (await this.gallery.openPlayback(command.mediaId)) as T;
        case 'closePlayback':
          return this.gallery.closePlayback() as T;
        case 'playbackStep':
          return (await this.gallery.stepPlayback(command.direction)) as T;
        case 'playbackZoom':
          return this.gallery.setPlaybackZoom(command.zoom, command.panX, command.panY) as T;
        case 'toggleFavorite':
          return (await this.gallery.toggleFavorite(command.mediaId)) as T;
        case 'deleteMedia':
          return (await this.gallery.deleteMedia(command.mediaId)) as T;
        case 'openMenu':
          return this.menu.openMenu(command.category) as T;
        case 'closeMenu':
          return this.menu.closeMenu() as T;
        case 'menuNavigate':
          return (await this.menu.navigate(command.direction)) as T;
        case 'menuSelect':
          return (await this.menu.select(command.itemId, command.value)) as T;
        case 'resetSettings':
          return (await this.menu.resetToDefaults()) as T;
        case 'setFeedbackOptions': {
          const state = this.feedback.setOptions(command.patch);
          this.menu.saveSettings();
          return state as T;
        }
        case 'dispose':
          this.dispose();
          return undefined as T;
      }
    } catch (err) {
      const code =
        err && typeof err === 'object' && 'code' in err
          ? String((err as { code: unknown }).code)
          : 'BRIDGE_ERROR';
      const message = err instanceof Error ? err.message : String(err);
      this.emit('error', { code, message, source: command.type });
      throw err;
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.skinHost.unmountSkin();
    this.shutter.dispose();
    this.focus.dispose();
    this.viewfinder.dispose();
    this.sensor.dispose();
    this.feedback.dispose();
    this.gallery.dispose();
    this.session.dispose();
    this.adapter.dispose();
    this.snapshotListeners.clear();
    this.eventListeners.clear();
  }

  private buildPersistedSettings(): PersistedSettingsV2 {
    const res = this.resolutionFormat.getState();
    const vf = this.viewfinder.getState();
    const fb = this.feedback.getState();
    const dev = this.development.getState();
    return {
      schemaVersion: SETTINGS_SCHEMA_VERSION,
      shootingMode: this.shootingMode.getState().activeMode,
      profileId: dev.activeProfileId,
      activeCustomProfileId: dev.activeCustomProfileId,
      customProfiles: dev.customProfiles,
      developmentParams: this.development.getPersistedOverrides(),
      outputResolution: { ...res.outputResolution },
      stillFormat: res.stillFormat,
      jpegQuality: res.jpegQuality,
      focusZoneMode: this.focus.getState().mode,
      gridMode: vf.gridMode,
      showHorizon: vf.showHorizon,
      showHistogram: vf.showHistogram,
      mirrorFrontPreview: vf.mirrorFrontPreview,
      mirrorFrontOutput: vf.mirrorFrontOutput,
      previewMode: vf.previewMode,
      feedbackMuted: fb.muted,
      reducedMotion: fb.reducedMotion,
      hapticsEnabled: fb.hapticsEnabled,
      timerSeconds: this.timerSeconds,
      burstCount: this.burstCount,
    };
  }

  private async applyPersistedSettings(settings: PersistedSettingsV2): Promise<void> {
    await this.shootingMode.setMode(settings.shootingMode, true);
    this.development.setProfile(settings.profileId);
    this.development.restorePersistedState(
      settings.customProfiles,
      settings.activeCustomProfileId,
      settings.developmentParams,
    );
    this.development.setNeutralBypass(false);
    this.resolutionFormat.setResolution(
      settings.outputResolution.preset,
      settings.outputResolution.aspectRatio,
    );
    this.resolutionFormat.setStillFormat(settings.stillFormat, settings.jpegQuality);
    this.focus.setZoneMode(settings.focusZoneMode);
    this.viewfinder.setOptions({
      gridMode: settings.gridMode,
      showHorizon: settings.showHorizon,
      showHistogram: settings.showHistogram,
      mirrorFrontPreview: settings.mirrorFrontPreview,
      mirrorFrontOutput: settings.mirrorFrontOutput,
      previewMode: settings.previewMode,
    });
    this.feedback.setOptions({
      muted: settings.feedbackMuted,
      reducedMotion: settings.reducedMotion,
      hapticsEnabled: settings.hapticsEnabled,
    });
    this.timerSeconds = settings.timerSeconds;
    this.burstCount = settings.burstCount;
  }

  private async handleMenuAction(
    itemId: string,
    value?: string | number | boolean,
  ): Promise<void> {
    switch (itemId) {
      case 'shooting.mode':
        if (typeof value === 'string') {
          await this.shootingMode.setMode(value as ShootingModeId);
        }
        break;
      case 'focus.zoneMode':
        if (typeof value === 'string') {
          this.focus.setZoneMode(value as FocusZoneMode);
        }
        break;
      case 'flash.mode':
        if (typeof value === 'string') {
          await this.exposureLens.apply({ flashMode: value as 'auto' | 'on' | 'off' | 'torch' });
        }
        break;
      case 'resolution.preset':
        if (typeof value === 'string') {
          this.resolutionFormat.setResolution(value as ResolutionPresetId);
        }
        break;
      case 'resolution.aspectRatio':
        if (typeof value === 'string') {
          this.resolutionFormat.setAspectRatio(value as AspectRatioPreset);
        }
        break;
      case 'quality.format':
        if (typeof value === 'string') {
          this.resolutionFormat.setStillFormat(value as EncodeFormat);
        }
        break;
      case 'quality.jpegQuality':
        if (typeof value === 'number') {
          this.resolutionFormat.setStillFormat(this.resolutionFormat.getState().stillFormat, value);
        }
        break;
      case 'profile.active':
        if (typeof value === 'string') {
          this.development.setProfile(value as CameraProfileId);
        }
        break;
      case 'processing.neutralBypass':
        if (typeof value === 'boolean') {
          this.development.setNeutralBypass(value);
        }
        break;
      case 'processing.previewMode':
        if (typeof value === 'string') {
          this.viewfinder.setOptions({ previewMode: value as ViewfinderPreviewMode });
        }
        break;
      case 'video.mode':
        if (typeof value === 'string') {
          this.resolutionFormat.setVideoFormat(value as RecordingMode, undefined);
        }
        break;
      case 'video.mimeType':
        if (typeof value === 'string') {
          this.resolutionFormat.setVideoFormat(undefined, value);
        }
        break;
      case 'timer.seconds':
        if (typeof value === 'number') {
          this.timerSeconds = value;
        }
        break;
      case 'burst.count':
        if (typeof value === 'number') {
          this.burstCount = value;
        }
        break;
      case 'gallery.openPlayback':
        this.menu.closeMenu();
        await this.gallery.openPlayback();
        break;
      case 'general.gridMode':
        if (typeof value === 'string') {
          this.viewfinder.setOptions({ gridMode: value as ViewfinderGridMode });
        }
        break;
      case 'general.showHorizon':
        if (typeof value === 'boolean') {
          this.viewfinder.setOptions({ showHorizon: value });
        }
        break;
      case 'general.showHistogram':
        if (typeof value === 'boolean') {
          this.viewfinder.setOptions({ showHistogram: value });
        }
        break;
      case 'general.mirrorFrontPreview':
        if (typeof value === 'boolean') {
          this.viewfinder.setOptions({ mirrorFrontPreview: value });
        }
        break;
      case 'general.feedbackMuted':
        if (typeof value === 'boolean') {
          this.feedback.setOptions({ muted: value });
        }
        break;
      case 'general.reducedMotion':
        if (typeof value === 'boolean') {
          this.feedback.setOptions({ reducedMotion: value });
        }
        break;
      case 'general.hapticsEnabled':
        if (typeof value === 'boolean') {
          this.feedback.setOptions({ hapticsEnabled: value });
        }
        break;
      case 'general.resetSettings':
        await this.menu.resetToDefaults();
        break;
    }
  }

  private emit<K extends keyof BridgeEventMap>(event: K, payload: BridgeEventMap[K]): void {
    const listeners = this.eventListeners.get(event);
    if (!listeners || listeners.size === 0) return;
    for (const fn of Array.from(listeners)) {
      try {
        fn(payload);
      } catch {
        // Isolate subscriber errors
      }
    }
  }

  private emitSnapshot(): void {
    if (this.snapshotListeners.size === 0 && !this.eventListeners.get('snapshot')?.size) return;
    const snap = this.getSnapshot();
    for (const fn of Array.from(this.snapshotListeners)) {
      try {
        fn(snap);
      } catch {
        // Isolate subscriber errors
      }
    }
    this.emit('snapshot', snap);
  }
}
