# DigicamCCD

An offline-first web camera toolkit with CCD-inspired image development, a Rust/WASM imaging core, and interchangeable camera skins.

## Current baseline

Headless Camera Engine V0.3.1 + **Bridge 01.1** are integrated in this repository. The original TypeScript source, Rust core, compiled JS/declarations, scalar and SIMD WASM, and tests are included. Production UI and PWA are the next milestone; no production camera skin exists yet.

- [Bridge 01.1 implementation and skin integration contract](BRIDGE_01_1.md)
- [Bridge 01 architecture](BRIDGE_01.md)
- [Engine V0.3.1 bridge contract](BRIDGE_V0.3.1.md)

Run the packaged test suite with `node --test dist/tests/*.test.js` (48 tests passed in a simulated Node media harness). To rebuild TypeScript, run `npm ci && npm run build:ts`. Rust sources can be tested using `cargo test`.

Build skins against `CameraController`, `SkinManifest`, `SkinAdapter` and `SkinContext`, exported from `src/index.ts`. Use the controller's single camera session and the documented bridge commands. Keep WASM assets locally available to the application.

Browser capture is processed CMOS input; the CCD profiles are aesthetic approximations, not actual CCD hardware or OEM ISP bypass. Physical Android validation remains pending.

### Known next-step fixes
- End the recording admission lock when switching/closing during recording.
- Keep a committed photo marked saved even when later gallery metadata refresh fails.
- Reserve recovery capacity before accepting an image, so quota failure cannot strand encoded bytes.

---

## Original engine documentation (historical V0.3)

# Headless Camera Engine — V0.3 (Ultra-Optimized CCD Imaging Core)

UI-free, independently reusable camera engine built with **TypeScript** (hardware APIs, lifecycle, concurrency, focus analysis, profile/resolution management, worker orchestration) and **Rust/WASM** (in-place linear-light CCD color science, tiled lens warp, reduced-res bloom/halation/diffusion, ring-buffer sharpening, antialiased resampler, standards-compliant JPEG/EXIF and PNG encoders).

No UI, gallery, viewfinder, PWA shell, or Android APK is included. Future camera skins (Cyber-shot, Coolpix, IXUS, etc.) connect through the versioned V0.3 bridge contract without reopening the camera stream or rewriting processing logic.

## V0.3 Core Upgrades

1. **Rebuilt Memory Architecture**: Eliminated all three full-resolution `Float32` RGB buffers (`rgb`, `aux`, `tmp` = 419 MiB at 12.2 MP in V0.2). Color science runs in a **single fused in-place pass** over RGBA8 using linear-sRGB LUTs; bloom/halation/diffusion run at adaptive reduced resolution (quarter-res at >= 1 MP) with 1D scanline blur; sharpening uses a **3-row rolling ring buffer** (~36 KB at 12 MP); lens warp uses cache-friendly 64×64 inverse-mapped tiles with zero seams; WASM scratch buffers release immediately after capture and the idle worker recycles automatically if WASM linear memory exceeds threshold. Includes both universal scalar (`pkg/imaging_wasm.wasm`, 168 KB) and optional SIMD128 (`pkg/imaging_wasm_simd.wasm`, 175 KB) binaries.
2. **Native Digicam Resolution System (`src/resolutions.ts`)**: Selectable presets (`8mp` 3264×2448, `5mp` 2592×1944, `4mp` 2304×1728, `2mp` 1600×1200 default, `1mp` 1152×864, `0.5mp` 800×600, `vga` 640×480, `qvga` 320×240, `native`) and aspect ratios (`4:3`, `3:2`, `16:9`, `1:1`, `native`). Antialiased area-average downsampling runs **before** expensive CCD effects, never upscales unsupported modes, never stretches aspect ratios, and reports `requestedResolution`, `acquiredResolution`, and `actualResolution` separately.
3. **Authentic CCD Color Science & 10 Data-Driven Profiles (`src-rust/imaging.rs`, `src/profiles.ts`)**:
   - Working color space: **linear sRGB** for exposure, Kelvin-like WB + tint, 3×3 color matrix, vignette/flash falloff, highlight shoulder, and LDR knee; perceptual sRGB for shadow toe, blacks/shadows/highlights/whites, contrast, skin-protected vibrance, sky-blue depth, red depth, and master/RGB LUT curves.
   - 10 built-in profiles (`classic-ccd`, `early-2000s-compact`, `neutral-digital`, `direct-flash-party`, `soft-glamour-portrait`, `rich-daylight`, `warm-tungsten`, `cool-night`, `monochrome`, `custom`), all explicitly tagged `calibrationStatus: 'aesthetic-approximation'` and `inputProvenance: 'cmos-browser-processed'`. Extensible via `ProfileRegistry.register()` for future `'measured-reference'` camera calibrations.
