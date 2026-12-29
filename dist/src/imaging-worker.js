import { WasmBridge } from './wasm-bridge.js';
const bridge = new WasmBridge();
async function handleRequest(req, reply) {
    try {
        switch (req.type) {
            case 'init': {
                await bridge.load(req.wasmBytes);
                reply({ id: req.id, ok: true, result: { ready: true, wasmMemoryBytes: bridge.memoryBytes } });
                return;
            }
            case 'orient': {
                const res = bridge.orientRgba(new Uint8ClampedArray(req.rgba), req.width, req.height, req.rotationDeg, req.flipH, req.flipV);
                const buf = res.rgba.buffer;
                reply({ id: req.id, ok: true, result: { rgba: buf, width: res.width, height: res.height } }, [buf]);
                return;
            }
            case 'processImaging': {
                const out = bridge.processImaging(new Uint8ClampedArray(req.rgba), req.width, req.height, req.params, req.curveLut);
                const buf = out.buffer;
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
                const buf = res.bytes.buffer;
                reply({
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
                }, [buf]);
                return;
            }
        }
    }
    catch (err) {
        const code = err?.code ?? 'WORKER_ERROR';
        const message = err instanceof Error ? err.message : String(err);
        reply({ id: req.id, ok: false, code, message });
    }
}
async function bootstrap() {
    if (typeof self !== 'undefined' && typeof self.postMessage === 'function') {
        const scope = self;
        scope.onmessage = (ev) => {
            void handleRequest(ev.data, (msg, transfer) => scope.postMessage(msg, transfer ?? []));
        };
        return;
    }
    const wt = await import('node:worker_threads');
    if (wt.parentPort) {
        const port = wt.parentPort;
        port.on('message', (req) => {
            void handleRequest(req, (msg, transfer) => {
                port.postMessage(msg, transfer);
            });
        });
    }
}
void bootstrap();
