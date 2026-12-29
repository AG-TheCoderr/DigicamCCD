import { type CameraCapabilitiesReport, type CameraDeviceInfo, type OpenCameraOptions } from '../types.js';
import type { EngineAdapter } from './engine-adapter.js';
import { type SessionState } from './types.js';
/**
 * Module 2: Central Camera Session Bridge
 *
 * Single authoritative session controller guaranteeing:
 * - Exactly one active camera stream regardless of UI module subscribers or skin swaps.
 * - Distinction between temporary track mute (recoverable without closing) vs permanent track ended.
 * - Clean suspend/resume (e.g. backgrounding) preserving last open options.
 * - Monotonic intent tokens preventing stale async callbacks from mutating a newer session.
 */
export declare class SessionBridge {
    private readonly adapter;
    private readonly onChange;
    private initialized;
    private intentSeq;
    private streamHealth;
    private availableDevices;
    private lastOpenOptions;
    private suspended;
    private lastError;
    private watchedTrack;
    private onMuteHandler;
    private onUnmuteHandler;
    private onEndedHandler;
    private unsubEngine;
    constructor(adapter: EngineAdapter, onChange: (state: SessionState) => void);
    get currentIntentId(): number;
    get currentSessionId(): number;
    getState(): SessionState;
    init(wasmSource?: string | URL | ArrayBuffer | Uint8Array): Promise<SessionState>;
    discoverDevices(): Promise<CameraDeviceInfo[]>;
    openCamera(options?: OpenCameraOptions): Promise<CameraCapabilitiesReport>;
    switchCamera(options?: OpenCameraOptions): Promise<CameraCapabilitiesReport>;
    closeCamera(): void;
    /** Suspends active camera stream (e.g. app backgrounded) while preserving open options for resume. */
    suspend(): void;
    /** Resumes a previously suspended camera session using its saved open options. */
    resume(): Promise<CameraCapabilitiesReport | null>;
    recover(reason?: string): Promise<CameraCapabilitiesReport>;
    dispose(): void;
    private bindTrackHealthListeners;
    private unbindTrackHealthListeners;
    private recordError;
    private notify;
}
