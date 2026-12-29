# Bridge 01 — Universal Modular Camera Interface System

**API Version:** `1.0.0` (`BRIDGE_API_VERSION = '1.0.0'`)  
**Settings Schema:** `v1` (`SETTINGS_SCHEMA_VERSION = 1`)  
**Engine Foundation:** Headless Camera Engine `V0.3.1` (TypeScript + Rust/WASM scalar & SIMD128)  
**Target:** Pure web offline-capable PWA (no APK, CameraX, Android-native bridge, server dependency, or production UI in this phase)

---

## 1. Architecture

```text
CameraEngine (V0.3.1 + Rust/WASM Core)
        │
        ▼
  EngineAdapter              (src/bridge/engine-adapter.ts)
        │
        ▼
  CameraController           (src/bridge/camera-controller.ts)
        │
        ├── SessionBridge            (src/bridge/session-bridge.ts)
        ├── ViewfinderBridge         (src/bridge/viewfinder-bridge.ts)
        ├── ShutterBridge            (src/bridge/shutter-bridge.ts)
        ├── FocusBridge              (src/bridge/focus-bridge.ts)
        ├── ExposureLensBridge       (src/bridge/exposure-lens-bridge.ts)
        ├── ShootingModeBridge       (src/bridge/shooting-mode-bridge.ts)
        ├── DevelopmentBridge        (src/bridge/development-bridge.ts)
        ├── ResolutionFormatBridge   (src/bridge/resolution-bridge.ts)
        ├── GalleryBridge            (src/bridge/gallery-bridge.ts)
        ├── MenuBridge               (src/bridge/menu-bridge.ts)
        ├── SensorBridge / Feedback  (src/bridge/sensor-feedback-bridge.ts)
        └── SkinHost / SkinContract  (src/bridge/skin-contract.ts)
                │
                ▼
     Future Interchangeable UI Skins (Cyber-shot, Coolpix, IXUS, Custom)
```

### Ownership Boundaries
- **CameraEngine V0.3.1**: Hardware acquisition, Rust/WASM pixel pipeline, EXIF/JPEG/PNG encoding, multi-zone focus analyzer, sensor fusion.
- **Bridge 01 (`CameraController` + 12 modules)**: Authoritative application state, single-stream session management, shared viewfinder crop/mirror geometry, shutter gesture & persistence gating, local gallery storage, semantic menu & settings persistence, and leak-free hot skin swapping.
- **Skins (`SkinAdapter`)**: Visual presentation, layout, animations, and input mapping only. Skins interact strictly through their scoped `SkinContext` and never receive `MediaStreamTrack`, `CameraEngine`, WASM buffers, or storage handles.

### V0.3.1 Engine Fixes Included
1. **Stale `fullPressCapture()` after focus wait (`src/camera-engine.ts`)**: Captures `sessionId` and `intentSeq` before awaiting `pendingHalfPressPromise` and validates immediately after focus settles and again right before `captureStill()`. Closing/reopening during focus wait rejects with `STALE_OPERATION` without saving a photo.
2. **Shutter-time CCD profile snapshot (`src/capture-manager.ts`)**: Snapshots `imaging.prepareExecution()` and `imaging.getActiveProfile()` before frame acquisition so mid-processing profile changes never alter an in-flight photo.

---

## 2. Command Registry (`BridgeCommand`)

Dispatch any command through `controller.dispatch(command)` or `ctx.dispatch(command)`:

