import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { CameraController, CameraEngine, CameraEngineError, MemoryGalleryBackend, MemorySettingsStorage, } from '../src/index.js';
import { createFakeMediaHarness } from './helpers/fake-media.js';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WASM_PATH = path.resolve(__dirname, '../../pkg/imaging_wasm.wasm');
async function boot(opts) {
    const harness = createFakeMediaHarness({ width: 320, height: 240, takePhotoResolution: null });
    const engine = new CameraEngine({ env: harness.env, useWorker: false });
    const controller = new CameraController({
        engine,
        galleryOptions: {
            backend: opts?.galleryBackend ?? new MemoryGalleryBackend(),
            maxUnsavedFallbackBytes: opts?.maxUnsavedFallbackBytes,
        },
        settingsStorage: new MemorySettingsStorage(),
    });
    await controller.dispatch({ type: 'init', wasmSource: WASM_PATH });
    await controller.dispatch({ type: 'openCamera', options: { facingMode: 'environment' } });
    return { controller, harness };
}
test('Bridge 01.1 Fix #1: Closing or switching camera during video recording settles lock and allows capture after reopen', async () => {
    const { controller } = await boot();
    try {
        // Part A: Close during active video recording -> reopen -> capture must succeed
        await controller.dispatch({ type: 'startVideo' });
        assert.equal(controller.getSnapshot().shutter.isRecording, true);
        assert.equal(controller.getSnapshot().shutter.readyForNextCapture, false);
        await controller.dispatch({ type: 'closeCamera' });
        assert.equal(controller.getSnapshot().shutter.isRecording, false);
        assert.equal(controller.getSnapshot().shutter.activeOperationId, null);
        await controller.dispatch({ type: 'openCamera', options: { facingMode: 'environment' } });
        assert.equal(controller.getSnapshot().shutter.readyForNextCapture, true);
        const shot1 = await controller.dispatch({ type: 'capturePhoto' });
        assert.equal(shot1.persisted, true);
        // Part B: Switch camera during active video recording -> capture on new camera must succeed
        await controller.dispatch({ type: 'startVideo' });
        assert.equal(controller.getSnapshot().shutter.isRecording, true);
        await controller.dispatch({ type: 'switchCamera' });
        assert.equal(controller.getSnapshot().shutter.isRecording, false);
        assert.equal(controller.getSnapshot().shutter.activeOperationId, null);
        assert.equal(controller.getSnapshot().shutter.readyForNextCapture, true);
        const shot2 = await controller.dispatch({ type: 'capturePhoto' });
        assert.equal(shot2.persisted, true);
        assert.equal(controller.getSnapshot().gallery.totalCount, 2);
    }
    finally {
        controller.dispose();
    }
});
test('Bridge 01.1 Fix #2: Committed photo stays persisted even when post-commit count/refresh query fails', async () => {
    const mem = new MemoryGalleryBackend();
    let failCountOnce = true;
    const flakyCountBackend = {
        kind: 'memory',
        durability: 'temporary-memory',
        put: (rec) => mem.put(rec),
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
        async count() {
            if (failCountOnce) {
                failCountOnce = false;
                throw new Error('Transient count() query failure after commit');
            }
            return mem.count();
        },
    };
    const { controller } = await boot({ galleryBackend: flakyCountBackend });
    try {
        const outcome = await controller.dispatch({ type: 'capturePhoto' });
        assert.equal(outcome.persisted, true, 'Committed photo must remain persisted');
        assert.ok(outcome.mediaId);
        assert.equal(outcome.fallbackDownloadId, undefined);
        assert.equal(controller.getSnapshot().gallery.unsavedFallbackCount, 0);
        assert.equal(controller.getSnapshot().gallery.totalCount, 1);
        assert.equal(await mem.count(), 1);
    }
    finally {
        controller.dispose();
    }
});
test('Bridge 01.1 Fix #3: Accepted photo is retained on quota failure and exhausted recovery capacity blocks further captures', async () => {
    const mem = new MemoryGalleryBackend();
    const alwaysQuotaFail = {
        kind: 'memory',
        durability: 'temporary-memory',
        async put() {
            throw new Error('QuotaExceededError: storage full');
        },
        get: (id) => mem.get(id),
        listSummaries: (o, l) => mem.listSummaries(o, l),
        updateFavorite: (id, f) => mem.updateFavorite(id, f),
        delete: (id) => mem.delete(id),
        count: () => mem.count(),
    };
    // Tiny 1 KB recovery limit so the first failed photo exhausts fallback capacity
    const { controller } = await boot({
        galleryBackend: alwaysQuotaFail,
        maxUnsavedFallbackBytes: 1024,
    });
    try {
        // First capture fails storage, but its accepted encoded photo MUST be retained (never lost!)
        const first = await controller.dispatch({ type: 'capturePhoto' });
        assert.equal(first.persisted, false);
        assert.ok(first.fallbackDownloadId);
        assert.equal(controller.getSnapshot().gallery.unsavedFallbackCount, 1);
        // Recovery buffer is now exhausted -> readyForNextCapture is false & second capture is blocked upfront
        assert.equal(controller.getSnapshot().shutter.readyForNextCapture, false);
        await assert.rejects(controller.dispatch({ type: 'capturePhoto' }), (err) => err instanceof CameraEngineError && err.code === 'MEMORY_LIMIT_EXCEEDED');
        // Explicitly discarding the failed item frees capacity and restores capture readiness
        await controller.dispatch({ type: 'discardFailedSave', mediaId: first.fallbackDownloadId });
        assert.equal(controller.getSnapshot().gallery.unsavedFallbackCount, 0);
        assert.equal(controller.getSnapshot().shutter.readyForNextCapture, true);
    }
    finally {
        controller.dispose();
    }
});
