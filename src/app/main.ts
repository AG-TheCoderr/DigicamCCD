import { CameraController } from '../bridge/camera-controller.js';
import { CameraEngine } from '../camera-engine.js';
import { SkinRegistry } from '../skins/registry.js';
import { DigicamSkin01Adapter } from '../skins/skin01/skin01-adapter.js';
import { SKIN01_ID, SKIN01_MANIFEST } from '../skins/skin01/skin01-manifest.js';

/** Minimal 16-byte WebAssembly SIMD128 probe. */
function supportsWasmSimd(): boolean {
  try {
    return WebAssembly.validate(
      new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11]),
    );
  } catch {
    return false;
  }
}

export interface DigicamAppHandle {
  readonly controller: CameraController;
  readonly registry: SkinRegistry;
  mountSkinById(id: string): void;
  dispose(): void;
}

declare global {
  interface Window {
    __DIGICAM_APP__?: DigicamAppHandle;
  }
}

/**
 * Minimal DigicamCCD production application shell:
 * - Instantiates the shared Headless Camera Engine V0.3.1 + Bridge 01.1 controller.
 * - Registers Skin 01 in SkinRegistry (ready for future skins).
 * - Handles backgrounding/resume, pagehide cleanup, and offline PWA Service Worker registration.
 */
export async function bootDigicamApp(mountTarget: HTMLElement): Promise<DigicamAppHandle> {
  const registry = new SkinRegistry();
  registry.register({
    manifest: SKIN01_MANIFEST,
    create: (target) => new DigicamSkin01Adapter(target),
  });

  const wasmFile = supportsWasmSimd() ? 'imaging_wasm_simd.wasm' : 'imaging_wasm.wasm';
  const wasmUrl = new URL(`../../../pkg/${wasmFile}`, import.meta.url);

  const engine = new CameraEngine({
    useWorker: typeof Worker !== 'undefined',
  });

  const controller = new CameraController({ engine });

  const handle: DigicamAppHandle = {
    controller,
    registry,
    mountSkinById(id: string) {
      const adapter = registry.create(id, mountTarget);
      controller.mountSkin(adapter);
    },
    dispose() {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('pagehide', onPageHide);
      controller.dispose();
    },
  };

  window.__DIGICAM_APP__ = handle;

  // Mount Skin 01 immediately so the camera body renders without waiting on camera permission
  handle.mountSkinById(SKIN01_ID);

  // Initialize WASM & load gallery summary
  await controller.dispatch({ type: 'init', wasmSource: wasmUrl.href });

  // Respect OS reduced-motion preference on first load
  if (typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    await controller.dispatch({ type: 'setFeedbackOptions', patch: { reducedMotion: true } });
  }

  // Open default rear camera automatically in secure contexts (gracefully surfaces errors if denied/unavailable)
  if (window.isSecureContext !== false && navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === 'function') {
    await controller
      .dispatch({ type: 'openCamera', options: { facingMode: 'environment' } })
      .catch(() => {
        // Skin 01 renders the exact permission/unavailable state screen cleanly
      });
  }

  const onVisibilityChange = () => {
    if (document.hidden) {
      void controller.dispatch({ type: 'suspendCamera' }).catch(() => {});
    } else {
      void controller.dispatch({ type: 'resumeCamera' }).catch(() => {});
    }
  };

  const onPageHide = () => {
    void controller.dispatch({ type: 'closeCamera' }).catch(() => {});
  };

  document.addEventListener('visibilitychange', onVisibilityChange);
  window.addEventListener('pagehide', onPageHide);

  // Register repository-relative offline Service Worker
  if ('serviceWorker' in navigator && window.isSecureContext !== false) {
    void navigator.serviceWorker.register('./sw.js', { scope: './' }).catch(() => {});
  }

  return handle;
}

if (typeof document !== 'undefined') {
  const root = document.getElementById('app');
  if (root) {
    void bootDigicamApp(root);
  }
}
