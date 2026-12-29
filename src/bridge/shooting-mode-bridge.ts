import { CameraEngineError, type CameraProfileId } from '../types.js';
import type { ShootingModeDefinition, ShootingModeId, ShootingModeState } from './types.js';

export const SHOOTING_MODE_REGISTRY: readonly ShootingModeDefinition[] = [
  {
    id: 'auto',
    label: 'Auto',
    defaultProfileId: 'classic-ccd',
    allowedControls: ['zoom', 'flashMode', 'timer', 'resolution'],
    hardwareIntent: { exposureMode: 'continuous', whiteBalanceMode: 'continuous', focusMode: 'continuous' },
    isDigitalApproximation: false,
  },
  {
    id: 'program',
    label: 'Program (P)',
    defaultProfileId: 'classic-ccd',
    allowedControls: ['zoom', 'flashMode', 'exposureCompensation', 'iso', 'whiteBalanceMode', 'focusZoneMode', 'profile'],
    hardwareIntent: { exposureMode: 'continuous', focusMode: 'continuous' },
    isDigitalApproximation: false,
  },
  {
    id: 'manual',
    label: 'Manual (M)',
    defaultProfileId: 'neutral-digital',
    allowedControls: ['zoom', 'flashMode', 'iso', 'exposureTime', 'whiteBalanceMode', 'colorTemperature', 'focusMode', 'focusDistance', 'profile'],
    hardwareIntent: { exposureMode: 'manual' },
    approximationNote: 'Manual ISO/shutter/focus availability depends on active camera hardware capabilities.',
    isDigitalApproximation: false,
  },
  {
    id: 'portrait',
    label: 'Portrait',
    defaultProfileId: 'soft-glamour-portrait',
    allowedControls: ['zoom', 'flashMode', 'exposureCompensation', 'timer', 'focusZoneMode'],
    hardwareIntent: { exposureMode: 'continuous', focusMode: 'continuous' },
    approximationNote: 'Uses soft-glamour CCD skin-protected development; does not simulate optical shallow depth-of-field.',
    isDigitalApproximation: true,
  },
  {
    id: 'landscape',
    label: 'Landscape',
    defaultProfileId: 'rich-daylight',
    allowedControls: ['zoom', 'exposureCompensation', 'resolution', 'focusZoneMode'],
    hardwareIntent: { exposureMode: 'continuous', focusMode: 'continuous' },
    approximationNote: 'Uses rich-daylight CCD tone/color curve; does not force hardware infinity focus unless supported.',
    isDigitalApproximation: true,
  },
  {
    id: 'night',
    label: 'Night',
    defaultProfileId: 'cool-night',
    allowedControls: ['zoom', 'flashMode', 'exposureCompensation', 'iso', 'exposureTime', 'timer'],
    hardwareIntent: { exposureMode: 'continuous' },
    approximationNote: 'Digital cool-night aesthetic approximation; does not perform multi-frame computational HDR.',
    isDigitalApproximation: true,
  },
  {
    id: 'macro',
    label: 'Macro',
    defaultProfileId: 'early-2000s-compact',
    allowedControls: ['zoom', 'flashMode', 'exposureCompensation', 'focusMode', 'focusDistance', 'focusZoneMode'],
    hardwareIntent: { focusMode: 'single-shot' },
    approximationNote: 'Requests close/single-shot focus where available; does not engage an unsupported optical macro lens.',
    isDigitalApproximation: true,
  },
  {
    id: 'sports',
    label: 'Sports',
    defaultProfileId: 'neutral-digital',
    allowedControls: ['zoom', 'exposureCompensation', 'burst', 'focusZoneMode'],
    hardwareIntent: { exposureMode: 'continuous', focusMode: 'continuous' },
    approximationNote: 'Prefers burst capture and continuous AF; shutter speed depends on hardware support.',
    isDigitalApproximation: true,
    preferBurst: true,
  },
  {
    id: 'monochrome',
    label: 'Monochrome',
    defaultProfileId: 'monochrome',
    allowedControls: ['zoom', 'flashMode', 'exposureCompensation', 'contrast', 'grain'],
    hardwareIntent: { exposureMode: 'continuous' },
    approximationNote: 'Digital monochrome CCD development.',
    isDigitalApproximation: true,
  },
  {
    id: 'video',
    label: 'Video',
    defaultProfileId: 'classic-ccd',
    allowedControls: ['zoom', 'torch', 'exposureCompensation', 'videoMode', 'videoMimeType'],
    hardwareIntent: { exposureMode: 'continuous', focusMode: 'continuous' },
    isDigitalApproximation: false,
  },
  {
    id: 'custom',
    label: 'Custom',
    defaultProfileId: 'custom',
    allowedControls: ['*'],
    hardwareIntent: {},
    isDigitalApproximation: true,
  },
];

const MODE_MAP = new Map<ShootingModeId, ShootingModeDefinition>(
  SHOOTING_MODE_REGISTRY.map((m) => [m.id, m]),
);

/**
 * Module 7: Shooting Mode Bridge
 *
 * Data-driven shooting mode registry. Mode changes apply transactionally
 * without reopening the camera stream.
 */
export class ShootingModeBridge {
  private readonly deps: {
    applyProfile: (profileId: CameraProfileId) => void;
    applyHardwareIntent: (patch: ShootingModeDefinition['hardwareIntent']) => Promise<void>;
    onChange: (state: ShootingModeState) => void;
  };

  private activeMode: ShootingModeId = 'auto';
  private userOverrides: Record<string, unknown> = {};

  constructor(deps: {
    applyProfile: (profileId: CameraProfileId) => void;
    applyHardwareIntent: (patch: ShootingModeDefinition['hardwareIntent']) => Promise<void>;
    onChange: (state: ShootingModeState) => void;
  }) {
    this.deps = deps;
  }

  getState(): ShootingModeState {
    return {
      activeMode: this.activeMode,
      availableModes: SHOOTING_MODE_REGISTRY.map((m) => ({ ...m })),
      userOverrides: { ...this.userOverrides },
    };
  }

  getDefinition(modeId: ShootingModeId = this.activeMode): ShootingModeDefinition {
    const def = MODE_MAP.get(modeId);
    if (!def) {
      throw new CameraEngineError('INVALID_PARAMS', `Unknown shooting mode "${String(modeId)}"`);
    }
    return def;
  }

  async setMode(modeId: ShootingModeId, preserveProfileOverride = false): Promise<ShootingModeState> {
    const def = this.getDefinition(modeId);
    this.activeMode = modeId;
    if (!preserveProfileOverride) {
      this.deps.applyProfile(def.defaultProfileId);
    }
    if (Object.keys(def.hardwareIntent).length > 0) {
      await this.deps.applyHardwareIntent(def.hardwareIntent).catch(() => {
        // Non-fatal if camera isn't open yet or hardware doesn't support a hint
      });
    }
    this.notify();
    return this.getState();
  }

  recordOverride(key: string, value: unknown): void {
    this.userOverrides[key] = value;
    this.notify();
  }

  clearOverrides(): void {
    this.userOverrides = {};
    this.notify();
  }

  private notify(): void {
    this.deps.onChange(this.getState());
  }
}
