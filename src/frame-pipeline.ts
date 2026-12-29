import { SensorFusion } from './sensor-fusion.js';
import {
  CameraEngineError,
  CaptureSource,
  FacingMode,
  FrameListener,
  FramePipelineConfig,
  MediaEnvironment,
  RawFrame,
} from './types.js';
import { WasmBridge } from './wasm-bridge.js';

const DEFAULT_PIPELINE_CONFIG: FramePipelineConfig = {
  ringBufferSize: 4,
  maxBufferBytes: 32 * 1024 * 1024, // 32 MiB hard cap
  maxFrameAgeMs: 1000,
  targetFps: 30,
  autoOrient: true,
  mirrorFrontCamera: false,
};

interface TrackProcessorLike {
  readable: ReadableStream<{
    displayWidth?: number;
    displayHeight?: number;
    codedWidth?: number;
    codedHeight?: number;
    timestamp?: number;
    copyTo(dest: BufferSource, opts?: { format?: string }): Promise<unknown>;
    close(): void;
  }>;
}

interface ImageCaptureLike {
  grabFrame(): Promise<ImageBitmap>;
}

export class FramePipeline {
  private readonly cfg: FramePipelineConfig;
  private readonly wasm: WasmBridge;
  private readonly sensors: SensorFusion;
  private readonly env: MediaEnvironment;

  private track: MediaStreamTrack | null = null;
  private hiddenVideo: HTMLVideoElement | null = null;
  private hiddenCanvas: HTMLCanvasElement | null = null;
  private facingMode: FacingMode = 'unknown';
  private sessionId = 0;
  private ring: RawFrame[] = [];
  private ringBytes = 0;
  private nextFrameId = 1;
  private running = false;
  private loopTimer: ReturnType<typeof setTimeout> | null = null;
  private readerAbort: AbortController | null = null;
  private activeExtractPromise: Promise<RawFrame | null> | null = null;
  private listeners = new Set<FrameListener>();

  // Reusable OffscreenCanvas for ImageBitmap -> RGBA extraction (zero DOM)
  private canvas: OffscreenCanvas | null = null;
  private ctx: OffscreenCanvasRenderingContext2D | null = null;

  constructor(
    wasm: WasmBridge,
    sensors: SensorFusion,
    env: MediaEnvironment = {},
    config: Partial<FramePipelineConfig> = {},
  ) {
    this.wasm = wasm;
    this.sensors = sensors;
    this.env = env;
    this.cfg = { ...DEFAULT_PIPELINE_CONFIG, ...config };
  }

  get isRunning(): boolean {
    return this.running;
  }

  get bufferCount(): number {
    return this.ring.length;
  }

  get bufferedBytes(): number {
    return this.ringBytes;
  }

  getLatestFrame(maxAgeMs = this.cfg.maxFrameAgeMs): RawFrame | null {
    const latest = this.ring.length > 0 ? this.ring[this.ring.length - 1] ?? null : null;
    if (!latest) return null;
    if (maxAgeMs > 0 && performance.now() - latest.timestampMs > maxAgeMs) {
      return null;
    }
    return latest;
  }

  getBufferedFrames(): RawFrame[] {
    return [...this.ring];
  }

