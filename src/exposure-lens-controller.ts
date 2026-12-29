import {
  CameraEngineError,
  ExposureMode,
  FlashMode,
  FocusMode,
  HardwareCapabilities,
  LensControlApplyResult,
  LensControlPatch,
  LensControlState,
  NumericRange,
  WhiteBalanceMode,
} from './types.js';

type AdvancedTrackConstraint = Record<string, unknown>;

const VALID_FOCUS_MODES: readonly FocusMode[] = ['continuous', 'single-shot', 'manual', 'none'];
const VALID_EXPOSURE_MODES: readonly ExposureMode[] = ['continuous', 'manual', 'none'];
const VALID_WB_MODES: readonly WhiteBalanceMode[] = ['continuous', 'manual', 'none'];
const VALID_FLASH_MODES: readonly FlashMode[] = ['off', 'on', 'auto', 'torch'];

export class ExposureLensController {
  private track: MediaStreamTrack | null = null;
  private capabilities: HardwareCapabilities | null = null;
  private sessionId = 0;
  private state: LensControlState = {
    flashMode: 'off',
    torch: false,
  };

  attach(track: MediaStreamTrack, capabilities: HardwareCapabilities, sessionId = 0): void {
    this.track = track;
    this.capabilities = capabilities;
    this.sessionId = sessionId;
    this.state = { flashMode: 'off', torch: false };
    this.syncFromTrack();
  }

  detach(): void {
    this.track = null;
    this.capabilities = null;
    this.sessionId = 0;
    this.state = { flashMode: 'off', torch: false };
  }

  getState(): LensControlState {
    return { ...this.state };
  }

  getActiveTrack(): MediaStreamTrack | null {
    return this.track;
  }

  /** Returns the track's currently verified hardware focus mode, or null if unavailable. */
  snapshotFocusMode(expectedTrack: MediaStreamTrack | null, expectedSessionId: number): FocusMode | null {
    if (!this.track || this.track !== expectedTrack || this.sessionId !== expectedSessionId) {
      return null;
    }
    if (typeof this.track.getSettings !== 'function') {
      return null;
    }
    const s = this.track.getSettings() as Record<string, unknown>;
    if (typeof s.focusMode === 'string' && VALID_FOCUS_MODES.includes(s.focusMode as FocusMode)) {
      return s.focusMode as FocusMode;
    }
    return null;
  }

  /**
   * Restores a previously snapshotted focus mode only if track, session, and caller ownership still match.
   */
  async restoreFocusMode(
    mode: FocusMode,
    expectedTrack: MediaStreamTrack | null,
    expectedSessionId: number,
    shouldSkip: () => boolean,
  ): Promise<FocusMode | null> {
    if (
      !expectedTrack ||
      this.track !== expectedTrack ||
      this.sessionId !== expectedSessionId ||
      shouldSkip()
    ) {
      return null;
    }
    if (!this.capabilities?.focusMode.includes(mode)) {
      return null;
    }
    if (typeof expectedTrack.applyConstraints !== 'function') {
      return null;
    }
    try {
      await expectedTrack.applyConstraints({
        advanced: [{ focusMode: mode } as MediaTrackConstraintSet],
      });
      if (this.track !== expectedTrack || this.sessionId !== expectedSessionId || shouldSkip()) {
        return null;
      }
      this.syncFromTrack();
      const verified = this.snapshotFocusMode(expectedTrack, expectedSessionId);
      return verified === mode ? mode : null;
    } catch {
      return null;
    }
  }

  syncFromTrack(): LensControlState {
    if (!this.track || typeof this.track.getSettings !== 'function') {
      return this.getState();
    }
    const s = this.track.getSettings() as Record<string, unknown>;
    if (typeof s.focusMode === 'string') this.state.focusMode = s.focusMode as FocusMode;
    if (typeof s.focusDistance === 'number') this.state.focusDistance = s.focusDistance;
    if (typeof s.zoom === 'number') this.state.zoom = s.zoom;
    if (typeof s.torch === 'boolean') this.state.torch = s.torch;
    if (typeof s.exposureMode === 'string') this.state.exposureMode = s.exposureMode as ExposureMode;
    if (typeof s.exposureCompensation === 'number') this.state.exposureCompensation = s.exposureCompensation;
    if (typeof s.exposureTime === 'number') this.state.exposureTime = s.exposureTime;
    if (typeof s.iso === 'number') this.state.iso = s.iso;
    if (typeof s.whiteBalanceMode === 'string') this.state.whiteBalanceMode = s.whiteBalanceMode as WhiteBalanceMode;
    if (typeof s.colorTemperature === 'number') this.state.colorTemperature = s.colorTemperature;
    return this.getState();
  }

