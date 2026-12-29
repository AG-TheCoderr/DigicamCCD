import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { BRIDGE_API_VERSION, CameraController, CameraEngine, CameraEngineError, IndexedDbGalleryBackend, MemoryGalleryBackend, MemorySettingsStorage, SETTINGS_SCHEMA_VERSION, } from '../src/index.js';
import { createFakeMediaHarness } from './helpers/fake-media.js';
import { CompactDigicamTestHarness } from './helpers/skin-harness-compact.js';
import { ProPanelTestHarness } from './helpers/skin-harness-pro.js';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WASM_PATH = path.resolve(__dirname, '../../pkg/imaging_wasm.wasm');
/** Minimal lossless PNG decoder (8-bit RGBA/RGB) for verifying actual encoded pixel output in Node. */
function decodePngRgba(pngBytes) {
    const view = new DataView(pngBytes.buffer, pngBytes.byteOffset, pngBytes.byteLength);
    assert.equal(view.getUint32(0), 0x89504e47, 'Valid PNG signature');
    let off = 8;
    let width = 0;
    let height = 0;
    let colorType = 6;
    const idatChunks = [];
    while (off + 8 <= pngBytes.byteLength) {
        const len = view.getUint32(off);
        const type = String.fromCharCode(pngBytes[off + 4], pngBytes[off + 5], pngBytes[off + 6], pngBytes[off + 7]);
        const dataStart = off + 8;
        if (type === 'IHDR') {
            width = view.getUint32(dataStart);
            height = view.getUint32(dataStart + 4);
            colorType = pngBytes[dataStart + 9];
        }
        else if (type === 'IDAT') {
            idatChunks.push(pngBytes.subarray(dataStart, dataStart + len));
        }
        else if (type === 'IEND') {
            break;
        }
        off = dataStart + len + 4;
    }
    const combined = Buffer.concat(idatChunks);
    const raw = zlib.inflateSync(combined);
    const bpp = colorType === 6 ? 4 : 3;
    const stride = width * bpp;
    const out = new Uint8Array(width * height * 4);
    const recon = new Uint8Array(height * stride);
    for (let y = 0; y < height; y++) {
        const filter = raw[y * (stride + 1)];
        const rowOff = y * (stride + 1) + 1;
        const dstOff = y * stride;
        for (let x = 0; x < stride; x++) {
            const f = raw[rowOff + x];
            const a = x >= bpp ? recon[dstOff + x - bpp] : 0;
            const b = y > 0 ? recon[dstOff - stride + x] : 0;
            const c = x >= bpp && y > 0 ? recon[dstOff - stride + x - bpp] : 0;
            let v = f;
            if (filter === 1)
                v = (f + a) & 0xff;
            else if (filter === 2)
                v = (f + b) & 0xff;
            else if (filter === 3)
                v = (f + ((a + b) >> 1)) & 0xff;
            else if (filter === 4) {
                const p = a + b - c;
                const pa = Math.abs(p - a);
                const pb = Math.abs(p - b);
                const pc = Math.abs(p - c);
                const pr = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
                v = (f + pr) & 0xff;
            }
            recon[dstOff + x] = v;
        }
        for (let x = 0; x < width; x++) {
            const oi = (y * width + x) * 4;
            const ri = dstOff + x * bpp;
            out[oi] = recon[ri];
            out[oi + 1] = recon[ri + 1];
            out[oi + 2] = recon[ri + 2];
            out[oi + 3] = bpp === 4 ? recon[ri + 3] : 255;
        }
    }
    return { width, height, rgba: out };
}
/**
 * Lightweight in-memory IDBFactory shim for testing IndexedDbGalleryBackend's
 * transactional commit/abort semantics and v1 -> v2 schema migration in Node.
 */
