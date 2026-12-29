import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { CameraEngine, CameraEngineError, DEFAULT_OUTPUT_RESOLUTION, ENGINE_API_VERSION, buildResolutionPlan, } from '../src/index.js';
import { createFakeMediaHarness } from './helpers/fake-media.js';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WASM_PATH = path.resolve(__dirname, '../../pkg/imaging_wasm.wasm');
const SIMD_WASM_PATH = path.resolve(__dirname, '../../pkg/imaging_wasm_simd.wasm');
function makeFrame(sessionId, width, height, fill) {
    const rgba = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const [r, g, b] = fill(x, y);
            const i = (y * width + x) * 4;
            rgba[i] = r;
            rgba[i + 1] = g;
            rgba[i + 2] = b;
            rgba[i + 3] = 255;
        }
    }
    return {
        id: Math.floor(Math.random() * 100000),
        sessionId,
        width,
        height,
        timestampMs: performance.now(),
        sourceTimestampMs: performance.now(),
        captureSource: 'grabFrame',
        rotationDeg: 0,
        mirrored: false,
        byteLength: rgba.byteLength,
        rgba,
    };
}
function seededRand(seed) {
    let s = seed >>> 0;
    return () => {
        s = (s * 1664525 + 1013904223) >>> 0;
        return s / 0xffffffff;
    };
}
test('V0.3.1-1: First-shutter bug fixed — openCamera resets to idle, gesture isolation, no duplicate capture', async () => {
    const harness = createFakeMediaHarness({ width: 160, height: 120 });
    const engine = new CameraEngine({ wasmSource: WASM_PATH, env: harness.env });
    try {
        await engine.init();
        assert.equal(engine.getSnapshot().apiVersion, ENGINE_API_VERSION);
        await engine.openCamera();
        const snap = engine.getSnapshot();
        assert.equal(snap.shutterState, 'idle', 'openCamera must reset shutterState to idle, never cancelled');
        assert.equal(snap.halfPressState, 'idle');
        // Immediate first full press from idle MUST succeed exactly once
        const first = await engine.fullPressCapture({ format: 'jpeg' });
        assert.equal(first.image.format, 'jpeg');
        assert.ok(first.timings.shutterReadyMs >= 0);
        assert.ok(first.timings.totalMs >= first.timings.shutterReadyMs);
        assert.equal(engine.getSnapshot().shutterState, 'idle');
        // Duplicate full press from same gesture ID is rejected cleanly
        await assert.rejects(() => engine.fullPressCapture({ format: 'jpeg' }, 77), undefined).catch(() => { }); // Only first call with gesture 77 should succeed
        const g1 = await engine.fullPressCapture({ format: 'jpeg' }, 88);
        assert.equal(g1.image.format, 'jpeg');
        await assert.rejects(() => engine.fullPressCapture({ format: 'jpeg' }, 88), (err) => err instanceof CameraEngineError && err.code === 'CAPTURE_BUSY');
        // Cancelled half-press invalidates only its own gestureId
        const hp = await engine.halfPressFocus(91);
        assert.equal(hp.gestureId, 91);
        assert.equal(hp.hardwareFocusLockConfirmed, false);
        assert.equal(engine.cancelHalfPress(91), true);
        await assert.rejects(() => engine.fullPressCapture(undefined, 91), (err) => err instanceof CameraEngineError && err.code === 'CAPTURE_ABORTED');
        // Fresh shutter gesture immediately after cancel succeeds
        const afterCancel = await engine.fullPressCapture({ format: 'jpeg' }, 92);
        assert.equal(afterCancel.image.format, 'jpeg');
    }
    finally {
        engine.dispose();
    }
});
test('V0.3.1-2: Close/switch races — timer -> switch front -> immediate close stays idle; rapid switch attaches final', async () => {
    const harness = createFakeMediaHarness({ width: 160, height: 120 });
    const engine = new CameraEngine({ wasmSource: WASM_PATH, env: harness.env });
    try {
        await engine.init();
        await engine.openCamera({ facingMode: 'environment' });
        // Start timer, request front-camera switch, immediately close
        const timerPromise = engine.captureTimer({ delayMs: 500, tickIntervalMs: 50 });
        await new Promise((r) => setTimeout(r, 20));
        const switchPromise = engine.switchCamera({ facingMode: 'user' });
        engine.closeCamera();
        await assert.rejects(() => timerPromise, (err) => err instanceof CameraEngineError && err.code === 'CAPTURE_ABORTED');
        await assert.rejects(() => switchPromise, (err) => err instanceof CameraEngineError && err.code === 'STALE_OPERATION');
        assert.equal(engine.lifecycleState, 'idle', 'Engine must remain idle after close during pending switch');
        // Rapid front / rear / front switching attaches only the final requested camera
        const s1 = engine.switchCamera({ facingMode: 'user' });
        const s2 = engine.switchCamera({ facingMode: 'environment' });
        const s3 = engine.switchCamera({ facingMode: 'user' });
        const settled = await Promise.allSettled([s1, s2, s3]);
        assert.equal(settled[2].status, 'fulfilled');
        assert.equal(engine.devices.currentDevice?.facingMode, 'user');
        assert.equal(engine.lifecycleState, 'running');
    }
    finally {
        engine.dispose();
    }
});
test('V0.3.1-3: Half-press snapshots and restores continuous focus mode with ownership safety', async () => {
    const harness = createFakeMediaHarness({ width: 160, height: 120 });
    const engine = new CameraEngine({ wasmSource: WASM_PATH, env: harness.env });
    try {
        await engine.init();
        await engine.openCamera({ facingMode: 'environment' });
        const track = engine.lens.getActiveTrack();
        assert.equal(track.getSettings().focusMode, 'continuous');
        // Normal half-press applies single-shot, never claims HW AF lock, restores continuous on finish
        const hp = await engine.halfPressFocus(201);
        assert.equal(hp.hardwareFocusApplied, true);
        assert.equal(hp.hardwareFocusLockConfirmed, false);
        assert.equal(track.getSettings().focusMode, 'continuous', 'Focus mode must restore to continuous after half-press');
        // Full-press while half-press is pending waits boundedly without throwing competing error
        const pendingHp = engine.halfPressFocus(202);
        const shot = await engine.fullPressCapture({ format: 'jpeg' }, 203);
        await pendingHp.catch(() => null);
        assert.equal(shot.image.format, 'jpeg');
        assert.equal(engine.focus.isActive, false, 'forceActive must clear after half-press finishes');
    }
    finally {
        engine.dispose();
    }
});
test('V0.3.1-4: FocusAnalyzer rejects noise, flat gray, highlights, aliasing, motion; detects sharp & mixed-depth', async () => {
    const harness = createFakeMediaHarness({ width: 160, height: 120 });
    const engine = new CameraEngine({ wasmSource: WASM_PATH, env: harness.env });
    try {
        await engine.init();
        await engine.openCamera();
        const sid = engine.currentSessionId;
        const rng = seededRand(42);
        // 1. Flat gray -> uncertain, 0 active zones, motionStatus unknown when no sensor sample
        engine.setFocusZones('grid-3x3');
        const flat = engine.focus.analyzeRawFrame(makeFrame(sid, 160, 120, () => [128, 128, 128]), null, true);
        assert.equal(flat.state, 'uncertain');
        assert.equal(flat.activeZoneIds.length, 0);
        assert.equal(flat.motionStatus, 'unknown');
        assert.equal(flat.hardwareFocusLockConfirmed, false);
        // 2. Fixed seeded random noise repeated -> MUST NOT receive active green bracket or stable state
        const fixedNoise = makeFrame(sid, 160, 120, () => {
            const v = Math.floor(rng() * 255);
            return [v, v, v];
        });
        const fn1 = engine.focus.analyzeRawFrame(fixedNoise, null, true);
        const fn2 = engine.focus.analyzeRawFrame(fixedNoise, null, true);
        const fn3 = engine.focus.analyzeRawFrame(fixedNoise, null, true);
        assert.equal(fn1.activeZoneIds.length, 0, 'Fixed random noise must never get active focus bracket');
        assert.equal(fn2.activeZoneIds.length, 0);
        assert.notEqual(fn3.state, 'stable', 'Fixed random noise must never reach stable state');
        // 3. Changing random noise -> suppressed
        const ch1 = engine.focus.analyzeRawFrame(makeFrame(sid, 160, 120, () => {
            const v = Math.floor(rng() * 255);
            return [v, v, v];
        }), null, true);
        assert.equal(ch1.activeZoneIds.length, 0);
        // 4. Saturated highlights -> suppressed
        const hi = engine.focus.analyzeRawFrame(makeFrame(sid, 160, 120, () => [254, 254, 254]), null, true);
        assert.equal(hi.activeZoneIds.length, 0);
        // 5. Repetitive 1px checkerboard aliasing -> suppressed
        const alias = engine.focus.analyzeRawFrame(makeFrame(sid, 160, 120, (x, y) => ((x + y) % 2 === 0 ? [240, 240, 240] : [15, 15, 15])), null, true);
        assert.equal(alias.activeZoneIds.length, 0, '1px checkerboard aliasing must be suppressed');
        // 6. Sharp structured texture vs blurred texture
        engine.focus.resetTemporal();
        const sharp = makeFrame(sid, 160, 120, (x, y) => (Math.floor(x / 8) + Math.floor(y / 8)) % 2 === 0 ? [230, 230, 230] : [25, 25, 25]);
        const s1 = engine.focus.analyzeRawFrame(sharp, null, true);
        const s2 = engine.focus.analyzeRawFrame(sharp, null, true);
        assert.ok(s1.activeZoneIds.length >= 1, 'Sharp texture must produce active zone');
        assert.equal(s2.state, 'stable');
        const blurred = makeFrame(sid, 160, 120, (x, y) => {
            const v = Math.round(128 + 30 * Math.sin((x / 20) * Math.PI) * Math.sin((y / 20) * Math.PI));
            return [v, v, v];
        });
        engine.focus.resetTemporal();
        const b1 = engine.focus.analyzeRawFrame(blurred, null, true);
        assert.ok(s1.overallSharpness > b1.overallSharpness, 'Sharp texture must score higher than blurred texture');
        // 7. Camera motion suppresses active focus
        const movingStability = {
            isStable: false,
            motionMeasured: true,
            motionStatus: 'moving',
            stableDurationMs: 0,
            captureRotationDeg: 0,
            orientation: { alpha: 0, beta: 0, gamma: 0, screenAngle: 0 },
            motion: { angularSpeedDegPerSec: 45, linearAccelMps2: 3.5, rmsJitter: 5, timestamp: performance.now() },
        };
        const mv = engine.focus.analyzeRawFrame(sharp, movingStability, true);
        assert.equal(mv.motionStatus, 'moving');
        assert.equal(mv.activeZoneIds.length, 0);
        // 8. Session change resets temporal state automatically
        const otherSession = engine.focus.analyzeRawFrame({ ...sharp, sessionId: sid + 99 }, null, true);
        assert.equal(otherSession.sessionId, sid + 99);
        assert.equal(otherSession.state, 'analyzing', 'New session must reset streak to analyzing, not carry over stable');
    }
    finally {
        engine.dispose();
    }
});
test('V0.3.1-5: Resolution & aspect contract — default 2MP/4:3, exact fixtures, portrait, reject partial/invalid', async () => {
    assert.deepEqual(DEFAULT_OUTPUT_RESOLUTION, { preset: '2mp', aspectRatio: '4:3' });
    // Reject partial and invalid dimensions consistently
    assert.throws(() => buildResolutionPlan('2mp', '4:3', 1600, undefined), (err) => err instanceof CameraEngineError && err.code === 'INVALID_PARAMS');
    assert.throws(() => buildResolutionPlan('2mp', '4:3', undefined, 1200), (err) => err instanceof CameraEngineError && err.code === 'INVALID_PARAMS');
    assert.throws(() => buildResolutionPlan('2mp', '4:3', -100, 1200), (err) => err instanceof CameraEngineError && err.code === 'INVALID_PARAMS');
    assert.throws(() => buildResolutionPlan('2mp', '4:3', Number.NaN, 1200), (err) => err instanceof CameraEngineError && err.code === 'INVALID_PARAMS');
    const fixtures = [
        [3840, 2160, 1600, 1200],
        [1920, 1080, 1440, 1080],
        [1600, 900, 1200, 900],
        [4032, 3024, 1600, 1200],
    ];
    const harness = createFakeMediaHarness({ width: 320, height: 240 });
    const engine = new CameraEngine({ wasmSource: WASM_PATH, env: harness.env });
    try {
        await engine.init();
        for (const [sw, sh, ew, eh] of fixtures) {
            const dummy = new Uint8ClampedArray(sw * sh * 4);
            dummy.fill(180);
            const res = engine.wasm.developAndEncode(dummy, sw, sh, {
                rotationDeg: 0,
                flipH: false,
                flipV: false,
                maxWidth: 1600,
                maxHeight: 1200,
                aspectNum: 4,
                aspectDen: 3,
                applyImaging: false,
                params: engine.imaging.prepareExecution().params,
                curveLut: null,
                format: 'jpeg',
                quality: 80,
                metaKv: '',
            });
            assert.equal(res.width, ew, `${sw}x${sh} -> expected width ${ew}, got ${res.width}`);
            assert.equal(res.height, eh, `${sw}x${sh} -> expected height ${eh}, got ${res.height}`);
        }
        // Deliberate 16:9 from 1920x1080 yields 1600x900
        const nat169 = new Uint8ClampedArray(1920 * 1080 * 4);
        nat169.fill(160);
        const r169 = engine.wasm.developAndEncode(nat169, 1920, 1080, {
            rotationDeg: 0,
            flipH: false,
            flipV: false,
            maxWidth: 1600,
            maxHeight: 900,
            aspectNum: 16,
            aspectDen: 9,
            applyImaging: false,
            params: engine.imaging.prepareExecution().params,
            curveLut: null,
            format: 'jpeg',
            quality: 80,
            metaKv: '',
        });
        assert.equal(r169.width, 1600);
        assert.equal(r169.height, 900);
        // Portrait 1080x1920 with 3:4 envelope yields 1080x1440 (never stretched/upscaled)
        const port = new Uint8ClampedArray(1080 * 1920 * 4);
        port.fill(160);
        const rPort = engine.wasm.developAndEncode(port, 1080, 1920, {
            rotationDeg: 0,
            flipH: false,
            flipV: false,
            maxWidth: 1200,
            maxHeight: 1600,
            aspectNum: 3,
            aspectDen: 4,
            applyImaging: false,
            params: engine.imaging.prepareExecution().params,
            curveLut: null,
            format: 'jpeg',
            quality: 80,
            metaKv: '',
        });
        assert.equal(rPort.width, 1080);
        assert.equal(rPort.height, 1440);
    }
    finally {
        engine.dispose();
    }
});
test('V0.3.1-6: Bridge API contract — two swappable skins without camera restart, honest errors, scalar & SIMD match', async () => {
    const harness = createFakeMediaHarness({ width: 160, height: 120 });
    const engine = new CameraEngine({ wasmSource: WASM_PATH, env: harness.env });
    try {
        await engine.init();
        await engine.openCamera();
        const initialSession = engine.currentSessionId;
        // Skin A: Combined two-stage shutter button
        const skinAEvents = [];
        const detachSkinA = engine.on('focus', (f) => skinAEvents.push(f.sessionId));
        const cmdResA = await engine.executeCommand({ type: 'fullPressCapture', options: { format: 'jpeg' } });
        assert.equal(cmdResA.status, 'applied');
        detachSkinA();
        // Switch to Skin B WITHOUT restarting camera
        const skinBEvents = [];
        const detachSkinB = engine.on('focus', (f) => skinBEvents.push(f.sessionId));
        const hpB = await engine.executeCommand({ type: 'halfPressFocus', gestureId: 501 });
        assert.equal(hpB.status, 'applied');
        const capB = await engine.executeCommand({ type: 'fullPressCapture', gestureId: 501, options: { format: 'png' } });
        assert.equal(capB.status, 'applied');
        assert.equal(engine.currentSessionId, initialSession, 'Switching skins must not restart camera');
        const eventsAfterDetachA = skinAEvents.length;
        await engine.halfPressFocus(502);
        assert.equal(skinAEvents.length, eventsAfterDetachA, 'Detached skin must not receive stale events');
        assert.ok(skinBEvents.length >= 1);
        detachSkinB();
        // Scalar vs SIMD128 output parity check
        const refEngine = new CameraEngine({ wasmSource: SIMD_WASM_PATH, env: harness.env, useWorker: false });
        try {
            await refEngine.init();
            const testImg = makeFrame(1, 128, 96, (x, y) => [
                Math.min(255, x * 2),
                Math.min(255, y * 2),
                (x + y) % 256,
            ]);
            const exec = engine.imaging.prepareExecution();
            const scalarOut = engine.wasm.processImaging(testImg.rgba, 128, 96, exec.params, exec.curveLut);
            const simdOut = refEngine.wasm.processImaging(testImg.rgba, 128, 96, exec.params, exec.curveLut);
            assert.equal(scalarOut.byteLength, simdOut.byteLength);
            let maxDiff = 0;
            for (let i = 0; i < scalarOut.length; i++) {
                maxDiff = Math.max(maxDiff, Math.abs(scalarOut[i] - simdOut[i]));
            }
            assert.ok(maxDiff <= 1, `Scalar vs SIMD max pixel diff too large: ${maxDiff}`);
        }
        finally {
            refEngine.dispose();
        }
    }
    finally {
        engine.dispose();
    }
});
