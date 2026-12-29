import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { CameraEngine, CameraEngineError } from '../src/index.js';
import { createFakeMediaHarness } from './helpers/fake-media.js';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WASM_PATH = path.resolve(__dirname, '../../pkg/imaging_wasm.wasm');
test('Module 1 & 8: Device discovery, capability reporting, and structured commands', async () => {
    const harness = createFakeMediaHarness({ width: 160, height: 120 });
    const engine = new CameraEngine({ wasmSource: WASM_PATH, env: harness.env });
    await engine.execute({ type: 'init' });
    assert.equal(engine.lifecycleState, 'idle');
    const devices = (await engine.execute({ type: 'discoverDevices' }));
    assert.equal(devices.length, 2);
    assert.equal(devices[0]?.facingMode, 'environment');
    assert.equal(devices[1]?.facingMode, 'user');
    const caps = (await engine.execute({
        type: 'openCamera',
        options: { deviceId: 'cam-rear-0', width: 160, height: 120 },
    }));
    assert.equal(caps.wasmReady, true);
    assert.equal(caps.device?.deviceId, 'cam-rear-0');
    assert.equal(caps.hardware?.torch, true);
    assert.ok(caps.supportedResolutions.length >= 4);
    assert.ok(caps.supportedVideoMimeTypes.includes('video/webm'));
    engine.dispose();
    assert.equal(engine.lifecycleState, 'disposed');
});
test('Module 1: Permission denied surfaces structured CameraEngineError', async () => {
    const harness = createFakeMediaHarness();
    harness.setPermissionDenied(true);
    const engine = new CameraEngine({ wasmSource: WASM_PATH, env: harness.env });
    await engine.init();
    await assert.rejects(() => engine.openCamera(), (err) => err instanceof CameraEngineError && err.code === 'PERMISSION_DENIED');
    engine.dispose();
});
test('Module 3: Exposure & Lens Controller applies, clamps, and reports unsupported controls', async () => {
    const harness = createFakeMediaHarness();
    const engine = new CameraEngine({ wasmSource: WASM_PATH, env: harness.env });
    await engine.init();
    await engine.openCamera({ deviceId: 'cam-rear-0' });
    const res = await engine.setLensControls({
        focusMode: 'manual',
        focusDistance: 2.34, // step 0.1 -> 2.3
        zoom: 12, // max 8 -> clamped to 8
        flashMode: 'torch',
        exposureMode: 'manual',
        exposureCompensation: -1.5,
        iso: 400,
        whiteBalanceMode: 'manual',
        colorTemperature: 4800,
    });
    assert.equal(res.state.focusMode, 'manual');
    assert.equal(res.state.focusDistance, 2.3);
    assert.equal(res.state.zoom, 8);
    assert.equal(res.clamped.zoom?.applied, 8);
    assert.equal(res.state.torch, true);
    assert.equal(res.state.iso, 400);
    assert.equal(res.state.colorTemperature, 4800);
    assert.equal(res.unsupported.length, 0);
    // Switch to front camera (no torch) and test strict mode
    await engine.openCamera({ deviceId: 'cam-front-1' });
    await assert.rejects(() => engine.setLensControls({ torch: true }, true), (err) => err instanceof CameraEngineError && err.code === 'UNSUPPORTED_CAPABILITY');
    engine.dispose();
});
test('Module 4: Sensor Fusion tracks gyro motion, orientation, and stability detection', async () => {
    const harness = createFakeMediaHarness();
    const engine = new CameraEngine({
        wasmSource: WASM_PATH,
        env: harness.env,
        sensors: { stabilityHoldMs: 100, angularStabilityThresholdDegPerSec: 3.0 },
    });
    await engine.init();
    // High motion -> unstable
    const unstable = engine.sensors.pushMotionSample({
        alphaRateDeg: 25,
        betaRateDeg: 10,
        ax: 1.8,
        timestampMs: 1000,
    });
    assert.equal(unstable.isStable, false);
    assert.ok(unstable.motion.angularSpeedDegPerSec > 20);
    // Still samples spanning > 100ms -> becomes stable
    engine.sensors.pushMotionSample({ alphaRateDeg: 0.2, ax: 0.05, timestampMs: 1050 });
    const stable = engine.sensors.pushMotionSample({ alphaRateDeg: 0.1, ax: 0.02, timestampMs: 1200 });
    assert.equal(stable.isStable, true);
    assert.ok(stable.stableDurationMs >= 100);
    // Screen rotation -> 90 deg capture rotation
    const rotated = engine.sensors.pushOrientationSample({
        alpha: 0,
        beta: 0,
        gamma: 0,
        screenAngle: 90,
    });
    assert.equal(rotated.captureRotationDeg, 90);
    engine.dispose();
});
test('Module 5: Frame Pipeline works headless without preview subscribers, caps ring buffer, and rotates via WASM', async () => {
    const harness = createFakeMediaHarness({ width: 120, height: 80 });
    const engine = new CameraEngine({
        wasmSource: WASM_PATH,
        env: harness.env,
        pipeline: { ringBufferSize: 3, targetFps: 30, autoOrient: true },
    });
    await engine.init();
    await engine.openCamera({ width: 120, height: 80 });
    // No preview subscriber attached — capture & pipeline still acquire frames
    engine.sensors.pushOrientationSample({ alpha: 0, beta: 0, gamma: 0, screenAngle: 90 });
    const f1 = await engine.pipeline.acquireFrame();
    assert.equal(f1.width, 80); // swapped due to 90 deg CW rotation
    assert.equal(f1.height, 120);
    assert.equal(f1.rotationDeg, 90);
    // Acquire 5 frames -> ring buffer stays strictly bounded at 3
    for (let i = 0; i < 5; i++) {
        await engine.pipeline.acquireFrame();
    }
    assert.equal(engine.pipeline.bufferCount, 3);
    // Optional frame stream works for future preview modules
    const stream = engine.createFrameStream();
    const reader = stream.getReader();
    const acquired = await engine.pipeline.acquireFrame();
    const { value: streamedFrame } = await reader.read();
    assert.equal(streamedFrame.id, acquired.id);
    await reader.cancel();
    engine.dispose();
});
test('Module 6 & 7: Imaging Engine + Full-Res JPEG/PNG Encoder with real EXIF/tEXt metadata', async () => {
    const harness = createFakeMediaHarness({ width: 128, height: 96 });
    const engine = new CameraEngine({ wasmSource: WASM_PATH, env: harness.env });
    await engine.init();
    await engine.openCamera({ width: 128, height: 96 });
    // Capture raw baseline PNG (imaging disabled)
    const baseline = await engine.captureStill({
        format: 'png',
        applyImaging: false,
        metadata: { make: 'HeadlessLab', model: 'Phase1Cam', custom: { Scene: 'Baseline' } },
    });
    assert.equal(baseline.image.mimeType, 'image/png');
    assert.equal(baseline.image.width, 128);
    assert.equal(baseline.image.height, 96);
    assert.deepEqual(Array.from(baseline.image.bytes.subarray(0, 8)), [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    // Configure full imaging pipeline: custom color matrix, S-curve, bloom, diffusion, sharpen, noise, lens sim
    engine.setImagingConfig({
        enabled: true,
        colorMatrix: [
            1.08, -0.04, -0.04,
            -0.02, 1.04, -0.02,
            -0.05, 0.02, 1.03,
        ],
        exposureEv: 0.25,
        contrast: 0.1,
        curves: {
            master: [
                { x: 0, y: 0.03 },
                { x: 0.25, y: 0.2 },
                { x: 0.75, y: 0.82 },
                { x: 1, y: 0.98 },
            ],
        },
        bloom: { threshold: 0.8, strength: 0.4, radius: 3 },
        diffusion: { strength: 0.15, radius: 3 },
        sharpen: { amount: 0.35, radius: 1, threshold: 0.02 },
        noise: { amount: 0.12, chroma: 0.3, seed: 42 },
        lens: {
            distortionK1: -0.08,
            chromaticAberration: 0.008,
            vignetteStrength: 0.35,
            vignetteSoftness: 0.5,
        },
    });
    const styledJpg = await engine.captureStill({
        format: 'jpeg',
        quality: 92,
        metadata: { make: 'HeadlessLab', model: 'Phase1Cam', imageDescription: 'WASM Styled Test' },
    });
    assert.equal(styledJpg.image.mimeType, 'image/jpeg');
    assert.equal(styledJpg.image.width, 128);
    assert.equal(styledJpg.image.height, 96);
    assert.equal(styledJpg.image.bytes[0], 0xff);
    assert.equal(styledJpg.image.bytes[1], 0xd8);
    assert.equal(styledJpg.image.bytes[styledJpg.image.bytes.length - 2], 0xff);
    assert.equal(styledJpg.image.bytes[styledJpg.image.bytes.length - 1], 0xd9);
    // Verify EXIF header is embedded
    const jpgText = Buffer.from(styledJpg.image.bytes).toString('latin1');
    assert.ok(jpgText.includes('Exif\0\0'));
    assert.ok(jpgText.includes('HeadlessLab'));
    // Persist sample outputs for external decoder verification
    const outDir = path.resolve(__dirname, '../../.test-outputs');
    await fs.mkdir(outDir, { recursive: true });
    await fs.writeFile(path.join(outDir, 'sample.png'), baseline.image.bytes);
    await fs.writeFile(path.join(outDir, 'sample.jpg'), styledJpg.image.bytes);
    engine.dispose();
});
test('Module 2: Burst capture, timer capture, cancellation, video recording, and track recovery', async () => {
    const harness = createFakeMediaHarness({ width: 96, height: 64 });
    const engine = new CameraEngine({ wasmSource: WASM_PATH, env: harness.env });
    await engine.init();
    await engine.openCamera({ width: 96, height: 64 });
    // 1. Burst capture with progress events
    const progressEvents = [];
    engine.on('capture:progress', (p) => progressEvents.push(p.completed));
    const burst = await engine.captureBurst({ count: 3, intervalMs: 10, format: 'jpeg' });
    assert.equal(burst.completedCount, 3);
    assert.equal(burst.cancelled, false);
    assert.deepEqual(progressEvents, [1, 2, 3]);
    // 2. Burst mid-flight cancellation
    const cancelBurstPromise = engine.captureBurst({ count: 10, intervalMs: 40, format: 'jpeg' });
    setTimeout(() => engine.cancelCapture(), 60);
    const cancelledBurst = await cancelBurstPromise;
    assert.equal(cancelledBurst.cancelled, true);
    assert.ok(cancelledBurst.completedCount < 10);
    // 3. Timer capture with ticks
    const ticks = [];
    engine.on('timer:tick', (t) => ticks.push(t.remainingMs));
    const timed = await engine.captureTimer({ delayMs: 120, tickIntervalMs: 60, format: 'png' });
    assert.equal(timed.image.format, 'png');
    assert.ok(ticks.length >= 2);
    assert.equal(ticks[ticks.length - 1], 0);
    // 4. Timer cancellation
    const timerAbortPromise = engine.captureTimer({ delayMs: 500, tickIntervalMs: 100 });
    setTimeout(() => engine.cancelCapture(), 40);
    await assert.rejects(() => timerAbortPromise, (err) => err instanceof CameraEngineError && err.code === 'CAPTURE_ABORTED');
    // 5. Video recording start & stop
    const recStart = await engine.startRecording({ timesliceMs: 25 });
    assert.ok(recStart.mimeType.startsWith('video/'));
    assert.equal(engine.lifecycleState, 'recording');
    await new Promise((r) => setTimeout(r, 60));
    const recResult = await engine.stopRecording();
    assert.equal(recResult.cancelled, false);
    assert.ok(recResult.bytes.byteLength > 0);
    assert.equal(engine.lifecycleState, 'running');
    // 6. Hardware track ended -> automatic recovery + subsequent capture succeeds
    const recoveryEvents = [];
    engine.on('recovery', (ev) => recoveryEvents.push(ev.succeeded));
    const beforeOpens = harness.getOpenCount();
    harness.getLastTrack()?.simulateTrackEnded();
    await new Promise((r) => setTimeout(r, 40));
    assert.ok(harness.getOpenCount() > beforeOpens);
    assert.ok(recoveryEvents.includes(true));
    assert.equal(engine.lifecycleState, 'running');
    const postRecoveryStill = await engine.captureStill({ format: 'jpeg', aspectRatio: 'native' });
    assert.equal(postRecoveryStill.image.width, 96);
    engine.dispose();
});
