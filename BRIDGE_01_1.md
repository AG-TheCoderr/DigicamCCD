# Bridge 01.1 — Reliability & Production Skin Readiness

**API Version:** `BRIDGE_API_VERSION = '1.1.0'`  
**Settings Schema:** `SETTINGS_SCHEMA_VERSION = 2`  
**IndexedDB Gallery Schema:** `version = 2` (`meta`, `thumbs`, `originals`)  
**Engine Core:** Headless Camera Engine V0.3.1 (Rust/WASM scalar `169 KB` + SIMD128 `177 KB`, unchanged pixel pipeline, 10 calibrated CCD profiles)

Bridge 01.1 hardens Bridge 01 in place so multiple independently designed Y2K digicam skins (Cyber-shot, Coolpix, IXUS, or custom) can mount onto the exact same camera system using **only** `SkinContext` (`dispatch`, `getSnapshot`, `subscribe`, `on`, `allocateGestureId`, `attachViewfinderSurface`).

---

## 1. What Changed in Bridge 01.1

1. **Authoritative Shutter & Operation Ownership (`src/bridge/shutter-bridge.ts`)**
   - Single capture-operation state machine tracking `operationId`, `gestureId`, `sessionId`, `kind`, `phase`, and `acquired`.
   - Rejects overlapping captures (`CAPTURE_BUSY`) across the entire pipeline: `acquiring → developing → encoding → saving`.
   - Cancels unacquired captures on session close/switch, while preserving already-acquired photos through development and gallery save even across hot skin swaps.
   - Derives `readyForNextCapture` from real admission state plus live track health (`isStreamLive()`); a muted track reports `readyForNextCapture: false` and rejects capture.
   - Independent `BurstOutcomeSummary` (`requested`, `acquired`, `developed`, `saved`, `failed`, `cancelled`, `failedMediaIds`); never emits `'saved'` when `saved === 0`.
   - Idempotent concurrent `stopVideo()` at the bridge level (`activeVideoStopPromise`) with the same failed-save fallback and retry path as still photos.

2. **Scalable 3-Store IndexedDB Gallery & Playback (`src/bridge/gallery-bridge.ts`)**
   - Replaces all-record `getAll()` scans with three object stores: `meta` (indexed by compound `['createdAtMs', 'id']`), `thumbs`, and `originals`.
   - Atomic `['meta', 'originals']` transaction resolving **only** on `tx.oncomplete` and rejecting on `tx.onerror` / `tx.onabort`.
   - Preserves failed saves in a byte-bounded fallback cache (`maxUnsavedFallbackBytes`, default `32 MiB`) with `listFailedSaves`, `createDownloadUrl`, `retryFailedSave` (reusing the exact same `mediaId`, zero duplicates), and `discardFailedSave`.
   - Removes the 500-item playback cap; `openPlayback(mediaId)` opens any photo directly by ID and preserves selection across new inserts and neighboring deletions.
   - Asynchronous, concurrency-capped (`2`) thumbnail queue returning a real decoded thumbnail or an explicit `image/svg+xml` placeholder (`thumbnailStatus: 'placeholder'`), never truncated JPEG bytes. `putThumbnail` never resurrects deleted media or overwrites `favorite`.
   - Explicit `storageDurability`: `'durable-indexeddb'` vs `'temporary-memory'`.

3. **Real Digital Zoom Crop, Front Mirror Output & Atomic Format Config (`src/capture-manager.ts`, `src/bridge/resolution-bridge.ts`, `src/bridge/viewfinder-bridge.ts`)**
   - `CaptureManager` applies a real centered aspect-preserving pixel crop for `digitalZoom > 1.0` (never upscaling) and wires `mirrorOutput` directly into WASM horizontal flip (`flipH`), independent of preview mirroring.
   - `ViewfinderBridge` shares the exact same `aspectRatio` + `digitalZoom` crop geometry across preview, AF brackets, and touch-to-focus.
   - `ResolutionFormatBridge.setStillFormat()` validates both `format` and `quality` (`[0.1, 1.0]`, finite) atomically before mutating state and maps quality to `10..100` for `wasm_encode_jpeg`.
   - `stillFramingVerified` is `true` only when framing is deterministically controlled (`!caps.takePhotoSupported`).

