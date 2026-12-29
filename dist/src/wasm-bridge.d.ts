export declare const MAX_WASM_PIXELS = 64000000;
/**
 * Runtime probe for WebAssembly SIMD128 support (minimal valid SIMD128 module).
 */
export declare function detectWasmSimd(): boolean;
export declare function resolveWasmBytes(source: string | URL | ArrayBuffer | Uint8Array): Promise<ArrayBuffer>;
export declare function validateDimensions(width: number, height: number, byteLen: number): number;
export declare class WasmBridge {
    private exports;
    private pixelBufPtr;
    private pixelBufCap;
    private paramsPtr;
    private paramsCap;
    private lutPtr;
    private metaPtr;
    private metaCap;
    private readonly textEncoder;
    get isReady(): boolean;
    get memoryBytes(): number;
    load(source: string | URL | ArrayBuffer | Uint8Array): Promise<void>;
    orientRgba(rgba: Uint8ClampedArray, width: number, height: number, rotationDeg: 0 | 90 | 180 | 270, flipH?: boolean, flipV?: boolean): {
        rgba: Uint8ClampedArray;
        width: number;
        height: number;
    };
    cropAndDownsampleRgba(rgba: Uint8ClampedArray, width: number, height: number, maxW: number, maxH: number, aspectNum: number, aspectDen: number): {
        rgba: Uint8ClampedArray;
        width: number;
        height: number;
    };
    processImaging(rgba: Uint8ClampedArray, width: number, height: number, params: Float32Array, curveLut: Uint8Array | null): Uint8ClampedArray;
    encodePng(rgba: Uint8ClampedArray, width: number, height: number, metaKv?: string): Uint8Array;
    encodeJpeg(rgba: Uint8ClampedArray, width: number, height: number, quality?: number, metaKv?: string): Uint8Array;
    /**
     * Fused single-copy develop + encode pipeline inside WASM linear memory:
     * orient -> antialiased crop/downsample (BEFORE expensive effects!) -> CCD imaging -> encode -> release scratch.
     */
    developAndEncode(rgba: Uint8ClampedArray, width: number, height: number, opts: {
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
    }): {
        bytes: Uint8Array;
        width: number;
        height: number;
        orientMs: number;
        resizeMs: number;
        imagingMs: number;
        encodeMs: number;
        wasmMemoryBytes: number;
    };
    /**
     * Release thread-local Rust scratch buffers (and oversized pixel buffer if requested).
     */
    releaseBuffers(releasePixelBuf?: boolean): void;
    dispose(): void;
    private encodeInPlaceFromPtr;
    private requireExports;
    private ensurePixelBuffer;
    private writeParams;
    private writeLut;
    private writeMeta;
}