4. **Multi-Zone Focus Analysis (`src/focus-analyzer.ts`)**: Low-res luminance analyzer (<= 160px long edge) supporting `grid-3x3`, `grid-5x3`, `center-weighted`, and `spot` modes. Uses noise-aware Tenengrad sharpness, texture variance confidence, saturated-highlight suppression, and motion-blur suppression. Suspends automatically with zero subscribers. Supports semantic `halfPressFocus()`, `cancelHalfPress()`, and `fullPressCapture()` (cancelled half-press never triggers capture).
5. **All Verified V0.2 Bugs Fixed**:
   - Safe camera switching during active timer/capture/recording (`cancelAndWait()`).
   - Transactional strict lens updates + `track.getSettings()` verification reporting `requested`, `applied`, `clamped`, `unsupported`, and `unconfirmed` separately (silently ignored zoom is never reported as `applied`).
   - Strict `NaN`/`Infinity`/enum/range rejection before any state mutation.
   - Session-ID guards across every `await` boundary (open, switch, recovery, lens apply, still capture).
   - Capability-aware hidden `<video>`/`<canvas>` frame fallback (zero UI dependency).
   - Idempotent `init()`, `cancelCapture()`, `closeCamera()`, and `dispose()`.

## Future UI Bridge Contract (`apiVersion: '0.3'`)

Hardware camera controls (`lens`) are strictly separated from digital development settings (`profileId`, `imaging`, `outputResolution`).

```ts
import { CameraEngine, ENGINE_API_VERSION } from './dist/src/index.js';

const engine = new CameraEngine({
  wasmSource: '/pkg/imaging_wasm.wasm',
  profileId: 'classic-ccd',
  outputResolution: { preset: '2mp', aspectRatio: '4:3' },
});
await engine.init();
await engine.openCamera({ facingMode: 'environment' });

// Hardware controls (verified against track.getSettings())
const z = await engine.setZoom(2.0); // { requested, applied, clamped, unsupported, unconfirmed, state }
await engine.setFlash('auto');
await engine.setExposure({ exposureCompensation: -0.3 });
await engine.setIso(400);
await engine.setShutterSpeed(100); // 100 * 100us = 1/100s
await engine.setWhiteBalance({ mode: 'manual', colorTemperature: 5200 });

// Digital development (hot-swappable without reopening stream)
engine.setProfile('early-2000s-compact');
engine.setResolutionPreset('2mp', '4:3');

// Multi-zone AF & half/full shutter
engine.setFocusZones('grid-3x3');
const hp = await engine.halfPressFocus();
const photo = await engine.fullPressCapture();

// Versioned command envelope for UI bridges
const resp = await engine.executeCommand({ type: 'getSnapshot' });
```

## Verified Test & Benchmark Report

### Automated Verification (29/29 Tests Passing)
- **Rust unit tests (`cargo test`)**: **9/9 passed** (orientation, neutral identity, deterministic CCD effects, non-finite/zero-dim rejection, JPEG EXIF IFD, PNG `tEXt`, tiled lens warp seam check, aspect-ratio resampler & never-upscale, extreme-highlight CCD smear).
- **TypeScript integration, regression & V0.3 tests (`npm run test:ts`)**: **20/20 passed** (7 V0.1 + 7 V0.2 + 6 V0.3 tests covering switch-during-timer/recording, ignored zoom `unconfirmed`, strict atomicity, all 8 presets + aspect ratios + never-upscale, all 10 profiles + linear-sRGB mathematical reference check, FocusAnalyzer confidence & flat/clipped suppression + half-press cancel, memory caps, and 30 consecutive captures).
- **Independent Media Verification**: `ffprobe` verified playable `160×120` WebM export; Python Pillow verified IFD0 + ExifIFD (`ISOSpeedRatings=400`, `ExposureTime=0.01`, `UserComment` JSON profile with `inputProvenance: 'cmos-browser-processed'`, zero fabricated `Make`/`Model`) and PNG `tEXt`.

### Sandbox Node/WASM Benchmark Comparison (V0.2 vs V0.3)

