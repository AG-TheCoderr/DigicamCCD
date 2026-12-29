import { type BridgeCaptureOutcome, type SkinAdapter, type SkinContext, type SkinManifest, type ViewfinderFocusBracket, type ViewfinderFramePacket, type ViewfinderGeometry } from '../../src/index.js';
/**
 * NON-PRODUCTION VERIFICATION TEST HARNESS ADAPTER B ("Pro Panel Harness")
 *
 * Models a Coolpix/Pro-style interaction contract:
 * - Separate AF-ON button and direct shutter release button
 * - Direct touch-to-focus on viewfinder coordinates
 * - Direct panel menu selection
 *
 * Exists strictly to verify Bridge 01's SkinContract, hot-swapping, and
 * viewfinder/AF-bracket consistency without shipping any production UI.
 */
export declare class ProPanelTestHarness implements SkinAdapter {
    readonly manifest: SkinManifest;
    private ctx;
    snapshotUpdates: number;
    receivedFrames: ViewfinderFramePacket[];
    lastGeometry: ViewfinderGeometry | null;
    lastBrackets: ViewfinderFocusBracket[];
    capturedOutcomes: BridgeCaptureOutcome[];
    mounted: boolean;
    mount(ctx: SkinContext): void;
    unmount(): void;
    touchFocus(x: number, y: number): Promise<unknown>;
    directCapture(): Promise<BridgeCaptureOutcome>;
    selectMenuItem(itemId: string, value: string | number | boolean): Promise<unknown>;
}
