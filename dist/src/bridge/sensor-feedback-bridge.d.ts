import type { EngineAdapter } from './engine-adapter.js';
import type { FeedbackCue, FeedbackState, SensorBridgeState } from './types.js';
/**
 * Module 12A: Sensor Bridge
 *
 * Exposes device motion stability, horizon roll/pitch angles, motion status,
 * and honest sensor availability flags from SensorFusion.
 */
export declare class SensorBridge {
    private readonly adapter;
    private readonly onChange;
    private horizonRollDeg;
    private pitchDeg;
    private unsub;
    constructor(adapter: EngineAdapter, onChange: () => void);
    getState(): SensorBridgeState;
    pushOrientation(rollDeg: number, pitchDeg: number, screenAngle?: 0 | 90 | 180 | 270): SensorBridgeState;
    dispose(): void;
}
/**
 * Module 12B: Feedback Bridge
 *
 * Procedural Web Audio camera cues and optional haptic vibration.
 * Respects mute, reduced-motion, haptics preferences, and browser autoplay rules.
 * Fires only on real state transitions (never during idle polling).
 */
export declare class FeedbackBridge {
    private readonly onChange;
    private readonly onCue;
    private muted;
    private reducedMotion;
    private hapticsEnabled;
    private audioUnlocked;
    private audioCtx;
    private lastCue;
    constructor(onChange: () => void, onCue: (payload: {
        cue: FeedbackCue;
        timestampMs: number;
        playedAudio: boolean;
        vibrated: boolean;
    }) => void);
    getState(): FeedbackState;
    setOptions(patch: Partial<Pick<FeedbackState, 'muted' | 'reducedMotion' | 'hapticsEnabled'>>): FeedbackState;
    unlockAudio(): boolean;
    trigger(cue: FeedbackCue): {
        playedAudio: boolean;
        vibrated: boolean;
    };
    dispose(): void;
}