  /**
   * Transactionally validates and applies hardware lens/exposure constraints.
   * - Rejects NaN, Infinity, invalid enums, and invalid types BEFORE mutating any state.
   * - In strict mode, rejects atomically if any requested field is unsupported (zero partial mutations).
   * - Verifies actual track.getSettings() after applyConstraints(): silently ignored constraints
   *   are reported in `unconfirmed` rather than falsely claiming `applied`.
   * - Rejects with STALE_OPERATION if the track or session changed across the await boundary.
   */
  async apply(
    patch: LensControlPatch,
    strict = false,
    expectedSessionId?: number,
  ): Promise<LensControlApplyResult> {
    if (!this.track || !this.capabilities) {
      throw new CameraEngineError('INVALID_STATE', 'Cannot apply lens controls without an active camera track');
    }
    if (!patch || typeof patch !== 'object') {
      throw new CameraEngineError('INVALID_PARAMS', 'Lens control patch must be an object');
    }

    // 1. Strict input validation BEFORE touching state or hardware
    this.validatePatch(patch);

    const activeTrack = this.track;
    const activeSession = expectedSessionId ?? this.sessionId;
    const caps = this.capabilities;
    const requested: LensControlPatch = { ...patch };
    const advanced: AdvancedTrackConstraint = {};
    const tentativeApplied: LensControlPatch = {};
    const unsupported: string[] = [];
    const clamped: Record<string, { requested: number; applied: number }> = {};
    const unconfirmed: Record<string, { requested: unknown; actual: unknown }> = {};

    // Focus mode & distance
    if (patch.focusMode !== undefined) {
      if (caps.focusMode.includes(patch.focusMode)) {
        advanced.focusMode = patch.focusMode;
        tentativeApplied.focusMode = patch.focusMode;
      } else {
        unsupported.push('focusMode');
      }
    }
    if (patch.focusDistance !== undefined) {
      this.planRangeField('focusDistance', patch.focusDistance, caps.focusDistance, advanced, tentativeApplied, unsupported, clamped);
    }

    // Zoom
    if (patch.zoom !== undefined) {
      this.planRangeField('zoom', patch.zoom, caps.zoom, advanced, tentativeApplied, unsupported, clamped);
    }

    // Flash / Torch (planned transactionally — NOT mutated on this.state yet!)
    let desiredTorch = patch.torch;
    let plannedFlashMode: FlashMode | undefined;
    if (patch.flashMode !== undefined) {
      plannedFlashMode = patch.flashMode;
      if (patch.flashMode === 'torch') desiredTorch = true;
      else if (patch.flashMode === 'off') desiredTorch = false;
    }
    if (desiredTorch !== undefined) {
      if (caps.torch) {
        advanced.torch = desiredTorch;
        tentativeApplied.torch = desiredTorch;
      } else {
        unsupported.push('torch');
      }
    }

    // Exposure mode, compensation, shutter time, ISO
    if (patch.exposureMode !== undefined) {
      if (caps.exposureMode.includes(patch.exposureMode)) {
        advanced.exposureMode = patch.exposureMode;
        tentativeApplied.exposureMode = patch.exposureMode;
      } else {
        unsupported.push('exposureMode');
      }
    }
    if (patch.exposureCompensation !== undefined) {
      this.planRangeField('exposureCompensation', patch.exposureCompensation, caps.exposureCompensation, advanced, tentativeApplied, unsupported, clamped);
    }
    if (patch.exposureTime !== undefined) {
      this.planRangeField('exposureTime', patch.exposureTime, caps.exposureTime, advanced, tentativeApplied, unsupported, clamped);
    }
    if (patch.iso !== undefined) {
      this.planRangeField('iso', patch.iso, caps.iso, advanced, tentativeApplied, unsupported, clamped);
    }

    // White balance mode & color temperature
    if (patch.whiteBalanceMode !== undefined) {
      if (caps.whiteBalanceMode.includes(patch.whiteBalanceMode)) {
        advanced.whiteBalanceMode = patch.whiteBalanceMode;
        tentativeApplied.whiteBalanceMode = patch.whiteBalanceMode;
      } else {
        unsupported.push('whiteBalanceMode');
      }
    }
    if (patch.colorTemperature !== undefined) {
      this.planRangeField('colorTemperature', patch.colorTemperature, caps.colorTemperature, advanced, tentativeApplied, unsupported, clamped);
    }

    // 2. Atomic strict check BEFORE any state mutation or hardware call
    if (strict && unsupported.length > 0) {
      throw new CameraEngineError(
        'UNSUPPORTED_CAPABILITY',
        `Hardware does not support requested controls: ${unsupported.join(', ')}`,
        { unsupported },
      );
    }

    // 3. Apply hardware constraints across await boundary with session/track staleness guard
    if (Object.keys(advanced).length > 0 && typeof activeTrack.applyConstraints === 'function') {
      await activeTrack.applyConstraints({
        advanced: [advanced as MediaTrackConstraintSet],
      });
      if (this.track !== activeTrack || (expectedSessionId !== undefined && this.sessionId !== activeSession)) {
        throw new CameraEngineError('STALE_OPERATION', 'Lens control update superseded by newer camera session');
      }
    }

    // 4. Verify actual hardware settings via track.getSettings()
    const applied: LensControlPatch = {};
    if (plannedFlashMode !== undefined) {
      this.state.flashMode = plannedFlashMode;
      applied.flashMode = plannedFlashMode;
    }

    const actualSettings =
      typeof activeTrack.getSettings === 'function'
        ? (activeTrack.getSettings() as Record<string, unknown>)
        : null;

    for (const [key, expectedVal] of Object.entries(advanced)) {
      if (!actualSettings || !(key in actualSettings) || actualSettings[key] === undefined) {
        // Track doesn't report this setting back at all -> unconfirmed
        unconfirmed[key] = { requested: expectedVal, actual: undefined };
        continue;
      }
      const actualVal = actualSettings[key];
      if (typeof expectedVal === 'number' && typeof actualVal === 'number') {
        const range = caps[key as keyof HardwareCapabilities] as NumericRange | undefined;
        const tol = Math.max(1e-3, (range?.step ?? 0) * 0.55, Math.abs(expectedVal) * 0.02);
        if (Math.abs(actualVal - expectedVal) <= tol) {
          (applied as Record<string, unknown>)[key] = actualVal;
        } else {
          unconfirmed[key] = { requested: expectedVal, actual: actualVal };
        }
      } else if (actualVal === expectedVal) {
        (applied as Record<string, unknown>)[key] = actualVal;
      } else {
        unconfirmed[key] = { requested: expectedVal, actual: actualVal };
      }
    }

    // Sync local state strictly from verified settings
    this.syncFromTrack();
    if (plannedFlashMode !== undefined) {
      this.state.flashMode = plannedFlashMode;
    }

    return {
      requested,
      applied,
      unsupported,
      clamped,
      unconfirmed,
      state: this.getState(),
    };
  }

