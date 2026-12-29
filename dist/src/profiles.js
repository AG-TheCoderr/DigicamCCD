import { CameraEngineError, } from './types.js';
/**
 * Data-driven CCD-inspired camera profiles.
 *
 * IMPORTANT PROVENANCE NOTE:
 * All built-in profiles are explicitly marked `calibrationStatus: 'aesthetic-approximation'`
 * and `inputProvenance: 'cmos-browser-processed'`. They do not claim to be measured ICC/DCP
 * profiles from physical CCD hardware or RAW sensor dumps. Custom/measured profiles can be
 * registered via `registerProfile()` with `calibrationStatus: 'measured-reference'`.
 */
export const BUILTIN_CAMERA_PROFILES = {
    'classic-ccd': {
        id: 'classic-ccd',
        name: 'Classic CCD',
        description: 'Balanced 2004–2007 compact CCD look: rich blues, deep reds, natural skin protection, smooth highlight shoulder, subtle shadow read noise.',
        calibrationStatus: 'aesthetic-approximation',
        workingColorSpace: 'linear-srgb',
        inputProvenance: 'cmos-browser-processed',
        imaging: {
            enabled: true,
            colorMatrix: [
                1.06, -0.04, -0.02,
                -0.02, 1.03, -0.01,
                -0.02, -0.03, 1.05,
            ],
            exposureEv: 0.0,
            contrast: 0.08,
            whiteBalance: { temperature: 0.04, tint: 0.01 },
            color: { saturation: 0.08, vibrance: 0.14, skinProtect: 0.85, skyBlueBoost: 0.18, redDepth: 0.14 },
            tone: { highlights: -0.08, shadows: -0.06, blacks: -0.06, whites: 0.04, highlightShoulder: 0.35, shadowToe: 0.25, ldrRollOff: 0.15 },
            bloom: { threshold: 0.84, strength: 0.14, radius: 4 },
            halation: { strength: 0.08, radius: 6 },
            diffusion: { strength: 0.0, radius: 3 },
            sharpen: { amount: 0.22, radius: 1, threshold: 0.03 },
            noise: { amount: 0.045, chroma: 0.28, readNoise: 0.08, fixedPatternNoise: 0.0, seed: 2005 },
            lens: { distortionK1: -0.015, chromaticAberration: 0.0018, vignetteStrength: 0.16, vignetteSoftness: 0.65 },
            smear: { strength: 0.0 },
            flashLook: 0.0,
            opticalSoftness: 0.06,
        },
        defaultEncode: { format: 'jpeg', quality: 90 },
    },
    'early-2000s-compact': {
        id: 'early-2000s-compact',
        name: 'Early-2000s Compact Digital',
        description: 'Early 2–4 MP point-and-shoot response: lower highlight dynamic range, punchy midtones, mild lens CA, subtle read noise and digicam sharpening.',
        calibrationStatus: 'aesthetic-approximation',
        workingColorSpace: 'linear-srgb',
        inputProvenance: 'cmos-browser-processed',
        imaging: {
            enabled: true,
            colorMatrix: [
                1.08, -0.05, -0.03,
                -0.03, 1.04, -0.01,
                -0.03, -0.02, 1.05,
            ],
            exposureEv: 0.05,
            contrast: 0.14,
            whiteBalance: { temperature: 0.08, tint: 0.02 },
            color: { saturation: 0.10, vibrance: 0.12, skinProtect: 0.8, skyBlueBoost: 0.16, redDepth: 0.16 },
            tone: { highlights: 0.06, shadows: -0.10, blacks: -0.08, whites: 0.10, highlightShoulder: 0.22, shadowToe: 0.35, ldrRollOff: 0.48 },
            bloom: { threshold: 0.80, strength: 0.22, radius: 5 },
            halation: { strength: 0.10, radius: 7 },
            diffusion: { strength: 0.04, radius: 3 },
            sharpen: { amount: 0.32, radius: 1, threshold: 0.025 },
            noise: { amount: 0.075, chroma: 0.38, readNoise: 0.14, fixedPatternNoise: 0.02, seed: 2002 },
            lens: { distortionK1: -0.025, chromaticAberration: 0.0028, vignetteStrength: 0.22, vignetteSoftness: 0.6 },
            smear: { strength: 0.0 },
            flashLook: 0.0,
            opticalSoftness: 0.10,
        },
        defaultEncode: { format: 'jpeg', quality: 84 },
    },
    'neutral-digital': {
        id: 'neutral-digital',
        name: 'Neutral Digital',
        description: 'Zero-effect identity pass preserving browser-processed pixels before encoding.',
        calibrationStatus: 'aesthetic-approximation',
        workingColorSpace: 'linear-srgb',
        inputProvenance: 'cmos-browser-processed',
        imaging: {
            enabled: false,
            colorMatrix: [1, 0, 0, 0, 1, 0, 0, 0, 1],
            exposureEv: 0,
            contrast: 0,
            whiteBalance: { temperature: 0, tint: 0 },
            color: { saturation: 0, vibrance: 0, skinProtect: 0, skyBlueBoost: 0, redDepth: 0 },
            tone: { highlights: 0, shadows: 0, blacks: 0, whites: 0, highlightShoulder: 0, shadowToe: 0, ldrRollOff: 0 },
            bloom: { threshold: 0.85, strength: 0, radius: 4 },
            halation: { strength: 0, radius: 6 },
            diffusion: { strength: 0, radius: 4 },
            sharpen: { amount: 0, radius: 1, threshold: 0.02 },
            noise: { amount: 0, chroma: 0, readNoise: 0, fixedPatternNoise: 0, seed: 1 },
            lens: { distortionK1: 0, chromaticAberration: 0, vignetteStrength: 0, vignetteSoftness: 0.5 },
            smear: { strength: 0 },
            flashLook: 0,
            opticalSoftness: 0,
        },
        defaultEncode: { format: 'jpeg', quality: 92 },
    },
    'direct-flash-party': {
        id: 'direct-flash-party',
        name: 'Direct-Flash Party',
        description: 'Crisp on-axis compact flash tonal look with bright foreground center, background falloff, deep blacks and specular bloom (does not fake hardware flash).',
        calibrationStatus: 'aesthetic-approximation',
        workingColorSpace: 'linear-srgb',
        inputProvenance: 'cmos-browser-processed',
        imaging: {
            enabled: true,
            colorMatrix: [
                1.04, -0.02, -0.02,
                -0.01, 1.02, -0.01,
                0.00, -0.03, 1.03,
            ],
            exposureEv: 0.08,
            contrast: 0.16,
            whiteBalance: { temperature: -0.05, tint: 0.03 },
            color: { saturation: 0.06, vibrance: 0.12, skinProtect: 0.9, skyBlueBoost: 0.06, redDepth: 0.12 },
            tone: { highlights: 0.08, shadows: -0.14, blacks: -0.14, whites: 0.12, highlightShoulder: 0.25, shadowToe: 0.42, ldrRollOff: 0.35 },
            bloom: { threshold: 0.82, strength: 0.26, radius: 5 },
            halation: { strength: 0.06, radius: 5 },
            diffusion: { strength: 0.0, radius: 3 },
            sharpen: { amount: 0.28, radius: 1, threshold: 0.03 },
            noise: { amount: 0.06, chroma: 0.32, readNoise: 0.12, fixedPatternNoise: 0.0, seed: 2006 },
            lens: { distortionK1: -0.01, chromaticAberration: 0.0015, vignetteStrength: 0.28, vignetteSoftness: 0.55 },
            smear: { strength: 0.0 },
            flashLook: 0.65,
            opticalSoftness: 0.04,
        },
        defaultEncode: { format: 'jpeg', quality: 88 },
    },
    'soft-glamour-portrait': {
        id: 'soft-glamour-portrait',
        name: 'Soft Glamour Portrait',
        description: 'Protected warm skin tones, gentle highlight veil and diffusion, restrained sharpening and creamy shoulder.',
        calibrationStatus: 'aesthetic-approximation',
        workingColorSpace: 'linear-srgb',
        inputProvenance: 'cmos-browser-processed',
        imaging: {
            enabled: true,
            colorMatrix: [
                1.04, -0.02, -0.02,
                -0.01, 1.02, -0.01,
                -0.02, -0.01, 1.03,
            ],
            exposureEv: 0.10,
            contrast: -0.04,
            whiteBalance: { temperature: 0.10, tint: 0.05 },
            color: { saturation: 0.02, vibrance: 0.10, skinProtect: 0.95, skyBlueBoost: 0.04, redDepth: 0.06 },
            tone: { highlights: -0.10, shadows: 0.06, blacks: -0.02, whites: 0.04, highlightShoulder: 0.48, shadowToe: 0.12, ldrRollOff: 0.10 },
            bloom: { threshold: 0.78, strength: 0.20, radius: 6 },
            halation: { strength: 0.10, radius: 8 },
            diffusion: { strength: 0.24, radius: 5 },
            sharpen: { amount: 0.06, radius: 1, threshold: 0.05 },
            noise: { amount: 0.03, chroma: 0.18, readNoise: 0.05, fixedPatternNoise: 0.0, seed: 2007 },
            lens: { distortionK1: 0.0, chromaticAberration: 0.0008, vignetteStrength: 0.14, vignetteSoftness: 0.75 },
            smear: { strength: 0.0 },
            flashLook: 0.0,
            opticalSoftness: 0.16,
        },
        defaultEncode: { format: 'jpeg', quality: 92 },
    },
    'rich-daylight': {
        id: 'rich-daylight',
        name: 'Rich Daylight',
        description: 'Deep CCD sky blues, crisp foliage greens, clean highlight roll-off and rich outdoor midtones.',
        calibrationStatus: 'aesthetic-approximation',
        workingColorSpace: 'linear-srgb',
        inputProvenance: 'cmos-browser-processed',
        imaging: {
            enabled: true,
            colorMatrix: [
                1.06, -0.03, -0.03,
                -0.03, 1.06, -0.03,
                -0.02, -0.04, 1.06,
            ],
            exposureEv: -0.05,
            contrast: 0.10,
            whiteBalance: { temperature: 0.03, tint: -0.02 },
            color: { saturation: 0.12, vibrance: 0.18, skinProtect: 0.85, skyBlueBoost: 0.28, redDepth: 0.16 },
            tone: { highlights: -0.14, shadows: -0.05, blacks: -0.06, whites: 0.04, highlightShoulder: 0.40, shadowToe: 0.24, ldrRollOff: 0.15 },
            bloom: { threshold: 0.88, strength: 0.10, radius: 4 },
            halation: { strength: 0.04, radius: 5 },
            diffusion: { strength: 0.0, radius: 3 },
            sharpen: { amount: 0.26, radius: 1, threshold: 0.025 },
            noise: { amount: 0.03, chroma: 0.20, readNoise: 0.04, fixedPatternNoise: 0.0, seed: 2008 },
            lens: { distortionK1: -0.01, chromaticAberration: 0.0014, vignetteStrength: 0.14, vignetteSoftness: 0.7 },
            smear: { strength: 0.0 },
            flashLook: 0.0,
            opticalSoftness: 0.04,
        },
        defaultEncode: { format: 'jpeg', quality: 92 },
    },
    'warm-tungsten': {
        id: 'warm-tungsten',
        name: 'Warm Tungsten',
        description: 'Golden indoor tungsten warmth without heavy orange clipping, gentle halation around practical lamps and shadow depth.',
        calibrationStatus: 'aesthetic-approximation',
        workingColorSpace: 'linear-srgb',
        inputProvenance: 'cmos-browser-processed',
        imaging: {
            enabled: true,
            colorMatrix: [
                1.07, -0.03, -0.04,
                -0.01, 1.02, -0.01,
                -0.03, -0.02, 1.02,
            ],
            exposureEv: 0.0,
            contrast: 0.08,
            whiteBalance: { temperature: 0.28, tint: 0.04 },
            color: { saturation: 0.06, vibrance: 0.10, skinProtect: 0.9, skyBlueBoost: -0.05, redDepth: 0.14 },
            tone: { highlights: -0.10, shadows: -0.08, blacks: -0.08, whites: 0.02, highlightShoulder: 0.42, shadowToe: 0.28, ldrRollOff: 0.20 },
            bloom: { threshold: 0.80, strength: 0.20, radius: 5 },
            halation: { strength: 0.18, radius: 8 },
            diffusion: { strength: 0.06, radius: 4 },
            sharpen: { amount: 0.18, radius: 1, threshold: 0.03 },
            noise: { amount: 0.065, chroma: 0.34, readNoise: 0.12, fixedPatternNoise: 0.0, seed: 2009 },
            lens: { distortionK1: -0.01, chromaticAberration: 0.0016, vignetteStrength: 0.20, vignetteSoftness: 0.65 },
            smear: { strength: 0.0 },
            flashLook: 0.0,
            opticalSoftness: 0.06,
        },
        defaultEncode: { format: 'jpeg', quality: 90 },
    },
    'cool-night': {
        id: 'cool-night',
        name: 'Cool Night',
        description: 'Crisp cyan-blue night shadows, controlled streetlamp bloom + warm halation, and authentic high-ISO CCD read noise.',
        calibrationStatus: 'aesthetic-approximation',
        workingColorSpace: 'linear-srgb',
        inputProvenance: 'cmos-browser-processed',
        imaging: {
            enabled: true,
            colorMatrix: [
                1.02, -0.02, 0.00,
                -0.02, 1.03, -0.01,
                -0.02, 0.01, 1.07,
            ],
            exposureEv: -0.08,
            contrast: 0.12,
            whiteBalance: { temperature: -0.24, tint: -0.04 },
            color: { saturation: 0.04, vibrance: 0.12, skinProtect: 0.85, skyBlueBoost: 0.20, redDepth: 0.10 },
            tone: { highlights: -0.12, shadows: -0.12, blacks: -0.12, whites: 0.06, highlightShoulder: 0.38, shadowToe: 0.35, ldrRollOff: 0.22 },
            bloom: { threshold: 0.78, strength: 0.28, radius: 6 },
            halation: { strength: 0.22, radius: 9 },
            diffusion: { strength: 0.04, radius: 4 },
            sharpen: { amount: 0.16, radius: 1, threshold: 0.04 },
            noise: { amount: 0.09, chroma: 0.42, readNoise: 0.20, fixedPatternNoise: 0.015, seed: 2010 },
            lens: { distortionK1: -0.015, chromaticAberration: 0.0022, vignetteStrength: 0.24, vignetteSoftness: 0.6 },
            smear: { strength: 0.0 },
            flashLook: 0.0,
            opticalSoftness: 0.06,
        },
        defaultEncode: { format: 'jpeg', quality: 90 },
    },
    monochrome: {
        id: 'monochrome',
        name: 'Monochrome',
        description: 'High-microcontrast CCD black-and-white with deep blacks, rich silver midtones and fine luma grain.',
        calibrationStatus: 'aesthetic-approximation',
        workingColorSpace: 'linear-srgb',
        inputProvenance: 'cmos-browser-processed',
        imaging: {
            enabled: true,
            colorMatrix: [
                0.299, 0.587, 0.114,
                0.299, 0.587, 0.114,
                0.299, 0.587, 0.114,
            ],
            exposureEv: 0.0,
            contrast: 0.18,
            whiteBalance: { temperature: 0, tint: 0 },
            color: { saturation: -1.0, vibrance: 0, skinProtect: 0, skyBlueBoost: 0, redDepth: 0 },
            tone: { highlights: -0.08, shadows: -0.10, blacks: -0.12, whites: 0.10, highlightShoulder: 0.36, shadowToe: 0.32, ldrRollOff: 0.15 },
            bloom: { threshold: 0.86, strength: 0.10, radius: 4 },
            halation: { strength: 0.0, radius: 5 },
            diffusion: { strength: 0.0, radius: 3 },
            sharpen: { amount: 0.28, radius: 1, threshold: 0.025 },
            noise: { amount: 0.06, chroma: 0.0, readNoise: 0.10, fixedPatternNoise: 0.0, seed: 2011 },
            lens: { distortionK1: -0.01, chromaticAberration: 0.0, vignetteStrength: 0.20, vignetteSoftness: 0.65 },
            smear: { strength: 0.0 },
            flashLook: 0.0,
            opticalSoftness: 0.03,
        },
        defaultEncode: { format: 'jpeg', quality: 92 },
    },
    custom: {
        id: 'custom',
        name: 'Custom',
        description: 'User-defined imaging configuration.',
        calibrationStatus: 'aesthetic-approximation',
        workingColorSpace: 'linear-srgb',
        inputProvenance: 'cmos-browser-processed',
        imaging: {
            enabled: true,
        },
        defaultEncode: { format: 'jpeg', quality: 92 },
    },
};
export const VALID_PROFILE_IDS = Object.keys(BUILTIN_CAMERA_PROFILES);
export class ProfileRegistry {
    profiles = new Map();
    constructor() {
        for (const id of VALID_PROFILE_IDS) {
            this.profiles.set(id, structuredClone(BUILTIN_CAMERA_PROFILES[id]));
        }
    }
    list() {
        return [...this.profiles.values()].map((p) => structuredClone(p));
    }
    get(id) {
        const p = this.profiles.get(id);
        if (!p) {
            throw new CameraEngineError('INVALID_PARAMS', `Unknown camera profile "${String(id)}"`, {
                valid: VALID_PROFILE_IDS,
            });
        }
        return structuredClone(p);
    }
    /**
     * Register or update a data-driven profile (e.g. a future measured reference calibration).
     */
    register(def) {
        if (!def || !def.id || typeof def.id !== 'string') {
            throw new CameraEngineError('INVALID_PARAMS', 'Profile definition requires a valid id');
        }
        this.profiles.set(def.id, structuredClone(def));
    }
    getImagingPatch(id, customOverride) {
        const base = this.get(id).imaging;
        return customOverride ? { ...base, ...customOverride } : base;
    }
}
