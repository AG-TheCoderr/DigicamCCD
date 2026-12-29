# Headless Camera Engine V0.3.1 — Bridge Contract & Patch Report

API version: `0.3.1` (headless, zero UI).

## Patch Summary

1. **First-shutter fix (`src/camera-engine.ts`)**: `openCamera()` resets shutter state to `idle` (never `cancelled`). Added explicit `shutterGestureId` and `shutterState` (`idle`, `preparing`, `ready`, `captured`, `cancelled`). Cancelled half-press invalidates only its own gesture ID; duplicate full presses on the same gesture are rejected with `CAPTURE_BUSY`.
2. **Close/switch race fix (`src/camera-engine.ts`)**: Allocated `intentSeq` and `sessionId` before the first `await` in `openCamera()`, `switchCamera()`, and `recover()`. `closeCamera()` and `dispose()` increment both tokens immediately. Stale `getUserMedia()` tracks are stopped without attaching.
3. **Half-press focus restoration (`src/camera-engine.ts`, `src/exposure-lens-controller.ts`)**: Snapshots verified hardware `focusMode` before applying `single-shot` and restores `continuous` on cancel or finish with per-track, per-session, and per-gesture ownership. Full press during pending focus uses a bounded 250 ms wait. `hardwareFocusLockConfirmed` stays `false` for contrast-only analysis.
4. **Multi-zone focus reliability (`src/focus-analyzer.ts`, `src/sensor-fusion.ts`)**: Anti-aliased box-averaged luminance downsampling, 2x multi-scale gradient survival ratio, directional/slope coherence, noise-floor and temporal-delta suppression, and 1px aliasing suppression. Distinguishes `motionStatus: 'unknown' | 'stationary' | 'moving'`. Auto-resets temporal state on session or mode change.
5. **Resolution & aspect contract (`src/resolutions.ts`, `src-rust/pipeline.rs`)**: Default is explicitly `2mp` / `4:3` (`native` remains selectable). Crop first, then downsample, never upscale or stretch. Partial dimension pairs (`requestedWidth` without `requestedHeight` or vice versa) throw `INVALID_PARAMS`.
6. **Memory optimization (`src-rust/pipeline.rs`)**: Replaced full `crop_h * dst_w * 4` horizontal resize buffer (~19.3 MiB at 12 MP -> 2 MP) with a rolling strip buffer (~25-40 KiB). Added `timings.shutterReadyMs` separate from `encodeMs` and `totalMs`.
7. **Metadata version**: Default `Software` EXIF/tEXt tag updated to `HeadlessCameraEngine/0.3.1`.

## Swappable Skin Bridge Contract

Commands via `engine.executeCommand(command)`:
- Lifecycle: `init`, `discoverDevices`, `openCamera`, `switchCamera`, `closeCamera`, `dispose`, `recover`
- Inspection: `getCapabilities`, `getSnapshot`
- Hardware lens: `setLensControls`, `setZoom`, `setFlash`, `setExposure`, `setShutterSpeed`, `setIso`, `setWhiteBalance`
- Digital development: `setResolutionPreset`, `setAspectRatio`, `setProfile`, `setImagingConfig`
- Focus & shutter: `setFocusZones`, `halfPressFocus({ gestureId? })`, `cancelHalfPress({ gestureId? })`, `fullPressCapture({ options?, gestureId? })`
- Capture & recording: `captureStill`, `captureBurst`, `captureTimer`, `startRecording`, `stopRecording`, `cancelCapture`

Events via `engine.on(event, handler)` (returns unsubscribe function):
- `state`, `devices`, `capabilities`, `frame`, `sensor`, `focus`
- `capture:start`, `capture:progress`, `capture:complete`, `capture:cancelled`, `capture:failed`, `timer:tick`
- `recording:start`, `recording:stop`, `recovery`, `error`

Two simulated skins (combined two-stage shutter button vs separate focus/capture controls) share the same engine without restarting the camera and unsubscribe cleanly with zero stale events.

## Verification

- `cargo test --offline`: **9/9 passed** (0 warnings)
- `npm run test:ts`: **26/26 passed** (20 existing V0.1-V0.3 + 6 new V0.3.1 tests)
- `pkg/imaging_wasm.wasm` (scalar): 169 KB
- `pkg/imaging_wasm_simd.wasm` (SIMD128): 177 KB
- Exact 2 MP / 4:3 fixtures verified: `3840x2160 -> 1600x1200`, `1920x1080 -> 1440x1080`, `1600x900 -> 1200x900`, `4032x3024 -> 1600x1200`
- Scalar vs SIMD128 parity verified (`maxDiff <= 1` byte per channel)
- Pillow decode & EXIF/tEXt check passed on generated JPEG and PNG

## Fresh-Process Sandbox Benchmarks (Node v18, 5 ms RSS sampling)

Note: These are sandbox Node/WASM measurements, not physical Android browser memory.

| Config | Dims | Pre / Peak / Post / Idle RSS (MB) | Shutter-Ready (ms) | Imaging (ms) | Encode (ms) | Total (ms) |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| fresh-2mp-scalar | 1600x1200 -> 1600x1200 | 27.6 / 76.2 / 65.8 / 32.0 | 33.67 | 843.83 | 93.57 | 994.76 |
| fresh-2mp-simd | 1600x1200 -> 1600x1200 | 27.6 / 79.8 / 76.4 / 35.3 | 33.84 | 825.66 | 91.53 | 975.11 |
| fresh-12mp-scalar | 4032x3024 -> 4032x3024 | 27.6 / 300.6 / 83.2 / 78.9 | 136.26 | 5366.12 | 579.16 | 6189.82 |

Post-12 MP 2 MP trend (10 shots in same process): RSS oscillates between **190.6 MB and 240.1 MB** (a fixed ~48 MB delta matching the retained 4032x3024 RGBA8 input buffer in the test harness/V8 heap), not an unbounded memory leak.

## Honest Platform Limits

- Physical Android device testing (real camera tracks, memory pressure, thermal throttling, MediaRecorder codecs) is unavailable in this sandbox and should be run on target hardware via `tests/browser-capture.mjs`.
- Browser APIs do not expose `RAW_SENSOR` data or OEM ISP bypass; `inputProvenance` remains `'cmos-browser-processed'`, and all 10 profiles carry `calibrationStatus: 'aesthetic-approximation'`.
