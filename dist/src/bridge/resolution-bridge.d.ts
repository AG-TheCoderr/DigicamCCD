import { type AspectRatioPreset, type EncodeFormat, type OutputResolutionConfig, type RecordingMode, type ResolutionPresetId } from '../types.js';
import type { EngineAdapter } from './engine-adapter.js';
import type { ResolutionFormatState } from './types.js';
/**
 * Module 9: Resolution & Format Bridge (Bridge 01.1)
 *
 * - Defaults to authentic digicam 2 MP / 4:3.
 * - Atomic validation: rejects invalid format, quality (NaN/Infinity/out-of-range),
 *   mode, or mimeType BEFORE mutating any state.
 * - Reports actual browser codec support honestly (empty array when MediaRecorder is absent).
 */
export declare class ResolutionFormatBridge {
    private readonly adapter;
    private readonly onChange;
    private stillFormat;
    private jpegQuality;
    private videoMode;
    private supportedVideoMimeTypes;
    private videoMimeType;
    private lastRequestedResolution;
    private lastAcquiredResolution;
    private lastActualResolution;
    constructor(adapter: EngineAdapter, onChange: () => void);
    getState(): ResolutionFormatState;
    /** Converts bridge [0.1..1.0] quality into WASM encoder [10..100] integer scale. */
    getEncoderQuality100(): number;
    setResolution(preset: ResolutionPresetId, aspectRatio?: AspectRatioPreset): OutputResolutionConfig;
    setAspectRatio(aspectRatio: AspectRatioPreset): OutputResolutionConfig;
    /**
     * Atomic format & quality update: validates BOTH arguments completely before mutating state.
     */
    setStillFormat(format: EncodeFormat, quality?: number): ResolutionFormatState;
    setVideoFormat(mode?: RecordingMode, mimeType?: string): ResolutionFormatState;
    recordCaptureDimensions(requested: {
        width: number;
        height: number;
    } | undefined, acquired: {
        width: number;
        height: number;
    } | undefined, actual: {
        width: number;
        height: number;
    }): void;
    resetDefaults(): void;
}
