import { CameraEngineError } from './types.js';

export const MAX_WASM_PIXELS = 64_000_000;

interface WasmExports extends WebAssembly.Exports {
  memory: WebAssembly.Memory;
  wasm_alloc(len: number): number;
  wasm_dealloc(ptr: number, len: number): void;
  wasm_release_buffers(): void;
  wasm_last_output_ptr(): number;
  wasm_last_output_len(): number;
  wasm_last_out_width(): number;
  wasm_last_out_height(): number;
  wasm_last_error_code(): number;
  wasm_orient_rgba(
    srcPtr: number,
    width: number,
    height: number,
    rotationDeg: number,
    flipH: number,
    flipV: number,
  ): number;
  wasm_crop_downsample_rgba(
    srcPtr: number,
    width: number,
    height: number,
    maxW: number,
    maxH: number,
    aspectNum: number,
    aspectDen: number,
  ): number;
  wasm_process_imaging(
    rgbaPtr: number,
    width: number,
    height: number,
    paramsPtr: number,
    paramsLen: number,
    lutPtr: number,
    lutLen: number,
  ): number;
  wasm_encode_png(
    rgbaPtr: number,
    width: number,
    height: number,
    metaPtr: number,
    metaLen: number,
  ): number;
  wasm_encode_jpeg(
    rgbaPtr: number,
    width: number,
    height: number,
    quality: number,
    metaPtr: number,
    metaLen: number,
  ): number;
}

/**
 * Runtime probe for WebAssembly SIMD128 support (minimal valid SIMD128 module).
 */
export function detectWasmSimd(): boolean {
  try {
    // Minimal 45-byte valid WASM module containing a v128.const instruction
    const simdProbe = new Uint8Array([
      0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
      0x01, 0x05, 0x01, 0x60, 0x00, 0x01, 0x7b,
      0x03, 0x02, 0x01, 0x00,
      0x0a, 0x16, 0x01, 0x14, 0x00, 0xfd, 0x0c,
      0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
      0x0b,
    ]);
    return WebAssembly.validate(simdProbe);
  } catch {
    return false;
  }
}

export async function resolveWasmBytes(
  source: string | URL | ArrayBuffer | Uint8Array,
): Promise<ArrayBuffer> {
  if (source instanceof ArrayBuffer) {
    return source;
  }
  if (source instanceof Uint8Array) {
    const copy = new Uint8Array(source.byteLength);
    copy.set(source);
    return copy.buffer;
  }
  const urlStr = source instanceof URL ? source.href : source;
  const isBrowser =
    typeof window !== 'undefined' ||
    (typeof self !== 'undefined' && typeof (globalThis as Record<string, unknown>).importScripts === 'function');
  if (
    typeof fetch === 'function' &&
    (urlStr.startsWith('http://') ||
      urlStr.startsWith('https://') ||
      urlStr.startsWith('blob:') ||
      (urlStr.startsWith('/') && isBrowser))
  ) {
    const res = await fetch(urlStr);
    if (!res.ok) {
      throw new CameraEngineError(
        'WASM_NOT_LOADED',
        `Failed to fetch WASM binary: ${res.status}`,
      );
    }
    return res.arrayBuffer();
  }
  const fs = await import('node:fs/promises');
  const filePath = source instanceof URL ? source : urlStr;
  const buf = await fs.readFile(filePath);
  const copy = new Uint8Array(buf.byteLength);
  copy.set(buf);
  return copy.buffer;
}

export function validateDimensions(width: number, height: number, byteLen: number): number {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new CameraEngineError('INVALID_PARAMS', `Invalid frame dimensions: ${width}x${height}`);
  }
  const px = width * height;
  if (!Number.isFinite(px) || px > MAX_WASM_PIXELS) {
    throw new CameraEngineError(
      'INVALID_PARAMS',
      `Frame dimensions exceed safe pixel cap (${MAX_WASM_PIXELS}): ${width}x${height}`,
    );
  }
  const expected = px * 4;
  if (byteLen < expected) {
    throw new CameraEngineError(
      'INVALID_PARAMS',
      `RGBA buffer too small: got ${byteLen} bytes, expected at least ${expected}`,
    );
  }
  return expected;
}

export class WasmBridge {
  private exports: WasmExports | null = null;
  private pixelBufPtr = 0;
  private pixelBufCap = 0;
  private paramsPtr = 0;
  private paramsCap = 0;
  private lutPtr = 0;
  private metaPtr = 0;
  private metaCap = 0;
  private readonly textEncoder = new TextEncoder();

  get isReady(): boolean {
    return this.exports !== null;
  }

  get memoryBytes(): number {
    return this.exports?.memory.buffer.byteLength ?? 0;
  }

