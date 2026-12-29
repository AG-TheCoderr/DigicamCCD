import {
  BRIDGE_API_VERSION,
  type BridgeCaptureOutcome,
  type BridgeSnapshot,
  type DpadDirection,
  type SkinAdapter,
  type SkinContext,
  type SkinManifest,
  type ViewfinderFocusBracket,
  type ViewfinderFramePacket,
  type ViewfinderGeometry,
} from '../../src/index.js';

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
export class CompactDigicamTestHarness implements SkinAdapter {
  readonly manifest: SkinManifest = {
    id: 'test-harness-compact',
    name: 'Test Harness A (Compact Two-Stage)',
    version: '0.1.0-test',
    bridgeApiVersion: BRIDGE_API_VERSION,
    supportedOrientations: ['landscape', 'portrait'],
    viewfinder: {
      regionId: 'compact-lcd',
      aspectHandling: 'shared-geometry',
      supportsHistogram: false,
      supportsHorizon: true,
    },
    requiredBindings: ['shutter:two-stage', 'zoom:rocker', 'menu:dpad'],
    optionalControls: ['flash', 'timer', 'playback'],
    menuStrategy: 'paginated-digicam',
    focusBracketStyle: 'y2k-corners',
    presentation: {
      animations: 'reduced-motion-aware',
      feedbackPreferences: { shutterSound: true, buttonClicks: true, haptics: true },
    },
  };

  private ctx: SkinContext | null = null;
  private activeGestureId: number | null = null;
  snapshotUpdates = 0;
  receivedFrames: ViewfinderFramePacket[] = [];
  lastGeometry: ViewfinderGeometry | null = null;
  lastBrackets: ViewfinderFocusBracket[] = [];
  capturedOutcomes: BridgeCaptureOutcome[] = [];
  mounted = false;

  mount(ctx: SkinContext): void {
    this.ctx = ctx;
    this.mounted = true;
    ctx.subscribe((snap: BridgeSnapshot) => {
      this.snapshotUpdates++;
      this.lastBrackets = snap.viewfinder.focusBrackets;
    });
    ctx.on('shutter:captured', (outcome) => {
      this.capturedOutcomes.push(outcome);
    });
    ctx.attachViewfinder({
      id: 'compact-lcd',
      onFrame: (packet) => {
        this.receivedFrames.push(packet);
      },
      onGeometry: (geom) => {
        this.lastGeometry = geom;
      },
    });
  }

  unmount(): void {
    this.mounted = false;
    this.activeGestureId = null;
    this.ctx = null;
  }

  async pressHalfShutter(gestureId: number) {
    if (!this.ctx) throw new Error('Compact harness not mounted');
    this.activeGestureId = gestureId;
    return this.ctx.dispatch({ type: 'prepareFocus', gestureId });
  }

  async pressFullShutter() {
    if (!this.ctx) throw new Error('Compact harness not mounted');
    const gid = this.activeGestureId ?? undefined;
    this.activeGestureId = null;
    return this.ctx.dispatch<BridgeCaptureOutcome>({ type: 'capturePhoto', gestureId: gid });
  }

  async zoomTele() {
    if (!this.ctx) throw new Error('Compact harness not mounted');
    return this.ctx.dispatch({ type: 'stepLensControl', key: 'zoom', direction: 1 });
  }

  async zoomWide() {
    if (!this.ctx) throw new Error('Compact harness not mounted');
    return this.ctx.dispatch({ type: 'stepLensControl', key: 'zoom', direction: -1 });
  }

  async dpad(direction: DpadDirection) {
    if (!this.ctx) throw new Error('Compact harness not mounted');
    return this.ctx.dispatch({ type: 'menuNavigate', direction });
  }
}
