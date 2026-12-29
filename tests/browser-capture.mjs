/**
 * Browser Capture Verification Runner (UI-free, V0.3).
 *
 * NOTE: When launched with Chromium flags
 * `--use-fake-ui-for-media-stream --use-fake-device-for-media-stream`,
 * results represent **fake-device browser verification**, NOT physical
 * smartphone camera hardware verification.
 *
 * Import `runBrowserCaptureSuite(wasmUrl)` from a minimal test page to run.
 */
import { CameraEngine, ENGINE_API_VERSION } from '../dist/src/index.js';

export async function runBrowserCaptureSuite(
  wasmUrl = '/pkg/imaging_wasm.wasm',
  opts = { fakeDeviceLabel: true },
) {
  const engine = new CameraEngine({
    wasmSource: wasmUrl,
    profileId: 'classic-ccd',
    outputResolution: { preset: '2mp', aspectRatio: '4:3' },
  });
  const log = [];

  try {
    await engine.init();
    const devices = await engine.discoverDevices();
    log.push({ step: 'discoverDevices', count: devices.length });

    const openResp = await engine.executeCommand({
      type: 'openCamera',
      options: { width: 1280, height: 720 },
    });
    if (openResp.status !== 'applied') {
      throw new Error(`openCamera failed: ${openResp.error?.message}`);
    }

    const snap = engine.getSnapshot();
    log.push({
      step: 'openCamera',
      apiVersion: snap.apiVersion,
      lifecycleState: snap.lifecycleState,
      profileId: snap.profileId,
      outputResolution: snap.outputResolution,
      device: snap.capabilities.device?.label ?? null,
      takePhotoSupported: snap.capabilities.takePhotoSupported,
      developedVideoSupported: snap.capabilities.developedVideoSupported,
      workerEnabled: snap.capabilities.workerEnabled,
      simdSupported: snap.capabilities.simdSupported,
    });

    // Multi-zone focus half-press + full-press capture
    engine.setFocusZones('grid-3x3');
    const hp = await engine.halfPressFocus();
    log.push({
      step: 'halfPressFocus',
      state: hp.state,
      focusState: hp.focusState,
      hardwareFocusApplied: hp.hardwareFocusApplied,
      activeZones: hp.analysis?.activeZoneIds ?? [],
    });

    const stillJpg = await engine.fullPressCapture({ format: 'jpeg', quality: 90 });
    const jpgBitmap = await createImageBitmap(
      new Blob([stillJpg.image.bytes], { type: 'image/jpeg' }),
    );
    log.push({
      step: 'stillJpeg',
      captureSource: stillJpg.captureSource,
      acquired: stillJpg.acquiredResolution,
      actual: { width: jpgBitmap.width, height: jpgBitmap.height },
      bytes: stillJpg.image.bytes.byteLength,
      timings: stillJpg.timings,
    });
    jpgBitmap.close();

    // Switch profile without reopening stream
    engine.setProfile('monochrome');
    engine.setResolutionPreset('vga', '4:3');
    const stillPng = await engine.captureStill({ format: 'png' });
    const pngBitmap = await createImageBitmap(
      new Blob([stillPng.image.bytes], { type: 'image/png' }),
    );
    log.push({
      step: 'stillPngMonochromeVga',
      actual: { width: pngBitmap.width, height: pngBitmap.height },
      bytes: stillPng.image.bytes.byteLength,
      timings: stillPng.timings,
    });
    pngBitmap.close();

    // Video recording (attempts developed mode with fallback to original)
    const recStart = await engine.startRecording({
      mode: 'developed',
      fallbackToOriginal: true,
      timesliceMs: 100,
    });
    await new Promise((r) => setTimeout(r, 300));
    const rec = await engine.stopRecording();
    log.push({
      step: 'recording',
      actualMode: rec.mode,
      fellBackToOriginal: recStart.fellBackToOriginal,
      mimeType: rec.mimeType,
      bytes: rec.bytes.byteLength,
      framesProcessed: rec.framesProcessed,
      framesDropped: rec.framesDropped,
    });

    return {
      ok: true,
      apiVersion: ENGINE_API_VERSION,
      verificationType: opts.fakeDeviceLabel ? 'browser-fake-device' : 'browser-live-camera',
      log,
    };
  } finally {
    engine.dispose();
  }
}