function createMockIdbFactory(opts) {
    const stores = new Map();
    let version = opts?.seedV1Records ? 1 : 0;
    if (opts?.seedV1Records) {
        const legacy = new Map();
        for (const r of opts.seedV1Records)
            legacy.set(r.id, r);
        stores.set('media', legacy);
    }
    const makeStoreHandle = (storeName, txRef) => {
        const map = stores.get(storeName);
        const indexNames = {
            contains: () => true,
        };
        const makeReq = (exec) => {
            const req = {};
            queueMicrotask(() => {
                if (txRef.aborted)
                    return;
                try {
                    req.result = exec();
                    req.onsuccess?.();
                }
                catch (err) {
                    req.error = err instanceof Error ? err : new Error(String(err));
                    req.onerror?.();
                }
            });
            return req;
        };
        return {
            indexNames,
            createIndex: () => ({}),
            put: (val) => makeReq(() => {
                txRef.pendingWrites.push(() => {
                    map.set(val.id, val);
                });
                return val.id;
            }),
            get: (key) => makeReq(() => map.get(key)),
            delete: (key) => makeReq(() => {
                txRef.pendingWrites.push(() => {
                    map.delete(key);
                });
                return undefined;
            }),
            count: () => makeReq(() => map.size),
            openCursor: () => {
                const entries = Array.from(map.values());
                let idx = 0;
                const req = {};
                const step = () => {
                    queueMicrotask(() => {
                        if (idx >= entries.length) {
                            req.result = null;
                            req.onsuccess?.();
                            return;
                        }
                        const cur = {
                            value: entries[idx],
                            continue: () => {
                                idx++;
                                step();
                            },
                        };
                        req.result = cur;
                        req.onsuccess?.();
                    });
                };
                step();
                return req;
            },
            index: () => ({
                openCursor: (_range, dir) => {
                    const entries = Array.from(map.values());
                    entries.sort((a, b) => dir === 'prev'
                        ? b.createdAtMs - a.createdAtMs || (b.id > a.id ? 1 : b.id < a.id ? -1 : 0)
                        : a.createdAtMs - b.createdAtMs || (a.id > b.id ? 1 : a.id < b.id ? -1 : 0));
                    let idx = 0;
                    const req = {};
                    const step = () => {
                        queueMicrotask(() => {
                            if (idx >= entries.length) {
                                req.result = null;
                                req.onsuccess?.();
                                return;
                            }
                            req.result = {
                                value: entries[idx],
                                continue: () => {
                                    idx++;
                                    step();
                                },
                                advance: (n) => {
                                    idx += n;
                                    step();
                                },
                            };
                            req.onsuccess?.();
                        });
                    };
                    step();
                    return req;
                },
            }),
        };
    };
    let activeUpgradeTxRef = null;
    const db = {
        objectStoreNames: {
            contains: (name) => stores.has(name),
        },
        createObjectStore: (name) => {
            const m = new Map();
            stores.set(name, m);
            return makeStoreHandle(name, activeUpgradeTxRef ?? { aborted: false, pendingWrites: [] });
        },
        transaction: (_names, mode, isUpgrade = false) => {
            const txRef = { aborted: false, pendingWrites: [] };
            if (isUpgrade)
                activeUpgradeTxRef = txRef;
            const tx = {
                error: null,
                oncomplete: null,
                onerror: null,
                onabort: null,
                objectStore: (name) => makeStoreHandle(name, txRef),
                abort: () => {
                    txRef.aborted = true;
                    txRef.pendingWrites = [];
                    tx.error = new Error('Transaction aborted');
                    setTimeout(() => tx.onabort?.(), 0);
                },
            };
            setTimeout(() => {
                if (txRef.aborted)
                    return;
                if (mode === 'readwrite' && !isUpgrade && txRef.pendingWrites.length > 0 && opts?.abortNextWriteAfterPut?.()) {
                    txRef.aborted = true;
                    txRef.pendingWrites = [];
                    tx.error = new Error('Simulated IDB abort after put before commit');
                    tx.onabort?.();
                    return;
                }
                for (const fn of txRef.pendingWrites)
                    fn();
                tx.oncomplete?.();
            }, 5);
            return tx;
        },
    };
    const factory = {
        open: (_name, targetVersion) => {
            const req = {};
            setTimeout(() => {
                req.result = db;
                if (version < targetVersion) {
                    const oldVersion = version;
                    version = targetVersion;
                    const upgradeTx = db.transaction(Array.from(stores.keys()), 'readwrite', true);
                    req.transaction = upgradeTx;
                    req.onupgradeneeded?.({ oldVersion });
                    // Wait for upgrade migration microtasks to flush before onsuccess
                    setTimeout(() => req.onsuccess?.(), 15);
                }
                else {
                    req.onsuccess?.();
                }
            }, 0);
            return req;
        },
    };
    return { factory, stores };
}
async function bootController(opts) {
    const harness = createFakeMediaHarness({
        width: opts?.width ?? 320,
        height: opts?.height ?? 240,
        openDelayMs: opts?.openDelayMs ?? 0,
        takePhotoResolution: null,
    });
    const engine = new CameraEngine({
        env: harness.env,
        useWorker: false,
    });
    const controller = new CameraController({
        engine,
        galleryBackend: opts?.galleryBackend,
        galleryOptions: opts?.galleryOptions ?? (opts?.galleryBackend ? undefined : { backend: new MemoryGalleryBackend() }),
        settingsStorage: opts?.settingsStorage ?? new MemorySettingsStorage(),
    });
    await controller.dispatch({ type: 'init', wasmSource: WASM_PATH });
    await controller.dispatch({ type: 'openCamera', options: { facingMode: 'environment' } });
    return { controller, engine, harness };
}
test('Bridge 01.1 #1: Blocked first save rejects overlapping second capture cleanly without corrupting first', async () => {
    const mem = new MemoryGalleryBackend();
    let releaseFirstSave;
    let firstSaveStarted;
    const firstSaveStartedPromise = new Promise((r) => {
        firstSaveStarted = r;
    });
    const blockingBackend = {
        kind: 'memory',
        durability: 'temporary-memory',
        async put(rec) {
            firstSaveStarted();
            await new Promise((r) => {
                releaseFirstSave = r;
            });
            return mem.put(rec);
        },
        get: (id) => mem.get(id),
        getMeta: (id) => mem.getMeta(id),
        getOriginal: (id) => mem.getOriginal(id),
        getThumbnail: (id) => mem.getThumbnail(id),
        putThumbnail: (id, b, m, s) => mem.putThumbnail(id, b, m, s),
        listSummaries: (o, l) => mem.listSummaries(o, l),
        listPage: (c, l) => mem.listPage(c, l),
        getIndexOf: (id) => mem.getIndexOf(id),
        getAtIndex: (i) => mem.getAtIndex(i),
        updateFavorite: (id, f) => mem.updateFavorite(id, f),
        delete: (id) => mem.delete(id),
        count: () => mem.count(),
    };
    const { controller } = await bootController({ galleryBackend: blockingBackend });
    try {
        const firstCapture = controller.dispatch({ type: 'capturePhoto' });
        await firstSaveStartedPromise;
        assert.equal(controller.getSnapshot().shutter.capturePhase, 'saving');
        assert.equal(controller.getSnapshot().shutter.readyForNextCapture, false);
        // Attempt overlapping second capture while first is still saving -> must reject cleanly
        await assert.rejects(controller.dispatch({ type: 'capturePhoto' }), (err) => err instanceof CameraEngineError && err.code === 'CAPTURE_BUSY');
        // Release first save -> completes intact with exactly 1 saved photo
        releaseFirstSave();
        const firstOutcome = await firstCapture;
        assert.equal(firstOutcome.persisted, true);
        assert.ok(firstOutcome.mediaId);
        assert.equal(controller.getSnapshot().gallery.totalCount, 1);
        assert.equal(controller.getSnapshot().shutter.readyForNextCapture, true);
    }
    finally {
        controller.dispose();
    }
});
test('Bridge 01.1 #2: Failing every burst write reports zero saved, accurate counts, and never emits saved phase', async () => {
    const mem = new MemoryGalleryBackend();
    const alwaysFailBackend = {
        kind: 'memory',
        durability: 'temporary-memory',
        async put() {
            throw new Error('Disk full');
        },
        get: (id) => mem.get(id),
        listSummaries: (o, l) => mem.listSummaries(o, l),
        updateFavorite: (id, f) => mem.updateFavorite(id, f),
        delete: (id) => mem.delete(id),
        count: () => mem.count(),
    };
    const { controller } = await bootController({ galleryBackend: alwaysFailBackend });
    try {
        const phases = [];
        controller.on('shutter:phase', ({ phase }) => phases.push(phase));
        const res = await controller.dispatch({ type: 'startBurst', count: 3, intervalMs: 0 });
        assert.equal(res.summary.requested, 3);
        assert.equal(res.summary.acquired, 3);
        assert.equal(res.summary.developed, 3);
        assert.equal(res.summary.saved, 0);
        assert.equal(res.summary.failed, 3);
        assert.equal(res.summary.cancelled, 0);
        assert.equal(res.summary.failedMediaIds.length, 3);
        assert.equal(phases.includes('saved'), false, 'Burst with zero saved photos must never emit saved phase');
        assert.equal(phases.includes('failed'), true);
        assert.equal(controller.getSnapshot().gallery.totalCount, 0);
        assert.equal(controller.getSnapshot().gallery.unsavedFallbackCount, 3);
    }
    finally {
        controller.dispose();
    }
});
test('Bridge 01.1 #3: IndexedDB transaction abort after put settles failed; retrying same mediaId commits exactly one record', async () => {
    let abortOnce = true;
    const mockIdb = createMockIdbFactory({
        abortNextWriteAfterPut: () => {
            if (abortOnce) {
                abortOnce = false;
                return true;
            }
            return false;
        },
    });
    const idbBackend = new IndexedDbGalleryBackend('test-abort-db', mockIdb.factory);
    const { controller } = await bootController({ galleryBackend: idbBackend });
    try {
        assert.equal(controller.getSnapshot().gallery.storageDurability, 'durable-indexeddb');
        const first = await controller.dispatch({ type: 'capturePhoto' });
        assert.equal(first.persisted, false);
        assert.equal(first.mediaId, null);
        assert.ok(first.fallbackDownloadId);
        assert.equal(controller.getSnapshot().gallery.totalCount, 0);
        // Retry with the exact same mediaId -> succeeds and commits exactly 1 record
        const retried = await controller.dispatch({
            type: 'retryFailedSave',
            mediaId: first.fallbackDownloadId,
        });
        assert.equal(retried.persisted, true);
        assert.equal(retried.mediaId, first.fallbackDownloadId);
        assert.equal(controller.getSnapshot().gallery.totalCount, 1);
        assert.equal(controller.getSnapshot().gallery.unsavedFallbackCount, 0);
        assert.equal(await idbBackend.count(), 1);
    }
    finally {
        controller.dispose();
    }
});
test('Bridge 01.1 #4 & #5: 501 photos with timestamp ties paginate deterministically with zero original reads, preserve selection across inserts', async () => {
    const mem = new MemoryGalleryBackend();
    const baseTs = 1700000000000;
    // Seed 501 photos with intentional timestamp ties (groups of 5 sharing identical timestamps)
    for (let i = 0; i < 501; i++) {
        const id = `photo-${String(i).padStart(4, '0')}`;
        await mem.put({
            id,
            kind: 'photo',
            createdAtMs: baseTs + Math.floor(i / 5) * 1000,
            mimeType: 'image/jpeg',
            format: 'jpeg',
            width: 320,
            height: 240,
            byteLength: 4,
            favorite: false,
            bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]),
        });
    }
    mem.originalReads = 0;
    const { controller } = await bootController({ galleryBackend: mem });
    try {
        // Traverse 26 pages of 20 via cursor pagination -> 501 unique items, zero duplicates/omissions
        const seen = new Set();
        let cursor = null;
        let pages = 0;
        let oldestId = '';
        while (true) {
            const page = await controller.dispatch({ type: 'listMedia', cursor, limit: 20 });
            pages++;
            for (const item of page.items) {
                assert.equal(seen.has(item.id), false, `Duplicate item ${item.id} across pages`);
                seen.add(item.id);
                oldestId = item.id;
            }
            if (!page.nextCursor)
                break;
            cursor = page.nextCursor;
        }
        assert.equal(pages, 26);
        assert.equal(seen.size, 501);
        assert.equal(mem.originalReads, 0, 'Browsing 26 pages must read ZERO original media files');
        // Open the oldest photo directly by ID (beyond the old 500 limit!)
        const pbBefore = await controller.dispatch({
            type: 'openPlayback',
            mediaId: oldestId,
        });
        assert.equal(pbBefore.currentMediaId, oldestId);
        assert.equal(pbBefore.currentIndex, 500);
        assert.equal(pbBefore.totalCount, 501);
        assert.equal(mem.originalReads, 0);
        // Fetch playback URL for that single photo -> reads EXACTLY 1 original
        const url = await controller.dispatch({ type: 'getPlaybackUrl', mediaId: oldestId });
        assert.ok(url);
        assert.equal(mem.originalReads, 1, 'Opening one photo must read exactly that one original');
        // Insert a brand-new newest photo -> selection stays pinned on oldestId (index shifts 500 -> 501)
        const cap = await controller.dispatch({ type: 'capturePhoto' });
        assert.equal(cap.persisted, true);
        const pbAfter = controller.getSnapshot().gallery.playback;
        assert.equal(pbAfter.currentMediaId, oldestId);
        assert.equal(pbAfter.currentIndex, 501);
        assert.equal(pbAfter.totalCount, 502);
    }
    finally {
        controller.dispose();
    }
});
test('Bridge 01.1 #6: Invalid JPEG quality rejects atomically without mutating format or quality', async () => {
    const { controller } = await bootController();
    try {
        assert.equal(controller.getSnapshot().resolutionFormat.stillFormat, 'jpeg');
        assert.equal(controller.getSnapshot().resolutionFormat.jpegQuality, 0.92);
        for (const badQuality of [NaN, Infinity, -0.5, 0, 1.5]) {
            await assert.rejects(controller.dispatch({ type: 'setStillFormat', format: 'png', quality: badQuality }), (err) => err instanceof CameraEngineError && err.code === 'INVALID_PARAMS');
            // Format MUST still be 'jpeg' and quality MUST still be 0.92
            assert.equal(controller.getSnapshot().resolutionFormat.stillFormat, 'jpeg');
            assert.equal(controller.getSnapshot().resolutionFormat.jpegQuality, 0.92);
        }
    }
    finally {
        controller.dispose();
    }
});
test('Bridge 01.1 #7: Muted live track reports not ready and rejects capture; unmute restores readiness without session restart', async () => {
    const { controller, harness } = await bootController();
    try {
        const trackCtrl = harness.getLastTrack();
        const sessionBefore = controller.getSnapshot().session.sessionId;
        assert.equal(controller.getSnapshot().shutter.readyForNextCapture, true);
        trackCtrl.simulateTrackMute();
        assert.equal(controller.getSnapshot().session.streamHealth, 'muted');
        assert.equal(controller.getSnapshot().shutter.readyForNextCapture, false);
        await assert.rejects(controller.dispatch({ type: 'capturePhoto' }), (err) => err instanceof CameraEngineError && err.code === 'INVALID_STATE');
        trackCtrl.simulateTrackUnmute();
        assert.equal(controller.getSnapshot().session.streamHealth, 'live');
        assert.equal(controller.getSnapshot().session.sessionId, sessionBefore);
        assert.equal(controller.getSnapshot().shutter.readyForNextCapture, true);
        const out = await controller.dispatch({ type: 'capturePhoto' });
        assert.equal(out.persisted, true);
    }
    finally {
        controller.dispose();
    }
});
test('Bridge 01.1 #8: Switching cameras during pending half-press prevents old gesture from capturing on new camera', async () => {
    const { controller, harness } = await bootController();
    try {
        const track = harness.getLastTrack().track;
        const origApply = track.applyConstraints.bind(track);
        track.applyConstraints = async (c) => {
            await new Promise((r) => setTimeout(r, 50));
            return origApply(c);
        };
        const oldGid = controller.shutter.allocateGestureId();
        const halfPromise = controller.dispatch({ type: 'prepareFocus', gestureId: oldGid }).catch(() => null);
        await new Promise((r) => setTimeout(r, 10));
        // Switch camera while old half-press is pending
        await controller.dispatch({ type: 'switchCamera', options: { facingMode: 'user' } });
        await halfPromise;
        // Attempting capture with the old gestureId from the previous camera session must be rejected
        await assert.rejects(controller.dispatch({ type: 'capturePhoto', gestureId: oldGid }), (err) => err instanceof CameraEngineError &&
            (err.code === 'STALE_OPERATION' || err.code === 'CAPTURE_ABORTED'));
        assert.equal(controller.getSnapshot().gallery.totalCount, 0);
    }
    finally {
        controller.dispose();
    }
});
test('Bridge 01.1 #9: Swapping skins while an accepted photo is saving preserves the save without session restart or stale callbacks', async () => {
    const mem = new MemoryGalleryBackend();
    let releaseSave;
    let saveStarted;
    const saveStartedPromise = new Promise((r) => {
        saveStarted = r;
    });
    const delayedBackend = {
        kind: 'memory',
        durability: 'temporary-memory',
        async put(rec) {
            saveStarted();
            await new Promise((r) => {
                releaseSave = r;
            });
            return mem.put(rec);
        },
        get: (id) => mem.get(id),
        getMeta: (id) => mem.getMeta(id),
        getOriginal: (id) => mem.getOriginal(id),
        getThumbnail: (id) => mem.getThumbnail(id),
        putThumbnail: (id, b, m, s) => mem.putThumbnail(id, b, m, s),
        listSummaries: (o, l) => mem.listSummaries(o, l),
        listPage: (c, l) => mem.listPage(c, l),
        getIndexOf: (id) => mem.getIndexOf(id),
        getAtIndex: (i) => mem.getAtIndex(i),
        updateFavorite: (id, f) => mem.updateFavorite(id, f),
        delete: (id) => mem.delete(id),
        count: () => mem.count(),
    };
    const { controller } = await bootController({ galleryBackend: delayedBackend });
    try {
        const compact = new CompactDigicamTestHarness();
        const pro = new ProPanelTestHarness();
        const sessionBefore = controller.getSnapshot().session.sessionId;
        controller.mountSkin(compact);
        const capturePromise = compact.pressFullShutter();
        await saveStartedPromise;
        const compactSnapshotsBeforeSwap = compact.snapshotUpdates;
        // Hot-swap skins WHILE the accepted photo is in 'saving' phase!
        controller.mountSkin(pro);
        assert.equal(compact.mounted, false);
        assert.equal(pro.mounted, true);
        releaseSave();
        const outcome = await capturePromise;
        assert.equal(outcome.persisted, true);
        assert.equal(controller.getSnapshot().gallery.totalCount, 1);
        assert.equal(controller.getSnapshot().session.sessionId, sessionBefore);
        // Compact skin received ZERO stale callbacks after unmount; Pro skin received the saved event
        assert.equal(compact.capturedOutcomes.length, 0);
        assert.equal(compact.snapshotUpdates, compactSnapshotsBeforeSwap);
        assert.equal(pro.capturedOutcomes.length, 1);
    }
    finally {
        controller.dispose();
    }
});
test('Bridge 01.1 #10: Actual encoded PNG pixels verify real digital zoom crop and independent front-camera mirrorOutput', async () => {
    const { controller, harness } = await bootController({ width: 320, height: 240 });
    try {
        // Switch to front camera and use lossless PNG + neutral-digital for exact pixel verification
        await controller.dispatch({ type: 'switchCamera', options: { facingMode: 'user' } });
        await controller.dispatch({ type: 'setProfile', profileId: 'neutral-digital' });
        await controller.dispatch({ type: 'setNeutralBypass', enabled: true });
        await controller.dispatch({ type: 'setStillFormat', format: 'png' });
        // Override harness frame extraction to produce a crisp directional quadrant marker:
        // Top-Left = RED (240,20,20), Top-Right = BLUE (20,20,240), Center 80x60 = GREEN (20,240,20)
        const origExtract = harness.env.extractFrame;
        harness.env.extractFrame = async () => {
            const w = 320;
            const h = 240;
            const rgba = new Uint8ClampedArray(w * h * 4);
            for (let y = 0; y < h; y++) {
                for (let x = 0; x < w; x++) {
                    const i = (y * w + x) * 4;
                    const inCenter = x >= 120 && x < 200 && y >= 90 && y < 150;
                    if (inCenter) {
                        rgba[i] = 20;
                        rgba[i + 1] = 240;
                        rgba[i + 2] = 20;
                    }
                    else if (x < w / 2) {
                        rgba[i] = 240;
                        rgba[i + 1] = 20;
                        rgba[i + 2] = 20; // Left = RED
                    }
                    else {
                        rgba[i] = 20;
                        rgba[i + 1] = 20;
                        rgba[i + 2] = 240; // Right = BLUE
                    }
                    rgba[i + 3] = 255;
                }
            }
            return { width: w, height: h, rgba, sourceTimestampMs: performance.now(), captureSource: 'grabFrame' };
        };
        // 1. Unmirrored capture at 1x -> Left pixel is RED, Right pixel is BLUE
        await controller.dispatch({ type: 'setViewfinderOptions', patch: { mirrorFrontOutput: false } });
        await controller.dispatch({ type: 'setDigitalZoom', zoom: 1 });
        const unmirrored = await controller.dispatch({ type: 'capturePhoto' });
        const img1 = decodePngRgba(unmirrored.still.image.bytes);
        assert.equal(img1.width, 320);
        assert.equal(img1.height, 240);
        const left1 = (10 * img1.width + 10) * 4;
        const right1 = (10 * img1.width + (img1.width - 10)) * 4;
        assert.ok(img1.rgba[left1] > 180 && img1.rgba[left1 + 2] < 80, 'Unmirrored left should be RED');
        assert.ok(img1.rgba[right1 + 2] > 180 && img1.rgba[right1] < 80, 'Unmirrored right should be BLUE');
        // 2. Mirrored output capture at 1x -> Left pixel becomes BLUE, Right pixel becomes RED!
        await controller.dispatch({ type: 'setViewfinderOptions', patch: { mirrorFrontOutput: true } });
        const mirrored = await controller.dispatch({ type: 'capturePhoto' });
        const img2 = decodePngRgba(mirrored.still.image.bytes);
        const left2 = (10 * img2.width + 10) * 4;
        const right2 = (10 * img2.width + (img2.width - 10)) * 4;
        assert.ok(img2.rgba[left2 + 2] > 180 && img2.rgba[left2] < 80, 'Mirrored left should be BLUE');
        assert.ok(img2.rgba[right2] > 180 && img2.rgba[right2 + 2] < 80, 'Mirrored right should be RED');
        // 3. 2x digital zoom -> actual encoded pixels cropped to 160x120 (never upscaled!), center is GREEN
        await controller.dispatch({ type: 'setViewfinderOptions', patch: { mirrorFrontOutput: false } });
        await controller.dispatch({ type: 'setDigitalZoom', zoom: 2 });
        const zoomed = await controller.dispatch({ type: 'capturePhoto' });
        const img3 = decodePngRgba(zoomed.still.image.bytes);
        assert.equal(img3.width, 160, '2x digital zoom on 320x240 must crop to 160px width without upscaling');
        assert.equal(img3.height, 120, '2x digital zoom on 320x240 must crop to 120px height without upscaling');
        const center3 = (60 * img3.width + 80) * 4;
        assert.ok(img3.rgba[center3 + 1] > 180, 'Center of 2x cropped PNG should be GREEN');
        harness.env.extractFrame = origExtract;
    }
    finally {
        controller.dispose();
    }
});
test('Bridge 01.1 #11: Two independent skins exclusively use SkinContext for shoot, browse, playback, download, retry, and mount-error cleanup', async () => {
    let failOnce = true;
    const mem = new MemoryGalleryBackend();
    const flaky = {
        kind: 'memory',
        durability: 'temporary-memory',
        async put(rec) {
            if (failOnce) {
                failOnce = false;
                throw new Error('Transient storage error');
            }
            return mem.put(rec);
        },
        get: (id) => mem.get(id),
        getMeta: (id) => mem.getMeta(id),
        getOriginal: (id) => mem.getOriginal(id),
        getThumbnail: (id) => mem.getThumbnail(id),
        putThumbnail: (id, b, m, s) => mem.putThumbnail(id, b, m, s),
        listSummaries: (o, l) => mem.listSummaries(o, l),
        listPage: (c, l) => mem.listPage(c, l),
        getIndexOf: (id) => mem.getIndexOf(id),
        getAtIndex: (i) => mem.getAtIndex(i),
        updateFavorite: (id, f) => mem.updateFavorite(id, f),
        delete: (id) => mem.delete(id),
        count: () => mem.count(),
    };
    const { controller } = await bootController({ galleryBackend: flaky });
    try {
        let ctxA = null;
        const skinA = {
            manifest: new CompactDigicamTestHarness().manifest,
            mount(ctx) {
                ctxA = ctx;
            },
            unmount() { },
        };
        let ctxB = null;
        const skinB = {
            manifest: new ProPanelTestHarness().manifest,
            mount(ctx) {
                ctxB = ctx;
            },
            unmount() { },
        };
        // Skin A shoots (fails save), lists failed saves, downloads fallback, and retries strictly via SkinContext
        controller.mountSkin(skinA);
        assert.equal(ctxA.bridgeApiVersion, BRIDGE_API_VERSION);
        const gid = ctxA.allocateGestureId();
        const first = await ctxA.dispatch({ type: 'capturePhoto', gestureId: gid });
        assert.equal(first.persisted, false);
        const failedList = await ctxA.dispatch({ type: 'listFailedSaves' });
        assert.equal(failedList.length, 1);
        const dlUrl = await ctxA.dispatch({
            type: 'createDownloadUrl',
            mediaId: failedList[0].id,
        });
        assert.ok(dlUrl);
        assert.equal(controller.gallery.getActiveObjectUrlCount(), 1);
        const retried = await ctxA.dispatch({
            type: 'retryFailedSave',
            mediaId: failedList[0].id,
        });
        assert.equal(retried.persisted, true);
        // Swap to Skin B -> Skin A's managed URL is automatically revoked!
        controller.mountSkin(skinB);
        assert.equal(controller.gallery.getActiveObjectUrlCount(), 0);
        // Stale Skin A dispatch is rejected
        await assert.rejects(ctxA.dispatch({ type: 'capturePhoto' }));
        // Skin B browses, opens playback, and gets playback URL exclusively via SkinContext
        const list = await ctxB.dispatch({
            type: 'listMedia',
            offset: 0,
            limit: 10,
        });
        assert.equal(list.total, 1);
        await ctxB.dispatch({ type: 'openPlayback', mediaId: list.items[0].id });
        const pbUrl = await ctxB.dispatch({
            type: 'getPlaybackUrl',
            mediaId: list.items[0].id,
        });
        assert.ok(pbUrl);
        assert.equal(controller.gallery.getActiveObjectUrlCount(), 1);
        // Mount-failure cleanup: a skin that attaches a viewfinder then throws during mount must leave 0 leaked surfaces
        const brokenSkin = {
            manifest: { ...skinA.manifest, id: 'broken-skin' },
            mount(ctx) {
                ctx.attachViewfinder({ id: 'leaked-vf', onFrame() { } });
                throw new Error('Mount exploded');
            },
            unmount() { },
        };
        assert.throws(() => controller.mountSkin(brokenSkin), /Mount exploded/);
        assert.equal(controller.getSnapshot().viewfinder.surfaceCount, 0);
        assert.equal(controller.gallery.getActiveObjectUrlCount(), 0);
    }
    finally {
        controller.dispose();
    }
});
test('Bridge 01.1 #12: Failed thumbnails produce placeholder (not truncated JPEG), favorite/delete races safe, settings v2 persists custom profiles, idempotent stopVideo, and v1->v2 IDB migration', async () => {
    // Part A: Failed thumbnail + favorite/delete race safety
    const mem = new MemoryGalleryBackend();
    const releaseThumbs = [];
    const { controller } = await bootController({
        galleryOptions: {
            backend: mem,
            thumbnailGenerator: async () => {
                await new Promise((r) => {
                    releaseThumbs.push(r);
                });
                throw new Error('Simulated corrupt JPEG decode failure');
            },
        },
    });
    try {
        const c1 = await controller.dispatch({ type: 'capturePhoto' });
        const c2 = await controller.dispatch({ type: 'capturePhoto' });
        // Before slow thumbnail finishes: favorite c1, delete c2!
        await controller.dispatch({ type: 'toggleFavorite', mediaId: c1.mediaId });
        await controller.dispatch({ type: 'deleteMedia', mediaId: c2.mediaId });
        for (const r of releaseThumbs)
            r();
        await new Promise((r) => setTimeout(r, 30));
        // c1 must STILL be favorite=true AND have honest SVG placeholder (NOT truncated JPEG!)
        const meta1 = await controller.gallery.getMediaMeta(c1.mediaId);
        assert.equal(meta1?.favorite, true);
        assert.equal(meta1?.thumbnailStatus, 'placeholder');
        const thumb1 = await controller.gallery.getThumbnail(c1.mediaId);
        assert.equal(thumb1?.mimeType, 'image/svg+xml');
        // c2 must NOT be resurrected by its finishing thumbnail job!
        assert.equal(await controller.gallery.getMediaMeta(c2.mediaId), null);
        assert.equal(controller.getSnapshot().gallery.totalCount, 1);
        // Part B: Idempotent concurrent stopVideo produces exactly ONE gallery video entry
        await controller.dispatch({ type: 'startVideo' });
        await new Promise((r) => setTimeout(r, 30));
        const [v1, v2] = await Promise.all([
            controller.dispatch({ type: 'stopVideo' }),
            controller.dispatch({ type: 'stopVideo' }),
        ]);
        assert.equal(v1.operationId, v2.operationId);
        assert.equal(v1.mediaId, v2.mediaId);
        assert.equal(controller.getSnapshot().gallery.totalCount, 2);
    }
    finally {
        controller.dispose();
    }
    // Part C: Settings v2 persistence (custom profile + dev param + mirrorFrontOutput restored on restart)
    const settingsStorage = new MemorySettingsStorage();
    const boot1 = await bootController({ settingsStorage });
    try {
        await boot1.controller.dispatch({ type: 'setDevelopmentParam', key: 'contrast', value: 1.35 });
        await boot1.controller.dispatch({ type: 'saveCustomProfile', name: 'My Y2K Look' });
        await boot1.controller.dispatch({ type: 'setViewfinderOptions', patch: { mirrorFrontOutput: true } });
        await boot1.controller.dispatch({ type: 'capturePhoto' });
    }
    finally {
        boot1.controller.dispose();
    }
    const boot2 = await bootController({ settingsStorage });
    try {
        const snap2 = boot2.controller.getSnapshot();
        assert.equal(snap2.viewfinder.mirrorFrontOutput, true);
        assert.equal(snap2.development.customProfiles.length, 1);
        assert.equal(snap2.development.customProfiles[0]?.name, 'My Y2K Look');
        assert.equal(snap2.development.config.contrast, 1.35);
        assert.equal(SETTINGS_SCHEMA_VERSION, 2);
    }
    finally {
        boot2.controller.dispose();
    }
    // Part D: Non-destructive v1 -> v2 IndexedDB gallery migration
    const seedRecord = {
        id: 'legacy-v1-photo',
        kind: 'photo',
        createdAtMs: 1690000000000,
        mimeType: 'image/jpeg',
        format: 'jpeg',
        width: 640,
        height: 480,
        byteLength: 4,
        favorite: true,
        bytes: new Uint8Array([0xff, 0xd8, 0xaa, 0xd9]),
    };
    const mockV1Idb = createMockIdbFactory({ seedV1Records: [seedRecord] });
    const migratedBackend = new IndexedDbGalleryBackend('legacy-migration-db', mockV1Idb.factory);
    assert.equal(await migratedBackend.count(), 1);
    const migratedMeta = await migratedBackend.getMeta('legacy-v1-photo');
    const migratedOrig = await migratedBackend.getOriginal('legacy-v1-photo');
    assert.equal(migratedMeta?.favorite, true);
    assert.deepEqual(Array.from(migratedOrig?.bytes ?? []), [0xff, 0xd8, 0xaa, 0xd9]);
});
