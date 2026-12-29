import { CameraEngineError, type CameraProfileId, type ImagingConfig } from '../types.js';
import type { EngineAdapter } from './engine-adapter.js';
import type {
  DevelopmentParamDescriptor,
  DevelopmentState,
  SavedCustomProfile,
} from './types.js';

export const DEVELOPMENT_PARAMETERS: readonly DevelopmentParamDescriptor[] = [
  { key: 'exposureEv', label: 'Exposure Bias', group: 'tone', min: -3, max: 3, step: 0.1, defaultValue: 0, unit: 'EV' },
  { key: 'contrast', label: 'Contrast', group: 'tone', min: 0.5, max: 1.8, step: 0.05, defaultValue: 1 },
  { key: 'tone.highlights', label: 'Highlights', group: 'tone', min: -1, max: 1, step: 0.05, defaultValue: 0 },
  { key: 'tone.shadows', label: 'Shadows', group: 'tone', min: -1, max: 1, step: 0.05, defaultValue: 0 },
  { key: 'tone.blacks', label: 'Blacks', group: 'tone', min: -1, max: 1, step: 0.05, defaultValue: 0 },
  { key: 'tone.whites', label: 'Whites', group: 'tone', min: -1, max: 1, step: 0.05, defaultValue: 0 },
  { key: 'tone.highlightShoulder', label: 'Highlight Shoulder', group: 'tone', min: 0, max: 1, step: 0.05, defaultValue: 0.4 },
  { key: 'tone.shadowToe', label: 'Shadow Toe', group: 'tone', min: 0, max: 1, step: 0.05, defaultValue: 0.15 },
  { key: 'tone.ldrRollOff', label: 'LDR Roll-Off', group: 'tone', min: 0, max: 1, step: 0.05, defaultValue: 0.35 },
  { key: 'whiteBalance.temperature', label: 'WB Temperature', group: 'whiteBalance', min: -1, max: 1, step: 0.05, defaultValue: 0 },
  { key: 'whiteBalance.tint', label: 'WB Tint', group: 'whiteBalance', min: -1, max: 1, step: 0.05, defaultValue: 0 },
  { key: 'color.saturation', label: 'Saturation', group: 'color', min: 0, max: 2, step: 0.05, defaultValue: 1 },
  { key: 'color.vibrance', label: 'Vibrance', group: 'color', min: -1, max: 1, step: 0.05, defaultValue: 0 },
  { key: 'color.skinProtect', label: 'Skin Protection', group: 'color', min: 0, max: 1, step: 0.05, defaultValue: 0.5 },
  { key: 'color.skyBlueBoost', label: 'Sky Cyan/Blue', group: 'color', min: -0.5, max: 1, step: 0.05, defaultValue: 0 },
  { key: 'color.redDepth', label: 'Red Depth', group: 'color', min: -0.5, max: 1, step: 0.05, defaultValue: 0 },
  { key: 'bloom.threshold', label: 'Bloom Threshold', group: 'optics', min: 0.5, max: 1, step: 0.02, defaultValue: 0.85 },
  { key: 'bloom.strength', label: 'Bloom Strength', group: 'optics', min: 0, max: 1, step: 0.05, defaultValue: 0.2 },
  { key: 'bloom.radius', label: 'Bloom Radius', group: 'optics', min: 1, max: 24, step: 1, defaultValue: 8, unit: 'px' },
  { key: 'halation.strength', label: 'Halation Strength', group: 'optics', min: 0, max: 1, step: 0.05, defaultValue: 0.1 },
  { key: 'halation.radius', label: 'Halation Radius', group: 'optics', min: 1, max: 20, step: 1, defaultValue: 6, unit: 'px' },
  { key: 'diffusion.strength', label: 'Diffusion Strength', group: 'optics', min: 0, max: 1, step: 0.05, defaultValue: 0.1 },
  { key: 'diffusion.radius', label: 'Diffusion Radius', group: 'optics', min: 1, max: 16, step: 1, defaultValue: 4, unit: 'px' },
  { key: 'sharpen.amount', label: 'Sharpen Amount', group: 'optics', min: 0, max: 2, step: 0.05, defaultValue: 0.4 },
  { key: 'sharpen.radius', label: 'Sharpen Radius', group: 'optics', min: 0.5, max: 4, step: 0.1, defaultValue: 1.2, unit: 'px' },
  { key: 'sharpen.threshold', label: 'Sharpen Threshold', group: 'optics', min: 0, max: 0.2, step: 0.01, defaultValue: 0.02 },
  { key: 'lens.distortionK1', label: 'Barrel/Pincushion', group: 'optics', min: -0.3, max: 0.3, step: 0.01, defaultValue: 0 },
  { key: 'lens.chromaticAberration', label: 'Chromatic Aberration', group: 'optics', min: 0, max: 4, step: 0.1, defaultValue: 0.4, unit: 'px' },
  { key: 'lens.vignetteStrength', label: 'Vignette Strength', group: 'optics', min: 0, max: 1, step: 0.05, defaultValue: 0.25 },
  { key: 'lens.vignetteSoftness', label: 'Vignette Softness', group: 'optics', min: 0.1, max: 1, step: 0.05, defaultValue: 0.5 },
  { key: 'opticalSoftness', label: 'Optical Softness', group: 'optics', min: 0, max: 1, step: 0.05, defaultValue: 0.1 },
  { key: 'flashLook', label: 'Direct Flash Look', group: 'optics', min: 0, max: 1, step: 0.05, defaultValue: 0 },
  { key: 'smear.strength', label: 'CCD Vertical Smear', group: 'optics', min: 0, max: 1, step: 0.05, defaultValue: 0 },
  { key: 'noise.amount', label: 'Grain Amount', group: 'grain', min: 0, max: 1, step: 0.05, defaultValue: 0.15 },
  { key: 'noise.chroma', label: 'Chroma Noise', group: 'grain', min: 0, max: 1, step: 0.05, defaultValue: 0.3 },
  { key: 'noise.readNoise', label: 'Read Noise', group: 'grain', min: 0, max: 1, step: 0.05, defaultValue: 0.1 },
  { key: 'noise.fixedPatternNoise', label: 'Fixed Pattern Noise', group: 'grain', min: 0, max: 1, step: 0.05, defaultValue: 0.05 },
];

