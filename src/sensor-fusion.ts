import { MotionMetrics, OrientationAngles, StabilityState } from './types.js';

export interface SensorFusionConfig {
  angularStabilityThresholdDegPerSec: number;
  accelStabilityThresholdMps2: number;
  stabilityHoldMs: number;
  jitterWindowSize: number;
  complementaryAlpha: number;
}

const DEFAULT_CONFIG: SensorFusionConfig = {
  angularStabilityThresholdDegPerSec: 4.0,
  accelStabilityThresholdMps2: 0.45,
  stabilityHoldMs: 250,
  jitterWindowSize: 12,
  complementaryAlpha: 0.92,
};

interface GenericGyroscope {
  x: number | null;
  y: number | null;
  z: number | null;
  addEventListener(type: 'reading' | 'error', listener: () => void): void;
  start(): void;
  stop(): void;
}

export class SensorFusion {
  private readonly cfg: SensorFusionConfig;
  private orientation: OrientationAngles = {
    alpha: 0,
    beta: 0,
    gamma: 0,
    screenAngle: 0,
  };
  private motion: MotionMetrics = {
    angularSpeedDegPerSec: 0,
    linearAccelMps2: 0,
    rmsJitter: 0,
    timestamp: 0,
  };
  private jitterRing: number[] = [];
  private stableSinceMs: number | null = null;
  private lastSampleMs = 0;
  private isStableFlag = false;
  private hasMotionSample = false;
  private running = false;
  private gyro: GenericGyroscope | null = null;
  private cleanups: Array<() => void> = [];
  private listeners = new Set<(state: StabilityState) => void>();

  constructor(config: Partial<SensorFusionConfig> = {}) {
    this.cfg = { ...DEFAULT_CONFIG, ...config };
  }

  get availability() {
    const g = globalThis as Record<string, unknown>;
    return {
      gyroscope: typeof g.Gyroscope === 'function',
      deviceMotion: typeof g.DeviceMotionEvent !== 'undefined',
      deviceOrientation: typeof g.DeviceOrientationEvent !== 'undefined',
      screenOrientation: typeof globalThis.screen?.orientation?.angle === 'number',
    };
  }