4. **Settings v2 & Hardened Skin Contract (`src/bridge/development-bridge.ts`, `src/bridge/menu-bridge.ts`, `src/bridge/skin-contract.ts`)**
   - Persists custom CCD profiles, development parameter overrides, and `mirrorFrontOutput` in Settings Schema v2 with automatic v1 → v2 migration and corrupt-JSON recovery. `resetSettings` preserves gallery media.
   - `SkinHost` revokes all skin-created managed object URLs on unmount **and** on `mount()` error, calls `cancelPendingFocusOnly()` on swap (preserving in-flight saves), and invalidates stale skin handles.

---

## 2. Public Command Signatures (`BridgeCommand`)

All skins interact with the camera exclusively via `ctx.dispatch(command)`:

| Category | Command | Key Payload / Return |
|---|---|---|
| **Session** | `init` | `{ wasmSource?, simdWasmSource? }` |
| | `openCamera` | `{ deviceId?, facing? }` |
| | `closeCamera` / `switchCamera` / `recoverCamera` | Session-safe lifecycle commands |
| | `suspend` / `resume` | Backgrounding / visibility handling |
| **Lens & Exposure** | `setExposure` / `setLens` / `setTorch` / `setZoom` | Verified hardware readback; `setZoom` supports `{ zoom, allowDigitalFallback? }` |
| | `setFocusMode` / `tapToFocus` | `{ x, y }` normalized to viewfinder crop |
| **Shutter** | `halfPressStart` / `halfPressRelease` / `cancelHalfPress` | `{ gestureId? }` (allocated via `ctx.allocateGestureId()`) |
| | `capturePhoto` | `{ gestureId?, mirrorOutput? }` → `Promise<BridgeCaptureOutcome>` |
| | `startTimerCapture` | `{ delayMs, gestureId? }` → `Promise<BridgeCaptureOutcome>` |
| | `startBurst` | `{ count, intervalMs? }` → `Promise<{ outcomes, summary: BurstOutcomeSummary }>` |
| | `cancelCapture` | Cancels pending timer / unacquired capture |
| | `startVideo` / `stopVideo` | `stopVideo` → `Promise<BridgeVideoOutcome>` (idempotent) |
| **Viewfinder & Format** | `setViewfinderOptions` | `{ patch: { previewMode?, grid?, aspectRatio?, mirrorFrontPreview?, mirrorFrontOutput?, showHorizon?, showFocusZones?, showHistogram? } }` |
| | `setResolutionPreset` / `setAspectRatio` / `setStillFormat` / `setVideoFormat` | Atomic validation before mutation |
| **Development** | `setCcdProfile` / `setDevelopmentParam` / `setDateStamp` / `resetDevelopment` | Snapshot-isolated at shutter time |
| | `saveCustomProfile` / `deleteCustomProfile` | Persisted in Settings v2 |
| **Gallery & Playback** | `listMedia` | `{ cursor?: GalleryPageCursor \| null, limit?: number }` → `{ items, nextCursor, total }` |
| | `getMediaItem` | `{ mediaId }` → `GalleryItemSummary \| null` |
| | `getThumbnail` | `{ mediaId }` → `{ url, mimeType, status }` |
| | `openPlayback` / `closePlayback` / `stepPlayback` / `setPlaybackZoom` | Direct ID open, zero 500-item cap |
| | `getPlaybackUrl` / `createDownloadUrl` / `revokeManagedUrl` | Skin-scoped managed object URLs |
| | `toggleFavorite` / `deleteMedia` / `shareMedia` | Preserves playback selection on delete |
| | `listFailedSaves` / `retryFailedSave` / `discardFailedSave` | Same-ID retry without duplicates |
| **Menu & Settings** | `openMenu` / `closeMenu` / `menuInput` / `resetSettings` | D-pad & touch navigation; reset keeps gallery |

---

## 3. Event Registry (`BridgeEventMap`)

Subscribe via `ctx.on(event, handler)` (auto-unsubscribed on skin unmount) or `ctx.subscribe(listener)` for immutable `BridgeSnapshot` updates:

