import { type CameraProfileId } from '../types.js';
import type { EngineAdapter } from './engine-adapter.js';
import type { DevelopmentParamDescriptor, DevelopmentState, SavedCustomProfile } from './types.js';
export declare const DEVELOPMENT_PARAMETERS: readonly DevelopmentParamDescriptor[];
/**
 * Module 8: CCD Development Bridge
 *
 * Exposes all 10 aesthetic CCD profiles, every V0.3.1 ImagingConfig parameter,
 * neutral bypass compare mode, and custom profile save/load/duplicate.
 */
export declare class DevelopmentBridge {
    private readonly adapter;
    private readonly onChange;
    private customProfiles;
    private activeCustomProfileId;
    private neutralBypass;
    private preBypassConfig;
    private paramOverrides;
    private customCounter;
    constructor(adapter: EngineAdapter, onChange: () => void);
    getState(): DevelopmentState;
    setProfile(profileId: CameraProfileId): DevelopmentState;
    setParameter(key: string, value: number): DevelopmentState;
    resetParameter(key: string): DevelopmentState;
    setNeutralBypass(enabled: boolean): DevelopmentState;
    saveCustomProfile(name: string): SavedCustomProfile;
    loadCustomProfile(customProfileId: string): DevelopmentState;
    getPersistedOverrides(): Record<string, number>;
    restorePersistedState(customProfiles: SavedCustomProfile[], activeCustomProfileId: string | null, developmentParams: Record<string, number>): void;
    duplicateCustomProfile(customProfileId: string, newName: string): SavedCustomProfile;
}
