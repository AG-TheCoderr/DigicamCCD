import type {
  AspectRatioPreset,
  CameraProfileId,
  EncodeFormat,
  FocusZoneMode,
  ResolutionPresetId,
} from '../types.js';
import {
  SETTINGS_SCHEMA_VERSION,
  type DpadDirection,
  type MenuCategoryId,
  type MenuItem,
  type MenuNavigationState,
  type PersistedSettingsV2,
  type SavedCustomProfile,
  type SettingsStorageAdapter,
  type ShootingModeId,
  type ViewfinderGridMode,
  type ViewfinderPreviewMode,
} from './types.js';

export const SETTINGS_STORAGE_KEY = 'bridge01.camera.settings.v1';

export const DEFAULT_PERSISTED_SETTINGS: PersistedSettingsV2 = {
  schemaVersion: SETTINGS_SCHEMA_VERSION,
  shootingMode: 'auto',
  profileId: 'classic-ccd',
  activeCustomProfileId: null,
  customProfiles: [],
  developmentParams: {},
  outputResolution: { preset: '2mp', aspectRatio: '4:3' },
  stillFormat: 'jpeg',
  jpegQuality: 0.92,
  focusZoneMode: 'grid-3x3',
  gridMode: 'off',
  showHorizon: false,
  showHistogram: false,
  mirrorFrontPreview: true,
  mirrorFrontOutput: false,
  previewMode: 'unprocessed',
  feedbackMuted: false,
  reducedMotion: false,
  hapticsEnabled: true,
  timerSeconds: 0,
  burstCount: 3,
};

const MENU_CATEGORIES: readonly MenuCategoryId[] = [
  'shooting',
  'focus',
  'flash',
  'resolution',
  'quality',
  'profile',
  'processing',
  'video',
  'timer',
  'burst',
  'gallery',
  'general',
];

export class MemorySettingsStorage implements SettingsStorageAdapter {
  private readonly store = new Map<string, string>();
  getItem(key: string): string | null {
    return this.store.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.store.set(key, value);
  }
  removeItem(key: string): void {
    this.store.delete(key);
  }
}

export interface MenuBridgeHooks {
  getSettingsSnapshot: () => PersistedSettingsV2;
  applySettings: (settings: PersistedSettingsV2) => Promise<void> | void;
  getDynamicState: () => {
    playbackActive: boolean;
    flashSupported: boolean;
    flashMode: string;
    videoMode: string;
    videoMimeType: string;
    supportedVideoMimeTypes: string[];
    profiles: Array<{ id: CameraProfileId; name: string }>;
    neutralBypass: boolean;
    galleryCount: number;
  };
  onMenuAction: (itemId: string, value?: string | number | boolean) => Promise<void> | void;
  onPlaybackNavigate: (direction: 1 | -1) => Promise<void> | void;
  onPlaybackClose: () => void;
  onChange: (state: MenuNavigationState) => void;
}

function isValidPreset(v: unknown): v is ResolutionPresetId {
  return (
    v === 'qvga' ||
    v === 'vga' ||
    v === '0.5mp' ||
    v === '1mp' ||
    v === '2mp' ||
    v === '4mp' ||
    v === '5mp' ||
    v === '8mp' ||
    v === 'native'
  );
}

function isValidAspect(v: unknown): v is AspectRatioPreset {
  return v === '4:3' || v === '3:2' || v === '16:9' || v === '1:1' || v === 'native';
}

