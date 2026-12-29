import { type LensControlApplyResult, type LensControlPatch } from '../types.js';
import type { EngineAdapter } from './engine-adapter.js';
import type { ExposureLensState } from './types.js';
type SteppableLensKey = 'zoom' | 'exposureCompensation' | 'iso' | 'exposureTime' | 'colorTemperature' | 'focusDistance';
/**
 * Module 6: Exposure & Lens Bridge
 *
 * Unifies hardware camera controls with honest capability states
 * (applied, clamped, unconfirmed, unsupported, pending), track readback verification,
 * semantic increment/decrement stepping, and separate digital zoom.
 */
export declare class ExposureLensBridge {
    private readonly adapter;
    private readonly onChange;
    private digitalZoom;
    private aeLocked;
    private afLocked;
    private readonly pendingKeys;
    private readonly lastStatus;
    private readonly lastRequested;
    constructor(adapter: EngineAdapter, onChange: (state: ExposureLensState) => void);
    getState(): ExposureLensState;
    apply(patch: LensControlPatch, strict?: boolean): Promise<LensControlApplyResult>;
    /**
     * Semantic increment/decrement for W/T rockers, dials, D-pads, and sliders.
     */
    stepControl(key: SteppableLensKey, direction: 1 | -1): Promise<LensControlApplyResult | {
        digitalZoom: number;
    }>;
    setDigitalZoom(zoom: number): number;
    setAeLock(locked: boolean): Promise<boolean>;
    setAfLock(locked: boolean): Promise<boolean>;
    resetTransientLocks(): void;
    private resolveStatus;
    private notify;
}
export {};