- `snapshot`: Full `BridgeSnapshot` emitted on state transitions.
- `session:state`: `{ state, sessionId, error? }`
- `shutter:phase`: `{ operationId, gestureId, sessionId, phase: 'idle' | 'acquiring' | 'developing' | 'encoding' | 'saving' | 'saved' | 'failed' | 'cancelled', kind, error? }`
- `shutter:countdown`: `{ remainingMs, totalMs }`
- `gallery:updated`: `{ totalCount, latestId, unsavedFallbackCount, storageDurability }`
- `gallery:saveFailed`: `{ mediaId, reason, fallbackAvailable }`
- `skin:changed`: `{ previousSkinId, currentSkinId }`
- `error`: `CameraEngineError`

---

## 4. Lifecycle State Machines

### Capture Operation Ownership

```
idle
  │ capturePhoto(gestureId) [admission check: no active op && isStreamLive()]
  ▼
acquiring  ──(session close/switch or cancelCapture)──► cancelled ──► idle
  │ frame acquired (acquired = true; now survives skin swap & session close)
  ▼
developing ──► encoding ──► saving
                              │
        ┌─────────────────────┴─────────────────────┐
        ▼ (tx.oncomplete)                           ▼ (tx.onerror / tx.onabort / quota)
      saved ──► idle                              failed (preserved in fallback cache) ──► idle
                                                    │
                                                    ├─► createDownloadUrl(mediaId)
                                                    ├─► retryFailedSave(mediaId) [same ID]
                                                    └─► discardFailedSave(mediaId)
```

### 3-Store Gallery & Async Thumbnail Pipeline

```
put(record) ──► IDB readwrite tx(['meta', 'originals'])
                  ├─ meta.put(summary + thumbnailStatus: 'pending')
                  └─ originals.put({ id, bytes, mimeType })
                  │
                  └─ resolves ONLY on tx.oncomplete
                       │
                       ▼ (async queue, max 2 concurrent)
                  generateThumbnail(bytes)
                       ├─ decode ok ──► putThumbnail(id, thumbBytes, mime, 'ready')
                       └─ decode fail ─► putThumbnail(id, svgPlaceholder, 'image/svg+xml', 'placeholder')
                       (guarded: aborts silently if meta(id) was deleted; never touches meta.favorite)
```

---

## 5. Skin Integration Example (Strictly via `SkinContext`)

```ts
import type { SkinAdapter, SkinContext, BridgeCaptureOutcome, FailedSaveSummary } from './dist/src/index.js';

export function createMinimalSkin(): SkinAdapter {
  let ctx: SkinContext | null = null;
  let activePlaybackUrl: string | null = null;

  return {
    manifest: { id: 'example-y2k-skin', name: 'Example Y2K Skin', version: '1.0.0', supportedBridgeApi: '1.1.0' },

    mount(context) {
      ctx = context;

      // Subscribe to shutter phases (auto-cleaned up on unmount)
      ctx.on('shutter:phase', ({ phase, operationId }) => {
        console.debug('[skin] shutter', operationId, phase);
      });
    },

    unmount() {
      // SkinHost automatically revokes all URLs created through ctx.dispatch
      activePlaybackUrl = null;
      ctx = null;
    },
  };

  // Example actions invoked by skin buttons:
  async function onShutterPress() {
    if (!ctx) return;
    const gestureId = ctx.allocateGestureId();
    const outcome = await ctx.dispatch<BridgeCaptureOutcome>({ type: 'capturePhoto', gestureId });
    if (!outcome.persisted && outcome.fallbackDownloadId) {
      // Offer immediate download or retry using the exact same mediaId
      const failed = await ctx.dispatch<FailedSaveSummary[]>({ type: 'listFailedSaves' });
      if (failed.length > 0) {
        await ctx.dispatch({ type: 'retryFailedSave', mediaId: failed[0]!.id });
      }
    }
  }

  async function onOpenPhoto(mediaId: string) {
    if (!ctx) return;
    if (activePlaybackUrl) {
      await ctx.dispatch({ type: 'revokeManagedUrl', url: activePlaybackUrl });
    }
    await ctx.dispatch({ type: 'openPlayback', mediaId });
    activePlaybackUrl = await ctx.dispatch<string | null>({ type: 'getPlaybackUrl', mediaId });
  }
}
```

