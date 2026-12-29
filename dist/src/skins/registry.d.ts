import type { SkinAdapter, SkinManifest } from '../bridge/types.js';
export interface SkinRegistration {
    readonly manifest: SkinManifest;
    readonly create: (mountTarget: HTMLElement) => SkinAdapter;
}
/**
 * Documented skin registry allowing the DigicamCCD shell to mount Skin 01
 * or hot-swap future independently designed skins (Coolpix, IXUS, custom)
 * onto the same shared CameraController without restarting the camera session.
 */
export declare class SkinRegistry {
    private readonly skins;
    register(entry: SkinRegistration): void;
    has(id: string): boolean;
    get(id: string): SkinRegistration | undefined;
    list(): SkinManifest[];
    create(id: string, mountTarget: HTMLElement): SkinAdapter;
}
