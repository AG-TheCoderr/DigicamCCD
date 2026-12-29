import { FocusMode, HardwareCapabilities, LensControlApplyResult, LensControlPatch, LensControlState } from './types.js';
export declare class ExposureLensController {
    private track;
    private capabilities;
    private sessionId;
    private state;
    attach(track: MediaStreamTrack, capabilities: HardwareCapabilities, sessionId?: number): void;
    detach(): void;
    getState(): LensControlState;
    getActiveTrack(): MediaStreamTrack | null;
    /** Returns the track's currently verified hardware focus mode, or null if unavailable. */
    snapshotFocusMode(expectedTrack: MediaStreamTrack | null, expectedSessionId: number): FocusMode | null;
    /**
     * Restores a previously snapshotted focus mode only if track, session, and caller ownership still match.
     */
    restoreFocusMode(mode: FocusMode, expectedTrack: MediaStreamTrack | null, expectedSessionId: number, shouldSkip: () => boolean): Promise<FocusMode | null>;
    syncFromTrack(): LensControlState;
    /**
     * Transactionally validates and applies hardware lens/exposure constraints.
     * - Rejects NaN, Infinity, invalid enums, and invalid types BEFORE mutating any state.
     * - In strict mode, rejects atomically if any requested field is unsupported (zero partial mutations).
     * - Verifies actual track.getSettings() after applyConstraints(): silently ignored constraints
     *   are reported in `unconfirmed` rather than falsely claiming `applied`.
     * - Rejects with STALE_OPERATION if the track or session changed across the await boundary.
     */
    apply(patch: LensControlPatch, strict?: boolean, expectedSessionId?: number): Promise<LensControlApplyResult>;
    private validatePatch;
    private planRangeField;
}
