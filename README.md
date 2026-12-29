# DIGICAMCCD — Skin 01 (C-100 Compact)

An offline-capable Y2K compact digital camera web app built on **Headless Camera Engine V0.3.1** + **Bridge 01.1** (Rust/WASM CCD imaging pipeline, 10 CCD-inspired aesthetic profiles, 3-store IndexedDB gallery).

[Open DigicamCCD](https://ag-thecoderr.github.io/DigicamCCD/)

## Architecture

```
Headless Camera Engine V0.3.1 (Rust/WASM scalar + SIMD128)
  └─► Bridge 01.1 (CameraController, 3-store IDB Gallery, Settings v2)
        └─► SkinRegistry (src/skins/registry.ts)
              └─► Skin 01: DIGICAMCCD C-100 (src/skins/skin01/)
```

- **Strict separation**: Skin 01 (`DigicamSkin01Adapter` + `SKIN01_MANIFEST`) communicates exclusively through `SkinContext` (`dispatch`, `getSnapshot`, `subscribe`, `on`, `attachViewfinder`, `allocateGestureId`). Zero direct `getUserMedia` calls or duplicated camera logic.
- **Extensible skin host**: Register future skins (Coolpix, IXUS, custom) in `SkinRegistry` and hot-swap via `window.__DIGICAM_APP__.mountSkinById(id)` without restarting the active camera session or losing media/settings.

## Bridge 01.1 Reliability Fixes Included

1. **Video close/switch lock settlement**: Closing or switching cameras during active video recording settles the engine/bridge recording operation immediately and releases the admission lock so reopening permits capture (`src/capture-manager.ts`, `src/bridge/shutter-bridge.ts`).
2. **Post-commit metadata isolation**: Once a photo transaction commits to IndexedDB, a failed `count()` or metadata refresh query never reverts `persisted` status or moves the photo to `unsavedFallbacks` (`src/bridge/gallery-bridge.ts`).
3. **Bounded recovery capacity gating**: Failed saves retain the accepted encoded result (never silently dropping a photo); once recovery capacity is exhausted, `readyForNextCapture` becomes `false` and further captures are blocked upfront with `MEMORY_LIMIT_EXCEEDED` until recovered or discarded.

## Controls & Keyboard Shortcuts

| Control | Function | Keyboard |
|---|---|---|
| **POWER** | Open / close camera session | — |
| **LENS** | Switch rear / front camera | `C` |
| **SHOT** | Tap to shoot; long-press (260ms+) for half-press AF; `pointercancel` aborts safely; start/stop in `VID` | `Space` / `Enter` |
| **W / T** | Optical zoom (if supported) or real digital crop (`DIG`); playback magnification (`MAG`) in Playback | `-` / `+` |
| **Mode Dial** | `AUTO`, `P`, `PORT`, `LAND`, `NIGHT`, `MACRO`, `SPORT`, `B&W`, `VID`, `CUST` | — |
| **PLAY** | Paginated 3×3 thumbnail gallery, full-screen playback, favorite, download, share, 2-step delete, failed-save recovery | `P` |
| **MENU** | Authentic LCD menu (`SHOOT`, `AF`, `FLASH`, `SIZE`, `QUAL`, `CCD`, `DEV`, `VID`, `TMR`, `BURST`, `GAL`, `SYS`) | `M` |
| **DISP** | Cycle HUD overlay (`full` → `minimal` → `off`) | `D` |
| **BACK** | Close menu / exit playback / cancel delete or timer | `Esc` / `Backspace` |
| **D-Pad + OK** | Primary navigation for menu, `DEV` sliders, gallery grid, playback prev/next/pan, and shooting shortcuts | `Arrow Keys` + `Enter` |

## Build, Run & Deploy

```bash
npm ci
npm run build:ts        # Compiles engine, bridge, Skin 01, and app shell to dist/
npm run test:ts         # Runs all 55 TypeScript unit & UI integration tests
cargo test --offline    # Runs all 9 Rust imaging core unit tests
```

- **Local preview**: Serve the repository root over HTTPS or `http://localhost` (e.g. `npx serve .` or `python3 -m http.server 8080`).
- **Offline PWA**: `manifest.webmanifest` + `sw.js` (versioned cache `digicamccd-static-v1.1.0`) precache all HTML, CSS, JS modules, icons, and WASM binaries with repository-relative paths while preserving IndexedDB media and `localStorage` settings.
- **GitHub Pages**: `.github/workflows/pages.yml` builds and deploys the static site with repository-relative paths automatically on push to `main`.

## Verification Status

| Layer | Method | Result |
|---|---|---|
| **Simulated-Camera Automated Tests (Node.js + real Rust/WASM)** | `npm run test:ts` + `cargo test --offline` | **55 / 55 TypeScript tests** (48 existing + 3 Bridge 01.1 fix regressions + 4 Skin 01 UI integration tests) + **9 / 9 Rust tests** passed |
| **Real Browser E2E & Rendered Screenshots (`390×844`, `844×390`, `1366×768`)** | `node scripts/verify-browser.mjs` | Script included and ready; blocked inside this sandbox by managed Chromium URL blocklist policy (`This page is blocked`) — run locally or in GitHub Actions to capture PNGs and verify live Chromium SW offline reload |
| **Physical Android Chrome Verification** | On-device HTTPS / GitHub Pages | Pending physical device testing for OEM `getUserMedia` HALs, hardware optical zoom/torch, `navigator.share()`, OS storage quota eviction, and haptic vibration |