function cloneConfig(config: ImagingConfig): ImagingConfig {
  return JSON.parse(JSON.stringify(config)) as ImagingConfig;
}

function getNestedNumber(config: ImagingConfig, path: string): number | undefined {
  const parts = path.split('.');
  let cur: unknown = config;
  for (const part of parts) {
    if (cur && typeof cur === 'object' && part in (cur as Record<string, unknown>)) {
      cur = (cur as Record<string, unknown>)[part];
    } else {
      return undefined;
    }
  }
  return typeof cur === 'number' ? cur : undefined;
}

function buildNestedPatch(path: string, value: number): Partial<ImagingConfig> {
  const parts = path.split('.');
  const k0 = parts[0] ?? '';
  const k1 = parts[1];
  if (!k1) {
    return { [k0]: value } as Partial<ImagingConfig>;
  }
  return {
    [k0]: { [k1]: value },
  } as unknown as Partial<ImagingConfig>;
}

const NEUTRAL_BYPASS_PATCH: Partial<ImagingConfig> = {
  colorMatrix: [1, 0, 0, 0, 1, 0, 0, 0, 1],
  exposureEv: 0,
  contrast: 1,
  whiteBalance: { temperature: 0, tint: 0 },
  color: {
    saturation: 1,
    vibrance: 0,
    skinProtect: 0,
    skyBlueBoost: 0,
    redDepth: 0,
  },
  tone: {
    highlights: 0,
    shadows: 0,
    blacks: 0,
    whites: 0,
    highlightShoulder: 0,
    shadowToe: 0,
    ldrRollOff: 0,
  },
  bloom: { threshold: 1, strength: 0, radius: 1 },
  halation: { strength: 0, radius: 1 },
  diffusion: { strength: 0, radius: 1 },
  sharpen: { amount: 0, radius: 1, threshold: 0 },
  lens: {
    distortionK1: 0,
    chromaticAberration: 0,
    vignetteStrength: 0,
    vignetteSoftness: 0.5,
  },
  noise: { amount: 0, chroma: 0, readNoise: 0, fixedPatternNoise: 0 },
  smear: { strength: 0 },
  opticalSoftness: 0,
  flashLook: 0,
};

/**
 * Module 8: CCD Development Bridge
 *
 * Exposes all 10 aesthetic CCD profiles, every V0.3.1 ImagingConfig parameter,
 * neutral bypass compare mode, and custom profile save/load/duplicate.
 */
export class DevelopmentBridge {
  private readonly adapter: EngineAdapter;
  private readonly onChange: () => void;
  private customProfiles: SavedCustomProfile[] = [];
  private activeCustomProfileId: string | null = null;
  private neutralBypass = false;
  private preBypassConfig: ImagingConfig | null = null;
  private paramOverrides: Record<string, number> = {};
  private customCounter = 0;

  constructor(adapter: EngineAdapter, onChange: () => void) {
    this.adapter = adapter;
    this.onChange = onChange;
  }

  getState(): DevelopmentState {
    const activeProfile = this.adapter.getActiveProfile();
    return {
      activeProfileId: activeProfile.id,
      activeCustomProfileId: this.activeCustomProfileId,
      calibrationStatus: activeProfile.calibrationStatus,
      inputProvenance: 'cmos-browser-processed',
      neutralBypass: this.neutralBypass,
      config: cloneConfig(this.adapter.getImagingConfig()),
      profiles: this.adapter.listProfiles(),
      customProfiles: this.customProfiles.map((p) => ({
        ...p,
        config: cloneConfig(p.config),
      })),
      parameters: DEVELOPMENT_PARAMETERS.map((d) => ({ ...d })),
    };
  }

  setProfile(profileId: CameraProfileId): DevelopmentState {
    this.neutralBypass = false;
    this.preBypassConfig = null;
    this.activeCustomProfileId = null;
    this.paramOverrides = {};
    this.adapter.setProfile(profileId);
    this.onChange();
    return this.getState();
  }

