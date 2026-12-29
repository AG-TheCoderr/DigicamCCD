import { CameraEngine, type CameraEngineOptions } from '../camera-engine.js';
import type { CameraCapabilitiesReport } from '../types.js';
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
import { type BridgeCommand, type BridgeEventMap, type BridgeSnapshot, type GalleryStorageBackend, type SettingsStorageAdapter, type SkinAdapter, type ViewfinderSurface } from './types.js';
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
export declare class CameraController {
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
    private readonly snapshotListeners;
    private readonly eventListeners;
    private timerSeconds;
    private burstCount;
    private disposed;
    constructor(options?: CameraControllerOptions);
    getSnapshot(): BridgeSnapshot;
    getCapabilities(): CameraCapabilitiesReport | null;
    subscribe(listener: (snapshot: BridgeSnapshot) => void): () => void;
    on<K extends keyof BridgeEventMap>(event: K, listener: (payload: BridgeEventMap[K]) => void): () => void;
    attachViewfinder(surface: ViewfinderSurface): () => void;
    mountSkin(adapter: SkinAdapter): void;
    unmountSkin(): void;
    dispatch<T = unknown>(command: BridgeCommand): Promise<T>;
    dispose(): void;
    private buildPersistedSettings;
    private applyPersistedSettings;
    private handleMenuAction;
    private emit;
    private emitSnapshot;
}