  async load(source: string | URL | ArrayBuffer | Uint8Array): Promise<void> {
    if (this.exports) return;
    const bytes = await resolveWasmBytes(source);
    const { instance } = await WebAssembly.instantiate(bytes, {});
    this.exports = instance.exports as WasmExports;
  }

  orientRgba(
    rgba: Uint8ClampedArray,
    width: number,
    height: number,
    rotationDeg: 0 | 90 | 180 | 270,
    flipH = false,
    flipV = false,
  ): { rgba: Uint8ClampedArray; width: number; height: number } {
    const exp = this.requireExports();
    const expected = validateDimensions(width, height, rgba.byteLength);
    if (rotationDeg === 0 && !flipH && !flipV) {
      return { rgba: new Uint8ClampedArray(rgba.subarray(0, expected)), width, height };
    }
    const ptr = this.ensurePixelBuffer(expected);
    new Uint8Array(exp.memory.buffer, ptr, expected).set(rgba.subarray(0, expected));
    const outLen = exp.wasm_orient_rgba(ptr, width, height, rotationDeg, flipH ? 1 : 0, flipV ? 1 : 0);
    if (outLen === 0) {
      throw new CameraEngineError('INVALID_PARAMS', `WASM orient failed (code ${exp.wasm_last_error_code()})`);
    }
    const outPtr = exp.wasm_last_output_ptr();
    const outW = exp.wasm_last_out_width();
    const outH = exp.wasm_last_out_height();
    const out = new Uint8ClampedArray(outLen);
    out.set(new Uint8Array(exp.memory.buffer, outPtr, outLen));
    return { rgba: out, width: outW, height: outH };
  }

  cropAndDownsampleRgba(
    rgba: Uint8ClampedArray,
    width: number,
    height: number,
    maxW: number,
    maxH: number,
    aspectNum: number,
    aspectDen: number,
  ): { rgba: Uint8ClampedArray; width: number; height: number } {
    const exp = this.requireExports();
    const expected = validateDimensions(width, height, rgba.byteLength);
    if (!exp.wasm_crop_downsample_rgba) {
      return { rgba: new Uint8ClampedArray(rgba.subarray(0, expected)), width, height };
    }
    const ptr = this.ensurePixelBuffer(expected);
    new Uint8Array(exp.memory.buffer, ptr, expected).set(rgba.subarray(0, expected));
    const outLen = exp.wasm_crop_downsample_rgba(ptr, width, height, maxW, maxH, aspectNum, aspectDen);
    if (outLen === 0) {
      throw new CameraEngineError('INVALID_PARAMS', `WASM crop/downsample failed (code ${exp.wasm_last_error_code()})`);
    }
    const outPtr = exp.wasm_last_output_ptr();
    const outW = exp.wasm_last_out_width();
    const outH = exp.wasm_last_out_height();
    const out = new Uint8ClampedArray(outLen);
    out.set(new Uint8Array(exp.memory.buffer, outPtr, outLen));
    return { rgba: out, width: outW, height: outH };
  }

  processImaging(
    rgba: Uint8ClampedArray,
    width: number,
    height: number,
    params: Float32Array,
    curveLut: Uint8Array | null,
  ): Uint8ClampedArray {
    const exp = this.requireExports();
    const expected = validateDimensions(width, height, rgba.byteLength);
    const ptr = this.ensurePixelBuffer(expected);
    new Uint8Array(exp.memory.buffer, ptr, expected).set(rgba.subarray(0, expected));

    const pPtr = this.writeParams(params);
    const lPtr = this.writeLut(curveLut);
    const ok = exp.wasm_process_imaging(ptr, width, height, pPtr, params.length, lPtr, curveLut ? curveLut.byteLength : 0);
    if (!ok) {
      throw new CameraEngineError('INVALID_PARAMS', `WASM imaging rejected input (code ${exp.wasm_last_error_code()})`);
    }
    const out = new Uint8ClampedArray(expected);
    out.set(new Uint8Array(exp.memory.buffer, ptr, expected));
    return out;
  }

  encodePng(rgba: Uint8ClampedArray, width: number, height: number, metaKv = ''): Uint8Array {
    const exp = this.requireExports();
    const expected = validateDimensions(width, height, rgba.byteLength);
    const ptr = this.ensurePixelBuffer(expected);
    new Uint8Array(exp.memory.buffer, ptr, expected).set(rgba.subarray(0, expected));
    return this.encodeInPlaceFromPtr(ptr, width, height, 'png', 92, metaKv);
  }

  encodeJpeg(rgba: Uint8ClampedArray, width: number, height: number, quality = 92, metaKv = ''): Uint8Array {
    const exp = this.requireExports();
    const expected = validateDimensions(width, height, rgba.byteLength);
    const ptr = this.ensurePixelBuffer(expected);
    new Uint8Array(exp.memory.buffer, ptr, expected).set(rgba.subarray(0, expected));
    return this.encodeInPlaceFromPtr(ptr, width, height, 'jpeg', quality, metaKv);
  }

