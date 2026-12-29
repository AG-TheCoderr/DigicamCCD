import { CameraProfileDefinition, CameraProfileId, ImagingConfig } from './types.js';
/**
 * Data-driven CCD-inspired camera profiles.
 *
 * IMPORTANT PROVENANCE NOTE:
 * All built-in profiles are explicitly marked `calibrationStatus: 'aesthetic-approximation'`
 * and `inputProvenance: 'cmos-browser-processed'`. They do not claim to be measured ICC/DCP
 * profiles from physical CCD hardware or RAW sensor dumps. Custom/measured profiles can be
 * registered via `registerProfile()` with `calibrationStatus: 'measured-reference'`.
 */
export declare const BUILTIN_CAMERA_PROFILES: Readonly<Record<CameraProfileId, CameraProfileDefinition>>;
export declare const VALID_PROFILE_IDS: CameraProfileId[];
export declare class ProfileRegistry {
    private readonly profiles;
    constructor();
    list(): CameraProfileDefinition[];
    get(id: CameraProfileId): CameraProfileDefinition;
    /**
     * Register or update a data-driven profile (e.g. a future measured reference calibration).
     */
    register(def: CameraProfileDefinition): void;
    getImagingPatch(id: CameraProfileId, customOverride?: Partial<ImagingConfig>): Partial<ImagingConfig>;
}