  subscribe(listener: (state: StabilityState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  start(): void {
    if (this.running) return;
    this.running = true;

    this.readScreenOrientation();

    // Screen orientation listener
    const screenOri = globalThis.screen?.orientation;
    if (screenOri && typeof screenOri.addEventListener === 'function') {
      const onScreenChange = () => {
        this.readScreenOrientation();
        this.emit();
      };
      screenOri.addEventListener('change', onScreenChange);
      this.cleanups.push(() => screenOri.removeEventListener('change', onScreenChange));
    }

    // Generic Sensor API Gyroscope (when permitted in browser)
    const GyroCtor = (globalThis as Record<string, unknown>).Gyroscope as
      | (new (opts?: { frequency?: number }) => GenericGyroscope)
      | undefined;
    if (typeof GyroCtor === 'function') {
      try {
        const gyro = new GyroCtor({ frequency: 30 });
        gyro.addEventListener('reading', () => {
          const radToDeg = 180 / Math.PI;
          this.pushMotionSample({
            alphaRateDeg: (gyro.z ?? 0) * radToDeg,
            betaRateDeg: (gyro.x ?? 0) * radToDeg,
            gammaRateDeg: (gyro.y ?? 0) * radToDeg,
            timestampMs: performance.now(),
          });
        });
        gyro.addEventListener('error', () => {
          try {
            gyro.stop();
          } catch {
            // ignore
          }
        });
        gyro.start();
        this.gyro = gyro;
        this.cleanups.push(() => {
          try {
            gyro.stop();
          } catch {
            // ignore
          }
          this.gyro = null;
        });
      } catch {
        // Fallback to DeviceMotionEvent
      }
    }

    // DeviceMotionEvent
    if (typeof globalThis.addEventListener === 'function') {
      const onMotion = (ev: Event) => {
        const dm = ev as DeviceMotionEvent;
        const rr = dm.rotationRate;
        const acc = dm.acceleration;
        this.pushMotionSample({
          alphaRateDeg: rr?.alpha ?? 0,
          betaRateDeg: rr?.beta ?? 0,
          gammaRateDeg: rr?.gamma ?? 0,
          ax: acc?.x ?? 0,
          ay: acc?.y ?? 0,
          az: acc?.z ?? 0,
          timestampMs: performance.now(),
        });
      };
      globalThis.addEventListener('devicemotion', onMotion);
      this.cleanups.push(() => globalThis.removeEventListener('devicemotion', onMotion));

      const onOrient = (ev: Event) => {
        const ori = ev as DeviceOrientationEvent;
        this.pushOrientationSample({
          alpha: ori.alpha ?? this.orientation.alpha,
          beta: ori.beta ?? this.orientation.beta,
          gamma: ori.gamma ?? this.orientation.gamma,
        });
      };
      globalThis.addEventListener('deviceorientation', onOrient);
      this.cleanups.push(() => globalThis.removeEventListener('deviceorientation', onOrient));
    }
  }

  stop(): void {
    if (!this.running) return;
    this.running = false;
    for (const fn of this.cleanups) fn();
    this.cleanups = [];
    this.gyro = null;
  }

  /**
   * Ingest a motion/gyroscope sample (called by hardware events or automated tests).
   */
  pushMotionSample(sample: {
    alphaRateDeg?: number;
    betaRateDeg?: number;
    gammaRateDeg?: number;
    ax?: number;
    ay?: number;
    az?: number;
    timestampMs?: number;
  }): StabilityState {
    const now = sample.timestampMs ?? performance.now();
    const dtSec = this.lastSampleMs > 0 ? Math.max(0, Math.min(0.5, (now - this.lastSampleMs) / 1000)) : 0;
    this.lastSampleMs = now;
    this.hasMotionSample = true;

    const ar = sample.alphaRateDeg ?? 0;
    const br = sample.betaRateDeg ?? 0;
    const gr = sample.gammaRateDeg ?? 0;

    // Integrate gyro angular rate into orientation estimate
    if (dtSec > 0) {
      this.orientation.alpha = ((this.orientation.alpha + ar * dtSec) % 360 + 360) % 360;
      this.orientation.beta = clamp(this.orientation.beta + br * dtSec, -180, 180);
      this.orientation.gamma = clamp(this.orientation.gamma + gr * dtSec, -90, 90);
    }

    const angularSpeed = Math.hypot(ar, br, gr);
    const linearAccel = Math.hypot(sample.ax ?? 0, sample.ay ?? 0, sample.az ?? 0);

    // Rolling RMS jitter combining normalized angular speed and linear acceleration
    const combinedEnergy =
      angularSpeed / Math.max(0.1, this.cfg.angularStabilityThresholdDegPerSec) +
      linearAccel / Math.max(0.05, this.cfg.accelStabilityThresholdMps2);
    this.jitterRing.push(combinedEnergy);
    if (this.jitterRing.length > this.cfg.jitterWindowSize) {
      this.jitterRing.shift();
    }
    const rmsJitter = Math.sqrt(
      this.jitterRing.reduce((acc, v) => acc + v * v, 0) / this.jitterRing.length,
    );

    const belowThreshold =
      angularSpeed <= this.cfg.angularStabilityThresholdDegPerSec &&
      linearAccel <= this.cfg.accelStabilityThresholdMps2;

    if (belowThreshold) {
      if (this.stableSinceMs === null) {
        this.stableSinceMs = now;
      }
      this.isStableFlag = now - this.stableSinceMs >= this.cfg.stabilityHoldMs;
    } else {
      this.stableSinceMs = null;
      this.isStableFlag = false;
    }

    this.motion = {
      angularSpeedDegPerSec: Number(angularSpeed.toFixed(3)),
      linearAccelMps2: Number(linearAccel.toFixed(3)),
      rmsJitter: Number(rmsJitter.toFixed(3)),
      timestamp: now,
    };

    const state = this.getState(now);
    this.emit(state);
    return state;
  }

  /**
   * Fuse absolute orientation reading using complementary filter.
   */
  pushOrientationSample(sample: {
    alpha: number;
    beta: number;
    gamma: number;
    screenAngle?: 0 | 90 | 180 | 270;
  }): StabilityState {
    const a = this.cfg.complementaryAlpha;
    const inv = 1 - a;
    this.orientation = {
      alpha: ((this.orientation.alpha * a + sample.alpha * inv) % 360 + 360) % 360,
      beta: this.orientation.beta * a + sample.beta * inv,
      gamma: this.orientation.gamma * a + sample.gamma * inv,
      screenAngle: sample.screenAngle ?? this.orientation.screenAngle,
    };
    const state = this.getState();
    this.emit(state);
    return state;
  }

  getState(now = performance.now()): StabilityState {
    const stableDurationMs =
      this.stableSinceMs !== null ? Math.max(0, Math.round(now - this.stableSinceMs)) : 0;

    const motionStatus = !this.hasMotionSample
      ? 'unknown'
      : this.isStableFlag
        ? 'stationary'
        : 'moving';
    return {
      isStable: this.hasMotionSample ? this.isStableFlag : true,
      motionMeasured: this.hasMotionSample,
      motionStatus,
      stableDurationMs,
      captureRotationDeg: this.computeCaptureRotation(),
      orientation: { ...this.orientation },
      motion: { ...this.motion },
    };
  }

  private computeCaptureRotation(): 0 | 90 | 180 | 270 {
    // Prefer discrete screen orientation if rotated; otherwise infer from gravity pitch/roll
    if (this.orientation.screenAngle !== 0) {
      return this.orientation.screenAngle;
    }
    const { beta, gamma } = this.orientation;
    if (Math.abs(gamma) > 55 && Math.abs(beta) < 45) {
      return gamma > 0 ? 90 : 270;
    }
    if (beta < -135 || beta > 135) {
      return 180;
    }
    return 0;
  }

  private readScreenOrientation(): void {
    const angle = globalThis.screen?.orientation?.angle;
    if (angle === 0 || angle === 90 || angle === 180 || angle === 270) {
      this.orientation.screenAngle = angle;
    }
  }

  private emit(state = this.getState()): void {
    for (const listener of this.listeners) {
      listener(state);
    }
  }
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}
