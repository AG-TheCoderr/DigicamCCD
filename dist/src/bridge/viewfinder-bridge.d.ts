import type { AspectRatioPreset, FocusAnalysisFrame, ImagingConfig, RawFrame } from '../types.js';
import type { EngineAdapter } from './engine-adapter.js';
import type { ViewfinderFocusBracket, ViewfinderFramePacket, ViewfinderGeometry, ViewfinderState, ViewfinderSurface } from './types.js';
/**
 * Pure shared geometry computation so viewfinder framing, AF brackets, touch-to-focus,
 * and final saved output agree across every skin.
 *
 * Example: 1920x1080 with 4:3 -> cropPx { x: 240, y: 0, width: 1440, height: 1080 }.
 */
export declare function computeViewfinderGeometry(sourceWidth: number, sourceHeight: number, outputAspectRatio: AspectRatioPreset, rotationDeg: 0 | 90 | 180 | 270, mirroredPreview: boolean, mirroredOutput: boolean, stillFramingVerified?: boolean, digitalZoom?: number): ViewfinderGeometry;
/**
 * Maps a normalized [0..1] touch-to-focus point inside the displayed viewfinder
 * (accounting for mirrored preview and aspect crop) into oriented source-frame [0..1] coordinates.
 */
export declare function mapViewfinderPointToSource(nx: number, ny: number, geom: ViewfinderGeometry): {
    x: number;
    y: number;
};
/**
 * Maps FocusAnalyzer normalized source-frame boxes into viewfinder-relative [0..1] coordinates
 * (accounting for crop and mirrored preview) so every skin draws identical AF bracket positions.
 */
export declare function mapFocusZonesToViewfinder(analysis: FocusAnalysisFrame | null, geom: ViewfinderGeometry | null): ViewfinderFocusBracket[];
/**
 * Module 3: Viewfinder Bridge
 *
 * Reusable backpressure-aware viewfinder frame router:
 * - Single subscription to EngineAdapter frame pipeline shared by any number of surfaces.
 * - Suspends automatically when hidden or zero surfaces attached.
 * - Preserves last frame during temporary still-capture interruptions.
 * - Crops to exact shared output framing before optional lightweight CCD preview approximation.
 * - Never runs full-resolution WASM CCD development on preview frames.
 */
export declare class ViewfinderBridge {
    private readonly adapter;
    private readonly getAspectRatio;
    private readonly getDigitalZoom;
    private readonly getImagingConfig;
    private readonly onChange;
    private readonly onGeometry;
    private readonly surfaces;
    private stopFrameSub;
    private hidden;
    private previewMode;
    private maxPreviewEdge;
    private targetFps;
    private gridMode;
    private showHorizon;
    private showHistogram;
    private mirrorFrontPreview;
    private mirrorFrontOutput;
    private preservingLastFrame;
    private lastDeliverMs;
    private geometry;
    private lastPacket;
    private lastFocusAnalysis;
    private focusBrackets;
    private histogram;
    private scratchRgba;
    constructor(adapter: EngineAdapter, deps: {
        getAspectRatio: () => AspectRatioPreset;
        getDigitalZoom?: () => number;
        getImagingConfig: () => ImagingConfig;
        onChange: (state: ViewfinderState) => void;
        onGeometry: (geom: ViewfinderGeometry) => void;
    });
    getState(): ViewfinderState;
    attachSurface(surface: ViewfinderSurface): () => void;
    setOptions(patch: Partial<Pick<ViewfinderState, 'previewMode' | 'gridMode' | 'showHorizon' | 'showHistogram' | 'mirrorFrontPreview' | 'mirrorFrontOutput' | 'hidden' | 'maxPreviewEdge' | 'targetFps'>>): ViewfinderState;
    setCapturingHold(active: boolean): void;
    updateFocusAnalysis(analysis: FocusAnalysisFrame | null): void;
    refreshGeometryForAspect(): void;
    /** Direct frame ingestion helper (also useful for deterministic framing tests). */
    processFrame(frame: RawFrame): ViewfinderFramePacket | null;
    dispose(): void;
    private syncSubscription;
    private applyGeometry;
    private recomputeFocusBrackets;
    private notify;
}
