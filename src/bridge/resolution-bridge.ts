import {
  CameraEngineError,
  type AspectRatioPreset,
  type EncodeFormat,
  type OutputResolutionConfig,
  type RecordingMode,
  type ResolutionPresetId,
} from '../types.js';
import type { EngineAdapter } from './engine-adapter.js';
import type { ResolutionFormatState } from './types.js';

const CANDIDATE_VIDEO_MIMES = [
  'video/webm;codecs=vp9,opus',
  'video/webm;codecs=vp8,opus',
  'video/webm',
  'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
  'video/mp4',
] as const;

function detectSupportedVideoMimeTypes(): string[] {
  const mr = (globalThis as { MediaRecorder?: { isTypeSupported?: (mime: string) => boolean } }).MediaRecorder;
  if (!mr || typeof mr.isTypeSupported !== 'function') {
    return [];
  }
  return CANDIDATE_VIDEO_MIMES.filter((mime) => {
    try {
      return mr.isTypeSupported!(mime);
    } catch {
      return false;
    }
  });
}

/**
 * Module 9: Resolution & Format Bridge (Bridge 01.1)
 *
 * - Defaults to authentic digicam 2 MP / 4:3.
 * - Atomic validation: rejects invalid format, quality (NaN/Infinity/out-of-range),
 *   mode, or mimeType BEFORE mutating any state.
 * - Reports actual browser codec support honestly (empty array when MediaRecorder is absent).
 */
export class ResolutionFormatBridge {
  private readonly adapter: EngineAdapter;
  private readonly onChange: () => void;
  private stillFormat: EncodeFormat = 'jpeg';
  private jpegQuality = 0.92;
  private videoMode: RecordingMode = 'original';
  private supportedVideoMimeTypes: string[];
  private videoMimeType: string;
  private lastRequestedResolution: { width: number; height: number } | null = null;
  private lastAcquiredResolution: { width: number; height: number } | null = null;
  private lastActualResolution: { width: number; height: number } | null = null;

  constructor(adapter: EngineAdapter, onChange: () => void) {
    this.adapter = adapter;
    this.onChange = onChange;
    this.supportedVideoMimeTypes = detectSupportedVideoMimeTypes();
    this.videoMimeType = this.supportedVideoMimeTypes[0] ?? 'video/webm';
    this.adapter.setResolutionPreset('2mp', '4:3');
  }

  getState(): ResolutionFormatState {
    const snap = this.adapter.getSnapshot();
    return {
      outputResolution: { ...snap.outputResolution },
      stillFormat: this.stillFormat,
      jpegQuality: this.jpegQuality,
      videoMode: this.videoMode,
      videoMimeType: this.videoMimeType,
      supportedVideoMimeTypes: [...this.supportedVideoMimeTypes],
      lastRequestedResolution: this.lastRequestedResolution ? { ...this.lastRequestedResolution } : null,
      lastAcquiredResolution: this.lastAcquiredResolution ? { ...this.lastAcquiredResolution } : null,
      lastActualResolution: this.lastActualResolution ? { ...this.lastActualResolution } : null,
    };
  }

  /** Converts bridge [0.1..1.0] quality into WASM encoder [10..100] integer scale. */
  getEncoderQuality100(): number {
    return Math.max(10, Math.min(100, Math.round(this.jpegQuality * 100)));
  }

  setResolution(preset: ResolutionPresetId, aspectRatio?: AspectRatioPreset): OutputResolutionConfig {
    const cfg = this.adapter.setResolutionPreset(preset, aspectRatio);
    this.onChange();
    return { ...cfg };
  }

  setAspectRatio(aspectRatio: AspectRatioPreset): OutputResolutionConfig {
    const cfg = this.adapter.setAspectRatio(aspectRatio);
    this.onChange();
    return { ...cfg };
  }

  /**
   * Atomic format & quality update: validates BOTH arguments completely before mutating state.
   */
  setStillFormat(format: EncodeFormat, quality?: number): ResolutionFormatState {
    if (format !== 'jpeg' && format !== 'png') {
      throw new CameraEngineError('INVALID_PARAMS', `Unsupported still format: ${String(format)}`);
    }
    if (quality !== undefined) {
      if (typeof quality !== 'number' || !Number.isFinite(quality) || quality < 0.1 || quality > 1) {
        throw new CameraEngineError(
          'INVALID_PARAMS',
          `Invalid JPEG quality ${String(quality)}; expected finite number in [0.1, 1.0]`,
        );
      }
    }
    // Both validated — commit atomically
    this.stillFormat = format;
    if (quality !== undefined) {
      this.jpegQuality = quality;
    }
    this.onChange();
    return this.getState();
  }

  setVideoFormat(mode?: RecordingMode, mimeType?: string): ResolutionFormatState {
    if (mode !== undefined && mode !== 'original' && mode !== 'developed') {
      throw new CameraEngineError('INVALID_PARAMS', `Unsupported video mode: ${String(mode)}`);
    }
    if (mimeType !== undefined) {
      if (typeof mimeType !== 'string' || !mimeType.trim()) {
        throw new CameraEngineError('INVALID_PARAMS', 'video mimeType must be a non-empty string');
      }
      if (this.supportedVideoMimeTypes.length > 0 && !this.supportedVideoMimeTypes.includes(mimeType)) {
        throw new CameraEngineError(
          'UNSUPPORTED_CAPABILITY',
          `Video codec '${mimeType}' is not supported by this browser`,
        );
      }
    }
    if (mode !== undefined) this.videoMode = mode;
    if (mimeType !== undefined) this.videoMimeType = mimeType;
    this.onChange();
    return this.getState();
  }

  recordCaptureDimensions(
    requested: { width: number; height: number } | undefined,
    acquired: { width: number; height: number } | undefined,
    actual: { width: number; height: number },
  ): void {
    this.lastRequestedResolution = requested ? { ...requested } : null;
    this.lastAcquiredResolution = acquired ? { ...acquired } : null;
    this.lastActualResolution = { ...actual };
    this.onChange();
  }

  resetDefaults(): void {
    this.stillFormat = 'jpeg';
    this.jpegQuality = 0.92;
    this.videoMode = 'original';
    this.videoMimeType = this.supportedVideoMimeTypes[0] ?? 'video/webm';
    this.adapter.setResolutionPreset('2mp', '4:3');
    this.onChange();
  }
}
