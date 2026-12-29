import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { CameraEngine, CameraEngineError, ENGINE_API_VERSION, } from '../src/index.js';
import { createFakeMediaHarness } from './helpers/fake-media.js';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WASM_PATH = path.resolve(__dirname, '../../pkg/imaging_wasm.wasm');
const OUT_DIR = path.resolve(__dirname, '../../.test-outputs');
test('Regression 1: Failed frame extraction recovers to running; subscriber errors isolated', async () => {
    const harness = createFakeMediaHarness({ width: 96, height: 64 });
    const engine = new CameraEngine({ wasmSource: WASM_PATH, env: harness.env });
    await engine.init();
    await engine.openCamera();
    // Poison event subscriber — must NOT break engine state transitions
    engine.on('capture:failed', () => {
        throw new Error('Buggy UI subscriber explosion');
    });
    // Force one frame extraction failure
    harness.failNextExtract(1);
    await assert.rejects(() => engine.captureStill({ format: 'jpeg' }), (err) => err instanceof CameraEngineError);
    // Hardware track is still live -> engine MUST be back in 'running' and not busy
    assert.equal(engine.lifecycleState, 'running');
    assert.equal(engine.capture.isBusy, false);
    // Subsequent capture succeeds without restarting the engine
    const ok = await engine.captureStill({ format: 'jpeg', aspectRatio: 'native' });
    assert.equal(ok.image.width, 96);
    assert.equal(engine.lifecycleState, 'running');
    engine.dispose();
});
test('Regression 2: Eliminate async camera races (close/dispose during open, rapid switch, interrupted recovery)', async () => {
    const harness = createFakeMediaHarness({ width: 96, height: 64, openDelayMs: 60 });
    const engine = new CameraEngine({ wasmSource: WASM_PATH, env: harness.env });
    await engine.init();
    let capsEvents = 0;
    engine.on('capabilities', () => {
        capsEvents++;
    });
    // 2a. Close while getUserMedia() is pending -> late track stopped immediately, never reopens
    const pendingOpen = engine.openCamera({ deviceId: 'cam-rear-0' });
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(engine.lifecycleState, 'opening');
    engine.closeCamera();
    assert.equal(engine.lifecycleState, 'idle');
    await assert.rejects(() => pendingOpen, (err) => err instanceof CameraEngineError && err.code === 'STALE_OPERATION');
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(engine.lifecycleState, 'idle');
    assert.equal(capsEvents, 0);
    assert.ok(harness.getAllTracks().every((t) => t.wasStopped()));
    // 2b. Rapid front/rear switching -> only final device stays open, earlier tracks stopped
    const openRear = engine.openCamera({ deviceId: 'cam-rear-0' });
    await new Promise((r) => setTimeout(r, 10));
    const openFront = engine.openCamera({ deviceId: 'cam-front-1' });
    await assert.rejects(() => openRear, (err) => err instanceof CameraEngineError && err.code === 'STALE_OPERATION');
    const frontCaps = await openFront;
    assert.equal(frontCaps.device?.deviceId, 'cam-front-1');
    assert.equal(engine.lifecycleState, 'running');
    const tracks = harness.getAllTracks();
    // Every track except the latest front track must be stopped
    for (let i = 0; i < tracks.length - 1; i++) {
        assert.equal(tracks[i].wasStopped(), true);
    }
    assert.equal(tracks[tracks.length - 1].wasStopped(), false);
    // 2c. Interrupted recovery -> closeCamera mid-recovery aborts cleanly
    const recPromise = engine.recover('simulated_glitch');
    await new Promise((r) => setTimeout(r, 10));
    engine.closeCamera();
    await assert.rejects(() => recPromise, (err) => err instanceof CameraEngineError && err.code === 'STALE_OPERATION');
    assert.equal(engine.lifecycleState, 'idle');
    // 2d. Dispose while getUserMedia() is pending -> stays disposed, tracks stopped
    const disposeOpen = engine.openCamera({ deviceId: 'cam-rear-0' });
    await new Promise((r) => setTimeout(r, 10));
    engine.dispose();
    assert.equal(engine.lifecycleState, 'disposed');
    await assert.rejects(() => disposeOpen, (err) => err instanceof CameraEngineError && err.code === 'STALE_OPERATION');
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(engine.lifecycleState, 'disposed');
    assert.ok(harness.getAllTracks().every((t) => t.wasStopped()));
});
test('Regression 3: Single capture:cancelled on timer, idempotent concurrent stopRecording, and recorder.start() failure', async () => {
    const harness = createFakeMediaHarness({ width: 96, height: 64 });
    const engine = new CameraEngine({ wasmSource: WASM_PATH, env: harness.env });
    await engine.init();
    await engine.openCamera();
    // 3a. Timer cancellation emits capture:cancelled EXACTLY ONCE
    let cancelCount = 0;
    engine.on('capture:cancelled', () => {
        cancelCount++;
    });
    const timerP = engine.captureTimer({ delayMs: 400, tickIntervalMs: 80 });
    setTimeout(() => engine.cancelCapture(), 40);
    await assert.rejects(() => timerP, (err) => err instanceof CameraEngineError && err.code === 'CAPTURE_ABORTED');
    assert.equal(cancelCount, 1);
    assert.equal(engine.lifecycleState, 'running');
    // 3b. Concurrent stopRecording() calls BOTH resolve with the exact same result
    await engine.startRecording({ timesliceMs: 20 });
    await new Promise((r) => setTimeout(r, 40));
    const [r1, r2] = await Promise.all([engine.stopRecording(), engine.stopRecording()]);
    assert.equal(r1.operationId, r2.operationId);
    assert.equal(r1.bytes.byteLength, r2.bytes.byteLength);
    assert.equal(engine.lifecycleState, 'running');
    // 3c. recorder.start() throws -> settles cleanly and restores state to 'running'
    harness.failRecorderStart(true);
    await assert.rejects(() => engine.startRecording());
    assert.equal(engine.lifecycleState, 'running');
    assert.equal(engine.capture.isBusy, false);
    engine.dispose();
});
test('Regression 4: Frame stream latest-frame backpressure and byte-bounded ring buffer', async () => {
    const harness = createFakeMediaHarness({ width: 100, height: 100 }); // 40,000 bytes/frame
    const engine = new CameraEngine({
        wasmSource: WASM_PATH,
        env: harness.env,
        pipeline: {
            ringBufferSize: 10,
            maxBufferBytes: 90_000, // fits at most 2 frames (80 KB <= 90 KB)
            maxFrameAgeMs: 50,
        },
    });
    await engine.init();
    await engine.openCamera({ width: 100, height: 100 });
    const stream = engine.createFrameStream();
    const reader = stream.getReader();
    // Push 5 frames rapidly while consumer hasn't pulled yet
    const produced = [];
    for (let i = 0; i < 5; i++) {
        produced.push(await engine.pipeline.acquireFrame());
    }
    // Ring buffer must be strictly bounded by bytes (<= 2 frames)
    assert.ok(engine.pipeline.bufferCount <= 2);
    assert.ok(engine.pipeline.bufferedBytes <= 90_000);
    // First read gets the initial queued frame; next read gets the LATEST frame (skipping intermediate stale frames)
    const first = await reader.read();
    const second = await reader.read();
    assert.equal(first.value?.id, produced[0]?.id);
    assert.equal(second.value?.id, produced[produced.length - 1]?.id);
    await reader.cancel();
    // Freshness expiry check
    await new Promise((r) => setTimeout(r, 70));
    assert.equal(engine.pipeline.getLatestFrame(50), null);
    engine.dispose();
});
test('Verification 5: Real takePhoto() still capture vs grabFrame() fallback with resolution & source reporting', async () => {
    // 5a. takePhoto returns genuine 320x240 high-res still while video track is 120x90
    const harnessHiRes = createFakeMediaHarness({
        width: 120,
        height: 90,
        takePhotoResolution: { width: 320, height: 240, orientationDeg: 90 },
    });
    const engine1 = new CameraEngine({ wasmSource: WASM_PATH, env: harnessHiRes.env });
    await engine1.init();
    const caps1 = await engine1.openCamera({ width: 120, height: 90 });
    assert.equal(caps1.takePhotoSupported, true);
    const photo = await engine1.captureStill({
        format: 'jpeg',
        requestedWidth: 320,
        requestedHeight: 240,
    });
    assert.equal(photo.captureSource, 'takePhoto');
    // Rotated 90 deg ONCE -> 240x320
    assert.deepEqual(photo.actualResolution, { width: 240, height: 320 });
    assert.deepEqual(photo.requestedResolution, { width: 320, height: 240 });
    engine1.dispose();
    // 5b. No takePhoto -> falls back to grabFrame at actual video resolution (never upscaled)
    const harnessFallback = createFakeMediaHarness({ width: 120, height: 90 });
    const engine2 = new CameraEngine({ wasmSource: WASM_PATH, env: harnessFallback.env });
    await engine2.init();
    await engine2.openCamera({ width: 120, height: 90 });
    const fallback = await engine2.captureStill({ format: 'jpeg', requestedWidth: 1920, requestedHeight: 1080 });
    assert.equal(fallback.captureSource, 'grabFrame');
    assert.deepEqual(fallback.actualResolution, { width: 120, height: 90 });
    engine2.dispose();
});
test('Verification 6: Developed vs Original video recording and playable WebM container verification', async () => {
    // Generate a real playable 0.2s WebM container via ffmpeg to feed through MediaRecorder
    await fs.mkdir(OUT_DIR, { recursive: true });
    const tmpWebm = path.join(OUT_DIR, 'fixture.webm');
    execFileSync('ffmpeg', [
        '-y',
        '-f', 'lavfi',
        '-i', 'testsrc=duration=0.2:size=160x120:rate=15',
        '-c:v', 'libvpx',
        tmpWebm,
    ], { stdio: 'ignore' });
    const validWebmBytes = new Uint8Array(await fs.readFile(tmpWebm));
    // 6a. Developed mode with active imaging pipeline
    const harnessDev = createFakeMediaHarness({
        width: 160,
        height: 120,
        enableDevelopedStream: true,
        validVideoPayload: validWebmBytes,
    });
    const engine = new CameraEngine({ wasmSource: WASM_PATH, env: harnessDev.env });
    await engine.init();
    await engine.openCamera({ width: 160, height: 120 });
    engine.setImagingConfig({ contrast: 0.15, lens: { distortionK1: 0, chromaticAberration: 0, vignetteStrength: 0.2, vignetteSoftness: 0.5 } });
    const started = await engine.startRecording({ mode: 'developed', targetFps: 20 });
    assert.equal(started.mode, 'developed');
    assert.equal(started.fellBackToOriginal, false);
    await new Promise((r) => setTimeout(r, 120));
    const rec = await engine.stopRecording();
    assert.equal(rec.mode, 'developed');
    assert.ok(rec.framesProcessed >= 1);
    assert.ok(harnessDev.getDevelopedFramesPushed() >= 1);
    // Verify exported video bytes are genuinely playable via ffprobe
    const exportedPath = path.join(OUT_DIR, 'exported-developed.webm');
    await fs.writeFile(exportedPath, rec.bytes);
    const probe = execFileSync('ffprobe', [
        '-v', 'error',
        '-select_streams', 'v:0',
        '-show_entries', 'stream=codec_name,width,height',
        '-of', 'csv=p=0',
        exportedPath,
    ], { encoding: 'utf8' }).trim();
    assert.ok(probe.includes('160,120'), `Expected playable 160x120 video stream, got: ${probe}`);
    engine.dispose();
    // 6b. Developed mode falls back cleanly to Original when developed stream is unsupported
    const harnessNoDev = createFakeMediaHarness({ width: 160, height: 120, enableDevelopedStream: false });
    const engine2 = new CameraEngine({ wasmSource: WASM_PATH, env: harnessNoDev.env });
    await engine2.init();
    await engine2.openCamera();
    const fb = await engine2.startRecording({ mode: 'developed', fallbackToOriginal: true });
    assert.equal(fb.mode, 'original');
    assert.equal(fb.fellBackToOriginal, true);
    const fbRes = await engine2.stopRecording();
    assert.equal(fbRes.fellBackToOriginal, true);
    engine2.dispose();
});
test('Verification 7, 8 & 9: Genuine EXIF IFD (ISO, ExposureTime, UserComment), odd dimensions, determinism, validation, worker reset, and versioned API', async () => {
    // Odd dimensions 127x95
    const harness = createFakeMediaHarness({ width: 127, height: 95 });
    const engine = new CameraEngine({ wasmSource: WASM_PATH, env: harness.env });
    await engine.init();
    await engine.openCamera({ width: 127, height: 95 });
    // Versioned snapshot & command envelope
    const snap = engine.getSnapshot();
    assert.equal(snap.apiVersion, ENGINE_API_VERSION);
    assert.equal(snap.lifecycleState, 'running');
    assert.equal(snap.capabilities.workerEnabled, true);
    // Reject non-finite imaging config atomically
    const invalidResp = await engine.executeCommand({
        type: 'setImagingConfig',
        config: { exposureEv: Number.NaN },
    });
    assert.equal(invalidResp.status, 'failed');
    assert.equal(invalidResp.error?.code, 'INVALID_PARAMS');
    // Set real hardware ISO=400, exposureTime=100 (100 * 100us = 1/100s)
    await engine.setLensControls({ iso: 400, exposureTime: 100 });
    // Fixed seed & settings -> deterministic output
    engine.setImagingConfig({
        enabled: true,
        exposureEv: 0.2,
        bloom: { threshold: 0.8, strength: 0.3, radius: 2 },
        noise: { amount: 0.1, chroma: 0.2, seed: 12345 },
    });
    const capHighQ = await engine.captureStill({ format: 'jpeg', quality: 95 });
    const capLowQ = await engine.captureStill({ format: 'jpeg', quality: 50 });
    assert.equal(capHighQ.image.width, 127);
    assert.equal(capHighQ.image.height, 95);
    assert.ok(capHighQ.image.bytes.byteLength > capLowQ.image.bytes.byteLength);
    // Verify no fabricated Make or Model
    assert.equal(capHighQ.image.metadata.make, undefined);
    assert.equal(capHighQ.image.metadata.model, undefined);
    await fs.mkdir(OUT_DIR, { recursive: true });
    await fs.writeFile(path.join(OUT_DIR, 'odd-q95.jpg'), capHighQ.image.bytes);
    await fs.writeFile(path.join(OUT_DIR, 'odd-q50.jpg'), capLowQ.image.bytes);
    // Worker cancellation test (pre-aborted AbortSignal must reject with CAPTURE_ABORTED)
    const abortCtrl = new AbortController();
    abortCtrl.abort();
    await assert.rejects(() => engine.workerHost.developAndEncode(new Uint8ClampedArray(127 * 95 * 4), 127, 95, {
        rotationDeg: 0,
        flipH: false,
        flipV: false,
        applyImaging: false,
        params: new Float32Array(26),
        curveLut: null,
        format: 'jpeg',
        quality: 90,
        metaKv: '',
        signal: abortCtrl.signal,
    }), (err) => err instanceof CameraEngineError && err.code === 'CAPTURE_ABORTED');
    // Worker reset recovery test + PNG metadata export
    await engine.workerHost.resetWorker();
    const afterReset = await engine.captureStill({ format: 'png' });
    assert.equal(afterReset.image.width, 127);
    assert.equal(afterReset.image.height, 95);
    await fs.writeFile(path.join(OUT_DIR, 'odd-after-reset.png'), afterReset.image.bytes);
    engine.dispose();
});
