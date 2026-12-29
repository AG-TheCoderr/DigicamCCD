import { type FocusAnalysisFrame, type FocusMode, type FocusZoneMode, type LensControlApplyResult } from '../types.js';
import type { EngineAdapter } from './engine-adapter.js';
import type { FocusBridgeState, ViewfinderGeometry } from './types.js';
/**
 * Module 5: Focus Bridge
 *
 * Connects V0.3.1 FocusAnalyzer and hardware focus capabilities into one universal controller:
 * - 3x3 Multi-AF, 5x3 Multi-AF, center-weighted, spot, and touch-to-focus coordinate mapping.
 * - Manual focus distance where hardware supports it (honestly rejected otherwise).
 * - Never fakes hardware AF lock or focus distances.
 */
export declare class FocusBridge {
    private readonly adapter;
    private readonly getGeometry;
    private readonly onAnalysis;
    private readonly onChange;
    private mode;
    private spotPoint;
    private latestAnalysis;
    private unsubEngine;
    constructor(adapter: EngineAdapter, deps: {
        getGeometry: () => ViewfinderGeometry | null;
        onAnalysis: (analysis: FocusAnalysisFrame | null) => void;
        onChange: (state: FocusBridgeState) => void;
    });
    getState(): FocusBridgeState;
    setZoneMode(mode: FocusZoneMode, spotPoint?: {
        x: number;
        y: number;
    }): FocusBridgeState;
    /**
     * Maps a normalized [0..1] touch-to-focus coordinate inside the displayed viewfinder
     * into source-frame space, sets spot focus, and triggers half-press analysis.
     */
    touchToFocus(nx: number, ny: number): Promise<FocusBridgeState>;
    setHardwareFocusMode(focusMode: FocusMode, strict?: boolean): Promise<LensControlApplyResult>;
    setManualFocusDistance(distance: number): Promise<LensControlApplyResult>;
    dispose(): void;
    private notify;
}