Measured in this Linux container with **5 ms continuous RSS sampling** (`node dist/tests/benchmark.js`). These are sandbox Node/WASM measurements — **not physical Android handset benchmarks**.

| Preset | Resolution | Pipeline | Imaging (ms) | Encode (ms) | Total (ms) | Sampled Peak RSS (MB) | Retained RSS (MB) |
|---|---|---|---:|---:|---:|---:|---:|
| QVGA | 320×240 | neutral / color / full-ccd | 0.0 / 10.5 / 27.7 | 3.4 / 1.9 / 4.2 | 5.5 / 14.1 / 33.8 | 32.8 / 44.9 / 40.5 | 32.8 / 44.9 / 40.5 |
| VGA | 640×480 | neutral / color / full-ccd | 0.0 / 31.3 / 96.4 | 8.4 / 8.5 / 12.8 | 13.2 / 45.6 / 114.7 | 44.1 / 46.3 / 53.8 | 44.1 / 46.3 / 53.8 |
| 0.5 MP | 800×600 | neutral / color / full-ccd | 0.0 / 48.7 / 146.1 | 11.4 / 10.9 / 18.8 | 19.1 / 67.4 / 170.4 | 58.5 / 61.2 / 62.3 | 58.5 / 61.2 / 62.3 |
| 1 MP | 1152×864 | neutral / color / full-ccd | 0.0 / 105.9 / 293.4 | 22.2 / 23.9 / 39.7 | 36.8 / 145.4 / 348.2 | 59.2 / 66.8 / 81.0 | 59.2 / 66.8 / 81.0 |
| **2 MP (default)** | **1600×1200** | **neutral / color / full-ccd** | **0.0 / 191.9 / 581.2** | **46.5 / 45.1 / 85.1** | **71.7 / 276.2 / 687.3** | **77.5 / 77.2 / 91.0** | **77.5 / 77.2 / 91.0** |
| 4 MP | 2304×1728 | neutral / color / full-ccd | 0.0 / 427.0 / 1195.8 | 89.8 / 90.5 / 169.1 | 145.7 / 583.5 / 1411.0 | 120.2 / 148.6 / 160.7 | 105.2 / 148.6 / 160.7 |
| 5 MP | 2592×1944 | neutral / color / full-ccd | 0.0 / 532.4 / 1529.8 | 121.8 / 115.4 / 218.2 | 189.3 / 714.9 / 1811.4 | 165.3 / 143.3 / 194.9 | 165.3 / 143.3 / 178.2 |
| 8 MP | 3264×2448 | neutral / color / full-ccd | 0.0 / 841.1 / 2527.1 | 184.6 / 184.2 / 371.8 | 296.2 / 1141.7 / 3016.9 | 201.8 / 202.1 / 284.0 | 171.3 / 202.1 / 160.8 |
| Native 12 MP | 4032×3024 | neutral / color / full-ccd | 0.0 / 1277.8 / 3742.7 | 289.0 / 300.2 / 552.6 | 448.6 / 1805.3 / 4464.8 | 271.2 / 317.9 / 305.8 | 224.7 / 233.7 / 253.6 |

- **Memory reduction vs V0.2 (12.2 MP full-ccd)**: **659.3 MB -> 305.8 MB** sampled peak RSS (**253.6 MB** retained) — **> 53% reduction**.
- **30 consecutive 2 MP `classic-ccd` captures**: avg **689.64 ms**, retained RSS stabilized at **197.7 MB (#15) -> 205.0 MB (#30)** with zero unbounded growth.

## Remaining Browser & Platform Limitations

- **No RAW_SENSOR or OEM ISP bypass**: Browser `getUserMedia()` / `ImageCapture.takePhoto()` always deliver ISP-processed CMOS sRGB frames; CCD profiles operate honestly on browser-processed input (`inputProvenance: 'cmos-browser-processed'`).
- **Hardware constraint support varies by browser/OEM**: Safari/iOS WebKit and many Android WebViews omit `ImageCapture`, `torch`, `iso`, `exposureTime`, or `focusMode`; the engine surfaces these honestly via `unsupported` and `unconfirmed`.
- **Multi-zone AF is software contrast analysis**: Web APIs do not expose independent hardware AF focal planes; `FocusAnalyzer` provides honest sharpness/confidence overlays and uses single-shot hardware focus only when supported.
- **Physical Android handset verification pending**: No physical Android handset was connected in this sandbox; real-device timing, memory, and camera driver quirks should be validated on target hardware before UI integration.
