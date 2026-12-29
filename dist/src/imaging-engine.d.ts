import { CameraProfileDefinition, CameraProfileId, ImagingConfig, RawFrame } from './types.js';
import { ProfileRegistry } from './profiles.js';
import { WasmBridge } from './wasm-bridge.js';
export declare function createDefaultImagingConfig(): ImagingConfig;
export declare class ImagingEngine {
    private readonly wasm;
    readonly profiles: ProfileRegistry;
    private activeProfileId;
    private config;
    private cachedLut;
    private frameSeedCounter;
    constructor(wasm: WasmBridge, initialConfig?: Partial<ImagingConfig>);
    get profileId(): CameraProfileId;
    getActiveProfile(): CameraProfileDefinition;
    setProfile(profileId: CameraProfileId, customOverride?: Partial<ImagingConfig>): ImagingConfig;
    getConfig(): ImagingConfig;
    /**
     * Atomically validates and applies a configuration patch.
     * Rejects non-finite values without mutating existing config.
     */
    updateConfig(patch: Partial<ImagingConfig>): ImagingConfig;
    resetConfig(): ImagingConfig;
    /**
     * Prepare flat 48-float WASM parameters, compiled LUT, and an honest separate processing profile record.
     */
    prepareExecution(overrideConfig?: Partial<ImagingConfig>): {
        enabled: boolean;
        params: Float32Array;
        curveLut: Uint8Array | null;
        profile: Record<string, unknown>;
    };
    processFrame(frame: RawFrame, overrideConfig?: Partial<ImagingConfig>): RawFrame;
    private rebuildLut;
}
export declare function validateImagingConfig(cfg: ImagingConfig): void;
export declare function packImagingParams(cfg: ImagingConfig, seed: number): Float32Array;
export declare function buildRgbCurveLut(curves: ImagingConfig['curves']): Uint8Array | null;