  setParameter(key: string, value: number): DevelopmentState {
    const desc = DEVELOPMENT_PARAMETERS.find((d) => d.key === key);
    if (!desc) {
      throw new CameraEngineError('INVALID_PARAMS', `Unknown development parameter: ${key}`);
    }
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new CameraEngineError('INVALID_PARAMS', `Invalid value for development parameter ${key}: ${String(value)}`);
    }
    const clamped = Math.max(desc.min, Math.min(desc.max, value));
    if (this.neutralBypass) {
      this.neutralBypass = false;
      if (this.preBypassConfig) {
        this.adapter.setImagingConfig(this.preBypassConfig);
        this.preBypassConfig = null;
      }
    }
    const patch = buildNestedPatch(key, clamped);

    this.paramOverrides[key] = clamped;
    this.adapter.setImagingConfig(patch);
    this.onChange();
    return this.getState();
  }

  resetParameter(key: string): DevelopmentState {
    const desc = DEVELOPMENT_PARAMETERS.find((d) => d.key === key);
    if (!desc) {
      throw new Error(`Unknown development parameter: ${key}`);
    }
    const profile = this.adapter.getActiveProfile();
    const profileValue = getNestedNumber(profile.imaging as ImagingConfig, key) ?? desc.defaultValue;
    return this.setParameter(key, profileValue);
  }

  setNeutralBypass(enabled: boolean): DevelopmentState {
    if (enabled === this.neutralBypass) return this.getState();
    if (enabled) {
      this.preBypassConfig = cloneConfig(this.adapter.getImagingConfig());
      this.neutralBypass = true;
      this.adapter.setImagingConfig(NEUTRAL_BYPASS_PATCH);
    } else {
      this.neutralBypass = false;
      if (this.preBypassConfig) {
        this.adapter.setImagingConfig(this.preBypassConfig);
        this.preBypassConfig = null;
      }
    }
    this.onChange();
    return this.getState();
  }

  saveCustomProfile(name: string): SavedCustomProfile {
    const trimmed = name.trim();
    if (!trimmed) {
      throw new Error('Custom profile name must be non-empty');
    }
    const baseProfileId = this.adapter.getActiveProfile().id;
    const sourceConfig = this.neutralBypass && this.preBypassConfig
      ? cloneConfig(this.preBypassConfig)
      : cloneConfig(this.adapter.getImagingConfig());
    const saved: SavedCustomProfile = {
      id: `custom-${++this.customCounter}-${Date.now()}`,
      name: trimmed,
      baseProfileId,
      config: sourceConfig,
      createdAtIso: new Date().toISOString(),
    };
    this.customProfiles.push(saved);
    this.activeCustomProfileId = saved.id;
    this.onChange();
    return { ...saved, config: cloneConfig(saved.config) };
  }

  loadCustomProfile(customProfileId: string): DevelopmentState {
    const found = this.customProfiles.find((p) => p.id === customProfileId);
    if (!found) {
      throw new Error(`Custom profile not found: ${customProfileId}`);
    }
    this.neutralBypass = false;
    this.preBypassConfig = null;
    this.activeCustomProfileId = found.id;
    this.adapter.setProfile(found.baseProfileId, cloneConfig(found.config));
    this.onChange();
    return this.getState();
  }

  getPersistedOverrides(): Record<string, number> {
    return { ...this.paramOverrides };
  }

  restorePersistedState(
    customProfiles: SavedCustomProfile[],
    activeCustomProfileId: string | null,
    developmentParams: Record<string, number>,
  ): void {
    this.customProfiles = customProfiles
      .filter((p) => p && typeof p.id === 'string' && typeof p.name === 'string' && p.config && typeof p.config === 'object')
      .map((p) => ({ ...p, config: cloneConfig(p.config) }));
    if (activeCustomProfileId && this.customProfiles.some((p) => p.id === activeCustomProfileId)) {
      this.loadCustomProfile(activeCustomProfileId);
    } else {
      this.activeCustomProfileId = null;
    }
    this.paramOverrides = {};
    for (const [k, v] of Object.entries(developmentParams ?? {})) {
      if (typeof v === 'number' && Number.isFinite(v) && DEVELOPMENT_PARAMETERS.some((d) => d.key === k)) {
        this.setParameter(k, v);
      }
    }
  }

  duplicateCustomProfile(customProfileId: string, newName: string): SavedCustomProfile {
    const found = this.customProfiles.find((p) => p.id === customProfileId);
    if (!found) {
      throw new Error(`Custom profile not found: ${customProfileId}`);
    }
    const trimmed = newName.trim();
    if (!trimmed) {
      throw new Error('Duplicated profile name must be non-empty');
    }
    const copy: SavedCustomProfile = {
      id: `custom-${++this.customCounter}-${Date.now()}`,
      name: trimmed,
      baseProfileId: found.baseProfileId,
      config: cloneConfig(found.config),
      createdAtIso: new Date().toISOString(),
    };
    this.customProfiles.push(copy);
    this.onChange();
    return { ...copy, config: cloneConfig(copy.config) };
  }
}
