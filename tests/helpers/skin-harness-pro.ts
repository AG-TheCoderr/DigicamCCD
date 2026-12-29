import {
  BRIDGE_API_VERSION,
  type BridgeCaptureOutcome,
  type BridgeSnapshot,
  type SkinAdapter,
  type SkinContext,
  type SkinManifest,
  type ViewfinderFocusBracket,
  type ViewfinderFramePacket,
  type ViewfinderGeometry,
} from '../../src/index.js';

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
export class ProPanelTestHarness implements SkinAdapter {
  readonly manifest: SkinManifest = {
    id: 'test-harness-pro',
    name: 'Test Harness B (Pro Separate Controls)',
    version: '0.1.0-test',
    bridgeApiVersion: BRIDGE_API_VERSION,
    supportedOrientations: ['landscape', 'portrait'],
    viewfinder: {
      regionId: 'pro-evf',
      aspectHandling: 'shared-geometry',
      supportsHistogram: true,
      supportsHorizon: true,
    },
    requiredBindings: ['shutter:separate-af', 'focus:touch', 'menu:panel'],
    optionalControls: ['iso', 'exposureTime', 'aeLock', 'afLock', 'histogram'],
    menuStrategy: 'panel',
    focusBracketStyle: 'full-box',
    presentation: {
      animations: 'minimal',
      feedbackPreferences: { shutterSound: true, buttonClicks: false, haptics: true },
    },
  };

  private ctx: SkinContext | null = null;
  snapshotUpdates = 0;
  receivedFrames: ViewfinderFramePacket[] = [];
  lastGeometry: ViewfinderGeometry | null = null;
  lastBrackets: ViewfinderFocusBracket[] = [];
  capturedOutcomes: BridgeCaptureOutcome[] = [];
  mounted = false;

  mount(ctx: SkinContext): void {
    this.ctx = ctx;
    this.mounted = true;
    // Intentionally does NOT store unsubscribe functions manually—SkinHost must clean them up on unmount!
    ctx.subscribe((snap: BridgeSnapshot) => {
      this.snapshotUpdates++;
      this.lastBrackets = snap.viewfinder.focusBrackets;
    });
    ctx.on('shutter:captured', (outcome) => {
      this.capturedOutcomes.push(outcome);
    });
    ctx.attachViewfinder({
      id: 'pro-evf',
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
    this.ctx = null;
  }

  async touchFocus(x: number, y: number) {
    if (!this.ctx) throw new Error('Pro harness not mounted');
    return this.ctx.dispatch({ type: 'touchFocus', x, y });
  }

  async directCapture() {
    if (!this.ctx) throw new Error('Pro harness not mounted');
    return this.ctx.dispatch<BridgeCaptureOutcome>({ type: 'capturePhoto' });
  }

  async selectMenuItem(itemId: string, value: string | number | boolean) {
    if (!this.ctx) throw new Error('Pro harness not mounted');
    return this.ctx.dispatch({ type: 'menuSelect', itemId, value });
  }
}