  subscribe(listener: FrameListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * Backpressure-aware ReadableStream<RawFrame> using latest-frame-wins (drop-oldest) policy.
   * Respects `controller.desiredSize` so slow consumers always receive the newest frame
   * without unbounded queue growth.
   */
  createReadableStream(): ReadableStream<RawFrame> {
    let unsub: (() => void) | null = null;
    let latestPending: RawFrame | null = null;
    let waitingForPull = false;

    return new ReadableStream<RawFrame>(
      {
        start: (controller) => {
          unsub = this.subscribe((frame) => {
            if ((controller.desiredSize ?? 0) > 0 && !waitingForPull) {
              try {
                controller.enqueue(frame);
                latestPending = null;
                waitingForPull = (controller.desiredSize ?? 0) <= 0;
              } catch {
                unsub?.();
              }
            } else {
              // Consumer is slow — drop older pending frame and retain only the latest
              latestPending = frame;
              waitingForPull = true;
            }
          });
        },
        pull: (controller) => {
          if (latestPending) {
            const frame = latestPending;
            latestPending = null;
            waitingForPull = false;
            try {
              controller.enqueue(frame);
            } catch {
              unsub?.();
            }
          } else {
            waitingForPull = false;
          }
        },
        cancel: () => {
          latestPending = null;
          unsub?.();
        },
      },
      { highWaterMark: 1 },
    );
  }

  start(track: MediaStreamTrack, facingMode: FacingMode = 'unknown', sessionId = 0): void {
    this.stop();
    this.track = track;
    this.facingMode = facingMode;
    this.sessionId = sessionId;
    this.running = true;
    this.readerAbort = new AbortController();

    const ProcessorCtor = (globalThis as Record<string, unknown>).MediaStreamTrackProcessor as
      | (new (init: { track: MediaStreamTrack }) => TrackProcessorLike)
      | undefined;

    if (!this.env.extractFrame && typeof ProcessorCtor === 'function') {
      void this.runTrackProcessorLoop(
        new ProcessorCtor({ track }),
        this.readerAbort.signal,
        sessionId,
      );
    } else {
      this.schedulePollLoop(sessionId);
    }
  }

  stop(): void {
    this.running = false;
    this.sessionId++;
    this.readerAbort?.abort();
    this.readerAbort = null;
    if (this.loopTimer !== null) {
      clearTimeout(this.loopTimer);
      this.loopTimer = null;
    }
    this.activeExtractPromise = null;
    if (this.hiddenVideo) {
      try {
        this.hiddenVideo.pause();
        this.hiddenVideo.srcObject = null;
      } catch {}
      this.hiddenVideo = null;
    }
    this.hiddenCanvas = null;
    this.track = null;
    this.ring = [];
    this.ringBytes = 0;
  }

  /**
   * Acquire a single guaranteed-fresh frame on demand. Never silently returns a stale cached frame.
   * Deduplicates concurrent in-flight extractions to avoid competing readbacks.
   */
  async acquireFrame(expectedSessionId?: number): Promise<RawFrame> {
    if (!this.track || this.track.readyState === 'ended') {
      throw new CameraEngineError('TRACK_ENDED', 'Cannot acquire frame: video track is not live');
    }
    const sid = expectedSessionId ?? this.sessionId;
    if (sid !== this.sessionId) {
      throw new CameraEngineError('STALE_OPERATION', 'Frame acquisition session is stale');
    }

    if (this.activeExtractPromise) {
      const shared = await this.activeExtractPromise;
      if (shared && shared.sessionId === sid) return shared;
    }

    const track = this.track;
    const p = this.extractOnce(track).then((extracted) => {
      if (!extracted) return null;
      if (!this.running || this.sessionId !== sid || this.track !== track) {
        return null;
      }
      return this.commitFrame(
        extracted.width,
        extracted.height,
        extracted.rgba,
        extracted.sourceTimestampMs ?? performance.now(),
        extracted.captureSource ?? 'grabFrame',
        sid,
      );
    });

    this.activeExtractPromise = p;
    try {
      const frame = await p;
      if (this.sessionId !== sid) {
        throw new CameraEngineError('STALE_OPERATION', 'Camera session changed during frame acquisition');
      }
      if (!frame) {
        throw new CameraEngineError('INVALID_STATE', 'Failed to extract a fresh frame from the active track');
      }
      return frame;
    } finally {
      if (this.activeExtractPromise === p) {
        this.activeExtractPromise = null;
      }
    }
  }

  /**
   * Commit an externally acquired frame (e.g. from ImageCapture.takePhoto()) with optional
   * single-pass orientation normalization.
   */
  normalizeExternalFrame(
    width: number,
    height: number,
    rawRgba: Uint8ClampedArray,
    captureSource: CaptureSource,
    sourceTimestampMs: number,
    explicitRotationDeg?: 0 | 90 | 180 | 270,
  ): RawFrame {
    const sensorState = this.sensors.getState();
    const rotationDeg =
      explicitRotationDeg !== undefined
        ? explicitRotationDeg
        : this.cfg.autoOrient
          ? sensorState.captureRotationDeg
          : 0;
    const mirrored = this.cfg.mirrorFrontCamera && this.facingMode === 'user';

    let finalRgba = rawRgba;
    let finalW = width;
    let finalH = height;

    if ((rotationDeg !== 0 || mirrored) && this.wasm.isReady) {
      const oriented = this.wasm.orientRgba(rawRgba, width, height, rotationDeg, mirrored, false);
      finalRgba = oriented.rgba;
      finalW = oriented.width;
      finalH = oriented.height;
    }

    return {
      id: this.nextFrameId++,
      sessionId: this.sessionId,
      width: finalW,
      height: finalH,
      timestampMs: performance.now(),
      sourceTimestampMs,
      captureSource,
      rotationDeg,
      mirrored,
      byteLength: finalRgba.byteLength,
      rgba: finalRgba,
    };
  }

  private schedulePollLoop(sid: number): void {
    if (!this.running || this.sessionId !== sid) return;
    const intervalMs = Math.max(16, Math.round(1000 / Math.max(1, this.cfg.targetFps)));

    const tick = async () => {
      if (!this.running || this.sessionId !== sid || !this.track || this.track.readyState === 'ended') {
        return;
      }
      // Only poll background frames when someone is subscribed to the frame stream
      if (this.listeners.size > 0 && !this.activeExtractPromise) {
        try {
          const extracted = await this.extractOnce(this.track);
          if (extracted && this.running && this.sessionId === sid) {
            this.commitFrame(
              extracted.width,
              extracted.height,
              extracted.rgba,
              extracted.sourceTimestampMs ?? performance.now(),
              extracted.captureSource ?? 'grabFrame',
              sid,
            );
          }
        } catch {
          // Transient poll failure — keep pipeline alive
        }
      }
      if (this.running && this.sessionId === sid) {
        this.loopTimer = setTimeout(tick, intervalMs);
      }
    };

    this.loopTimer = setTimeout(tick, intervalMs);
  }

  private async runTrackProcessorLoop(
    processor: TrackProcessorLike,
    signal: AbortSignal,
    sid: number,
  ): Promise<void> {
    const reader = processor.readable.getReader();
    const minIntervalMs = 1000 / Math.max(1, this.cfg.targetFps);
    let lastPush = 0;

    try {
      while (!signal.aborted && this.running && this.sessionId === sid) {
        const { value: vf, done } = await reader.read();
        if (done || !vf) break;

        const now = performance.now();
        if (now - lastPush < minIntervalMs || this.listeners.size === 0) {
          vf.close();
          continue;
        }
        lastPush = now;

        const width = vf.displayWidth ?? vf.codedWidth ?? 0;
        const height = vf.displayHeight ?? vf.codedHeight ?? 0;
        const sourceTs = typeof vf.timestamp === 'number' ? vf.timestamp / 1000 : now;

        if (width > 0 && height > 0) {
          try {
            const rgba = new Uint8ClampedArray(width * height * 4);
            await vf.copyTo(rgba, { format: 'RGBA' });
            if (this.running && this.sessionId === sid) {
              this.commitFrame(width, height, rgba, sourceTs, 'videoFrame', sid);
            }
          } catch {
            if (typeof OffscreenCanvas !== 'undefined') {
              const rgba = this.drawToRgba(vf as unknown as CanvasImageSource, width, height);
              if (rgba && this.running && this.sessionId === sid) {
                this.commitFrame(width, height, rgba, sourceTs, 'videoFrame', sid);
              }
            }
          }
        }
        vf.close();
      }
    } finally {
      try {
        await reader.cancel();
      } catch {
        // ignore
      }
      try {
        reader.releaseLock();
      } catch {
        // ignore
      }
    }
  }

  private async extractOnce(
    track: MediaStreamTrack,
  ): Promise<{
    width: number;
    height: number;
    rgba: Uint8ClampedArray;
    sourceTimestampMs?: number;
    captureSource?: CaptureSource;
  } | null> {
    if (this.env.extractFrame) {
      return this.env.extractFrame(track);
    }

    const ImageCaptureCtor = (globalThis as Record<string, unknown>).ImageCapture as
      | (new (track: MediaStreamTrack) => ImageCaptureLike)
      | undefined;

    if (typeof ImageCaptureCtor === 'function') {
      const ic = new ImageCaptureCtor(track);
      const bitmap = await ic.grabFrame();
      try {
        const rgba = this.drawToRgba(bitmap, bitmap.width, bitmap.height);
        return rgba
          ? {
              width: bitmap.width,
              height: bitmap.height,
              rgba,
              sourceTimestampMs: performance.now(),
              captureSource: 'grabFrame',
            }
          : null;
      } finally {
        bitmap.close();
      }
    }

    return null;
  }

  private drawToRgba(
    source: CanvasImageSource,
    width: number,
    height: number,
  ): Uint8ClampedArray | null {
    if (typeof OffscreenCanvas === 'undefined') return null;
    if (!this.canvas || this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas = new OffscreenCanvas(width, height);
      this.ctx = this.canvas.getContext('2d', { willReadFrequently: true });
    }
    if (!this.ctx) return null;
    this.ctx.drawImage(source, 0, 0, width, height);
    return this.ctx.getImageData(0, 0, width, height).data;
  }

  private commitFrame(
    width: number,
    height: number,
    rawRgba: Uint8ClampedArray,
    sourceTimestampMs: number,
    captureSource: CaptureSource,
    sid: number,
  ): RawFrame {
    const sensorState = this.sensors.getState();
    const rotationDeg = this.cfg.autoOrient ? sensorState.captureRotationDeg : 0;
    const mirrored = this.cfg.mirrorFrontCamera && this.facingMode === 'user';

    let finalRgba = rawRgba;
    let finalW = width;
    let finalH = height;

    if ((rotationDeg !== 0 || mirrored) && this.wasm.isReady) {
      const oriented = this.wasm.orientRgba(rawRgba, width, height, rotationDeg, mirrored, false);
      finalRgba = oriented.rgba;
      finalW = oriented.width;
      finalH = oriented.height;
    }

    const frame: RawFrame = {
      id: this.nextFrameId++,
      sessionId: sid,
      width: finalW,
      height: finalH,
      timestampMs: performance.now(),
      sourceTimestampMs,
      captureSource,
      rotationDeg,
      mirrored,
      byteLength: finalRgba.byteLength,
      rgba: finalRgba,
    };

    // Enforce BOTH frame-count and byte-budget bounds
    this.ring.push(frame);
    this.ringBytes += frame.byteLength;
    while (
      this.ring.length > 1 &&
      (this.ring.length > this.cfg.ringBufferSize || this.ringBytes > this.cfg.maxBufferBytes)
    ) {
      const dropped = this.ring.shift();
      if (dropped) this.ringBytes -= dropped.byteLength;
    }

    if (this.listeners.size > 0) {
      for (const listener of this.listeners) {
        try {
          listener(frame);
        } catch {
          // Isolate subscriber errors so pipeline never breaks
        }
      }
    }

    return frame;
  }
}