  private validatePatch(patch: LensControlPatch): void {
    const numKeys: Array<keyof LensControlPatch> = [
      'focusDistance',
      'zoom',
      'exposureCompensation',
      'exposureTime',
      'iso',
      'colorTemperature',
    ];
    for (const key of numKeys) {
      const val = patch[key];
      if (val !== undefined) {
        if (typeof val !== 'number' || !Number.isFinite(val)) {
          throw new CameraEngineError('INVALID_PARAMS', `Lens parameter "${key}" must be a finite number`);
        }
        if ((key === 'zoom' || key === 'iso' || key === 'exposureTime' || key === 'colorTemperature') && val <= 0) {
          throw new CameraEngineError('INVALID_PARAMS', `Lens parameter "${key}" must be > 0`);
        }
        if (key === 'focusDistance' && val < 0) {
          throw new CameraEngineError('INVALID_PARAMS', 'Lens parameter "focusDistance" must be >= 0');
        }
      }
    }

    if (patch.focusMode !== undefined && !VALID_FOCUS_MODES.includes(patch.focusMode)) {
      throw new CameraEngineError('INVALID_PARAMS', `Invalid focusMode: "${String(patch.focusMode)}"`);
    }
    if (patch.exposureMode !== undefined && !VALID_EXPOSURE_MODES.includes(patch.exposureMode)) {
      throw new CameraEngineError('INVALID_PARAMS', `Invalid exposureMode: "${String(patch.exposureMode)}"`);
    }
    if (patch.whiteBalanceMode !== undefined && !VALID_WB_MODES.includes(patch.whiteBalanceMode)) {
      throw new CameraEngineError('INVALID_PARAMS', `Invalid whiteBalanceMode: "${String(patch.whiteBalanceMode)}"`);
    }
    if (patch.flashMode !== undefined && !VALID_FLASH_MODES.includes(patch.flashMode)) {
      throw new CameraEngineError('INVALID_PARAMS', `Invalid flashMode: "${String(patch.flashMode)}"`);
    }
    if (patch.torch !== undefined && typeof patch.torch !== 'boolean') {
      throw new CameraEngineError('INVALID_PARAMS', 'Lens parameter "torch" must be a boolean');
    }
  }

  private planRangeField<K extends 'focusDistance' | 'zoom' | 'exposureCompensation' | 'exposureTime' | 'iso' | 'colorTemperature'>(
    key: K,
    requested: number,
    range: NumericRange | undefined,
    advanced: AdvancedTrackConstraint,
    applied: LensControlPatch,
    unsupported: string[],
    clamped: Record<string, { requested: number; applied: number }>,
  ): void {
    if (!range) {
      unsupported.push(key);
      return;
    }
    let val = Math.max(range.min, Math.min(range.max, requested));
    if (range.step && range.step > 0) {
      val = Math.round((val - range.min) / range.step) * range.step + range.min;
      val = Number(val.toFixed(6));
      val = Math.max(range.min, Math.min(range.max, val));
    }
    if (val !== requested) {
      clamped[key] = { requested, applied: val };
    }
    advanced[key] = val;
    applied[key] = val;
  }
}