function sanitizePersistedSettings(raw: unknown): PersistedSettingsV2 {
  const base: PersistedSettingsV2 = {
    ...DEFAULT_PERSISTED_SETTINGS,
    customProfiles: [],
    developmentParams: {},
    outputResolution: { ...DEFAULT_PERSISTED_SETTINGS.outputResolution },
  };
  if (!raw || typeof raw !== 'object') return base;
  const obj = raw as Record<string, unknown>;

  if (typeof obj.shootingMode === 'string') base.shootingMode = obj.shootingMode as ShootingModeId;
  if (typeof obj.profileId === 'string') base.profileId = obj.profileId as CameraProfileId;
  if (obj.outputResolution && typeof obj.outputResolution === 'object') {
    const res = obj.outputResolution as Record<string, unknown>;
    if (isValidPreset(res.preset)) base.outputResolution.preset = res.preset;
    if (isValidAspect(res.aspectRatio)) base.outputResolution.aspectRatio = res.aspectRatio;
  }
  if (obj.stillFormat === 'jpeg' || obj.stillFormat === 'png') {
    base.stillFormat = obj.stillFormat as EncodeFormat;
  }
  if (typeof obj.jpegQuality === 'number' && Number.isFinite(obj.jpegQuality)) {
    base.jpegQuality = Math.max(0.1, Math.min(1, obj.jpegQuality));
  }
  if (
    obj.focusZoneMode === 'grid-3x3' ||
    obj.focusZoneMode === 'grid-5x3' ||
    obj.focusZoneMode === 'center-weighted' ||
    obj.focusZoneMode === 'spot'
  ) {
    base.focusZoneMode = obj.focusZoneMode as FocusZoneMode;
  }
  if (
    obj.gridMode === 'off' ||
    obj.gridMode === 'rule-of-thirds' ||
    obj.gridMode === 'golden' ||
    obj.gridMode === 'crosshair'
  ) {
    base.gridMode = obj.gridMode as ViewfinderGridMode;
  }
  if (typeof obj.showHorizon === 'boolean') base.showHorizon = obj.showHorizon;
  if (typeof obj.showHistogram === 'boolean') base.showHistogram = obj.showHistogram;
  if (typeof obj.mirrorFrontPreview === 'boolean') base.mirrorFrontPreview = obj.mirrorFrontPreview;
  if (typeof obj.mirrorFrontOutput === 'boolean') base.mirrorFrontOutput = obj.mirrorFrontOutput;
  if (typeof obj.activeCustomProfileId === 'string' || obj.activeCustomProfileId === null) {
    base.activeCustomProfileId = obj.activeCustomProfileId;
  }
  if (Array.isArray(obj.customProfiles)) {
    base.customProfiles = (obj.customProfiles as SavedCustomProfile[]).filter(
      (p) => p && typeof p.id === 'string' && typeof p.name === 'string' && p.config && typeof p.config === 'object',
    );
  }
  if (obj.developmentParams && typeof obj.developmentParams === 'object' && !Array.isArray(obj.developmentParams)) {
    const cleanParams: Record<string, number> = {};
    for (const [k, v] of Object.entries(obj.developmentParams as Record<string, unknown>)) {
      if (typeof v === 'number' && Number.isFinite(v)) cleanParams[k] = v;
    }
    base.developmentParams = cleanParams;
  }
  if (obj.previewMode === 'unprocessed' || obj.previewMode === 'ccd-approx') {
    base.previewMode = obj.previewMode as ViewfinderPreviewMode;
  }
  if (typeof obj.feedbackMuted === 'boolean') base.feedbackMuted = obj.feedbackMuted;
  if (typeof obj.reducedMotion === 'boolean') base.reducedMotion = obj.reducedMotion;
  if (typeof obj.hapticsEnabled === 'boolean') base.hapticsEnabled = obj.hapticsEnabled;
  if (typeof obj.timerSeconds === 'number' && Number.isFinite(obj.timerSeconds)) {
    base.timerSeconds = Math.max(0, Math.min(30, Math.round(obj.timerSeconds)));
  }
  if (typeof obj.burstCount === 'number' && Number.isFinite(obj.burstCount)) {
    base.burstCount = Math.max(2, Math.min(20, Math.round(obj.burstCount)));
  }
  base.schemaVersion = SETTINGS_SCHEMA_VERSION;
  return base;
}

/**
 * Module 11: Menu & Settings Bridge
 *
 * Provides a semantic, skin-agnostic menu tree across all 12 categories,
 * D-pad + touch navigation (adapting cleanly when playback is active),
 * schema-versioned local settings persistence with corruption recovery,
 * and reset-to-defaults that never deletes gallery media.
 */
