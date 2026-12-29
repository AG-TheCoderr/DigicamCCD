export type WorkerRequest = {
    id: number;
    type: 'init';
    wasmBytes: ArrayBuffer;
} | {
    id: number;
    type: 'orient';
    rgba: ArrayBuffer;
    width: number;
    height: number;
    rotationDeg: 0 | 90 | 180 | 270;
    flipH: boolean;
    flipV: boolean;
} | {
    id: number;
    type: 'processImaging';
    rgba: ArrayBuffer;
    width: number;
    height: number;
    params: Float32Array;
    curveLut: Uint8Array | null;
} | {
    id: number;
    type: 'developAndEncode';
    rgba: ArrayBuffer;
    width: number;
    height: number;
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
};
export type WorkerResponse = {
    id: number;
    ok: true;
    result: unknown;
} | {
    id: number;
    ok: false;
    code: string;
    message: string;
};
