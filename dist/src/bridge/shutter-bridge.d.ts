import { type BurstCaptureResult, type HalfPressResult, type RecordingOptions, type RecordingResult, type StillCaptureOptions, type StillCaptureResult } from '../types.js';
import type { EngineAdapter } from './engine-adapter.js';
import type { BridgeCaptureOutcome, BridgeVideoOutcome, BurstOutcomeSummary, CapturePipelinePhase, FeedbackCue, ShutterStatus } from './types.js';
export declare const MAX_BURST_COUNT = 20;
export interface ShutterBridgeDeps {
    getDefaultCaptureOptions: () => Partial<StillCaptureOptions>;
    isStreamLive: () => boolean;
    hasRecoveryCapacity?: () => boolean;
    persistPhoto: (still: StillCaptureResult, profileId: string, preferredMediaId?: string) => Promise<{
        mediaId: string | null;
        persisted: boolean;
        error?: string;
        fallbackId?: string;
    }>;
    persistVideo: (recording: RecordingResult, preferredMediaId?: string) => Promise<{
        mediaId: string | null;
        persisted: boolean;
        error?: string;
        fallbackId?: string;
    }>;
    getActiveProfileId: () => string;
    setViewfinderHold: (active: boolean) => void;
    onFeedback: (cue: FeedbackCue) => void;
    onPhase: (phase: CapturePipelinePhase, gestureId: number, operationId?: string) => void;
    onCaptured: (outcome: BridgeCaptureOutcome) => void;
    onChange: (status: ShutterStatus) => void;
}
/**
 * Module 4: Universal Shutter Bridge (Bridge 01.1)
 *
 * Authoritative single-operation capture state machine:
 * - Unique operationId, gestureId, and sessionId ownership per capture.
 * - Rejects duplicate or overlapping shutter operations across acquisition,
 *   development, encoding, AND persistence (never relying on UI button disabling).
 * - Derives next-shot readiness from real pipeline admission AND live track health
 *   (temporarily muted streams never claim capture readiness).
 * - Cancels unacquired captures when session changes; preserves accepted photos
 *   through development and saving even during skin replacement.
 * - Tracks burst requested/acquired/developed/saved/failed/cancelled independently.
 * - Makes concurrent stopVideo() calls idempotent at the bridge level.
 */
export declare class ShutterBridge {
    private readonly adapter;
    private readonly deps;
    private opSeq;
    private gestureSeq;
    private activeGestureId;
    private activeHalfPressSessionId;
    private activeOp;
    private activeVideoStopPromise;
    private phase;
    private timerActive;
    private timerRemainingMs;
    private timerTotalMs;
    private burstActive;
    private burstCompleted;
    private burstRequested;
    private lastBurstSummary;
    private lastShutterAcquireMs;
    private lastTotalCaptureMs;
    private unsubEngine;
    constructor(adapter: EngineAdapter, deps: ShutterBridgeDeps);
    allocateGestureId(): number;
    private allocateOperationId;
    getState(): ShutterStatus;
    /**
     * Cancels ONLY pending half-press focus (never cancels an already-acquired saving photo).
     * Used during skin replacement so accepted photos finish saving cleanly.
     */
    cancelPendingFocusOnly(): boolean;
    /**
     * Called on camera close or switch: invalidates pending half-press focus and any
     * unacquired capture, while preserving an already-acquired photo that is developing/saving.
     */
    onSessionClosing(): void;
    prepareFocus(gestureId?: number): Promise<HalfPressResult>;
    releaseFocus(gestureId?: number): boolean;
    cancelShutter(gestureId?: number): boolean;
    private assertCanAdmitCapture;
    capturePhoto(gestureId?: number, options?: StillCaptureOptions): Promise<BridgeCaptureOutcome>;
    startTimer(seconds: number, options?: StillCaptureOptions): Promise<BridgeCaptureOutcome>;
    cancelTimer(): boolean;
    startBurst(count: number, intervalMs?: number, options?: StillCaptureOptions): Promise<{
        burst: BurstCaptureResult;
        outcomes: BridgeCaptureOutcome[];
        summary: BurstOutcomeSummary;
    }>;
    stopBurst(): boolean;
    startVideo(options?: RecordingOptions): Promise<{
        operationId: string;
        mode: import("../types.js").RecordingMode;
        mimeType: string;
        fellBackToOriginal: boolean;
    }>;
    /**
     * Idempotent bridge-level video stop: concurrent callers share the exact same
     * finalization & persistence promise, producing one recording and one gallery entry.
     */
    stopVideo(): Promise<BridgeVideoOutcome>;
    dispose(): void;
    private setPhaseForOp;
    private notify;
}
