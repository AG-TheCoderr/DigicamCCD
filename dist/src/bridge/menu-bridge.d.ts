import type { CameraProfileId } from '../types.js';
import { type DpadDirection, type MenuCategoryId, type MenuItem, type MenuNavigationState, type PersistedSettingsV2, type SettingsStorageAdapter } from './types.js';
export declare const SETTINGS_STORAGE_KEY = "bridge01.camera.settings.v1";
export declare const DEFAULT_PERSISTED_SETTINGS: PersistedSettingsV2;
export declare class MemorySettingsStorage implements SettingsStorageAdapter {
    private readonly store;
    getItem(key: string): string | null;
    setItem(key: string, value: string): void;
    removeItem(key: string): void;
}
export interface MenuBridgeHooks {
    getSettingsSnapshot: () => PersistedSettingsV2;
    applySettings: (settings: PersistedSettingsV2) => Promise<void> | void;
    getDynamicState: () => {
        playbackActive: boolean;
        flashSupported: boolean;
        flashMode: string;
        videoMode: string;
        videoMimeType: string;
        supportedVideoMimeTypes: string[];
        profiles: Array<{
            id: CameraProfileId;
            name: string;
        }>;
        neutralBypass: boolean;
        galleryCount: number;
    };
    onMenuAction: (itemId: string, value?: string | number | boolean) => Promise<void> | void;
    onPlaybackNavigate: (direction: 1 | -1) => Promise<void> | void;
    onPlaybackClose: () => void;
    onChange: (state: MenuNavigationState) => void;
}
/**
 * Module 11: Menu & Settings Bridge
 *
 * Provides a semantic, skin-agnostic menu tree across all 12 categories,
 * D-pad + touch navigation (adapting cleanly when playback is active),
 * schema-versioned local settings persistence with corruption recovery,
 * and reset-to-defaults that never deletes gallery media.
 */
export declare class MenuBridge {
    private readonly storage;
    private readonly hooks;
    private open;
    private activeCategory;
    private focusedIndex;
    private breadcrumb;
    constructor(storage: SettingsStorageAdapter | undefined, hooks: MenuBridgeHooks);
    getState(): MenuNavigationState;
    getAllMenuItems(): MenuItem[];
    openMenu(category?: MenuCategoryId): MenuNavigationState;
    closeMenu(): MenuNavigationState;
    navigate(direction: DpadDirection): Promise<MenuNavigationState>;
    select(itemId: string, value?: string | number | boolean): Promise<MenuNavigationState>;
    loadSettings(): {
        settings: PersistedSettingsV2;
        recoveredFromCorruption: boolean;
    };
    saveSettings(): void;
    /**
     * Resets camera settings to defaults and persists them.
     * NEVER deletes or modifies gallery media.
     */
    resetToDefaults(): Promise<PersistedSettingsV2>;
    private buildItemsForCategory;
}