---

## 6. Migration Instructions

### IndexedDB Gallery: v1 (`media`) → v2 (`meta`, `thumbs`, `originals`)
- Automatic and non-destructive on `IndexedDbGalleryBackend` first open (`indexedDB.open(dbName, 2)`).
- During `onupgradeneeded` (`oldVersion < 2`):
  1. Creates `meta` (with unique compound index `by_created_id` on `['createdAtMs', 'id']`), `thumbs`, and `originals`.
  2. Streams a cursor over the legacy `media` store, copying lightweight metadata into `meta`, original encoded bytes into `originals`, and any existing thumbnail bytes into `thumbs`.
  3. Preserves `favorite` flags, timestamps, IDs, and original bytes without deleting or duplicating records.

### Persisted Settings: Schema v1 → v2 (`SETTINGS_SCHEMA_VERSION = 2`)
- Automatic on `MenuBridge` initialization when reading persisted JSON.
- v1 payloads are upgraded in place to v2 with safe defaults for newly added fields (`customProfiles: []`, `activeCustomProfileId: null`, `developmentParams: {}`, `mirrorFrontOutput: false`) while preserving all existing user settings.
- Corrupt or unparseable JSON recovers cleanly to v2 defaults without throwing or affecting gallery storage.

---

## 7. Automated Verification & Measured Performance

### Test Suite Results
| Suite | Command | Result | Scope |
|---|---|---|---|
| **TypeScript Engine + Bridge** | `npm run test:ts` | **48 / 48 passed** (`0` failed, `14.68 s`) | 26 V0.3.1 engine + 11 Bridge 01 + 11 Bridge 01.1 tests (covering all 12 Bridge 01.1 regressions) |
| **Rust Imaging Core** | `cargo test --offline` | **9 / 9 passed** (`0` failed, `0.01 s`) | CCD profiles, EXIF/PNG encoders, tiling, orientation, never-upscale downsampling |

### Measured Node.js Latency & Memory Comparison (`Node v18.20.4`, scalar WASM)

| Workload | Bridge 01 (v1 single-store) | Bridge 01.1 (v2 3-store) | Measured Impact |
|---|---|---|---|
| **Browse 501 photos** (`26` pages × `20`, `250 KB` originals = `125 MB`) | Full `getAll()` read all 501 originals on page load | **4.47 ms** total, **502** `metaReads`, **0** `originalReads`, **+742.9 KB** heap delta | **0 original bytes loaded** during browsing |
| **Open photo #501 (oldest) in playback** | Capped at 500 items | **4.97 ms**, **1** `originalRead`, valid object URL | **500-item cap removed** |
| **10 consecutive 2MP (`1440×1080`) CCD JPEG captures** | — | **637.1 ms** avg (`590.1–876.0 ms`), **267.6 MB** peak RSS, **-0.89 MB** net heap delta, **0** leaked object URLs | Bounded memory across repeated captures |

### Verification Environment Honesty
- **Verified in this environment (automated Node.js + real compiled Rust/WASM):** Full Rust/WASM pixel development, digital zoom cropping, horizontal mirror flip, PNG/JPEG encoding + EXIF IFD, shutter/session/gesture state machines, 3-store IndexedDB transaction/abort/migration semantics (via mock `IDBFactory`), 501-item cursor pagination, thumbnail failure/race handling, Settings v1→v2 migration, and two independent headless skin harnesses (`CompactDigicamTestHarness`, `ProPanelTestHarness`) operating exclusively via `SkinContext`.
- **Not verified in this headless sandbox (requires live browser / physical Android Chrome):** Real `getUserMedia` camera sensor hardware, `ImageCapture.takePhoto()` framing differences on specific OEM HALs, real browser IndexedDB quota eviction under OS storage pressure, `MediaRecorder` hardware H.264/VP8/VP9 muxing, `navigator.share()` OS share sheet, and physical touch/orientation events on Android hardware.
