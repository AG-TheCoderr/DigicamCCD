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
export class SkinRegistry {
  private readonly skins = new Map<string, SkinRegistration>();

  register(entry: SkinRegistration): void {
    const id = entry.manifest.id;
    if (!id) throw new Error('SkinManifest.id must be non-empty');
    this.skins.set(id, entry);
  }

  has(id: string): boolean {
    return this.skins.has(id);
  }

  get(id: string): SkinRegistration | undefined {
    return this.skins.get(id);
  }

  list(): SkinManifest[] {
    return Array.from(this.skins.values(), (entry) => entry.manifest);
  }

  create(id: string, mountTarget: HTMLElement): SkinAdapter {
    const entry = this.skins.get(id);
    if (!entry) {
      throw new Error(`Unknown skin '${id}'. Registered: ${Array.from(this.skins.keys()).join(', ') || 'none'}`);
    }
    return entry.create(mountTarget);
  }
}
