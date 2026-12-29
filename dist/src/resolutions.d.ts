import { AspectRatioPreset, OutputResolutionConfig, ResolutionPlan, ResolutionPresetId, ResolutionPresetSpec } from './types.js';
/**
 * Authentic compact digicam 4:3 resolution presets plus native maximum.
 * Default is explicitly 2 MP / 4:3 for fast mobile development and classic digicam framing.
 */
export declare const DIGICAM_RESOLUTION_PRESETS: Readonly<Record<ResolutionPresetId, ResolutionPresetSpec>>;
export declare const VALID_RESOLUTION_PRESETS: ResolutionPresetId[];
export declare const VALID_ASPECT_RATIOS: readonly AspectRatioPreset[];
export declare const DEFAULT_OUTPUT_RESOLUTION: OutputResolutionConfig;
export declare function parseAspectRatio(ratio: AspectRatioPreset): {
    num: number;
    den: number;
};
export declare function validateResolutionPreset(preset: unknown): ResolutionPresetId;
export declare function validateAspectRatio(ratio: unknown): AspectRatioPreset;
/**
 * Computes the honest crop + downsample target for a preset and aspect ratio.
 * Fits inside the preset's 4:3 bounding box while maintaining exact aspect ratio
 * and NEVER upscaling beyond the acquired frame dimensions.
 * Rejects invalid or partial explicit width/height pairs consistently.
 */
export declare function buildResolutionPlan(preset: ResolutionPresetId, aspectRatio: AspectRatioPreset, explicitWidth?: number, explicitHeight?: number): ResolutionPlan;