| Category | Command `type` | Key Parameters |
|---|---|---|
| **Session** | `init`, `discoverDevices`, `openCamera`, `switchCamera`, `closeCamera`, `suspendCamera`, `resumeCamera`, `recoverCamera` | `wasmSource?`, `options?: OpenCameraOptions`, `reason?` |
| **Shutter** | `prepareFocus`, `releaseFocus`, `cancelShutter`, `capturePhoto`, `startTimer`, `cancelTimer`, `startBurst`, `stopBurst`, `startVideo`, `stopVideo` | `gestureId?`, `seconds`, `count`, `intervalMs?`, `options?` |
| **Focus** | `setFocusZoneMode`, `touchFocus`, `setManualFocusDistance` | `mode`, `x`, `y` (viewfinder `[0..1]`), `distance` |
| **Exposure & Lens** | `setLensControl`, `stepLensControl`, `setDigitalZoom`, `setAeLock`, `setAfLock` | `patch`, `strict?`, `key`, `direction: 1 \| -1`, `zoom`, `locked` |
| **Shooting Mode** | `setShootingMode` | `mode: ShootingModeId` (`auto`, `program`, `manual`, `portrait`, `landscape`, `night`, `macro`, `sports`, `monochrome`, `video`, `custom`) |
| **CCD Development** | `setProfile`, `setDevelopmentParam`, `resetDevelopmentParam`, `setNeutralBypass`, `saveCustomProfile`, `loadCustomProfile`, `duplicateCustomProfile` | `profileId`, `key`, `value`, `enabled`, `name`, `customProfileId` |
| **Resolution & Format** | `setResolution`, `setStillFormat`, `setVideoFormat` | `preset`, `aspectRatio?`, `format: 'jpeg' \| 'png'`, `quality?`, `mode?`, `mimeType?` |
| **Viewfinder** | `setViewfinderOptions` | `previewMode`, `gridMode`, `showHorizon`, `showHistogram`, `mirrorFrontPreview`, `mirrorFrontOutput`, `hidden`, `maxPreviewEdge`, `targetFps` |
| **Gallery & Playback** | `openPlayback`, `closePlayback`, `playbackStep`, `playbackZoom`, `toggleFavorite`, `deleteMedia` | `mediaId?`, `direction: 1 \| -1`, `zoom`, `panX?`, `panY?` |
| **Menu & Settings** | `openMenu`, `closeMenu`, `menuNavigate`, `menuSelect`, `resetSettings` | `category?`, `direction: DpadDirection`, `itemId`, `value?` |
| **Feedback & Lifecycle** | `setFeedbackOptions`, `dispose` | `muted`, `reducedMotion`, `hapticsEnabled` |

---

## 3. Event Registry (`BridgeEventMap`)

Subscribe via `ctx.subscribe(snapshot => ...)` or `ctx.on(event, payload => ...)`:

- `snapshot` (`BridgeSnapshot`): Full immutable-style state snapshot across all 12 modules.
- `session:changed` (`SessionState`): Lifecycle, `streamHealth` (`inactive | starting | live | muted | suspended | ended | error`), active device, capabilities, `operationalReady`.
- `viewfinder:geometry` (`ViewfinderGeometry`): Shared crop rectangle (`cropPx`, `cropNormalized`), effective aspect, rotation, `mirroredPreview`, `mirroredOutput`, `stillFramingVerified`.
- `shutter:phase` (`{ phase, gestureId, operationId? }`): Explicit pipeline transitions (`idle`, `acquiring`, `developing`, `encoding`, `saving`, `saved`, `cancelled`, `failed`).
- `shutter:captured` (`BridgeCaptureOutcome`): Fired after persistence settles, with honest `persisted`, `mediaId`, `persistenceError?`, and `fallbackDownloadId?`.
- `focus:updated` (`FocusBridgeState`): Zone mode, contrast analysis state, motion status, `hardwareFocusLockConfirmed` (never faked).
- `gallery:updated` (`GalleryState`): Total count, latest thumbnail, unsaved fallback count, isolated playback state.
- `menu:updated` (`MenuNavigationState`): Open state, active category, focused index, semantic `MenuItem[]`.
- `feedback:cue` (`{ cue, timestampMs, playedAudio, vibrated }`): Triggered only on real state transitions.
- `skin:changed` (`{ previousSkinId, activeSkinId }`): Fired when `mountSkin()` or `unmountSkin()` completes.
- `error` (`{ code, message, source }`): Structured command or hardware failure.

---

## 4. Example `SkinManifest` & Reference Integration Guide

