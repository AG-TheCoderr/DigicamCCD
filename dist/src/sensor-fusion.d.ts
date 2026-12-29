import { StabilityState } from './types.js';
export interface SensorFusionConfig {
    angularStabilityThresholdDegPerSec: number;
    accelStabilityThresholdMps2: number;
    stabilityHoldMs: number;
    jitterWindowSize: number;
    complementaryAlpha: number;
}
export declare class SensorFusion {
    private readonly cfg;
    private orientation;
    private motion;
    private jitterRing;
    private stableSinceMs;
    private lastSampleMs;
    private isStableFlag;
    private hasMotionSample;
    private running;
    private gyro;
    private cleanups;
    private listeners;
    constructor(config?: Partial<SensorFusionConfig>);
    get availability(): {
        gyroscope: boolean;
        deviceMotion: boolean;
        deviceOrientation: boolean;
        screenOrientation: boolean;
    };
    subscribe(listener: (state: StabilityState) => void): () => void;
    start(): void;
    stop(): void;
    /**
     * Ingest a motion/gyroscope sample (called by hardware events or automated tests).
     */
    pushMotionSample(sample: {
        alphaRateDeg?: number;
        betaRateDeg?: number;
        gammaRateDeg?: number;
        ax?: number;
        ay?: number;
        az?: number;
        timestampMs?: number;
    }): StabilityState;
    /**
     * Fuse absolute orientation reading using complementary filter.
     */
    pushOrientationSample(sample: {
        alpha: number;
        beta: number;
        gamma: number;
        screenAngle?: 0 | 90 | 180 | 270;
    }): StabilityState;
    getState(now?: number): StabilityState;
    private computeCaptureRotation;
    private readScreenOrientation;
    private emit;
}