export class MenuBridge {
  private readonly storage: SettingsStorageAdapter;
  private readonly hooks: MenuBridgeHooks;
  private open = false;
  private activeCategory: MenuCategoryId = 'shooting';
  private focusedIndex = 0;
  private breadcrumb: string[] = [];

  constructor(storage: SettingsStorageAdapter | undefined, hooks: MenuBridgeHooks) {
    this.storage =
      storage ??
      (typeof localStorage !== 'undefined'
        ? localStorage
        : new MemorySettingsStorage());
    this.hooks = hooks;
  }

  getState(): MenuNavigationState {
    const items = this.buildItemsForCategory(this.activeCategory);
    const clampedIndex = items.length > 0 ? Math.max(0, Math.min(items.length - 1, this.focusedIndex)) : 0;
    return {
      open: this.open,
      activeCategory: this.activeCategory,
      focusedIndex: clampedIndex,
      breadcrumb: [...this.breadcrumb],
      items,
    };
  }

  getAllMenuItems(): MenuItem[] {
    const all: MenuItem[] = [];
    for (const cat of MENU_CATEGORIES) {
      all.push(...this.buildItemsForCategory(cat));
    }
    return all;
  }

  openMenu(category?: MenuCategoryId): MenuNavigationState {
    this.open = true;
    if (category) {
      this.activeCategory = category;
    }
    this.focusedIndex = 0;
    this.breadcrumb = [this.activeCategory];
    const state = this.getState();
    this.hooks.onChange(state);
    return state;
  }

  closeMenu(): MenuNavigationState {
    this.open = false;
    this.breadcrumb = [];
    const state = this.getState();
    this.hooks.onChange(state);
    return state;
  }

  async navigate(direction: DpadDirection): Promise<MenuNavigationState> {
    const dyn = this.hooks.getDynamicState();
    // When menu is closed and playback is active, D-pad left/right steps photos and back exits playback
    if (!this.open && dyn.playbackActive) {
      if (direction === 'left') {
        await this.hooks.onPlaybackNavigate(-1);
      } else if (direction === 'right') {
        await this.hooks.onPlaybackNavigate(1);
      } else if (direction === 'back') {
        this.hooks.onPlaybackClose();
      }
      return this.getState();
    }

    if (!this.open) {
      if (direction === 'confirm') {
        return this.openMenu(this.activeCategory);
      }
      return this.getState();
    }

    const items = this.buildItemsForCategory(this.activeCategory);
    if (direction === 'back') {
      return this.closeMenu();
    }

    if (direction === 'up') {
      if (items.length > 0) {
        this.focusedIndex = (this.focusedIndex - 1 + items.length) % items.length;
      }
    } else if (direction === 'down') {
      if (items.length > 0) {
        this.focusedIndex = (this.focusedIndex + 1) % items.length;
      }
    } else if (direction === 'left' || direction === 'right') {
      const focused = items[this.focusedIndex];
      if (focused && focused.enabled && focused.controlType === 'choice' && focused.choices && focused.choices.length > 0) {
        const curIdx = focused.choices.findIndex((c) => c.value === focused.value);
        const step = direction === 'right' ? 1 : -1;
        const nextIdx = ((curIdx >= 0 ? curIdx : 0) + step + focused.choices.length) % focused.choices.length;
        const nextChoice = focused.choices[nextIdx];
        if (nextChoice) await this.select(focused.id, nextChoice.value);
        return this.getState();
      } else if (focused && focused.enabled && focused.controlType === 'range' && focused.range && typeof focused.value === 'number') {
        const step = direction === 'right' ? focused.range.step : -focused.range.step;
        const nextVal = Number(
          Math.max(focused.range.min, Math.min(focused.range.max, focused.value + step)).toFixed(4),
        );
        await this.select(focused.id, nextVal);
        return this.getState();
      } else {
        // Cycle menu category
        const catIdx = MENU_CATEGORIES.indexOf(this.activeCategory);
        const nextCat =
          MENU_CATEGORIES[(catIdx + (direction === 'right' ? 1 : -1) + MENU_CATEGORIES.length) % MENU_CATEGORIES.length] ?? 'shooting';
        this.activeCategory = nextCat;
        this.focusedIndex = 0;
        this.breadcrumb = [nextCat];
      }
    } else if (direction === 'confirm') {
      const focused = items[this.focusedIndex];
      if (focused && focused.enabled) {
        if (focused.controlType === 'toggle' && typeof focused.value === 'boolean') {
          await this.select(focused.id, !focused.value);
          return this.getState();
        } else if (focused.controlType === 'choice' && focused.choices && focused.choices.length > 0) {
          const curIdx = focused.choices.findIndex((c) => c.value === focused.value);
          const nextIdx = ((curIdx >= 0 ? curIdx : 0) + 1) % focused.choices.length;
          const nextChoice = focused.choices[nextIdx];
        if (nextChoice) await this.select(focused.id, nextChoice.value);
          return this.getState();
        } else if (focused.controlType === 'action') {
          await this.select(focused.id);
          return this.getState();
        }
      }
    }

    const state = this.getState();
    this.hooks.onChange(state);
    return state;
  }

