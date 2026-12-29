import { MediaEnvironment } from '../../src/types.js';
export interface FakeTrackController {
    track: MediaStreamTrack;
    deviceId: string;
    simulateTrackEnded(): void;
    simulateTrackMute(): void;
    simulateTrackUnmute(): void;
    wasStopped(): boolean;
    getAppliedConstraints(): Record<string, unknown>[];
}
export interface FakeMediaHarnessOptions {
    width?: number;
    height?: number;
    openDelayMs?: number;
    takePhotoResolution?: {
        width: number;
        height: number;
        orientationDeg?: 0 | 90 | 180 | 270;
    } | null;
    enableDevelopedStream?: boolean;
    validVideoPayload?: Uint8Array;
}
export interface FakeMediaHarness {
    env: MediaEnvironment;
    getLastTrack(): FakeTrackController | null;
    getAllTracks(): FakeTrackController[];
    setPermissionDenied(denied: boolean): void;
    setOpenDelayMs(ms: number): void;
    failNextExtract(count?: number): void;
    failRecorderStart(shouldFail: boolean): void;
    getOpenCount(): number;
    getDevelopedFramesPushed(): number;
}
export declare function generateTestPatternRgba(width: number, height: number, frameSeq: number): Uint8ClampedArray;
export declare function createFakeMediaHarness(opts?: FakeMediaHarnessOptions): FakeMediaHarness;
