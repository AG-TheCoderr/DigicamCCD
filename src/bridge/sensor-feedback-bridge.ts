import type { EngineAdapter } from './engine-adapter.js';
import type { FeedbackCue, FeedbackState, SensorBridgeState } from './types.js';

/**
 * Module 12A: Sensor Bridge
 *
 * Exposes device motion stability, horizon roll/pitch angles, motion status,
 * and honest sensor availability flags from SensorFusion.
 */
export class SensorBridge {
  private readonly adapter: EngineAdapter;
  private readonly onChange: () => void;
  private horizonRollDeg = 0;
  private pitchDeg = 0;
  private unsub: (() => void) | null = null;

  constructor(adapter: EngineAdapter, onChange: () => void) {
    this.adapter = adapter;
    this.onChange = onChange;
    this.unsub = this.adapter.on('sensor', () => {
      this.onChange();
    });
  }

  getState(): SensorBridgeState {
    const stability = this.adapter.getSensorState();
    const avail = this.adapter.getSensorAvailability();
    return {
      stability: { ...stability },
      horizonRollDeg: this.horizonRollDeg,
      pitchDeg: this.pitchDeg,
      motionStatus: stability.motionStatus,
      availability: { ...avail },
    };
  }

  pushOrientation(rollDeg: number, pitchDeg: number, screenAngle: 0 | 90 | 180 | 270 = 0): SensorBridgeState {
    if (Number.isFinite(rollDeg)) this.horizonRollDeg = rollDeg;
    if (Number.isFinite(pitchDeg)) this.pitchDeg = pitchDeg;
    this.adapter.pushOrientationSample({
      alpha: 0,
      gamma: this.horizonRollDeg,
      beta: this.pitchDeg,
      screenAngle,
    });
    this.onChange();
    return this.getState();
  }

  dispose(): void {
    this.unsub?.();
    this.unsub = null;
  }
}

const CUE_AUDIO_SPECS: Record<FeedbackCue, { freqHz: number; durationMs: number; gain: number; vibrateMs: number }> = {
  shutter: { freqHz: 1100, durationMs: 35, gain: 0.14, vibrateMs: 18 },
  'focus-ready': { freqHz: 1760, durationMs: 45, gain: 0.1, vibrateMs: 12 },
  'focus-uncertain': { freqHz: 520, durationMs: 65, gain: 0.08, vibrateMs: 8 },
  'button-click': { freqHz: 920, durationMs: 16, gain: 0.06, vibrateMs: 6 },
  'timer-tick': { freqHz: 1320, durationMs: 25, gain: 0.09, vibrateMs: 10 },
  'capture-flash': { freqHz: 0, durationMs: 0, gain: 0, vibrateMs: 0 },
  error: { freqHz: 300, durationMs: 90, gain: 0.12, vibrateMs: 30 },
};

/**
 * Module 12B: Feedback Bridge
 *
 * Procedural Web Audio camera cues and optional haptic vibration.
 * Respects mute, reduced-motion, haptics preferences, and browser autoplay rules.
 * Fires only on real state transitions (never during idle polling).
 */
export class FeedbackBridge {
  private readonly onChange: () => void;
  private readonly onCue: (payload: {
    cue: FeedbackCue;
    timestampMs: number;
    playedAudio: boolean;
    vibrated: boolean;
  }) => void;
  private muted = false;
  private reducedMotion = false;
  private hapticsEnabled = true;
  private audioUnlocked = false;
  private audioCtx: AudioContext | null = null;
  private lastCue: { cue: FeedbackCue; timestampMs: number } | null = null;

  constructor(
    onChange: () => void,
    onCue: (payload: {
      cue: FeedbackCue;
      timestampMs: number;
      playedAudio: boolean;
      vibrated: boolean;
    }) => void,
  ) {
    this.onChange = onChange;
    this.onCue = onCue;
  }

  getState(): FeedbackState {
    const nav = typeof navigator !== 'undefined' ? navigator : undefined;
    return {
      muted: this.muted,
      reducedMotion: this.reducedMotion,
      hapticsEnabled: this.hapticsEnabled,
      audioUnlocked: this.audioUnlocked,
      vibrationSupported: Boolean(nav && typeof nav.vibrate === 'function'),
      lastCue: this.lastCue ? { ...this.lastCue } : null,
    };
  }

  setOptions(patch: Partial<Pick<FeedbackState, 'muted' | 'reducedMotion' | 'hapticsEnabled'>>): FeedbackState {
    if (patch.muted !== undefined) this.muted = patch.muted;
    if (patch.reducedMotion !== undefined) this.reducedMotion = patch.reducedMotion;
    if (patch.hapticsEnabled !== undefined) this.hapticsEnabled = patch.hapticsEnabled;
    this.onChange();
    return this.getState();
  }

  unlockAudio(): boolean {
    const AudioCtx = (globalThis as { AudioContext?: typeof AudioContext }).AudioContext;
    if (!AudioCtx) return false;
    try {
      if (!this.audioCtx) {
        this.audioCtx = new AudioCtx();
      }
      if (this.audioCtx.state === 'suspended') {
        void this.audioCtx.resume();
      }
      this.audioUnlocked = true;
      this.onChange();
      return true;
    } catch {
      return false;
    }
  }

  trigger(cue: FeedbackCue): { playedAudio: boolean; vibrated: boolean } {
    const spec = CUE_AUDIO_SPECS[cue];
    let playedAudio = false;
    let vibrated = false;

    if (!this.muted && spec.freqHz > 0 && this.audioCtx && this.audioCtx.state === 'running') {
      try {
        const osc = this.audioCtx.createOscillator();
        const gain = this.audioCtx.createGain();
        osc.type = cue === 'shutter' ? 'triangle' : 'sine';
        osc.frequency.value = spec.freqHz;
        gain.gain.value = spec.gain;
        osc.connect(gain);
        gain.connect(this.audioCtx.destination);
        const now = this.audioCtx.currentTime;
        osc.start(now);
        osc.stop(now + spec.durationMs / 1000);
        playedAudio = true;
      } catch {
        playedAudio = false;
      }
    }

    if (
      this.hapticsEnabled &&
      !this.reducedMotion &&
      spec.vibrateMs > 0 &&
      typeof navigator !== 'undefined' &&
      typeof navigator.vibrate === 'function'
    ) {
      try {
        vibrated = navigator.vibrate(spec.vibrateMs);
      } catch {
        vibrated = false;
      }
    }

    const timestampMs = Date.now();
    this.lastCue = { cue, timestampMs };
    this.onCue({ cue, timestampMs, playedAudio, vibrated });
    this.onChange();
    return { playedAudio, vibrated };
  }

  dispose(): void {
    if (this.audioCtx) {
      void this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
    }
    this.audioUnlocked = false;
  }
}
