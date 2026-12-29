import { CaptureMetadata, EncodedImage, EncodeOptions, RawFrame } from './types.js';
import { WasmBridge } from './wasm-bridge.js';
export declare class ImageEncoder {
    private readonly wasm;
    constructor(wasm: WasmBridge);
    encode(frame: RawFrame, options: EncodeOptions): EncodedImage;
}
export declare function normalizeMetadata(input?: CaptureMetadata): CaptureMetadata;
/**
 * Serializes genuine capture metadata and separate processing profile to `key=value\n`
 * for the Rust EXIF IFD0/ExifIFD and PNG tEXt encoders. Never fabricates hardware fields.
 */
export declare function serializeMetadataKv(meta: CaptureMetadata): string;
