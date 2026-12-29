import { type CameraProfileId } from '../types.js';
import type { ShootingModeDefinition, ShootingModeId, ShootingModeState } from './types.js';
export declare const SHOOTING_MODE_REGISTRY: readonly ShootingModeDefinition[];
/**
 * Module 7: Shooting Mode Bridge
 *
 * Data-driven shooting mode registry. Mode changes apply transactionally
 * without reopening the camera stream.
 */
export declare class ShootingModeBridge {
    private readonly deps;
    private activeMode;
    private userOverrides;
    constructor(deps: {
        applyProfile: (profileId: CameraProfileId) => void;
        applyHardwareIntent: (patch: ShootingModeDefinition['hardwareIntent']) => Promise<void>;
        onChange: (state: ShootingModeState) => void;
    });
    getState(): ShootingModeState;
    getDefinition(modeId?: ShootingModeId): ShootingModeDefinition;
    setMode(modeId: ShootingModeId, preserveProfileOverride?: boolean): Promise<ShootingModeState>;
    recordOverride(key: string, value: unknown): void;
    clearOverrides(): void;
    private notify;
}
