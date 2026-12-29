import { type RecordingResult, type StillCaptureResult } from '../types.js';
import type { FailedSaveSummary, GalleryItemSummary, GalleryPageCursor, GalleryState, GalleryStorageBackend, GalleryStoredRecord, GalleryThumbnailRecord, PlaybackState, StorageDurability } from './types.js';
export declare const DEFAULT_MAX_UNSAVED_FALLBACK_BYTES: number;
export declare const MAX_CONCURRENT_THUMBNAILS = 2;
/**
 * 3-Store Memory Gallery Backend (meta / thumbs / originals separated)
 *
 * Used in Node/headless tests and explicitly labeled as temporary-memory durability.
 * Mirrors IndexedDbGalleryBackend's compound (createdAtMs DESC, id DESC) ordering
 * and zero-original-reads pagination.
 */
export declare class MemoryGalleryBackend implements GalleryStorageBackend {
    readonly kind: "memory";
    readonly durability: StorageDurability;
    private readonly metaStore;
    private readonly thumbStore;
    private readonly originalStore;
    /** Optional instrumentation counters for verifying zero original reads during browsing. */
    metaReads: number;
    originalReads: number;
    thumbReads: number;
    put(record: GalleryStoredRecord): Promise<void>;
    getMeta(id: string): Promise<GalleryItemSummary | null>;
    getOriginal(id: string): Promise<{
        id: string;
        bytes: Uint8Array;
        mimeType: string;
    } | null>;
    getThumbnail(id: string): Promise<GalleryThumbnailRecord | null>;
    putThumbnail(id: string, bytes: Uint8Array, mimeType: string, status: 'ready' | 'placeholder'): Promise<boolean>;
    get(id: string): Promise<GalleryStoredRecord | null>;
    listSummaries(offset: number, limit: number): Promise<{
        items: GalleryItemSummary[];
        total: number;
    }>;
    listPage(cursor: GalleryPageCursor | null, limit: number): Promise<{
        items: GalleryItemSummary[];
        nextCursor: GalleryPageCursor | null;
        total: number;
    }>;
    getIndexOf(id: string): Promise<{
        index: number;
        total: number;
        item: GalleryItemSummary;
    } | null>;
    getAtIndex(index: number): Promise<GalleryItemSummary | null>;
    updateFavorite(id: string, favorite: boolean): Promise<boolean>;
    delete(id: string): Promise<boolean>;
    count(): Promise<number>;
}
/**
 * Scalable 3-Store IndexedDB Backend (Schema v2 with v1 -> v2 Migration)
 *
 * Stores:
 * - `meta`: lightweight GalleryItemSummary (no original bytes), indexed by `by_created_id` ([createdAtMs, id])
 * - `thumbs`: small decoded thumbnails or placeholders (keyPath: id)
 * - `originals`: original encoded media bytes (keyPath: id)
 *
 * Atomic commits resolve ONLY on transaction `oncomplete` and reject cleanly on
 * `onerror` / `onabort` / DB open failures without hanging promises.
 */
export declare class IndexedDbGalleryBackend implements GalleryStorageBackend {
    readonly kind: "indexeddb";
    readonly durability: StorageDurability;
    private readonly dbName;
    private readonly idbFactory;
    private dbPromise;
    static readonly STORE_META = "meta";
    static readonly STORE_THUMBS = "thumbs";
    static readonly STORE_ORIGINALS = "originals";
    static readonly LEGACY_STORE_V1 = "media";
    static readonly INDEX_CREATED_ID = "by_created_id";
    constructor(dbName?: string, idbFactory?: IDBFactory);
    private openDb;
    /**
     * Atomically commits metadata and original bytes in one transaction.
     * Resolves ONLY on tx.oncomplete; rejects on tx.onerror or tx.onabort.
     */
    put(record: GalleryStoredRecord): Promise<void>;
    getMeta(id: string): Promise<GalleryItemSummary | null>;
    getOriginal(id: string): Promise<{
        id: string;
        bytes: Uint8Array;
        mimeType: string;
    } | null>;
    getThumbnail(id: string): Promise<GalleryThumbnailRecord | null>;
    /**
     * Writes thumbnail ONLY if the parent metadata still exists (never resurrects deleted media
     * and never overwrites favorite state).
     */
    putThumbnail(id: string, bytes: Uint8Array, mimeType: string, status: 'ready' | 'placeholder'): Promise<boolean>;
    get(id: string): Promise<GalleryStoredRecord | null>;
    listPage(cursor: GalleryPageCursor | null, limit: number): Promise<{
        items: GalleryItemSummary[];
        nextCursor: GalleryPageCursor | null;
        total: number;
    }>;
    listSummaries(offset: number, limit: number): Promise<{
        items: GalleryItemSummary[];
        total: number;
    }>;
    getIndexOf(id: string): Promise<{
        index: number;
        total: number;
        item: GalleryItemSummary;
    } | null>;
    getAtIndex(index: number): Promise<GalleryItemSummary | null>;
    updateFavorite(id: string, favorite: boolean): Promise<boolean>;
    delete(id: string): Promise<boolean>;
    count(): Promise<number>;
}
export interface UnsavedFallbackEntry {
    id: string;
    record: GalleryStoredRecord;
    createdAtMs: number;
    reason: string;
}
export interface SaveMediaResult {
    persisted: boolean;
    mediaId: string | null;
    error?: string;
    fallbackDownloadId?: string;
}
export type ThumbnailGeneratorFn = (bytes: Uint8Array, mimeType: string, maxEdge: number) => Promise<{
    bytes: Uint8Array;
    mimeType: string;
    status: 'ready' | 'placeholder';
}>;
/**
 * Generates a valid decoded JPEG thumbnail in browsers (via createImageBitmap + OffscreenCanvas),
 * or returns an honest SVG placeholder when decoding is unavailable or fails.
 * NEVER returns a truncated JPEG disguised as a thumbnail.
 */