  async select(itemId: string, value?: string | number | boolean): Promise<MenuNavigationState> {
    await this.hooks.onMenuAction(itemId, value);
    this.saveSettings();
    const state = this.getState();
    this.hooks.onChange(state);
    return state;
  }

  loadSettings(): { settings: PersistedSettingsV2; recoveredFromCorruption: boolean } {
    try {
      const raw = this.storage.getItem(SETTINGS_STORAGE_KEY);
      if (!raw) {
        return {
          settings: {
            ...DEFAULT_PERSISTED_SETTINGS,
            outputResolution: { ...DEFAULT_PERSISTED_SETTINGS.outputResolution },
          },
          recoveredFromCorruption: false,
        };
      }
      const parsed = JSON.parse(raw) as unknown;
      if (!parsed || typeof parsed !== 'object') {
        throw new Error('Settings payload is not an object');
      }
      return { settings: sanitizePersistedSettings(parsed), recoveredFromCorruption: false };
    } catch {
      const fallback: PersistedSettingsV2 = {
        ...DEFAULT_PERSISTED_SETTINGS,
        outputResolution: { ...DEFAULT_PERSISTED_SETTINGS.outputResolution },
      };
      try {
        this.storage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(fallback));
      } catch {
        // Ignore storage write errors during recovery
      }
      return { settings: fallback, recoveredFromCorruption: true };
    }
  }

  saveSettings(): void {
    try {
      const snap = this.hooks.getSettingsSnapshot();
      this.storage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(snap));
    } catch {
      // Non-fatal in private/quota-limited storage
    }
  }

  /**
   * Resets camera settings to defaults and persists them.
   * NEVER deletes or modifies gallery media.
   */
  async resetToDefaults(): Promise<PersistedSettingsV2> {
    const defaults: PersistedSettingsV2 = {
      ...DEFAULT_PERSISTED_SETTINGS,
      outputResolution: { ...DEFAULT_PERSISTED_SETTINGS.outputResolution },
    };
    await this.hooks.applySettings(defaults);
    try {
      this.storage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(defaults));
    } catch {
      // Ignore storage write error
    }
    this.hooks.onChange(this.getState());
    return defaults;
  }

  private buildItemsForCategory(category: MenuCategoryId): MenuItem[] {
    const s = this.hooks.getSettingsSnapshot();
    const dyn = this.hooks.getDynamicState();

    switch (category) {
      case 'shooting':
        return [
          {
            id: 'shooting.mode',
            category: 'shooting',
            label: 'Shooting Mode',
            iconKey: 'mode',
            value: s.shootingMode,
            controlType: 'choice',
            enabled: true,
            choices: [
              { value: 'auto', label: 'Auto' },
              { value: 'program', label: 'Program (P)' },
              { value: 'manual', label: 'Manual (M)' },
              { value: 'portrait', label: 'Portrait' },
              { value: 'landscape', label: 'Landscape' },
              { value: 'night', label: 'Night' },
              { value: 'macro', label: 'Macro' },
              { value: 'sports', label: 'Sports' },
              { value: 'monochrome', label: 'Monochrome' },
              { value: 'video', label: 'Video' },
              { value: 'custom', label: 'Custom' },
            ],
          },
        ];
      case 'focus':
        return [
          {
            id: 'focus.zoneMode',
            category: 'focus',
            label: 'AF Area',
            iconKey: 'focus-area',
            value: s.focusZoneMode,
            controlType: 'choice',
            enabled: true,
            choices: [
              { value: 'grid-3x3', label: 'Multi-AF 3x3' },
              { value: 'grid-5x3', label: 'Multi-AF 5x3' },
              { value: 'center-weighted', label: 'Center AF' },
              { value: 'spot', label: 'Spot AF' },
            ],
          },
        ];
      case 'flash':
        return [
          {
            id: 'flash.mode',
            category: 'flash',
            label: 'Flash',
            iconKey: 'flash',
            value: dyn.flashMode,
            controlType: 'choice',
            enabled: dyn.flashSupported,
            availabilityReason: dyn.flashSupported ? undefined : 'Hardware flash not supported on active camera',
            choices: [
              { value: 'auto', label: 'Auto' },
              { value: 'on', label: 'On' },
              { value: 'off', label: 'Off' },
            ],
          },
        ];
      case 'resolution':
        return [
          {
            id: 'resolution.preset',
            category: 'resolution',
            label: 'Image Size',
            iconKey: 'resolution',
            value: s.outputResolution.preset,
            controlType: 'choice',
            enabled: true,
            choices: [
              { value: 'qvga', label: 'QVGA' },
              { value: 'vga', label: 'VGA (0.3 MP)' },
              { value: '0.5mp', label: '0.5 MP' },
              { value: '1mp', label: '1 MP' },
              { value: '2mp', label: '2 MP (Default)' },
              { value: '4mp', label: '4 MP' },
              { value: '5mp', label: '5 MP' },
              { value: '8mp', label: '8 MP' },
              { value: 'native', label: 'Native' },
            ],
          },
          {
            id: 'resolution.aspectRatio',
            category: 'resolution',
            label: 'Aspect Ratio',
            iconKey: 'aspect',
            value: s.outputResolution.aspectRatio,
            controlType: 'choice',
            enabled: true,
            choices: [
              { value: '4:3', label: '4:3 (Digicam)' },
              { value: '3:2', label: '3:2' },
              { value: '16:9', label: '16:9' },
              { value: '1:1', label: '1:1' },
              { value: 'native', label: 'Native' },
            ],
          },
        ];
      case 'quality':
        return [
          {
            id: 'quality.format',
            category: 'quality',
            label: 'File Format',
            iconKey: 'format',
            value: s.stillFormat,
            controlType: 'choice',
            enabled: true,
            choices: [
              { value: 'jpeg', label: 'JPEG' },
              { value: 'png', label: 'PNG' },
            ],
          },
          {
            id: 'quality.jpegQuality',
            category: 'quality',
            label: 'JPEG Compression',
            iconKey: 'quality',
            value: s.jpegQuality,
            controlType: 'range',
            enabled: s.stillFormat === 'jpeg',
            range: { min: 0.5, max: 1, step: 0.05 },
          },
        ];
      case 'profile':
        return [
          {
            id: 'profile.active',
            category: 'profile',
            label: 'CCD Look Profile',
            iconKey: 'profile',
            value: s.profileId,
            controlType: 'choice',
            enabled: true,
            choices: dyn.profiles.map((p) => ({ value: p.id, label: p.name })),
          },
        ];
      case 'processing':
        return [
          {
            id: 'processing.neutralBypass',
            category: 'processing',
            label: 'Neutral Bypass',
            iconKey: 'bypass',
            value: dyn.neutralBypass,
            controlType: 'toggle',
            enabled: true,
          },
          {
            id: 'processing.previewMode',
            category: 'processing',
            label: 'Live Preview Look',
            iconKey: 'preview',
            value: s.previewMode,
            controlType: 'choice',
            enabled: true,
            choices: [
              { value: 'unprocessed', label: 'Unprocessed' },
              { value: 'ccd-approx', label: 'CCD Approx' },
            ],
          },
        ];
      case 'video':
        return [
          {
            id: 'video.mode',
            category: 'video',
            label: 'Video Pipeline',
            iconKey: 'video',
            value: dyn.videoMode,
            controlType: 'choice',
            enabled: true,
            choices: [
              { value: 'original', label: 'Original Stream' },
              { value: 'developed', label: 'Developed Canvas' },
            ],
          },
          {
            id: 'video.mimeType',
            category: 'video',
            label: 'Video Container',
            iconKey: 'container',
            value: dyn.videoMimeType,
            controlType: 'choice',
            enabled: dyn.supportedVideoMimeTypes.length > 0,
            choices: dyn.supportedVideoMimeTypes.map((m) => ({ value: m, label: m })),
          },
        ];
      case 'timer':
        return [
          {
            id: 'timer.seconds',
            category: 'timer',
            label: 'Self-Timer',
            iconKey: 'timer',
            value: s.timerSeconds,
            controlType: 'choice',
            enabled: true,
            choices: [
              { value: 0, label: 'Off' },
              { value: 2, label: '2 sec' },
              { value: 5, label: '5 sec' },
              { value: 10, label: '10 sec' },
            ],
          },
        ];
      case 'burst':
        return [
          {
            id: 'burst.count',
            category: 'burst',
            label: 'Burst Frames',
            iconKey: 'burst',
            value: s.burstCount,
            controlType: 'range',
            enabled: true,
            range: { min: 2, max: 10, step: 1, unit: 'shots' },
          },
        ];
      case 'gallery':
        return [
          {
            id: 'gallery.openPlayback',
            category: 'gallery',
            label: `Playback (${dyn.galleryCount})`,
            iconKey: 'gallery',
            value: dyn.galleryCount,
            controlType: 'action',
            enabled: dyn.galleryCount > 0,
            availabilityReason: dyn.galleryCount > 0 ? undefined : 'No saved media',
            action: 'openPlayback',
          },
        ];
      case 'general':
        return [
          {
            id: 'general.gridMode',
            category: 'general',
            label: 'Framing Grid',
            iconKey: 'grid',
            value: s.gridMode,
            controlType: 'choice',
            enabled: true,
            choices: [
              { value: 'off', label: 'Off' },
              { value: 'rule-of-thirds', label: 'Rule of Thirds' },
              { value: 'golden', label: 'Golden Ratio' },
              { value: 'crosshair', label: 'Crosshair' },
            ],
          },
          {
            id: 'general.showHorizon',
            category: 'general',
            label: 'Horizon Level',
            iconKey: 'horizon',
            value: s.showHorizon,
            controlType: 'toggle',
            enabled: true,
          },
          {
            id: 'general.showHistogram',
            category: 'general',
            label: 'Live Histogram',
            iconKey: 'histogram',
            value: s.showHistogram,
            controlType: 'toggle',
            enabled: true,
          },
          {
            id: 'general.mirrorFrontPreview',
            category: 'general',
            label: 'Mirror Front Preview',
            iconKey: 'mirror',
            value: s.mirrorFrontPreview,
            controlType: 'toggle',
            enabled: true,
          },
          {
            id: 'general.feedbackMuted',
            category: 'general',
            label: 'Mute Sounds',
            iconKey: 'mute',
            value: s.feedbackMuted,
            controlType: 'toggle',
            enabled: true,
          },
          {
            id: 'general.reducedMotion',
            category: 'general',
            label: 'Reduced Motion',
            iconKey: 'motion',
            value: s.reducedMotion,
            controlType: 'toggle',
            enabled: true,
          },
          {
            id: 'general.hapticsEnabled',
            category: 'general',
            label: 'Haptics',
            iconKey: 'haptics',
            value: s.hapticsEnabled,
            controlType: 'toggle',
            enabled: true,
          },
          {
            id: 'general.resetSettings',
            category: 'general',
            label: 'Reset Settings',
            iconKey: 'reset',
            value: null,
            controlType: 'action',
            enabled: true,
            action: 'resetSettings',
          },
        ];
    }
  }
}
