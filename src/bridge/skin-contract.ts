import type { CameraCapabilitiesReport } from '../types.js';
import {
  BRIDGE_API_VERSION,
  type BridgeCommand,
  type BridgeEventMap,
  type BridgeSnapshot,
  type SkinAdapter,
  type SkinContext,
  type SkinManifest,
  type ViewfinderSurface,
} from './types.js';

export interface ManifestValidationResult {
  valid: boolean;
  errors: string[];
}

export function validateSkinManifest(manifest: SkinManifest): ManifestValidationResult {
  const errors: string[] = [];
  if (!manifest || typeof manifest !== 'object') {
    return { valid: false, errors: ['Manifest must be an object'] };
  }
  if (!manifest.id || typeof manifest.id !== 'string' || !manifest.id.trim()) {
    errors.push('manifest.id must be a non-empty string');
  }
  if (!manifest.name || typeof manifest.name !== 'string' || !manifest.name.trim()) {
    errors.push('manifest.name must be a non-empty string');
  }
  if (!manifest.version || typeof manifest.version !== 'string') {
    errors.push('manifest.version must be a string');
  }
  if (manifest.bridgeApiVersion !== BRIDGE_API_VERSION) {
    errors.push(
      `Unsupported bridgeApiVersion '${String(manifest.bridgeApiVersion)}'; expected '${BRIDGE_API_VERSION}'`,
    );
  }
  if (!Array.isArray(manifest.supportedOrientations) || manifest.supportedOrientations.length === 0) {
    errors.push('manifest.supportedOrientations must include at least one orientation');
  }
  if (!manifest.viewfinder || manifest.viewfinder.aspectHandling !== 'shared-geometry') {
    errors.push("manifest.viewfinder.aspectHandling must be 'shared-geometry'");
  }
  if (!Array.isArray(manifest.requiredBindings)) {
    errors.push('manifest.requiredBindings must be an array');
  }
  return { valid: errors.length === 0, errors };
}

export interface SkinHostHooks {
  getSnapshot: () => BridgeSnapshot;
  subscribe: (listener: (snapshot: BridgeSnapshot) => void) => () => void;
  on: <K extends keyof BridgeEventMap>(
    event: K,
    listener: (payload: BridgeEventMap[K]) => void,
  ) => () => void;
  dispatch: <T = unknown>(command: BridgeCommand) => Promise<T>;
  attachViewfinder: (surface: ViewfinderSurface) => () => void;
  allocateGestureId: () => number;
  getCapabilities: () => CameraCapabilitiesReport | null;
  revokeManagedUrl: (url: string) => boolean;
  /** Cancels pending half-press focus ONLY — never cancels already-acquired saving photos. */
  cancelPendingFocusOnly: () => void;
  onSkinChanged: (previousSkinId: string | null, activeSkinId: string | null) => void;
}

/**
 * Module 13: Universal Skin Host (Bridge 01.1)
 *
 * Manages hot skin replacement without restarting the active camera stream or
 * cancelling already-acquired photographs:
 * - Tracks all subscriptions, event listeners, viewfinder surfaces, and managed
 *   object URLs created through a skin's scoped SkinContext.
 * - Cleans up every tracked resource on unmount AND when mount() throws.
 * - Invalidates future commands from unmounted skins cleanly.
 */
export class SkinHost {
  private readonly hooks: SkinHostHooks;
  private activeAdapter: SkinAdapter | null = null;
  private activeDisposables: Array<() => void> = [];
  private activeManagedUrls = new Set<string>();
  private activeToken = 0;

  constructor(hooks: SkinHostHooks) {
    this.hooks = hooks;
  }

  get activeSkinId(): string | null {
    return this.activeAdapter?.manifest.id ?? null;
  }

  get activeManifest(): SkinManifest | null {
    return this.activeAdapter ? { ...this.activeAdapter.manifest } : null;
  }