  /**
   * Fused single-copy develop + encode pipeline inside WASM linear memory:
   * orient -> antialiased crop/downsample (BEFORE expensive effects!) -> CCD imaging -> encode -> release scratch.
   */
  developAndEncode(
    rgba: Uint8ClampedArray,
    width: number,
    height: number,
    opts: {
      rotationDeg: 0 | 90 | 180 | 270;
      flipH: boolean;
      flipV: boolean;
      maxWidth?: number;
      maxHeight?: number;
      aspectNum?: number;
      aspectDen?: number;
      applyImaging: boolean;
      params: Float32Array;
      curveLut: Uint8Array | null;
      format: 'jpeg' | 'png';
      quality: number;
      metaKv: string;
    },
  ): {
    bytes: Uint8Array;
    width: number;
    height: number;
    orientMs: number;
    resizeMs: number;
    imagingMs: number;
    encodeMs: number;
    wasmMemoryBytes: number;
  } {
    const exp = this.requireExports();
    const expected = validateDimensions(width, height, rgba.byteLength);

    let curW = width;
    let curH = height;
    let curBytes = expected;
    let ptr = this.ensurePixelBuffer(curBytes);
    new Uint8Array(exp.memory.buffer, ptr, curBytes).set(rgba.subarray(0, curBytes));

    // 1. Orient (if needed)
    const t0 = performance.now();
    if (opts.rotationDeg !== 0 || opts.flipH || opts.flipV) {
      const outLen = exp.wasm_orient_rgba(ptr, curW, curH, opts.rotationDeg, opts.flipH ? 1 : 0, opts.flipV ? 1 : 0);
      if (outLen === 0) {
        throw new CameraEngineError('INVALID_PARAMS', `WASM orient failed (code ${exp.wasm_last_error_code()})`);
      }
      curW = exp.wasm_last_out_width();
      curH = exp.wasm_last_out_height();
      curBytes = outLen;
      ptr = this.ensurePixelBuffer(curBytes);
      const outPtr = exp.wasm_last_output_ptr();
      new Uint8Array(exp.memory.buffer, ptr, curBytes).set(new Uint8Array(exp.memory.buffer, outPtr, curBytes));
    }
    const t1 = performance.now();

    // 2. Antialiased aspect-ratio crop & downsample BEFORE expensive CCD effects (never upscales)
    const maxW = opts.maxWidth ?? 0;
    const maxH = opts.maxHeight ?? 0;
    const aspectNum = opts.aspectNum ?? 0;
    const aspectDen = opts.aspectDen ?? 0;
    if (exp.wasm_crop_downsample_rgba && (maxW > 0 || maxH > 0 || (aspectNum > 0 && aspectDen > 0))) {
      const outLen = exp.wasm_crop_downsample_rgba(ptr, curW, curH, maxW, maxH, aspectNum, aspectDen);
      if (outLen === 0) {
        throw new CameraEngineError('INVALID_PARAMS', `WASM crop/downsample failed (code ${exp.wasm_last_error_code()})`);
      }
      curW = exp.wasm_last_out_width();
      curH = exp.wasm_last_out_height();
      curBytes = outLen;
      ptr = this.ensurePixelBuffer(curBytes);
      const outPtr = exp.wasm_last_output_ptr();
      new Uint8Array(exp.memory.buffer, ptr, curBytes).set(new Uint8Array(exp.memory.buffer, outPtr, curBytes));
    }
    const t2 = performance.now();

    // 3. Fused CCD imaging in-place
    if (opts.applyImaging) {
      const pPtr = this.writeParams(opts.params);
      const lPtr = this.writeLut(opts.curveLut);
      const ok = exp.wasm_process_imaging(
        ptr,
        curW,
        curH,
        pPtr,
        opts.params.length,
        lPtr,
        opts.curveLut ? opts.curveLut.byteLength : 0,
      );
      if (!ok) {
        throw new CameraEngineError('INVALID_PARAMS', `WASM imaging failed (code ${exp.wasm_last_error_code()})`);
      }
    }
    const t3 = performance.now();

    // 4. Encode directly from WASM pixel buffer
    const bytes = this.encodeInPlaceFromPtr(ptr, curW, curH, opts.format, opts.quality, opts.metaKv);
    const t4 = performance.now();

    // 5. Release oversized scratch buffers immediately after capture
    this.releaseBuffers(curBytes > 12 * 1024 * 1024);

    return {
      bytes,
      width: curW,
      height: curH,
      orientMs: Number((t1 - t0).toFixed(2)),
      resizeMs: Number((t2 - t1).toFixed(2)),
      imagingMs: Number((t3 - t2).toFixed(2)),
      encodeMs: Number((t4 - t3).toFixed(2)),
      wasmMemoryBytes: exp.memory.buffer.byteLength,
    };
  }

