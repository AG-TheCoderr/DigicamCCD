import {
  CaptureMetadata,
  EncodedImage,
  EncodeOptions,
  RawFrame,
} from './types.js';
import { WasmBridge } from './wasm-bridge.js';

export class ImageEncoder {
  private readonly wasm: WasmBridge;

  constructor(wasm: WasmBridge) {
    this.wasm = wasm;
  }

  encode(frame: RawFrame, options: EncodeOptions): EncodedImage {
    const t0 = performance.now();
    const meta = normalizeMetadata(options.metadata);
    const kv = serializeMetadataKv(meta);

    let bytes: Uint8Array;
    let mimeType: 'image/jpeg' | 'image/png';

    if (options.format === 'png') {
      bytes = this.wasm.encodePng(frame.rgba, frame.width, frame.height, kv);
      mimeType = 'image/png';
    } else {
      const quality = options.quality ?? 92;
      bytes = this.wasm.encodeJpeg(frame.rgba, frame.width, frame.height, quality, kv);
      mimeType = 'image/jpeg';
    }

    return {
      format: options.format,
      mimeType,
      width: frame.width,
      height: frame.height,
      bytes,
      metadata: meta,
      encodeTimeMs: Number((performance.now() - t0).toFixed(2)),
    };
  }
}

export function normalizeMetadata(input?: CaptureMetadata): CaptureMetadata {
  const nowStr = formatExifDate(new Date());
  return {
    software: 'HeadlessCameraEngine/0.3.1',
    dateTime: nowStr,
    dateTimeOriginal: input?.dateTimeOriginal ?? input?.dateTime ?? nowStr,
    orientation: 1, // Pixels are already normalized once in the pipeline
    ...input,
  };
}

/**
 * Serializes genuine capture metadata and separate processing profile to `key=value\n`
 * for the Rust EXIF IFD0/ExifIFD and PNG tEXt encoders. Never fabricates hardware fields.
 */
export function serializeMetadataKv(meta: CaptureMetadata): string {
  const lines: string[] = [];
  if (meta.make) lines.push(`Make=${sanitize(meta.make)}`);
  if (meta.model) lines.push(`Model=${sanitize(meta.model)}`);
  if (meta.software) lines.push(`Software=${sanitize(meta.software)}`);
  if (meta.dateTime) lines.push(`DateTime=${sanitize(meta.dateTime)}`);
  if (meta.dateTimeOriginal) lines.push(`DateTimeOriginal=${sanitize(meta.dateTimeOriginal)}`);
  if (meta.orientation !== undefined) lines.push(`Orientation=${meta.orientation}`);

  if (meta.exposureTime !== undefined) {
    const exp =
      typeof meta.exposureTime === 'number'
        ? Number.isFinite(meta.exposureTime) && meta.exposureTime > 0
          ? String(meta.exposureTime)
          : ''
        : sanitize(meta.exposureTime);
    if (exp) lines.push(`ExposureTime=${exp}`);
  }
  if (meta.fNumber !== undefined && Number.isFinite(meta.fNumber) && meta.fNumber > 0) {
    lines.push(`FNumber=${meta.fNumber}`);
  }
  if (meta.iso !== undefined && Number.isFinite(meta.iso) && meta.iso > 0) {
    lines.push(`ISOSpeedRatings=${Math.round(meta.iso)}`);
  }
  if (meta.focalLength !== undefined) {
    const fl =
      typeof meta.focalLength === 'number'
        ? Number.isFinite(meta.focalLength) && meta.focalLength > 0
          ? String(meta.focalLength)
          : ''
        : sanitize(meta.focalLength);
    if (fl) lines.push(`FocalLength=${fl}`);
  }
  if (meta.imageDescription) lines.push(`ImageDescription=${sanitize(meta.imageDescription)}`);

  if (meta.processingProfile) {
    lines.push(`ProcessingProfile=${sanitize(JSON.stringify(meta.processingProfile))}`);
  }

  if (meta.custom) {
    for (const [k, v] of Object.entries(meta.custom)) {
      if (k && v) lines.push(`${sanitize(k)}=${sanitize(v)}`);
    }
  }
  return lines.join('\n');
}

function sanitize(s: string): string {
  return s.replace(/[\r\n=]/g, ' ').trim();
}

function formatExifDate(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}:${pad(d.getMonth() + 1)}:${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}
