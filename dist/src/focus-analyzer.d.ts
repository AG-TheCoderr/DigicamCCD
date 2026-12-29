import { FocusAnalysisFrame, FocusZoneMode, RawFrame, StabilityState } from './types.js';
export type FocusListener = (analysis: FocusAnalysisFrame) => void;
export declare const VALID_FOCUS_ZONE_MODES: readonly FocusZoneMode[];
/**
 * Lightweight multi-zone contrast/sharpness focus analyzer for future digicam AF-bracket overlays.
 *
 * - Anti-aliased box-averaged luminance proxy downsampling (<= 160px long edge).
 * - Multi-scale coherent edge detection + local gradient orientation coherence + noise-floor
 *   estimation so static random noise, changing noise, flat surfaces, saturated highlights,
 *   repetitive checkerboard aliasing, and motion blur never receive active focus brackets.
 * - Distinguishes unknown motion sensor availability from measured stationary motion.
 * - Resets temporal statistics automatically on session change or mode change.
 * - HONESTY: Contrast stability is an analysis result, never a confirmed hardware AF lock.
 */
export declare class FocusAnalyzer {
    private mode;
    private spotPoint;
    private readonly listeners;
    private lastAnalyzedMs;
    private minIntervalMs;
    private lastFrame;
    private lastSessionId;
    private emaSharpness;
    private prevLuma;
    private prevLumaW;
    private prevLumaH;
    private stableStreak;
    private lumaBuf;
    private coarseBuf;
    private forceActive;
    get zoneMode(): FocusZoneMode;
    get latestAnalysis(): FocusAnalysisFrame | null;
    get isActive(): boolean;
    setMode(mode: FocusZoneMode, spotPoint?: {
        x: number;
        y: number;
    }): void;
    setForceActive(active: boolean): void;
    subscribe(listener: FocusListener): () => void;
    resetTemporal(): void;
    ingestFrame(frame: RawFrame, stability: StabilityState | null, hardwareFocusSupported: boolean, bypassThrottle?: boolean): FocusAnalysisFrame | null;
    analyzeRawFrame(frame: RawFrame, stability: StabilityState | null, hardwareFocusSupported: boolean): FocusAnalysisFrame;
    private buildZoneBoxes;
}