  /**
   * Release thread-local Rust scratch buffers (and oversized pixel buffer if requested).
   */
  releaseBuffers(releasePixelBuf = false): void {
    const exp = this.exports;
    if (!exp) return;
    exp.wasm_release_buffers?.();
    if (releasePixelBuf && this.pixelBufPtr) {
      exp.wasm_dealloc(this.pixelBufPtr, this.pixelBufCap);
      this.pixelBufPtr = 0;
      this.pixelBufCap = 0;
    }
  }

  dispose(): void {
    if (!this.exports) return;
    this.releaseBuffers(true);
    if (this.paramsPtr) this.exports.wasm_dealloc(this.paramsPtr, this.paramsCap);
    if (this.lutPtr) this.exports.wasm_dealloc(this.lutPtr, 768);
    if (this.metaPtr) this.exports.wasm_dealloc(this.metaPtr, this.metaCap);
    this.paramsPtr = 0;
    this.paramsCap = 0;
    this.lutPtr = 0;
    this.metaPtr = 0;
    this.metaCap = 0;
    this.exports = null;
  }

  private encodeInPlaceFromPtr(
    ptr: number,
    width: number,
    height: number,
    format: 'jpeg' | 'png',
    quality: number,
    metaKv: string,
  ): Uint8Array {
    const exp = this.requireExports();
    const { ptr: mPtr, len: mLen } = this.writeMeta(metaKv);
    const outLen =
      format === 'png'
        ? exp.wasm_encode_png(ptr, width, height, mPtr, mLen)
        : exp.wasm_encode_jpeg(ptr, width, height, Math.max(1, Math.min(100, Math.round(quality))), mPtr, mLen);

    if (outLen === 0) {
      throw new CameraEngineError(
        'ENCODE_FAILED',
        `WASM ${format.toUpperCase()} encode failed (code ${exp.wasm_last_error_code()})`,
      );
    }
    const outPtr = exp.wasm_last_output_ptr();
    const out = new Uint8Array(outLen);
    out.set(new Uint8Array(exp.memory.buffer, outPtr, outLen));
    return out;
  }

  private requireExports(): WasmExports {
    if (!this.exports) {
      throw new CameraEngineError('WASM_NOT_LOADED', 'WasmBridge is not initialized');
    }
    return this.exports;
  }

  private ensurePixelBuffer(needed: number): number {
    const exp = this.requireExports();
    if (this.pixelBufCap >= needed && this.pixelBufPtr !== 0) {
      return this.pixelBufPtr;
    }
    if (this.pixelBufPtr !== 0) {
      exp.wasm_dealloc(this.pixelBufPtr, this.pixelBufCap);
      this.pixelBufPtr = 0;
      this.pixelBufCap = 0;
    }
    const ptr = exp.wasm_alloc(needed);
    if (ptr === 0) {
      throw new CameraEngineError('MEMORY_LIMIT_EXCEEDED', `WASM allocation failed for ${needed} bytes`);
    }
    this.pixelBufPtr = ptr;
    this.pixelBufCap = needed;
    return ptr;
  }

  private writeParams(params: Float32Array): number {
    const exp = this.requireExports();
    const byteLen = params.byteLength;
    if (this.paramsCap < byteLen || this.paramsPtr === 0) {
      if (this.paramsPtr) exp.wasm_dealloc(this.paramsPtr, this.paramsCap);
      this.paramsPtr = exp.wasm_alloc(byteLen);
      this.paramsCap = byteLen;
    }
    new Float32Array(exp.memory.buffer, this.paramsPtr, params.length).set(params);
    return this.paramsPtr;
  }

  private writeLut(lut: Uint8Array | null): number {
    if (!lut || lut.byteLength < 768) return 0;
    const exp = this.requireExports();
    if (!this.lutPtr) {
      this.lutPtr = exp.wasm_alloc(768);
    }
    new Uint8Array(exp.memory.buffer, this.lutPtr, 768).set(lut.subarray(0, 768));
    return this.lutPtr;
  }

  private writeMeta(metaKv: string): { ptr: number; len: number } {
    if (!metaKv) return { ptr: 0, len: 0 };
    const exp = this.requireExports();
    const bytes = this.textEncoder.encode(metaKv);
    if (this.metaCap < bytes.byteLength || this.metaPtr === 0) {
      if (this.metaPtr) exp.wasm_dealloc(this.metaPtr, this.metaCap);
      this.metaPtr = exp.wasm_alloc(bytes.byteLength);
      this.metaCap = bytes.byteLength;
    }
    new Uint8Array(exp.memory.buffer, this.metaPtr, bytes.byteLength).set(bytes);
    return { ptr: this.metaPtr, len: bytes.byteLength };
  }
}
