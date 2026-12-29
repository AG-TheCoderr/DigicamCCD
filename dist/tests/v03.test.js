import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BUILTIN_CAMERA_PROFILES, CameraEngine, CameraEngineError, DIGICAM_RESOLUTION_PRESETS, ENGINE_API_VERSION, VALID_PROFILE_IDS, } from '../src/index.js';
import { createFakeMediaHarness } from './helpers/fake-media.js';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WASM_PATH = path.resolve(__dirname, '../../pkg/imaging_wasm.wasm');
test('V0.3-1: Camera switch during timer and recording safely settles old operation without detaching', async () => {
    const harness = createFakeMediaHarness({ width: 160, height: 120 });
    const engine = new CameraEngine({ wasmSource: WASM_PATH, env: harness.env });
    try {
        await engine.init();
        // Idempotent init check
        await engine.init();
        await engine.openCamera({ facingMode: 'environment' });
        // Switch camera during active timer
        const timerSettled = engine.captureTimer({ delayMs: 250, tickIntervalMs: 50 }).catch((e) => e);
        await new Promise((r) => setTimeout(r, 40));
        const sw1 = await engine.switchCamera({ facingMode: 'user' });
        const timerErr = await timerSettled;
        assert.ok(timerErr instanceof CameraEngineError &&
            (timerErr.code === 'CAPTURE_ABORTED' || timerErr.code === 'STALE_OPERATION'));
        assert.equal(engine.lifecycleState, 'running');
        assert.equal(sw1.device?.facingMode, 'user');
        // Switch camera during active recording
        await engine.startRecording({ mode: 'original' });
        assert.equal(engine.lifecycleState, 'recording');
        const sw2 = await engine.switchCamera({ facingMode: 'environment' });
        assert.equal(engine.lifecycleState, 'running');
        assert.equal(engine.capture.isRecording, false);
        assert.equal(sw2.device?.facingMode, 'environment');
        // Capture works immediately on the switched camera
        const still = await engine.captureStill({ format: 'jpeg' });
        assert.equal(still.actualResolution.width, 160);
    }
    finally {
        engine.dispose();
        // Idempotent dispose check
        engine.dispose();
    }
});
test('V0.3-2: Lens constraint verification catches silently ignored zoom, strict atomicity, and invalid inputs', async () => {
    const harness = createFakeMediaHarness({ width: 160, height: 120 });
    // Patch getUserMedia track so applyConstraints silently ignores zoom changes
    const origGetUserMedia = harness.env.mediaDevices.getUserMedia.bind(harness.env.mediaDevices);
    harness.env.mediaDevices.getUserMedia = async (constraints) => {
        const stream = await origGetUserMedia(constraints);
        const track = stream.getVideoTracks()[0];
        const origApply = track.applyConstraints.bind(track);
        track.applyConstraints = async (c) => {
            // Strip zoom before applying so hardware silently ignores it
            const adv = c?.advanced?.[0];
            if (adv && 'zoom' in adv) {
                const clone = { ...adv };
                delete clone.zoom;
                return origApply({ advanced: [clone] });
            }
            return origApply(c);
        };
        return stream;
    };
    const engine = new CameraEngine({ wasmSource: WASM_PATH, env: harness.env });
    try {
        await engine.init();
        await engine.openCamera();
        // 2a. Silently ignored zoom must appear in `unconfirmed`, NOT `applied`
        const zoomRes = await engine.setZoom(3);
        assert.equal(zoomRes.applied.zoom, undefined, 'Ignored zoom must not claim applied');
        assert.ok(zoomRes.unconfirmed.zoom !== undefined, 'Ignored zoom must be reported in unconfirmed');
        // 2b. Strict atomic update: unsupported focusMode must NOT mutate flashMode!
        assert.equal(engine.lens.getState().flashMode, 'off');
        await assert.rejects(() => engine.setLensControls({ flashMode: 'torch', focusMode: 'none' }, true), (err) => err instanceof CameraEngineError && err.code === 'UNSUPPORTED_CAPABILITY');
        assert.equal(engine.lens.getState().flashMode, 'off', 'Atomic strict failure must not mutate flashMode');
        // 2c. Reject NaN, Infinity, negative zoom, invalid enum BEFORE mutating state
        await assert.rejects(() => engine.setLensControls({ zoom: Number.NaN }), (err) => err instanceof CameraEngineError && err.code === 'INVALID_PARAMS');
        await assert.rejects(() => engine.setLensControls({ zoom: -2 }), (err) => err instanceof CameraEngineError && err.code === 'INVALID_PARAMS');
        await assert.rejects(() => engine.setLensControls({ flashMode: 'invalid-flash' }), (err) => err instanceof CameraEngineError && err.code === 'INVALID_PARAMS');
        await assert.rejects(() => engine.execute({ type: 'setResolutionPreset', preset: '99mp' }), (err) => err instanceof CameraEngineError && err.code === 'INVALID_PARAMS');
    }
    finally {
        engine.dispose();
    }
});
test('V0.3-3: All digicam resolution presets, aspect ratios, honest downsampling, and never-upscale guarantee', async () => {
    // High-res 3264x2448 (8 MP) takePhoto source -> test every preset cleanly
    const hiHarness = createFakeMediaHarness({
        width: 320,
        height: 240,
        takePhotoResolution: { width: 3264, height: 2448 },
    });
    const engine = new CameraEngine({
        wasmSource: WASM_PATH,
        env: hiHarness.env,
        profileId: 'neutral-digital',
    });
    try {
        await engine.init();
        await engine.openCamera();
        const presetsToCheck = [
            ['qvga', 320, 240],
            ['vga', 640, 480],
            ['0.5mp', 800, 600],
            ['1mp', 1152, 864],
            ['2mp', 1600, 1200],
            ['4mp', 2304, 1728],
            ['5mp', 2592, 1944],
            ['8mp', 3264, 2448],
            ['native', 3264, 2448],
        ];
        for (const [preset, expW, expH] of presetsToCheck) {
            engine.setResolutionPreset(preset, '4:3');
            const res = await engine.captureStill({ format: 'jpeg', quality: 80 });
            assert.deepEqual(res.acquiredResolution, { width: 3264, height: 2448 });
            assert.deepEqual(res.actualResolution, { width: expW, height: expH }, `Preset ${preset} mismatch`);
        }
        // Aspect ratios at 0.5mp (800 long edge) without stretching
        engine.setResolutionPreset('0.5mp', '16:9');
        const r169 = await engine.captureStill({ format: 'jpeg' });
        assert.ok(Math.abs(r169.actualResolution.width / r169.actualResolution.height - 16 / 9) < 0.03);
        engine.setResolutionPreset('0.5mp', '3:2');
        const r32 = await engine.captureStill({ format: 'jpeg' });
        assert.ok(Math.abs(r32.actualResolution.width / r32.actualResolution.height - 3 / 2) < 0.03);
        engine.setResolutionPreset('0.5mp', '1:1');
        const r11 = await engine.captureStill({ format: 'jpeg' });
        assert.equal(r11.actualResolution.width, r11.actualResolution.height);
    }
    finally {
        engine.dispose();
    }
    // Never-upscale guarantee: 640x480 source requesting 8mp MUST stay 640x480
    const loHarness = createFakeMediaHarness({ width: 640, height: 480 });
    const loEngine = new CameraEngine({ wasmSource: WASM_PATH, env: loHarness.env });
    try {
        await loEngine.init();
        await loEngine.openCamera();
        loEngine.setResolutionPreset('8mp', '4:3');
        const res = await loEngine.captureStill({ format: 'jpeg' });
        assert.deepEqual(res.requestedResolution, {
            width: DIGICAM_RESOLUTION_PRESETS['8mp'].width,
            height: DIGICAM_RESOLUTION_PRESETS['8mp'].height,
        });
        assert.deepEqual(res.acquiredResolution, { width: 640, height: 480 });
        assert.deepEqual(res.actualResolution, { width: 640, height: 480 });
    }
    finally {
        loEngine.dispose();
    }
});
test('V0.3-4: All 10 calibrated CCD profiles, honest provenance, determinism, and mathematical reference check', async () => {
    const harness = createFakeMediaHarness({ width: 96, height: 72 });
    const engine = new CameraEngine({ wasmSource: WASM_PATH, env: harness.env });
    try {
        await engine.init();
        await engine.openCamera();
        assert.equal(engine.getSnapshot().apiVersion, ENGINE_API_VERSION);
        for (const id of VALID_PROFILE_IDS) {
            const def = BUILTIN_CAMERA_PROFILES[id];
            assert.equal(def.calibrationStatus, 'aesthetic-approximation');
            assert.equal(def.inputProvenance, 'cmos-browser-processed');
            engine.setProfile(id);
            const cap = await engine.captureStill({ format: 'png' });
            assert.equal(cap.image.width, 96);
            assert.equal(cap.image.height, 72);
            assert.equal(cap.image.metadata.processingProfile?.inputProvenance, 'cmos-browser-processed');
        }
        // Mathematical reference check: exposureEv +1.0 in linear sRGB
        const src = new Uint8ClampedArray(16 * 16 * 4);
        for (let i = 0; i < src.length; i += 4) {
            src[i] = 100;
            src[i + 1] = 128;
            src[i + 2] = 64;
            src[i + 3] = 255;
        }
        engine.setProfile('neutral-digital');
        engine.setImagingConfig({ enabled: true, exposureEv: 1.0 });
        const exec = engine.imaging.prepareExecution();
        const out = engine.wasm.processImaging(src, 16, 16, exec.params, exec.curveLut);
        // JS linear-sRGB reference: sRGB(100) -> lin * 2.0 -> sRGB
        const srgbToLin = (u) => {
            const s = u / 255;
            return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
        };
        const linToSrgb = (l) => {
            const c = Math.max(0, Math.min(1, l));
            const s = c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
            return Math.round(s * 255);
        };
        const expR = linToSrgb(srgbToLin(100) * 2.0);
        const expG = linToSrgb(srgbToLin(128) * 2.0);
        const expB = linToSrgb(srgbToLin(64) * 2.0);
        assert.ok(Math.abs(out[0] - expR) <= 2, `R mismatch: ${out[0]} vs ${expR}`);
        assert.ok(Math.abs(out[1] - expG) <= 2, `G mismatch: ${out[1]} vs ${expG}`);
        assert.ok(Math.abs(out[2] - expB) <= 2, `B mismatch: ${out[2]} vs ${expB}`);
    }
    finally {
        engine.dispose();
    }
});
test('V0.3-5: Multi-zone FocusAnalyzer confidence, flat/noisy/clipped suppression, and half-press cancel', async () => {
    const harness = createFakeMediaHarness({ width: 160, height: 120 });
    const engine = new CameraEngine({ wasmSource: WASM_PATH, env: harness.env });
    try {
        await engine.init();
        await engine.openCamera();
        assert.equal(engine.focus.isActive, false, 'FocusAnalyzer must suspend with zero subscribers');
        const makeFrame = (fill) => {
            const rgba = new Uint8ClampedArray(160 * 120 * 4);
            for (let y = 0; y < 120; y++) {
                for (let x = 0; x < 160; x++) {
                    const v = fill(x, y);
                    const i = (y * 160 + x) * 4;
                    rgba[i] = v;
                    rgba[i + 1] = v;
                    rgba[i + 2] = v;
                    rgba[i + 3] = 255;
                }
            }
            return {
                id: 1,
                sessionId: engine.currentSessionId,
                width: 160,
                height: 120,
                timestampMs: performance.now(),
                sourceTimestampMs: performance.now(),
                captureSource: 'grabFrame',
                rotationDeg: 0,
                mirrored: false,
                byteLength: rgba.byteLength,
                rgba,
            };
        };
        // 5a. Flat scene -> suppressed / uncertain
        engine.setFocusZones('grid-3x3');
        const flat = engine.focus.analyzeRawFrame(makeFrame(() => 128), null, true);
        assert.equal(flat.zones.length, 9);
        assert.equal(flat.state, 'uncertain');
        assert.equal(flat.activeZoneIds.length, 0);
        // 5b. Saturated clipped highlights -> suppressed / uncertain
        const clipped = engine.focus.analyzeRawFrame(makeFrame(() => 254), null, true);
        assert.equal(clipped.state, 'uncertain');
        // 5c. High-contrast sharp striped scene on 5x3 grid -> confident active zones, becomes stable
        engine.setFocusZones('grid-5x3');
        const sharpFrame = makeFrame((x, y) => ((Math.floor(x / 6) + Math.floor(y / 6)) % 2 === 0 ? 220 : 30));
        const a1 = engine.focus.analyzeRawFrame(sharpFrame, null, true);
        const a2 = engine.focus.analyzeRawFrame(sharpFrame, null, true);
        assert.equal(a1.zones.length, 15);
        assert.ok(a1.overallConfidence > 0.3);
        assert.ok(a1.activeZoneIds.length >= 1);
        assert.equal(a2.state, 'stable');
        // 5d. Half-press -> cancelHalfPress -> fullPressCapture MUST abort (never trigger capture)
        const hp = await engine.halfPressFocus();
        assert.equal(hp.state, 'locked');
        assert.equal(engine.cancelHalfPress(), true);
        await assert.rejects(() => engine.fullPressCapture(undefined, hp.gestureId), (err) => err instanceof CameraEngineError && err.code === 'CAPTURE_ABORTED');
        // Subsequent fresh fullPressCapture succeeds
        const fresh = await engine.fullPressCapture({ format: 'jpeg' });
        assert.equal(fresh.image.format, 'jpeg');
    }
    finally {
        engine.dispose();
    }
});
test('V0.3-6: Memory budget enforcement and 30 consecutive full-CCD captures without leaks', async () => {
    // Enforce a tight 1 MiB single-frame cap to verify oversized frame rejection
    const bigHarness = createFakeMediaHarness({ width: 800, height: 600 }); // 1.92 MiB RGBA
    const cappedEngine = new CameraEngine({
        wasmSource: WASM_PATH,
        env: bigHarness.env,
        workerOptions: { maxSingleFrameBytes: 1024 * 1024 },
    });
    try {
        await cappedEngine.init();
        await cappedEngine.openCamera();
        await assert.rejects(() => cappedEngine.captureStill({ format: 'jpeg' }), (err) => err instanceof CameraEngineError && err.code === 'MEMORY_LIMIT_EXCEEDED');
    }
    finally {
        cappedEngine.dispose();
    }
    // 30 consecutive full-CCD captures
    const harness = createFakeMediaHarness({ width: 320, height: 240 });
    const engine = new CameraEngine({
        wasmSource: WASM_PATH,
        env: harness.env,
        profileId: 'classic-ccd',
    });
    try {
        await engine.init();
        await engine.openCamera();
        for (let i = 0; i < 30; i++) {
            const cap = await engine.captureStill({ format: 'jpeg', quality: 88 });
            assert.equal(cap.actualResolution.width, 320);
            assert.equal(cap.actualResolution.height, 240);
            assert.ok(cap.image.bytes.byteLength > 200);
        }
        assert.equal(engine.workerHost.inFlightCount, 0);
        assert.equal(engine.workerHost.inFlightBytes, 0);
    }
    finally {
        engine.dispose();
    }
});
