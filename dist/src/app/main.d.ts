import { CameraController } from '../bridge/camera-controller.js';
import { SkinRegistry } from '../skins/registry.js';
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
export declare function bootDigicamApp(mountTarget: HTMLElement): Promise<DigicamAppHandle>;
