/**
 * Documented skin registry allowing the DigicamCCD shell to mount Skin 01
 * or hot-swap future independently designed skins (Coolpix, IXUS, custom)
 * onto the same shared CameraController without restarting the camera session.
 */
export class SkinRegistry {
    skins = new Map();
    register(entry) {
        const id = entry.manifest.id;
        if (!id)
            throw new Error('SkinManifest.id must be non-empty');
        this.skins.set(id, entry);
    }
    has(id) {
        return this.skins.has(id);
    }
    get(id) {
        return this.skins.get(id);
    }
    list() {
        return Array.from(this.skins.values(), (entry) => entry.manifest);
    }
    create(id, mountTarget) {
        const entry = this.skins.get(id);
        if (!entry) {
            throw new Error(`Unknown skin '${id}'. Registered: ${Array.from(this.skins.keys()).join(', ') || 'none'}`);
        }
        return entry.create(mountTarget);
    }
}