```ts
import {
  BRIDGE_API_VERSION,
  CameraController,
  type SkinAdapter,
  type SkinContext,
  type SkinManifest,
} from './dist/src/index.js';

export const cybershotSkinManifest: SkinManifest = {
  id: 'skin-cybershot-t1',
  name: 'Cyber-shot Compact Skin',
  version: '1.0.0',
  bridgeApiVersion: BRIDGE_API_VERSION,
  supportedOrientations: ['landscape', 'portrait'],
  viewfinder: {
    regionId: 'lcd-canvas',
    aspectHandling: 'shared-geometry',
    supportsHistogram: false,
    supportsHorizon: true,
  },
  requiredBindings: ['shutter:two-stage', 'zoom:rocker', 'menu:dpad'],
  optionalControls: ['flash', 'timer', 'playback'],
  menuStrategy: 'paginated-digicam',
  focusBracketStyle: 'y2k-corners',
  presentation: {
    animations: 'reduced-motion-aware',
    feedbackPreferences: { shutterSound: true, buttonClicks: true, haptics: true },
  },
};

export class ExampleCompactSkin implements SkinAdapter {
  readonly manifest = cybershotSkinManifest;
  private ctx: SkinContext | null = null;

  mount(ctx: SkinContext): void {
    this.ctx = ctx;
    // All subscriptions & viewfinder surfaces are automatically disposed by SkinHost on unmount
    ctx.subscribe((snap) => {
      // Render HUD indicators, AF brackets (snap.viewfinder.focusBrackets), and menu items
    });
    ctx.attachViewfinder({
      id: this.manifest.viewfinder.regionId,
      onFrame: (packet) => {
        // Blit packet.rgba (already cropped & mirrored per shared geometry) to canvas
      },
    });
  }

  unmount(): void {
    this.ctx = null;
  }
}

// Boot once, hot-swap skins without ever restarting the camera stream:
const controller = new CameraController();
await controller.dispatch({ type: 'init', wasmSource: './pkg/imaging_wasm.wasm' });
await controller.dispatch({ type: 'openCamera', options: { facingMode: 'environment' } });
controller.mountSkin(new ExampleCompactSkin());
```

---

## 5. Verification Report

### Automated Verification (Executed in Node / Simulated Media Harness)
- **Rust/WASM Core (`cargo test --offline`)**: **9 / 9 passed** (0 failed).
- **Headless Camera Engine V0.3.1 (`npm run test:ts` — `engine.test.ts`, `regressions.test.ts`, `v03.test.ts`, `v031.test.ts`)**: **26 / 26 passed** (0 failed).
- **Bridge 01 Contract Suite (`tests/bridge01.test.ts`)**: **11 / 11 tests passed** (covering all 12 acceptance criteria, using two clearly labeled non-production verification test harness adapters in `tests/helpers/skin-harness-compact.ts` and `tests/helpers/skin-harness-pro.ts`):
  1. First capture after open succeeds and persists (`1920x1080` -> `1440x1080` at default `2mp` / `4:3`).
  2. Stale `fullPressCapture` awaiting half-press focus after close/reopen terminates with `STALE_OPERATION`/`CAPTURE_ABORTED` without saving a photo.
  3. Rapid front/rear/front switching attaches only the final camera (`1` live track), duplicate gesture full-presses produce at most `1` photo, timer cancellation aborts cleanly, and recovery restores live stream.
  4. Accurate constraint readback (`applied`, `clamped`), honest rejection of unsupported manual focus distance, and `hardwareFocusLockConfirmed: false`.
  5. Shared `4:3` crop geometry (`1920x1080` -> `cropPx { x: 240, y: 0, width: 1440, height: 1080 }`), portrait `1080x1920` -> `1080x1440`, independent front-camera preview mirroring vs saved output, and identical AF brackets across both test harness adapters.
  6. Temporary track `mute`/`unmute` recovers without reopening (`same sessionId`), whereas permanent `ended` exits `live` and triggers recovery (`new sessionId`).
  7. Resolution changes and shutter-time CCD profile snapshot isolation (switching profile mid-capture does not alter the in-flight photo).
  8. Gallery persistence, async bounded thumbnail generation, simulated `QuotaExceededError` fallback download (never reporting `persisted: true`), object URL revocation tracking, and playback zoom isolation (3.5x playback zoom never mutates camera zoom).
  9. Menu D-pad/touch navigation, settings persistence, corrupted JSON storage recovery, and `resetSettings` preserving gallery media.
  10. Hot skin switching (`CompactDigicamTestHarness` -> `ProPanelTestHarness`) on a live session with zero camera restart, zero duplicate streams/captures, zero leaked subscriptions, and automatic viewfinder suspension when unmounted.
  11. Repeated sequential captures (`8` consecutive shots) with honest `readyForNextCapture` gating and paginated gallery reads.

### Physical Android Device Verification (Not Executed in Container — Run On-Device)
The following checks require a physical Android browser (e.g., Android Chrome on a 3 GB RAM device) and were **not** executed in this headless container:
- Live camera hardware `ImageCapture.takePhoto()` vs `grabFrame()` aspect alignment on real vendor HALs.
- Physical Android IndexedDB quota pressure, background tab suspension/resume (`visibilitychange`), and thermal/memory behavior over prolonged 2 MP–8 MP capture sessions.
- Real Web Audio autoplay unlock and `navigator.vibrate()` haptic timing on physical touch gestures.
