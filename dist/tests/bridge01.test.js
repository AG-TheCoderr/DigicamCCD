import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { BRIDGE_API_VERSION, CameraController, CameraEngine, CameraEngineError, MemoryGalleryBackend, MemorySettingsStorage, SETTINGS_STORAGE_KEY, computeViewfinderGeometry, mapFocusZonesToViewfinder, mapViewfinderPointToSource, validateSkinManifest, } from '../src/index.js';
import { createFakeMediaHarness } from './helpers/fake-media.js';
import { CompactDigicamTestHarness } from './helpers/skin-harness-compact.js';
import { ProPanelTestHarness } from './helpers/skin-harness-pro.js';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WASM_PATH = path.resolve(__dirname, '../../pkg/imaging_wasm.wasm');
function makeAsymmetricMarkerFrame(sessionId, width, height) {
    const rgba = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const i = (y * width + x) * 4;
            let r = 40;
            let g = 80;
            let b = 120;
            if (width === 1920 && x < 240) {
                r = 250;
                g = 10;
                b = 10; // cropped-out left border
            }
            else if (width === 1920 && x >= 1680) {
                r = 250;
                g = 250;
                b = 10; // cropped-out right border
            }
            else if (x < width * 0.45 && y < height * 0.45) {
                r = 20;
                g = 230;
                b = 40; // asymmetric top-left interior marker (green)
            }
            rgba[i] = r;
            rgba[i + 1] = g;
            rgba[i + 2] = b;
            rgba[i + 3] = 255;
        }
    }
    return {
        id: 101,
        sessionId,
        width,
        height,
        timestampMs: performance.now(),
        sourceTimestampMs: performance.now(),
        captureSource: 'grabFrame',
        rotationDeg: 0,
        mirrored: false,
        rgba,
        byteLength: rgba.byteLength,
    };
}
function makeSharpCheckerFrame(sessionId, width = 320, height = 240) {
    const rgba = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const i = (y * width + x) * 4;
            const inCenter = x >= width * 0.3 && x <= width * 0.7 && y >= height * 0.3 && y <= height * 0.7;
            const val = inCenter ? (((x >> 2) + (y >> 2)) % 2 === 0 ? 235 : 20) : 128;
            rgba[i] = val;
            rgba[i + 1] = val;
            rgba[i + 2] = val;
            rgba[i + 3] = 255;
        }
    }
    return {
        id: 202,
        sessionId,
        width,
        height,
        timestampMs: performance.now(),
        sourceTimestampMs: performance.now(),
        captureSource: 'grabFrame',
        rotationDeg: 0,
        mirrored: false,
        rgba,
        byteLength: rgba.byteLength,
    };
}
async function createBootedController(opts) {
    const harness = createFakeMediaHarness({
        width: opts?.width ?? 1920,
        height: opts?.height ?? 1080,
        openDelayMs: opts?.openDelayMs ?? 0,
        takePhotoResolution: null,
    });
    const engine = new CameraEngine({
        env: harness.env,
        useWorker: false,
    });
    const controller = new CameraController({
        engine,
        galleryBackend: opts?.galleryBackend ?? new MemoryGalleryBackend(),
        settingsStorage: opts?.settingsStorage ?? new MemorySettingsStorage(),
    });
    await controller.dispatch({ type: 'init', wasmSource: WASM_PATH });
    await controller.dispatch({ type: 'openCamera', options: { facingMode: 'environment' } });
    return { controller, engine, harness };
}
function countLiveTracks(harness) {
    return harness.getAllTracks().filter((t) => !t.wasStopped()).length;
}
test('Bridge 01 #1: First capture after open succeeds and persists to gallery', async () => {
    const { controller } = await createBootedController();
    try {
        const snapBefore = controller.getSnapshot();
        assert.equal(snapBefore.bridgeApiVersion, BRIDGE_API_VERSION);
        assert.equal(snapBefore.session.operationalReady, true);
        assert.equal(snapBefore.shutter.readyForNextCapture, true);
        assert.equal(snapBefore.resolutionFormat.outputResolution.preset, '2mp');
        assert.equal(snapBefore.resolutionFormat.outputResolution.aspectRatio, '4:3');
        const phases = [];
        controller.on('shutter:phase', ({ phase }) => phases.push(phase));
        const outcome = await controller.dispatch({ type: 'capturePhoto' });
        assert.equal(outcome.persisted, true);
        assert.ok(outcome.mediaId);
        assert.equal(outcome.still.actualResolution.width, 1440);
        assert.equal(outcome.still.actualResolution.height, 1080);
        assert.ok(phases.includes('acquiring'));
        assert.ok(phases.includes('saving'));
        assert.ok(phases.includes('saved'));
        const snapAfter = controller.getSnapshot();
        assert.equal(snapAfter.gallery.totalCount, 1);
        assert.equal(snapAfter.shutter.readyForNextCapture, true);
    }
    finally {
        controller.dispose();
    }
});
test('Bridge 01 #2: Stale fullPressCapture waiting for half-press focus after close/reopen terminates without saving', async () => {
    const { controller, harness } = await createBootedController({ width: 320, height: 240 });
    try {
        const activeTrack = harness.getLastTrack().track;
        const origApply = activeTrack.applyConstraints.bind(activeTrack);
        activeTrack.applyConstraints = async (c) => {
            await new Promise((r) => setTimeout(r, 60));
            return origApply(c);
        };
        const gid = controller.shutter.allocateGestureId();
        const halfPromise = controller.dispatch({ type: 'prepareFocus', gestureId: gid }).catch(() => null);
        const capturePromise = controller.dispatch({
            type: 'capturePhoto',
            gestureId: gid,
        });
        await new Promise((r) => setTimeout(r, 15));
        await controller.dispatch({ type: 'closeCamera' });
        await controller.dispatch({ type: 'openCamera', options: { facingMode: 'environment' } });
        await assert.rejects(capturePromise, (err) => {
            return (err instanceof CameraEngineError &&
                (err.code === 'STALE_OPERATION' || err.code === 'CAPTURE_ABORTED'));
        });
        await halfPromise;
        assert.equal(controller.getSnapshot().gallery.totalCount, 0);
    }
    finally {
        controller.dispose();
    }
});
test('Bridge 01 #3: Rapid switching, cancellation, duplicate presses, and recovery', async () => {
    const { controller, harness } = await createBootedController({ openDelayMs: 25, width: 320, height: 240 });
    try {
        const s1 = controller.dispatch({ type: 'switchCamera', options: { facingMode: 'user' } }).catch(() => null);
        const s2 = controller.dispatch({ type: 'switchCamera', options: { facingMode: 'environment' } }).catch(() => null);
        const s3 = controller.dispatch({ type: 'switchCamera', options: { facingMode: 'user' } });
        await Promise.all([s1, s2, s3]);
        assert.equal(controller.getSnapshot().session.activeDevice?.facingMode, 'user');
        assert.equal(countLiveTracks(harness), 1);
        const gid = controller.shutter.allocateGestureId();
        const p1 = controller.dispatch({ type: 'capturePhoto', gestureId: gid });
        const p2 = controller.dispatch({ type: 'capturePhoto', gestureId: gid }).catch((e) => e);
        const [r1, r2] = await Promise.all([p1, p2]);
        assert.equal(r1.persisted, true);
        assert.ok(r2 instanceof Error);
        assert.equal(controller.getSnapshot().gallery.totalCount, 1);
        const timerPromise = controller.dispatch({ type: 'startTimer', seconds: 2 });
        await new Promise((r) => setTimeout(r, 20));
        await controller.dispatch({ type: 'cancelTimer' });
        await assert.rejects(timerPromise, (err) => err instanceof CameraEngineError && err.code === 'CAPTURE_ABORTED');
        assert.equal(controller.getSnapshot().gallery.totalCount, 1);
        await controller.dispatch({ type: 'recoverCamera', reason: 'test-recovery' });
        assert.equal(controller.getSnapshot().session.streamHealth, 'live');
        assert.equal(countLiveTracks(harness), 1);
    }
    finally {
        controller.dispose();
    }
});
test('Bridge 01 #4: Accurate constraint readback and unsupported hardware reporting', async () => {
    const { controller } = await createBootedController({ width: 320, height: 240 });
    try {
        await controller.dispatch({ type: 'setLensControl', patch: { zoom: 2.0 } });
        const snap1 = controller.getSnapshot();
        assert.equal(snap1.exposureLens.zoom.supported, true);
        assert.equal(snap1.exposureLens.zoom.status, 'applied');
        assert.equal(snap1.exposureLens.zoom.applied, 2.0);
        await controller.dispatch({ type: 'setLensControl', patch: { zoom: 99 } });
        const snap2 = controller.getSnapshot();
        assert.equal(snap2.exposureLens.zoom.status, 'clamped');
        assert.ok((snap2.exposureLens.zoom.applied ?? 0) <= (snap2.exposureLens.zoom.range?.max ?? 8));
        await controller.dispatch({ type: 'switchCamera', options: { facingMode: 'user' } });
        if (!controller.getSnapshot().focus.manualFocusSupported) {
            await assert.rejects(controller.dispatch({ type: 'setManualFocusDistance', distance: 0.5 }), (err) => err instanceof CameraEngineError && err.code === 'UNSUPPORTED_CAPABILITY');
        }
        assert.equal(controller.getSnapshot().focus.hardwareFocusLockConfirmed, false);
    }
    finally {
        controller.dispose();
    }
});
test('Bridge 01 #5 & #6: 4:3 framing geometry (1920x1080 -> 1440x1080), portrait, mirrored preview, and identical AF brackets across skins', async () => {
    const gLand = computeViewfinderGeometry(1920, 1080, '4:3', 0, false, false);
    assert.deepEqual(gLand.cropPx, { x: 240, y: 0, width: 1440, height: 1080 });
    const gPort = computeViewfinderGeometry(1080, 1920, '4:3', 0, false, false);
    assert.deepEqual(gPort.cropPx, { x: 0, y: 240, width: 1080, height: 1440 });
    const gFront = computeViewfinderGeometry(1920, 1080, '4:3', 0, true, false);
    assert.equal(gFront.mirroredPreview, true);
    assert.equal(gFront.mirroredOutput, false);
    const srcLeft = mapViewfinderPointToSource(0.0, 0.5, gFront);
    const srcRight = mapViewfinderPointToSource(1.0, 0.5, gFront);
    assert.ok(Math.abs(srcLeft.x - 1680 / 1920) < 1e-4);
    assert.ok(Math.abs(srcRight.x - 240 / 1920) < 1e-4);
    const { controller, engine } = await createBootedController({ width: 320, height: 240 });
    try {
        await controller.dispatch({ type: 'switchCamera', options: { facingMode: 'user' } });
        await controller.dispatch({
            type: 'setViewfinderOptions',
            patch: { mirrorFrontPreview: true, mirrorFrontOutput: false, maxPreviewEdge: 320, targetFps: 60 },
        });
        const compact = new CompactDigicamTestHarness();
        const pro = new ProPanelTestHarness();
        controller.mountSkin(compact);
        const sid = controller.getSnapshot().session.sessionId;
        const markerFrame = makeAsymmetricMarkerFrame(sid, 1920, 1080);
        const packetA = controller.viewfinder.processFrame(markerFrame);
        assert.ok(packetA);
        assert.deepEqual(packetA.geometry.cropPx, { x: 240, y: 0, width: 1440, height: 1080 });
        assert.equal(packetA.width, 320);
        assert.equal(packetA.height, 240);
        const topRightIdx = (10 * packetA.width + (packetA.width - 10)) * 4;
        assert.ok(packetA.rgba[topRightIdx + 1] > 180, 'Mirrored preview should place green marker on top-right');
        assert.ok(packetA.rgba[0] < 100, 'Cropped-out red border must not appear in 4:3 preview');
        const sharpFrame = makeSharpCheckerFrame(sid, 320, 240);
        const analysis = engine.focus.analyzeRawFrame(sharpFrame, {
            ...engine.sensors.getState(),
            motionStatus: 'stationary',
            isStable: true,
        }, true);
        controller.viewfinder.updateFocusAnalysis(analysis);
        const bracketsA = controller.getSnapshot().viewfinder.focusBrackets;
        assert.ok(bracketsA.length > 0);
        controller.mountSkin(pro);
        const bracketsB = controller.getSnapshot().viewfinder.focusBrackets;
        assert.deepEqual(bracketsB, bracketsA);
        assert.deepEqual(mapFocusZonesToViewfinder(analysis, packetA.geometry), bracketsA);
    }
    finally {
        controller.dispose();
    }
});
test('Bridge 01 #7: Temporary track mute/unmute vs permanent ended termination', async () => {
    const { controller, harness } = await createBootedController({ width: 320, height: 240 });
    try {
        const trackCtrl = harness.getLastTrack();
        assert.equal(controller.getSnapshot().session.streamHealth, 'live');
        trackCtrl.simulateTrackMute();
        assert.equal(controller.getSnapshot().session.streamHealth, 'muted');
        assert.equal(controller.getSnapshot().session.operationalReady, false);
        const sessionBefore = controller.getSnapshot().session.sessionId;
        trackCtrl.simulateTrackUnmute();
        assert.equal(controller.getSnapshot().session.streamHealth, 'live');
        assert.equal(controller.getSnapshot().session.operationalReady, true);
        assert.equal(controller.getSnapshot().session.sessionId, sessionBefore);
        // Permanent track termination triggers engine recovery (unlike temporary mute/unmute)
        const healthHistory = [];
        controller.on('session:changed', (st) => healthHistory.push(st.streamHealth));
        trackCtrl.simulateTrackEnded();
        assert.equal(controller.getSnapshot().session.operationalReady, false);
        assert.ok(healthHistory.includes('ended') || healthHistory.includes('starting'), 'Permanent track ended must leave live state and enter ended/recovery');
        await new Promise((r) => setTimeout(r, 40));
        assert.ok(controller.getSnapshot().session.sessionId > sessionBefore, 'Permanent track ended must establish a new camera session on recovery');
    }
    finally {
        controller.dispose();
    }
});
test('Bridge 01 #8: Resolution changes and shutter-time CCD profile snapshot isolation', async () => {
    const { controller } = await createBootedController({ width: 1920, height: 1080 });
    try {
        await controller.dispatch({ type: 'setResolution', preset: '1mp', aspectRatio: '3:2' });
        await controller.dispatch({ type: 'setProfile', profileId: 'monochrome' });
        const capturePromise = controller.dispatch({ type: 'capturePhoto' });
        await controller.dispatch({ type: 'setProfile', profileId: 'direct-flash-party' });
        const outcome = await capturePromise;
        assert.equal(outcome.persisted, true);
        const list = await controller.gallery.listMedia(0, 10);
        assert.equal(list.items[0]?.profileId, 'monochrome');
        assert.equal(controller.getSnapshot().development.activeProfileId, 'direct-flash-party');
        assert.ok(outcome.still.actualResolution.width > outcome.still.actualResolution.height);
        assert.ok(Math.abs(outcome.still.actualResolution.width / outcome.still.actualResolution.height - 1.5) < 0.02);
    }
    finally {
        controller.dispose();
    }
});
test('Bridge 01 #9: Gallery persistence, async thumbnails, failed-save fallback, URL revocation, and playback zoom isolation', async () => {
    let shouldFailPut = true;
    const mem = new MemoryGalleryBackend();
    const flakyBackend = {
        kind: 'memory',
        async put(rec) {
            if (shouldFailPut)
                throw new Error('Simulated QuotaExceededError');
            return mem.put(rec);
        },
        get: (id) => mem.get(id),
        listSummaries: (o, l) => mem.listSummaries(o, l),
        updateFavorite: (id, f) => mem.updateFavorite(id, f),
        delete: (id) => mem.delete(id),
        count: () => mem.count(),
    };
    const { controller } = await createBootedController({ galleryBackend: flakyBackend, width: 320, height: 240 });
    try {
        const failedOutcome = await controller.dispatch({ type: 'capturePhoto' });
        assert.equal(failedOutcome.persisted, false);
        assert.equal(failedOutcome.mediaId, null);
        assert.ok(failedOutcome.persistenceError?.includes('QuotaExceededError'));
        assert.ok(failedOutcome.fallbackDownloadId);
        assert.equal(controller.getSnapshot().gallery.totalCount, 0);
        assert.equal(controller.getSnapshot().gallery.unsavedFallbackCount, 1);
        const fallbackUrl = await controller.gallery.createDownloadObjectUrl(failedOutcome.fallbackDownloadId);
        assert.ok(fallbackUrl);
        assert.equal(controller.gallery.getActiveObjectUrlCount(), 1);
        assert.equal(controller.gallery.revokeObjectUrl(fallbackUrl), true);
        assert.equal(controller.gallery.getActiveObjectUrlCount(), 0);
        shouldFailPut = false;
        const okOutcome = await controller.dispatch({ type: 'capturePhoto' });
        assert.equal(okOutcome.persisted, true);
        assert.ok(okOutcome.mediaId);
        await new Promise((r) => setTimeout(r, 30));
        const latest = controller.getSnapshot().gallery.latestThumbnail;
        assert.ok(latest?.thumbnailBytes && latest.thumbnailBytes.byteLength > 0);
        await controller.dispatch({ type: 'setLensControl', patch: { zoom: 1.0 } });
        await controller.dispatch({ type: 'openPlayback', mediaId: okOutcome.mediaId });
        await controller.dispatch({ type: 'playbackZoom', zoom: 3.5, panX: 0.2, panY: -0.1 });
        const snap = controller.getSnapshot();
        assert.equal(snap.gallery.playback.active, true);
        assert.equal(snap.gallery.playback.zoom, 3.5);
        assert.equal(snap.exposureLens.zoom.applied, 1.0);
    }
    finally {
        controller.dispose();
    }
});
test('Bridge 01 #10: Menu D-pad/touch navigation, settings persistence, corrupted storage recovery, and reset preserving gallery', async () => {
    const storage = new MemorySettingsStorage();
    storage.setItem(SETTINGS_STORAGE_KEY, '{not-valid-json!!!');
    const { controller } = await createBootedController({ settingsStorage: storage, width: 320, height: 240 });
    try {
        assert.equal(controller.getSnapshot().resolutionFormat.outputResolution.preset, '2mp');
        assert.equal(controller.getSnapshot().development.activeProfileId, 'classic-ccd');
        const cap = await controller.dispatch({ type: 'capturePhoto' });
        assert.equal(cap.persisted, true);
        assert.equal(controller.getSnapshot().gallery.totalCount, 1);
        await controller.dispatch({ type: 'openMenu', category: 'resolution' });
        assert.equal(controller.getSnapshot().menu.open, true);
        await controller.dispatch({ type: 'menuNavigate', direction: 'right' });
        await controller.dispatch({ type: 'menuSelect', itemId: 'general.gridMode', value: 'rule-of-thirds' });
        assert.equal(controller.getSnapshot().viewfinder.gridMode, 'rule-of-thirds');
        const savedRaw = storage.getItem(SETTINGS_STORAGE_KEY);
        assert.ok(savedRaw && savedRaw.includes('rule-of-thirds'));
        await controller.dispatch({ type: 'resetSettings' });
        assert.equal(controller.getSnapshot().viewfinder.gridMode, 'off');
        assert.equal(controller.getSnapshot().resolutionFormat.outputResolution.preset, '2mp');
        assert.equal(controller.getSnapshot().gallery.totalCount, 1);
    }
    finally {
        controller.dispose();
    }
});
test('Bridge 01 #11: Hot skin switching without duplicate streams, duplicate captures, or stale subscriptions', async () => {
    const { controller, harness } = await createBootedController({ width: 320, height: 240 });
    try {
        const compact = new CompactDigicamTestHarness();
        const pro = new ProPanelTestHarness();
        assert.equal(validateSkinManifest(compact.manifest).valid, true);
        assert.equal(validateSkinManifest(pro.manifest).valid, true);
        const sessionBefore = controller.getSnapshot().session.sessionId;
        assert.equal(countLiveTracks(harness), 1);
        controller.mountSkin(compact);
        assert.equal(controller.getSnapshot().activeSkinId, 'test-harness-compact');
        assert.equal(controller.getSnapshot().viewfinder.surfaceCount, 1);
        const outA = await compact.pressFullShutter();
        assert.equal(outA.persisted, true);
        assert.equal(compact.capturedOutcomes.length, 1);
        const compactUpdatesBeforeSwap = compact.snapshotUpdates;
        controller.mountSkin(pro);
        assert.equal(compact.mounted, false);
        assert.equal(pro.mounted, true);
        assert.equal(controller.getSnapshot().activeSkinId, 'test-harness-pro');
        assert.equal(controller.getSnapshot().session.sessionId, sessionBefore);
        assert.equal(countLiveTracks(harness), 1);
        assert.equal(controller.getSnapshot().viewfinder.surfaceCount, 1);
        const outB = await pro.directCapture();
        assert.equal(outB.persisted, true);
        assert.equal(pro.capturedOutcomes.length, 1);
        assert.equal(compact.capturedOutcomes.length, 1);
        assert.equal(compact.snapshotUpdates, compactUpdatesBeforeSwap);
        assert.equal(controller.getSnapshot().gallery.totalCount, 2);
        controller.unmountSkin();
        assert.equal(controller.getSnapshot().activeSkinId, null);
        assert.equal(controller.getSnapshot().viewfinder.surfaceCount, 0);
        assert.equal(controller.getSnapshot().viewfinder.active, false);
    }
    finally {
        controller.dispose();
    }
});
test('Bridge 01 #12: Repeated captures stay bounded with clean readiness transitions', async () => {
    const { controller } = await createBootedController({ width: 320, height: 240 });
    try {
        const N = 8;
        for (let i = 0; i < N; i++) {
            assert.equal(controller.getSnapshot().shutter.readyForNextCapture, true);
            const out = await controller.dispatch({ type: 'capturePhoto' });
            assert.equal(out.persisted, true);
            assert.equal(out.still.actualResolution.width, 320);
            assert.equal(out.still.actualResolution.height, 240);
        }
        assert.equal(controller.getSnapshot().gallery.totalCount, N);
        const page1 = await controller.gallery.listMedia(0, 5);
        const page2 = await controller.gallery.listMedia(5, 5);
        assert.equal(page1.items.length, 5);
        assert.equal(page2.items.length, 3);
        assert.equal(page1.total, N);
    }
    finally {
        controller.dispose();
    }
});
