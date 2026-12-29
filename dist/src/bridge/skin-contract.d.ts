import type { CameraCapabilitiesReport } from '../types.js';
import { type BridgeCommand, type BridgeEventMap, type BridgeSnapshot, type SkinAdapter, type SkinManifest, type ViewfinderSurface } from './types.js';
export interface ManifestValidationResult {
    valid: boolean;
    errors: string[];
}
export declare function validateSkinManifest(manifest: SkinManifest): ManifestValidationResult;
export interface SkinHostHooks {
    getSnapshot: () => BridgeSnapshot;
    subscribe: (listener: (snapshot: BridgeSnapshot) => void) => () => void;
    on: <K extends keyof BridgeEventMap>(event: K, listener: (payload: BridgeEventMap[K]) => void) => () => void;
    dispatch: <T = unknown>(command: BridgeCommand) => Promise<T>;
    attachViewfinder: (surface: ViewfinderSurface) => () => void;
    allocateGestureId: () => number;
    getCapabilities: () => CameraCapabilitiesReport | null;
    revokeManagedUrl: (url: string) => boolean;
    /** Cancels pending half-press focus ONLY — never cancels already-acquired saving photos. */
    cancelPendingFocusOnly: () => void;
    onSkinChanged: (previousSkinId: string | null, activeSkinId: string | null) => void;
}
/**
 * Module 13: Universal Skin Host (Bridge 01.1)
 *
 * Manages hot skin replacement without restarting the active camera stream or
 * cancelling already-acquired photographs:
 * - Tracks all subscriptions, event listeners, viewfinder surfaces, and managed
 *   object URLs created through a skin's scoped SkinContext.
 * - Cleans up every tracked resource on unmount AND when mount() throws.
 * - Invalidates future commands from unmounted skins cleanly.
 */
export declare class SkinHost {
    private readonly hooks;
    private activeAdapter;
    private activeDisposables;
    private activeManagedUrls;
    private activeToken;
    constructor(hooks: SkinHostHooks);
    get activeSkinId(): string | null;
    get activeManifest(): SkinManifest | null;
    mountSkin(adapter: SkinAdapter): void;
    unmountSkin(): void;
    private teardownCurrentSkin;
}
