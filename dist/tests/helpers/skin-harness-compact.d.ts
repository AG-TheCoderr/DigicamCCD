import { type BridgeCaptureOutcome, type DpadDirection, type SkinAdapter, type SkinContext, type SkinManifest, type ViewfinderFocusBracket, type ViewfinderFramePacket, type ViewfinderGeometry } from '../../src/index.js';
/**
 * NON-PRODUCTION VERIFICATION TEST HARNESS ADAPTER A ("Compact Digicam Harness")
 *
 * Models a Cyber-shot/IXUS-style interaction contract:
 * - Combined two-stage physical shutter button (half-press -> full-press)
 * - W/T zoom rocker mapped to stepLensControl('zoom', +/-1)
 * - Paginated D-pad menu navigation
 *
 * Exists strictly to verify Bridge 01's SkinContract, hot-swapping, and
 * viewfinder/AF-bracket consistency without shipping any production UI.
 */
export declare class CompactDigicamTestHarness implements SkinAdapter {
    readonly manifest: SkinManifest;
    private ctx;
    private activeGestureId;
    snapshotUpdates: number;
    receivedFrames: ViewfinderFramePacket[];
    lastGeometry: ViewfinderGeometry | null;
    lastBrackets: ViewfinderFocusBracket[];
    capturedOutcomes: BridgeCaptureOutcome[];
    mounted: boolean;
    mount(ctx: SkinContext): void;
    unmount(): void;
    pressHalfShutter(gestureId: number): Promise<unknown>;
    pressFullShutter(): Promise<BridgeCaptureOutcome>;
    zoomTele(): Promise<unknown>;
    zoomWide(): Promise<unknown>;
    dpad(direction: DpadDirection): Promise<unknown>;
}