export declare function defaultThumbnailGenerator(bytes: Uint8Array, mimeType: string, maxEdge?: number): Promise<{
    bytes: Uint8Array;
    mimeType: string;
    status: 'ready' | 'placeholder';
}>;
export interface GalleryBridgeOptions {
    backend?: GalleryStorageBackend;
    maxUnsavedFallbackBytes?: number;
    thumbnailGenerator?: ThumbnailGeneratorFn;
}
/**
 * Module 10: Gallery & Playback Bridge (Bridge 01.1)
 *
 * - Separates metadata, thumbnails, and originals (zero original reads while browsing).
 * - Deterministic cursor pagination across arbitrary gallery sizes (no 500-item cap).
 * - Preserves playback selection when new photos arrive or neighbors are deleted.
 * - Failed-save recovery with retry (reusing the same media ID), download, and explicit discard,
 *   bounded by maxUnsavedFallbackBytes with explicit backpressure signaling.
 * - Async concurrency-bounded thumbnail queue that never resurrects deleted media or overwrites favorites.
 * - Managed object URL lifecycle with automatic revocation on replacement, unmount, and disposal.
 */
export declare class GalleryBridge {
    private readonly backend;
    private readonly onChange;
    private readonly maxUnsavedFallbackBytes;
    private readonly thumbnailGenerator;
    private readonly activeObjectUrls;
    private playbackObjectUrl;
    private readonly unsavedFallbacks;
    private unsavedFallbackBytes;
    private readonly thumbQueue;
    private activeThumbJobs;
    private idCounter;
    private totalCount;
    private latestThumbnail;
    private lastError;
    private playback;
    constructor(backendOrOptions: GalleryStorageBackend | GalleryBridgeOptions | undefined, onChange: () => void);
    private getDurability;
    isNativeShareSupported(): boolean;
    getState(): GalleryState;
    refreshSummary(): Promise<GalleryState>;
    private allocateMediaId;
    saveStill(still: StillCaptureResult, profileId?: string, preferredMediaId?: string): Promise<SaveMediaResult>;
    saveVideo(recording: RecordingResult, preferredMediaId?: string): Promise<SaveMediaResult>;
    /**
     * Returns true if the bounded recovery buffer still has room to retain a failed save.
     * Once exhausted (unsavedFallbackBytes >= maxUnsavedFallbackBytes), further captures
     * are blocked upfront rather than risking silent photo loss.
     */
    hasRecoveryCapacity(): boolean;
    private refreshPostCommitMetadata;
    private commitRecord;
    private retainUnsavedFallback;
    /**
     * Retries saving a previously failed photo/video using the EXACT SAME mediaId,
     * guaranteeing zero duplicates.
     */
    retryFailedSave(mediaId: string): Promise<SaveMediaResult>;
    discardFailedSave(mediaId: string): boolean;
    listFailedSaves(): FailedSaveSummary[];
    private enqueueThumbnail;
    private pumpThumbnailQueue;
    listMedia(offset?: number, limit?: number): Promise<{
        items: GalleryItemSummary[];
        total: number;
    }>;
    listMediaPage(cursor?: GalleryPageCursor | null, limit?: number): Promise<{
        items: GalleryItemSummary[];
        nextCursor: GalleryPageCursor | null;
        total: number;
    }>;
    getMediaMeta(id: string): Promise<GalleryItemSummary | null>;
    getThumbnail(id: string): Promise<GalleryThumbnailRecord | null>;
    getMediaRecord(id: string): Promise<GalleryStoredRecord | null>;
    getUnsavedFallback(fallbackId: string): UnsavedFallbackEntry | null;
    getPlaybackObjectUrl(mediaId: string): Promise<string | null>;
    createDownloadObjectUrl(id: string): Promise<string | null>;
    revokeObjectUrl(url: string): boolean;
    getActiveObjectUrlCount(): number;
    revokeAllObjectUrls(): void;
    shareMedia(mediaId: string): Promise<boolean>;
    /**
     * Opens playback on ANY photo directly by ID, irrespective of total gallery size (no 500-item cap).
     */
    openPlayback(mediaId?: string): Promise<PlaybackState>;
    closePlayback(): PlaybackState;
    stepPlayback(direction: 1 | -1): Promise<PlaybackState>;
    /**
     * Preserves the currently selected playback item when new photos arrive or
     * neighboring photos are deleted.
     */
    private reconcilePlaybackSelection;
    /**
     * Playback magnification is strictly isolated from live camera hardware & digital zoom.
     */
    setPlaybackZoom(zoom: number, panX?: number, panY?: number): PlaybackState;
    toggleFavorite(mediaId: string): Promise<boolean>;
    deleteMedia(mediaId: string): Promise<boolean>;
    dispose(): void;
}