  mountSkin(adapter: SkinAdapter): void {
    const validation = validateSkinManifest(adapter.manifest);
    if (!validation.valid) {
      throw new Error(`Invalid SkinManifest: ${validation.errors.join('; ')}`);
    }

    const previousSkinId = this.activeSkinId;
    if (this.activeAdapter) {
      this.teardownCurrentSkin();
    }

    const mountToken = ++this.activeToken;
    const disposables: Array<() => void> = [];
    const managedUrls = new Set<string>();
    this.activeDisposables = disposables;
    this.activeManagedUrls = managedUrls;
    this.activeAdapter = adapter;

    const isStillActive = (): boolean => mountToken === this.activeToken;

    const scopedContext: SkinContext = {
      bridgeApiVersion: BRIDGE_API_VERSION,
      getSnapshot: () => this.hooks.getSnapshot(),
      subscribe: (listener) => {
        if (!isStillActive()) return () => {};
        const unsub = this.hooks.subscribe((snap) => {
          if (isStillActive()) listener(snap);
        });
        disposables.push(unsub);
        return () => {
          unsub();
          const idx = disposables.indexOf(unsub);
          if (idx >= 0) disposables.splice(idx, 1);
        };
      },
      on: (event, listener) => {
        if (!isStillActive()) return () => {};
        const unsub = this.hooks.on(event, (payload) => {
          if (isStillActive()) listener(payload);
        });
        disposables.push(unsub);
        return () => {
          unsub();
          const idx = disposables.indexOf(unsub);
          if (idx >= 0) disposables.splice(idx, 1);
        };
      },
      dispatch: async <T = unknown>(command: BridgeCommand): Promise<T> => {
        if (!isStillActive()) {
          throw new Error(`Stale skin '${adapter.manifest.id}' cannot dispatch '${command.type}'`);
        }
        const result = await this.hooks.dispatch<T>(command);
        if (
          (command.type === 'getPlaybackUrl' || command.type === 'createDownloadUrl') &&
          typeof result === 'string' &&
          result.length > 0
        ) {
          if (isStillActive()) {
            managedUrls.add(result);
          } else {
            this.hooks.revokeManagedUrl(result);
          }
        } else if (command.type === 'revokeManagedUrl' && typeof command.url === 'string') {
          managedUrls.delete(command.url);
        }
        return result;
      },
      attachViewfinder: (surface: ViewfinderSurface) => {
        if (!isStillActive()) return () => {};
        const detach = this.hooks.attachViewfinder(surface);
        disposables.push(detach);
        return () => {
          detach();
          const idx = disposables.indexOf(detach);
          if (idx >= 0) disposables.splice(idx, 1);
        };
      },
      allocateGestureId: () => this.hooks.allocateGestureId(),
      getCapabilities: () => this.hooks.getCapabilities(),
    };

    try {
      adapter.mount(scopedContext);
      this.hooks.onSkinChanged(previousSkinId, adapter.manifest.id);
    } catch (err) {
      this.teardownCurrentSkin();
      this.hooks.onSkinChanged(previousSkinId, null);
      throw err;
    }
  }

  unmountSkin(): void {
    const previousSkinId = this.activeSkinId;
    if (!this.activeAdapter) return;
    this.teardownCurrentSkin();
    this.hooks.onSkinChanged(previousSkinId, null);
  }

  private teardownCurrentSkin(): void {
    this.activeToken++;
    // Cancel pending half-press focus ONLY so already-acquired saving photos finish safely!
    this.hooks.cancelPendingFocusOnly();

    const adapter = this.activeAdapter;
    const disposables = this.activeDisposables;
    const managedUrls = this.activeManagedUrls;
    this.activeAdapter = null;
    this.activeDisposables = [];
    this.activeManagedUrls = new Set<string>();

    if (adapter) {
      try {
        adapter.unmount();
      } catch {
        // Always finish resource cleanup even if a skin throws during unmount
      }
    }
    for (const url of managedUrls) {
      try {
        this.hooks.revokeManagedUrl(url);
      } catch {
        // Best-effort cleanup
      }
    }
    for (const dispose of disposables) {
      try {
        dispose();
      } catch {
        // Best-effort cleanup
      }
    }
  }
}
