import { WasmBridge } from './wasm-bridge.js';

export type WorkerRequest =
  | { id: number; type: 'init'; wasmBytes: ArrayBuffer }
  | {
      id: number;
      type: 'orient';
      rgba: ArrayBuffer;
      width: number;
      height: number;
      rotationDeg: 0 | 90 | 180 | 270;
      flipH: boolean;
      flipV: boolean;
    }
  | {
      id: number;
      type: 'processImaging';
      rgba: ArrayBuffer;
      width: number;
      height: number;
      params: Float32Array;
      curveLut: Uint8Array | null;
    }
  | {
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

export type WorkerResponse =
  | { id: number; ok: true; result: unknown }
  | { id: number; ok: false; code: string; message: string };

const bridge = new WasmBridge();

async function handleRequest(
  req: WorkerRequest,
  reply: (msg: WorkerResponse, transfer?: Transferable[]) => void,
): Promise<void> {
  try {
    switch (req.type) {
      case 'init': {
        await bridge.load(req.wasmBytes);
        reply({ id: req.id, ok: true, result: { ready: true, wasmMemoryBytes: bridge.memoryBytes } });
        return;
      }
      case 'orient': {
        const res = bridge.orientRgba(
          new Uint8ClampedArray(req.rgba),
          req.width,
          req.height,
          req.rotationDeg,
          req.flipH,
          req.flipV,
        );
        const buf = res.rgba.buffer as ArrayBuffer;
        reply({ id: req.id, ok: true, result: { rgba: buf, width: res.width, height: res.height } }, [buf]);
        return;
      }
      case 'processImaging': {
        const out = bridge.processImaging(
          new Uint8ClampedArray(req.rgba),
          req.width,
          req.height,
          req.params,
          req.curveLut,
        );
        const buf = out.buffer as ArrayBuffer;
        reply({ id: req.id, ok: true, result: { rgba: buf } }, [buf]);
        return;
      }
      case 'developAndEncode': {
        const res = bridge.developAndEncode(new Uint8ClampedArray(req.rgba), req.width, req.height, {
          rotationDeg: req.rotationDeg,
          flipH: req.flipH,
          flipV: req.flipV,
          maxWidth: req.maxWidth,
          maxHeight: req.maxHeight,
          aspectNum: req.aspectNum,
          aspectDen: req.aspectDen,
          applyImaging: req.applyImaging,
          params: req.params,
          curveLut: req.curveLut,
          format: req.format,
          quality: req.quality,
          metaKv: req.metaKv,
        });
        const buf = res.bytes.buffer as ArrayBuffer;
        reply(
          {
            id: req.id,
            ok: true,
            result: {
              bytes: buf,
              width: res.width,
              height: res.height,
              orientMs: res.orientMs,
              resizeMs: res.resizeMs,
              imagingMs: res.imagingMs,
              encodeMs: res.encodeMs,
              wasmMemoryBytes: res.wasmMemoryBytes,
            },
          },
          [buf],
        );
        return;
      }
    }
  } catch (err) {
    const code = (err as { code?: string })?.code ?? 'WORKER_ERROR';
    const message = err instanceof Error ? err.message : String(err);
    reply({ id: req.id, ok: false, code, message });
  }
}

async function bootstrap(): Promise<void> {
  if (typeof self !== 'undefined' && typeof (self as unknown as { postMessage?: unknown }).postMessage === 'function') {
    const scope = self as unknown as {
      onmessage: ((ev: MessageEvent<WorkerRequest>) => void) | null;
      postMessage(msg: WorkerResponse, transfer?: Transferable[]): void;
    };
    scope.onmessage = (ev) => {
      void handleRequest(ev.data, (msg, transfer) => scope.postMessage(msg, transfer ?? []));
    };
    return;
  }

  const wt = await import('node:worker_threads');
  if (wt.parentPort) {
    const port = wt.parentPort;
    port.on('message', (req: WorkerRequest) => {
      void handleRequest(req, (msg, transfer) => {
        port.postMessage(msg, transfer as unknown as Array<import('node:worker_threads').TransferListItem>);
      });
    });
  }
}

void bootstrap();
