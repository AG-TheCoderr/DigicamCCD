import { CameraEngineError, } from './types.js';
import { ProfileRegistry } from './profiles.js';
export function createDefaultImagingConfig() {
    return {
        enabled: true,
        colorMatrix: [
            1, 0, 0,
            0, 1, 0,
            0, 0, 1,
        ],
        exposureEv: 0,
        contrast: 0,
        whiteBalance: {
            temperature: 0,
            tint: 0,
        },
        color: {
            saturation: 0,
            vibrance: 0,
            skinProtect: 0,
            skyBlueBoost: 0,
            redDepth: 0,
        },
        tone: {
            highlights: 0,
            shadows: 0,
            blacks: 0,
            whites: 0,
            highlightShoulder: 0,
            shadowToe: 0,
            ldrRollOff: 0,
        },
        curves: {},
        noise: {
            amount: 0,
            chroma: 0.25,
            readNoise: 0,
            fixedPatternNoise: 0,
        },
        bloom: {
            threshold: 0.85,
            strength: 0,
            radius: 4,
        },
        halation: {
            strength: 0,
            radius: 6,
        },
        diffusion: {
            strength: 0,
            radius: 4,
        },
        sharpen: {
            amount: 0,
            radius: 1,
            threshold: 0.02,
        },
        lens: {
            distortionK1: 0,
            chromaticAberration: 0,
            vignetteStrength: 0,
            vignetteSoftness: 0.5,
        },
        smear: {
            strength: 0,
        },
        flashLook: 0,
        opticalSoftness: 0,
    };
}
export class ImagingEngine {
    wasm;
    profiles = new ProfileRegistry();
    activeProfileId = 'neutral-digital';
    config;
    cachedLut = null;
    frameSeedCounter = 1;
    constructor(wasm, initialConfig) {
        this.wasm = wasm;
        const merged = mergeConfig(createDefaultImagingConfig(), initialConfig);
        validateImagingConfig(merged);
        this.config = merged;
        this.rebuildLut();
    }
    get profileId() {
        return this.activeProfileId;
    }
    getActiveProfile() {
        return this.profiles.get(this.activeProfileId);
    }
    setProfile(profileId, customOverride) {
        const patch = this.profiles.getImagingPatch(profileId, customOverride);
        const candidate = mergeConfig(createDefaultImagingConfig(), patch);
        validateImagingConfig(candidate);
        this.activeProfileId = profileId;
        this.config = candidate;
        this.rebuildLut();
        return this.getConfig();
    }
    getConfig() {
        return structuredClone(this.config);
    }
    /**
     * Atomically validates and applies a configuration patch.
     * Rejects non-finite values without mutating existing config.
     */
    updateConfig(patch) {
        const candidate = mergeConfig(this.config, patch);
        validateImagingConfig(candidate);
        this.config = candidate;
        this.rebuildLut();
        return this.getConfig();
    }
    resetConfig() {
        this.activeProfileId = 'neutral-digital';
        this.config = createDefaultImagingConfig();
        this.rebuildLut();
        return this.getConfig();
    }
    /**
     * Prepare flat 48-float WASM parameters, compiled LUT, and an honest separate processing profile record.
     */
    prepareExecution(overrideConfig) {
        const cfg = overrideConfig ? mergeConfig(this.config, overrideConfig) : this.config;
        if (overrideConfig)
            validateImagingConfig(cfg);
        const seed = cfg.noise.seed ?? this.frameSeedCounter++;
        const curveLut = overrideConfig ? buildRgbCurveLut(cfg.curves) : this.cachedLut;
        const params = packImagingParams(cfg, seed);
        const profDef = this.profiles.get(this.activeProfileId);
        const profile = {
            profileId: this.activeProfileId,
            calibrationStatus: profDef.calibrationStatus,
            workingColorSpace: profDef.workingColorSpace,
            inputProvenance: 'cmos-browser-processed',
            enabled: cfg.enabled,
            exposureEv: cfg.exposureEv,
            contrast: cfg.contrast,
            bloom: cfg.bloom.strength,
            halation: cfg.halation?.strength ?? 0,
            diffusion: cfg.diffusion.strength,
            sharpen: cfg.sharpen.amount,
            noise: cfg.noise.amount,
            readNoise: cfg.noise.readNoise ?? 0,
            vignette: cfg.lens.vignetteStrength,
            distortionK1: cfg.lens.distortionK1,
            ca: cfg.lens.chromaticAberration,
            hasCurves: curveLut !== null,
            seed,
        };
        return { enabled: cfg.enabled, params, curveLut, profile };
    }
    processFrame(frame, overrideConfig) {
        const exec = this.prepareExecution(overrideConfig);
        if (!exec.enabled) {
            return {
                ...frame,
                rgba: new Uint8ClampedArray(frame.rgba),
            };
        }
        const processed = this.wasm.processImaging(frame.rgba, frame.width, frame.height, exec.params, exec.curveLut);
        return {
            ...frame,
            rgba: processed,
        };
    }
    rebuildLut() {
        this.cachedLut = buildRgbCurveLut(this.config.curves);
    }
}
export function validateImagingConfig(cfg) {
    const nums = [
        ['exposureEv', cfg.exposureEv],
        ['contrast', cfg.contrast],
        ['whiteBalance.temperature', cfg.whiteBalance?.temperature ?? 0],
        ['whiteBalance.tint', cfg.whiteBalance?.tint ?? 0],
        ['color.saturation', cfg.color?.saturation ?? 0],
        ['color.vibrance', cfg.color?.vibrance ?? 0],
        ['color.skinProtect', cfg.color?.skinProtect ?? 0],
        ['color.skyBlueBoost', cfg.color?.skyBlueBoost ?? 0],
        ['color.redDepth', cfg.color?.redDepth ?? 0],
        ['tone.highlights', cfg.tone?.highlights ?? 0],
        ['tone.shadows', cfg.tone?.shadows ?? 0],
        ['tone.blacks', cfg.tone?.blacks ?? 0],
        ['tone.whites', cfg.tone?.whites ?? 0],
        ['tone.highlightShoulder', cfg.tone?.highlightShoulder ?? 0],
        ['tone.shadowToe', cfg.tone?.shadowToe ?? 0],
        ['tone.ldrRollOff', cfg.tone?.ldrRollOff ?? 0],
        ['noise.amount', cfg.noise.amount],
        ['noise.chroma', cfg.noise.chroma],
        ['noise.readNoise', cfg.noise.readNoise ?? 0],
        ['noise.fixedPatternNoise', cfg.noise.fixedPatternNoise ?? 0],
        ['bloom.threshold', cfg.bloom.threshold],
        ['bloom.strength', cfg.bloom.strength],
        ['bloom.radius', cfg.bloom.radius],
        ['halation.strength', cfg.halation?.strength ?? 0],
        ['halation.radius', cfg.halation?.radius ?? 6],
        ['diffusion.strength', cfg.diffusion.strength],
        ['diffusion.radius', cfg.diffusion.radius],
        ['sharpen.amount', cfg.sharpen.amount],
        ['sharpen.radius', cfg.sharpen.radius],
        ['sharpen.threshold', cfg.sharpen.threshold],
        ['lens.distortionK1', cfg.lens.distortionK1],
        ['lens.chromaticAberration', cfg.lens.chromaticAberration],
        ['lens.vignetteStrength', cfg.lens.vignetteStrength],
        ['lens.vignetteSoftness', cfg.lens.vignetteSoftness],
        ['smear.strength', cfg.smear?.strength ?? 0],
        ['flashLook', cfg.flashLook ?? 0],
        ['opticalSoftness', cfg.opticalSoftness ?? 0],
    ];
    if (cfg.noise.seed !== undefined)
        nums.push(['noise.seed', cfg.noise.seed]);
    if (!Array.isArray(cfg.colorMatrix) || cfg.colorMatrix.length !== 9) {
        throw new CameraEngineError('INVALID_PARAMS', 'colorMatrix must be a 9-element numeric array');
    }
    for (let i = 0; i < 9; i++) {
        nums.push([`colorMatrix[${i}]`, cfg.colorMatrix[i]]);
    }
    for (const [name, val] of nums) {
        if (typeof val !== 'number' || !Number.isFinite(val)) {
            throw new CameraEngineError('INVALID_PARAMS', `Non-finite imaging parameter "${name}": ${String(val)}`);
        }
    }
}
function mergeConfig(base, patch) {
    if (!patch)
        return structuredClone(base);
    return {
        enabled: patch.enabled ?? base.enabled,
        colorMatrix: patch.colorMatrix
            ? [...patch.colorMatrix]
            : [...base.colorMatrix],
        exposureEv: patch.exposureEv ?? base.exposureEv,
        contrast: patch.contrast ?? base.contrast,
        whiteBalance: {
            temperature: patch.whiteBalance?.temperature ?? base.whiteBalance?.temperature ?? 0,
            tint: patch.whiteBalance?.tint ?? base.whiteBalance?.tint ?? 0,
        },
        color: {
            saturation: patch.color?.saturation ?? base.color?.saturation ?? 0,
            vibrance: patch.color?.vibrance ?? base.color?.vibrance ?? 0,
            skinProtect: patch.color?.skinProtect ?? base.color?.skinProtect ?? 0,
            skyBlueBoost: patch.color?.skyBlueBoost ?? base.color?.skyBlueBoost ?? 0,
            redDepth: patch.color?.redDepth ?? base.color?.redDepth ?? 0,
        },
        tone: {
            highlights: patch.tone?.highlights ?? base.tone?.highlights ?? 0,
            shadows: patch.tone?.shadows ?? base.tone?.shadows ?? 0,
            blacks: patch.tone?.blacks ?? base.tone?.blacks ?? 0,
            whites: patch.tone?.whites ?? base.tone?.whites ?? 0,
            highlightShoulder: patch.tone?.highlightShoulder ?? base.tone?.highlightShoulder ?? 0,
            shadowToe: patch.tone?.shadowToe ?? base.tone?.shadowToe ?? 0,
            ldrRollOff: patch.tone?.ldrRollOff ?? base.tone?.ldrRollOff ?? 0,
        },
        curves: {
            master: patch.curves?.master ?? base.curves.master,
            red: patch.curves?.red ?? base.curves.red,
            green: patch.curves?.green ?? base.curves.green,
            blue: patch.curves?.blue ?? base.curves.blue,
        },
        noise: { ...base.noise, ...(patch.noise ?? {}) },
        bloom: { ...base.bloom, ...(patch.bloom ?? {}) },
        halation: {
            strength: patch.halation?.strength ?? base.halation?.strength ?? 0,
            radius: patch.halation?.radius ?? base.halation?.radius ?? 6,
        },
        diffusion: { ...base.diffusion, ...(patch.diffusion ?? {}) },
        sharpen: { ...base.sharpen, ...(patch.sharpen ?? {}) },
        lens: { ...base.lens, ...(patch.lens ?? {}) },
        smear: {
            strength: patch.smear?.strength ?? base.smear?.strength ?? 0,
        },
        flashLook: patch.flashLook ?? base.flashLook ?? 0,
        opticalSoftness: patch.opticalSoftness ?? base.opticalSoftness ?? 0,
    };
}
export function packImagingParams(cfg, seed) {
    const arr = new Float32Array(48);
    for (let i = 0; i < 9; i++) {
        arr[i] = cfg.colorMatrix[i] ?? (i % 4 === 0 ? 1 : 0);
    }
    arr[9] = cfg.exposureEv;
    arr[10] = cfg.contrast;
    arr[11] = cfg.noise.amount;
    arr[12] = cfg.noise.chroma;
    arr[13] = seed;
    arr[14] = cfg.bloom.threshold;
    arr[15] = cfg.bloom.strength;
    arr[16] = cfg.bloom.radius;
    arr[17] = cfg.diffusion.strength;
    arr[18] = cfg.diffusion.radius;
    arr[19] = cfg.sharpen.amount;
    arr[20] = cfg.sharpen.radius;
    arr[21] = cfg.sharpen.threshold;
    arr[22] = cfg.lens.distortionK1;
    arr[23] = cfg.lens.chromaticAberration;
    arr[24] = cfg.lens.vignetteStrength;
    arr[25] = cfg.lens.vignetteSoftness;
    // V0.3 CCD extensions
    arr[26] = cfg.whiteBalance?.temperature ?? 0;
    arr[27] = cfg.whiteBalance?.tint ?? 0;
    arr[28] = cfg.color?.saturation ?? 0;
    arr[29] = cfg.color?.vibrance ?? 0;
    arr[30] = cfg.tone?.highlights ?? 0;
    arr[31] = cfg.tone?.shadows ?? 0;
    arr[32] = cfg.tone?.blacks ?? 0;
    arr[33] = cfg.tone?.whites ?? 0;
    arr[34] = cfg.tone?.highlightShoulder ?? 0;
    arr[35] = cfg.tone?.shadowToe ?? 0;
    arr[36] = cfg.tone?.ldrRollOff ?? 0;
    arr[37] = cfg.color?.skinProtect ?? 0;
    arr[38] = cfg.color?.skyBlueBoost ?? 0;
    arr[39] = cfg.color?.redDepth ?? 0;
    arr[40] = cfg.halation?.strength ?? 0;
    arr[41] = cfg.halation?.radius ?? 6;
    arr[42] = cfg.noise.readNoise ?? 0;
    arr[43] = cfg.noise.fixedPatternNoise ?? 0;
    arr[44] = cfg.smear?.strength ?? 0;
    arr[45] = cfg.flashLook ?? 0;
    arr[46] = cfg.opticalSoftness ?? 0;
    arr[47] = 0;
    return arr;
}
export function buildRgbCurveLut(curves) {
    const hasMaster = (curves.master?.length ?? 0) >= 2;
    const hasR = (curves.red?.length ?? 0) >= 2;
    const hasG = (curves.green?.length ?? 0) >= 2;
    const hasB = (curves.blue?.length ?? 0) >= 2;
    if (!hasMaster && !hasR && !hasG && !hasB)
        return null;
    const master = hasMaster ? sampleCurve256(curves.master) : identityLut();
    const rCurve = hasR ? sampleCurve256(curves.red) : identityLut();
    const gCurve = hasG ? sampleCurve256(curves.green) : identityLut();
    const bCurve = hasB ? sampleCurve256(curves.blue) : identityLut();
    const out = new Uint8Array(768);
    for (let i = 0; i < 256; i++) {
        const m = master[i];
        out[i] = rCurve[m];
        out[256 + i] = gCurve[m];
        out[512 + i] = bCurve[m];
    }
    return out;
}
function identityLut() {
    const lut = new Uint8Array(256);
    for (let i = 0; i < 256; i++)
        lut[i] = i;
    return lut;
}
function sampleCurve256(rawPoints) {
    const pts = [...rawPoints]
        .map((p) => {
        if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) {
            throw new CameraEngineError('INVALID_PARAMS', 'Curve points must have finite x and y coordinates');
        }
        return {
            x: Math.max(0, Math.min(1, p.x)),
            y: Math.max(0, Math.min(1, p.y)),
        };
    })
        .sort((a, b) => a.x - b.x);
    if (pts[0].x > 0)
        pts.unshift({ x: 0, y: pts[0].y });
    if (pts[pts.length - 1].x < 1)
        pts.push({ x: 1, y: pts[pts.length - 1].y });
    const out = new Uint8Array(256);
    let seg = 0;
    for (let i = 0; i < 256; i++) {
        const t = i / 255;
        while (seg < pts.length - 2 && t > pts[seg + 1].x) {
            seg++;
        }
        const p0 = pts[seg];
        const p1 = pts[seg + 1];
        const dx = Math.max(1e-6, p1.x - p0.x);
        const u = Math.max(0, Math.min(1, (t - p0.x) / dx));
        const y = p0.y + (p1.y - p0.y) * u;
        out[i] = Math.round(Math.max(0, Math.min(1, y)) * 255);
    }
    return out;
}
