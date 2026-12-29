import { CameraEngineError, } from '../types.js';
export const DEFAULT_MAX_UNSAVED_FALLBACK_BYTES = 32 * 1024 * 1024; // 32 MiB
export const MAX_CONCURRENT_THUMBNAILS = 2;
const PLACEHOLDER_SVG_BYTES = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="96" height="72" viewBox="0 0 96 72"><rect width="96" height="72" fill="#1e2229"/><rect x="18" y="18" width="60" height="36" rx="4" fill="none" stroke="#6c7a89" stroke-width="2"/><circle cx="48" cy="36" r="9" fill="none" stroke="#6c7a89" stroke-width="2"/></svg>');
function compareSummaryDesc(a, b) {
    if (b.createdAtMs !== a.createdAtMs)
        return b.createdAtMs - a.createdAtMs;
    if (b.id > a.id)
        return 1;
    if (b.id < a.id)
        return -1;
    return 0;
}
function isStrictlyAfterCursor(item, cursor) {
    if (item.createdAtMs < cursor.createdAtMs)
        return true;
    if (item.createdAtMs > cursor.createdAtMs)
        return false;
    return item.id < cursor.id;
}
/**
 * 3-Store Memory Gallery Backend (meta / thumbs / originals separated)
 *
 * Used in Node/headless tests and explicitly labeled as temporary-memory durability.
 * Mirrors IndexedDbGalleryBackend's compound (createdAtMs DESC, id DESC) ordering
 * and zero-original-reads pagination.
 */
export class MemoryGalleryBackend {
    kind = 'memory';
    durability = 'temporary-memory';
    metaStore = new Map();
    thumbStore = new Map();
    originalStore = new Map();
    /** Optional instrumentation counters for verifying zero original reads during browsing. */
    metaReads = 0;
    originalReads = 0;
    thumbReads = 0;
    async put(record) {
        const { bytes, thumbnailBytes, thumbnailMimeType, ...meta } = record;
        this.metaStore.set(record.id, { ...meta });
        this.originalStore.set(record.id, {
            id: record.id,
            bytes: new Uint8Array(bytes),
            mimeType: record.mimeType,
        });
        if (thumbnailBytes && thumbnailMimeType) {
            this.thumbStore.set(record.id, {
                id: record.id,
                bytes: new Uint8Array(thumbnailBytes),
                mimeType: thumbnailMimeType,
                status: record.thumbnailStatus === 'placeholder' ? 'placeholder' : 'ready',
            });
        }
    }
    async getMeta(id) {
        this.metaReads++;
        const m = this.metaStore.get(id);
        if (!m)
            return null;
        const t = this.thumbStore.get(id);
        return {
            ...m,
            thumbnailStatus: t?.status ?? m.thumbnailStatus ?? 'pending',
        };
    }
    async getOriginal(id) {
        this.originalReads++;
        const orig = this.originalStore.get(id);
        if (!orig)
            return null;
        return { id: orig.id, bytes: new Uint8Array(orig.bytes), mimeType: orig.mimeType };
    }
    async getThumbnail(id) {
        this.thumbReads++;
        const t = this.thumbStore.get(id);
        if (!t)
            return null;
        return { ...t, bytes: new Uint8Array(t.bytes) };
    }
    async putThumbnail(id, bytes, mimeType, status) {
        // Never resurrect deleted media and never touch meta.favorite!
        const existingMeta = this.metaStore.get(id);
        if (!existingMeta)
            return false;
        this.thumbStore.set(id, { id, bytes: new Uint8Array(bytes), mimeType, status });
        existingMeta.thumbnailStatus = status;
        return true;
    }
    async get(id) {
        const meta = await this.getMeta(id);
        if (!meta)
            return null;
        const orig = await this.getOriginal(id);
        const thumb = this.thumbStore.get(id);
        return {
            ...meta,
            bytes: orig ? orig.bytes : new Uint8Array(0),
            thumbnailBytes: thumb ? new Uint8Array(thumb.bytes) : undefined,
            thumbnailMimeType: thumb?.mimeType,
            corrupted: !orig || orig.bytes.byteLength === 0,
        };
    }
    async listSummaries(offset, limit) {
        const sorted = Array.from(this.metaStore.values()).sort(compareSummaryDesc);
        const slice = sorted.slice(offset, offset + limit).map((m) => {
            this.metaReads++;
            return { ...m };
        });
        return { items: slice, total: sorted.length };
    }
    async listPage(cursor, limit) {
        const sorted = Array.from(this.metaStore.values()).sort(compareSummaryDesc);
        const filtered = cursor ? sorted.filter((m) => isStrictlyAfterCursor(m, cursor)) : sorted;
        const page = filtered.slice(0, limit).map((m) => {
            this.metaReads++;
            return { ...m };
        });
        const last = page[page.length - 1];
        const hasMore = filtered.length > page.length;
        return {
            items: page,
            nextCursor: hasMore && last ? { createdAtMs: last.createdAtMs, id: last.id } : null,
            total: sorted.length,
        };
    }
    async getIndexOf(id) {
        const sorted = Array.from(this.metaStore.values()).sort(compareSummaryDesc);
        const idx = sorted.findIndex((m) => m.id === id);
        if (idx < 0)
            return null;
        this.metaReads++;
        return { index: idx, total: sorted.length, item: { ...sorted[idx] } };
    }
    async getAtIndex(index) {
        const sorted = Array.from(this.metaStore.values()).sort(compareSummaryDesc);
        const item = sorted[index];
        if (!item)
            return null;
        this.metaReads++;
        return { ...item };
    }
    async updateFavorite(id, favorite) {
        const found = this.metaStore.get(id);
        if (!found)
            return false;
        found.favorite = favorite;
        return true;
    }
    async delete(id) {
        const existed = this.metaStore.delete(id);
        this.thumbStore.delete(id);
        this.originalStore.delete(id);
        return existed;
    }
    async count() {
        return this.metaStore.size;
    }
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
export class IndexedDbGalleryBackend {
    kind = 'indexeddb';
    durability = 'durable-indexeddb';
    dbName;
    idbFactory;
    dbPromise = null;
    static STORE_META = 'meta';
    static STORE_THUMBS = 'thumbs';
    static STORE_ORIGINALS = 'originals';
    static LEGACY_STORE_V1 = 'media';
    static INDEX_CREATED_ID = 'by_created_id';
    constructor(dbName = 'bridge01-digicam-gallery', idbFactory) {
        this.dbName = dbName;
        this.idbFactory = idbFactory ?? (typeof indexedDB !== 'undefined' ? indexedDB : undefined);
    }
    openDb() {
        if (this.dbPromise)
            return this.dbPromise;
        this.dbPromise = new Promise((resolve, reject) => {
            if (!this.idbFactory) {
                this.dbPromise = null;
                reject(new Error('IndexedDB is unavailable in this environment'));
                return;
            }
            let req;
            try {
                req = this.idbFactory.open(this.dbName, 2);
            }
            catch (err) {
                this.dbPromise = null;
                reject(err instanceof Error ? err : new Error(String(err)));
                return;
            }
            req.onupgradeneeded = (event) => {
                const db = req.result;
                const tx = req.transaction;
                const oldVersion = event.oldVersion;
                let metaStore;
                if (!db.objectStoreNames.contains(IndexedDbGalleryBackend.STORE_META)) {
                    metaStore = db.createObjectStore(IndexedDbGalleryBackend.STORE_META, { keyPath: 'id' });
                }
                else {
                    metaStore = tx.objectStore(IndexedDbGalleryBackend.STORE_META);
                }
                if (!metaStore.indexNames.contains(IndexedDbGalleryBackend.INDEX_CREATED_ID)) {
                    metaStore.createIndex(IndexedDbGalleryBackend.INDEX_CREATED_ID, ['createdAtMs', 'id'], {
                        unique: true,
                    });
                }
                let thumbStore;
                if (!db.objectStoreNames.contains(IndexedDbGalleryBackend.STORE_THUMBS)) {
                    thumbStore = db.createObjectStore(IndexedDbGalleryBackend.STORE_THUMBS, { keyPath: 'id' });
                }
                else {
                    thumbStore = tx.objectStore(IndexedDbGalleryBackend.STORE_THUMBS);
                }
                let origStore;
                if (!db.objectStoreNames.contains(IndexedDbGalleryBackend.STORE_ORIGINALS)) {
                    origStore = db.createObjectStore(IndexedDbGalleryBackend.STORE_ORIGINALS, { keyPath: 'id' });
                }
                else {
                    origStore = tx.objectStore(IndexedDbGalleryBackend.STORE_ORIGINALS);
                }
                // Non-destructive v1 -> v2 migration from legacy 'media' store
                if (oldVersion < 2 && db.objectStoreNames.contains(IndexedDbGalleryBackend.LEGACY_STORE_V1) && tx) {
                    const legacyStore = tx.objectStore(IndexedDbGalleryBackend.LEGACY_STORE_V1);
                    const cursorReq = legacyStore.openCursor();
                    cursorReq.onsuccess = () => {
                        const cursor = cursorReq.result;
                        if (!cursor)
                            return;
                        const rec = cursor.value;
                        if (rec && typeof rec.id === 'string') {
                            const { bytes, thumbnailBytes, thumbnailMimeType, ...meta } = rec;
                            metaStore.put({
                                ...meta,
                                createdAtMs: typeof meta.createdAtMs === 'number' ? meta.createdAtMs : 0,
                                thumbnailStatus: thumbnailBytes ? 'ready' : 'pending',
                            });
                            if (bytes instanceof Uint8Array) {
                                origStore.put({ id: rec.id, bytes, mimeType: rec.mimeType });
                            }
                            if (thumbnailBytes instanceof Uint8Array && thumbnailMimeType) {
                                thumbStore.put({
                                    id: rec.id,
                                    bytes: thumbnailBytes,
                                    mimeType: thumbnailMimeType,
                                    status: 'ready',
                                });
                            }
                        }
                        cursor.continue();
                    };
                }
            };
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => {
                this.dbPromise = null;
                reject(req.error ?? new Error('Failed to open IndexedDB'));
            };
            req.onblocked = () => {
                this.dbPromise = null;
                reject(new Error('IndexedDB open blocked by another connection'));
            };
        });
        return this.dbPromise;
    }
    /**
     * Atomically commits metadata and original bytes in one transaction.
     * Resolves ONLY on tx.oncomplete; rejects on tx.onerror or tx.onabort.
     */
    async put(record) {
        const db = await this.openDb();
        await new Promise((resolve, reject) => {
            let settled = false;
            const fail = (err) => {
                if (settled)
                    return;
                settled = true;
                reject(err instanceof Error ? err : new Error(String(err)));
            };
            const tx = db.transaction([IndexedDbGalleryBackend.STORE_META, IndexedDbGalleryBackend.STORE_ORIGINALS], 'readwrite');
            tx.oncomplete = () => {
                if (settled)
                    return;
                settled = true;
                resolve();
            };
            tx.onerror = () => fail(tx.error ?? new Error('IndexedDB transaction failed'));
            tx.onabort = () => fail(tx.error ?? new Error('IndexedDB transaction aborted before commit'));
            try {
                const { bytes, thumbnailBytes: _tb, thumbnailMimeType: _tm, ...meta } = record;
                tx.objectStore(IndexedDbGalleryBackend.STORE_META).put({
                    ...meta,
                    thumbnailStatus: meta.thumbnailStatus ?? 'pending',
                });
                tx.objectStore(IndexedDbGalleryBackend.STORE_ORIGINALS).put({
                    id: record.id,
                    bytes: new Uint8Array(bytes),
                    mimeType: record.mimeType,
                });
            }
            catch (err) {
                try {
                    tx.abort();
                }
                catch {
                    // ignore
                }
                fail(err);
            }
        });
    }
    async getMeta(id) {
        const db = await this.openDb();
        return new Promise((resolve, reject) => {
            const tx = db.transaction(IndexedDbGalleryBackend.STORE_META, 'readonly');
            const req = tx.objectStore(IndexedDbGalleryBackend.STORE_META).get(id);
            req.onsuccess = () => resolve(req.result ?? null);
            req.onerror = () => reject(req.error ?? new Error('IndexedDB getMeta failed'));
            tx.onabort = () => reject(tx.error ?? new Error('IndexedDB getMeta aborted'));
        });
    }
    async getOriginal(id) {
        const db = await this.openDb();
        return new Promise((resolve, reject) => {
            const tx = db.transaction(IndexedDbGalleryBackend.STORE_ORIGINALS, 'readonly');
            const req = tx.objectStore(IndexedDbGalleryBackend.STORE_ORIGINALS).get(id);
            req.onsuccess = () => resolve(req.result ?? null);
            req.onerror = () => reject(req.error ?? new Error('IndexedDB getOriginal failed'));
            tx.onabort = () => reject(tx.error ?? new Error('IndexedDB getOriginal aborted'));
        });
    }
    async getThumbnail(id) {
        const db = await this.openDb();
        return new Promise((resolve, reject) => {
            const tx = db.transaction(IndexedDbGalleryBackend.STORE_THUMBS, 'readonly');
            const req = tx.objectStore(IndexedDbGalleryBackend.STORE_THUMBS).get(id);
            req.onsuccess = () => resolve(req.result ?? null);
            req.onerror = () => reject(req.error ?? new Error('IndexedDB getThumbnail failed'));
            tx.onabort = () => reject(tx.error ?? new Error('IndexedDB getThumbnail aborted'));
        });
    }
    /**
     * Writes thumbnail ONLY if the parent metadata still exists (never resurrects deleted media
     * and never overwrites favorite state).
     */
    async putThumbnail(id, bytes, mimeType, status) {
        const db = await this.openDb();
        return new Promise((resolve, reject) => {
            let wrote = false;
            const tx = db.transaction([IndexedDbGalleryBackend.STORE_META, IndexedDbGalleryBackend.STORE_THUMBS], 'readwrite');
            tx.oncomplete = () => resolve(wrote);
            tx.onerror = () => reject(tx.error ?? new Error('IndexedDB putThumbnail failed'));
            tx.onabort = () => reject(tx.error ?? new Error('IndexedDB putThumbnail aborted'));
            const metaStore = tx.objectStore(IndexedDbGalleryBackend.STORE_META);
            const getReq = metaStore.get(id);
            getReq.onsuccess = () => {
                const meta = getReq.result;
                if (!meta) {
                    wrote = false;
                    return;
                }
                tx.objectStore(IndexedDbGalleryBackend.STORE_THUMBS).put({
                    id,
                    bytes: new Uint8Array(bytes),
                    mimeType,
                    status,
                });
                // Preserve existing favorite & all fields; update thumbnailStatus only
                metaStore.put({ ...meta, thumbnailStatus: status });
                wrote = true;
            };
        });
    }
    async get(id) {
        const [meta, orig, thumb] = await Promise.all([
            this.getMeta(id),
            this.getOriginal(id),
            this.getThumbnail(id),
        ]);
        if (!meta)
            return null;
        return {
            ...meta,
            bytes: orig ? orig.bytes : new Uint8Array(0),
            thumbnailBytes: thumb?.bytes,
            thumbnailMimeType: thumb?.mimeType,
            corrupted: !orig || orig.bytes.byteLength === 0,
        };
    }
    async listPage(cursor, limit) {
        const db = await this.openDb();
        const total = await this.count();
        return new Promise((resolve, reject) => {
            const items = [];
            let hasMore = false;
            const tx = db.transaction(IndexedDbGalleryBackend.STORE_META, 'readonly');
            tx.onerror = () => reject(tx.error ?? new Error('IndexedDB listPage failed'));
            tx.onabort = () => reject(tx.error ?? new Error('IndexedDB listPage aborted'));
            const idx = tx
                .objectStore(IndexedDbGalleryBackend.STORE_META)
                .index(IndexedDbGalleryBackend.INDEX_CREATED_ID);
            const range = cursor
                ? IDBKeyRange.upperBound([cursor.createdAtMs, cursor.id], true)
                : undefined;
            const req = idx.openCursor(range, 'prev');
            req.onsuccess = () => {
                const c = req.result;
                if (!c) {
                    const last = items[items.length - 1];
                    resolve({
                        items,
                        nextCursor: hasMore && last ? { createdAtMs: last.createdAtMs, id: last.id } : null,
                        total,
                    });
                    return;
                }
                if (items.length < limit) {
                    items.push(c.value);
                    c.continue();
                }
                else {
                    hasMore = true;
                    const last = items[items.length - 1];
                    resolve({
                        items,
                        nextCursor: last ? { createdAtMs: last.createdAtMs, id: last.id } : null,
                        total,
                    });
                }
            };
        });
    }
    async listSummaries(offset, limit) {
        const db = await this.openDb();
        const total = await this.count();
        return new Promise((resolve, reject) => {
            const items = [];
            let skipped = false;
            const tx = db.transaction(IndexedDbGalleryBackend.STORE_META, 'readonly');
            tx.onerror = () => reject(tx.error ?? new Error('IndexedDB listSummaries failed'));
            tx.onabort = () => reject(tx.error ?? new Error('IndexedDB listSummaries aborted'));
            const idx = tx
                .objectStore(IndexedDbGalleryBackend.STORE_META)
                .index(IndexedDbGalleryBackend.INDEX_CREATED_ID);
            const req = idx.openCursor(undefined, 'prev');
            req.onsuccess = () => {
                const c = req.result;
                if (!c) {
                    resolve({ items, total });
                    return;
                }
                if (!skipped && offset > 0) {
                    skipped = true;
                    c.advance(offset);
                    return;
                }
                items.push(c.value);
                if (items.length >= limit) {
                    resolve({ items, total });
                }
                else {
                    c.continue();
                }
            };
        });
    }
    async getIndexOf(id) {
        const db = await this.openDb();
        const total = await this.count();
        return new Promise((resolve, reject) => {
            let pos = 0;
            const tx = db.transaction(IndexedDbGalleryBackend.STORE_META, 'readonly');
            tx.onerror = () => reject(tx.error ?? new Error('IndexedDB getIndexOf failed'));
            tx.onabort = () => reject(tx.error ?? new Error('IndexedDB getIndexOf aborted'));
            const idx = tx
                .objectStore(IndexedDbGalleryBackend.STORE_META)
                .index(IndexedDbGalleryBackend.INDEX_CREATED_ID);
            const req = idx.openCursor(undefined, 'prev');
            req.onsuccess = () => {
                const c = req.result;
                if (!c) {
                    resolve(null);
                    return;
                }
                const val = c.value;
                if (val.id === id) {
                    resolve({ index: pos, total, item: val });
                    return;
                }
                pos++;
                c.continue();
            };
        });
    }
    async getAtIndex(index) {
        if (index < 0)
            return null;
        const { items } = await this.listSummaries(index, 1);
        return items[0] ?? null;
    }
    async updateFavorite(id, favorite) {
        const db = await this.openDb();
        return new Promise((resolve, reject) => {
            let updated = false;
            const tx = db.transaction(IndexedDbGalleryBackend.STORE_META, 'readwrite');
            tx.oncomplete = () => resolve(updated);
            tx.onerror = () => reject(tx.error ?? new Error('IndexedDB updateFavorite failed'));
            tx.onabort = () => reject(tx.error ?? new Error('IndexedDB updateFavorite aborted'));
            const store = tx.objectStore(IndexedDbGalleryBackend.STORE_META);
            const req = store.get(id);
            req.onsuccess = () => {
                const meta = req.result;
                if (!meta) {
                    updated = false;
                    return;
                }
                store.put({ ...meta, favorite });
                updated = true;
            };
        });
    }
    async delete(id) {
        const db = await this.openDb();
        return new Promise((resolve, reject) => {
            let existed = false;
            const tx = db.transaction([
                IndexedDbGalleryBackend.STORE_META,
                IndexedDbGalleryBackend.STORE_THUMBS,
                IndexedDbGalleryBackend.STORE_ORIGINALS,
            ], 'readwrite');
            tx.oncomplete = () => resolve(existed);
            tx.onerror = () => reject(tx.error ?? new Error('IndexedDB delete failed'));
            tx.onabort = () => reject(tx.error ?? new Error('IndexedDB delete aborted'));
            const metaStore = tx.objectStore(IndexedDbGalleryBackend.STORE_META);
            const getReq = metaStore.get(id);
            getReq.onsuccess = () => {
                if (getReq.result)
                    existed = true;
                metaStore.delete(id);
                tx.objectStore(IndexedDbGalleryBackend.STORE_THUMBS).delete(id);
                tx.objectStore(IndexedDbGalleryBackend.STORE_ORIGINALS).delete(id);
            };
        });
    }
    async count() {
        const db = await this.openDb();
        return new Promise((resolve, reject) => {
            const tx = db.transaction(IndexedDbGalleryBackend.STORE_META, 'readonly');
            const req = tx.objectStore(IndexedDbGalleryBackend.STORE_META).count();
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error ?? new Error('IndexedDB count failed'));
            tx.onabort = () => reject(tx.error ?? new Error('IndexedDB count aborted'));
        });
    }
}
/**
 * Generates a valid decoded JPEG thumbnail in browsers (via createImageBitmap + OffscreenCanvas),
 * or returns an honest SVG placeholder when decoding is unavailable or fails.
 * NEVER returns a truncated JPEG disguised as a thumbnail.
 */
export async function defaultThumbnailGenerator(bytes, mimeType, maxEdge = 240) {
    if (bytes.byteLength === 0) {
        return { bytes: new Uint8Array(PLACEHOLDER_SVG_BYTES), mimeType: 'image/svg+xml', status: 'placeholder' };
    }
    try {
        if (typeof createImageBitmap === 'function' && typeof OffscreenCanvas !== 'undefined') {
            const copy = new Uint8Array(bytes.byteLength);
            copy.set(bytes);
            const blob = new Blob([copy.buffer], { type: mimeType });
            const bitmap = await createImageBitmap(blob);
            try {
                const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height));
                const tw = Math.max(1, Math.round(bitmap.width * scale));
                const th = Math.max(1, Math.round(bitmap.height * scale));
                const canvas = new OffscreenCanvas(tw, th);
                const ctx = canvas.getContext('2d');
                if (ctx) {
                    ctx.drawImage(bitmap, 0, 0, tw, th);
                    const thumbBlob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.72 });
                    const buf = await thumbBlob.arrayBuffer();
                    return { bytes: new Uint8Array(buf), mimeType: 'image/jpeg', status: 'ready' };
                }
            }
            finally {
                bitmap.close();
            }
        }
    }
    catch {
        // Fall through to honest SVG placeholder
    }
    return {
        bytes: new Uint8Array(PLACEHOLDER_SVG_BYTES),
        mimeType: 'image/svg+xml',
        status: 'placeholder',
    };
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
export class GalleryBridge {
    backend;
    onChange;
    maxUnsavedFallbackBytes;
    thumbnailGenerator;
    activeObjectUrls = new Set();
    playbackObjectUrl = null;
    unsavedFallbacks = new Map();
    unsavedFallbackBytes = 0;
    thumbQueue = [];
    activeThumbJobs = 0;
    idCounter = 0;
    totalCount = 0;
    latestThumbnail = null;
    lastError = null;
    playback = {
        active: false,
        currentMediaId: null,
        currentIndex: -1,
        totalCount: 0,
        zoom: 1,
        panX: 0,
        panY: 0,
    };
    constructor(backendOrOptions, onChange) {
        const isOptions = backendOrOptions !== undefined &&
            typeof backendOrOptions === 'object' &&
            !('put' in backendOrOptions);
        const opts = isOptions
            ? backendOrOptions
            : { backend: backendOrOptions };
        this.backend =
            opts.backend ??
                (typeof indexedDB !== 'undefined'
                    ? new IndexedDbGalleryBackend()
                    : new MemoryGalleryBackend());
        this.maxUnsavedFallbackBytes =
            opts.maxUnsavedFallbackBytes ?? DEFAULT_MAX_UNSAVED_FALLBACK_BYTES;
        this.thumbnailGenerator = opts.thumbnailGenerator ?? defaultThumbnailGenerator;
        this.onChange = onChange;
    }
    getDurability() {
        if (this.backend.durability)
            return this.backend.durability;
        return this.backend.kind === 'indexeddb' ? 'durable-indexeddb' : 'temporary-memory';
    }
    isNativeShareSupported() {
        const nav = typeof navigator !== 'undefined' ? navigator : undefined;
        return Boolean(nav && typeof nav.share === 'function');
    }
    getState() {
        return {
            storageBackend: this.backend.kind,
            storageDurability: this.getDurability(),
            totalCount: this.totalCount,
            latestThumbnail: this.latestThumbnail ? { ...this.latestThumbnail } : null,
            unsavedFallbackCount: this.unsavedFallbacks.size,
            unsavedFallbackBytes: this.unsavedFallbackBytes,
            unsavedFallbackLimitBytes: this.maxUnsavedFallbackBytes,
            nativeShareSupported: this.isNativeShareSupported(),
            playback: { ...this.playback },
            lastError: this.lastError,
        };
    }
    async refreshSummary() {
        try {
            const { items, total } = await this.backend.listSummaries(0, 1);
            this.totalCount = total;
            const top = items[0] ?? null;
            if (top) {
                const thumb = this.backend.getThumbnail ? await this.backend.getThumbnail(top.id) : null;
                this.latestThumbnail = thumb
                    ? {
                        ...top,
                        thumbnailBytes: thumb.bytes,
                        thumbnailMimeType: thumb.mimeType,
                        thumbnailStatus: thumb.status,
                    }
                    : top;
            }
            else {
                this.latestThumbnail = null;
            }
            await this.reconcilePlaybackSelection(total);
            this.lastError = null;
        }
        catch (err) {
            this.lastError = err instanceof Error ? err.message : String(err);
        }
        this.onChange();
        return this.getState();
    }
    allocateMediaId(kind) {
        const seq = String(++this.idCounter).padStart(6, '0');
        return `${kind}-${Date.now()}-${seq}`;
    }
    async saveStill(still, profileId, preferredMediaId) {
        const id = preferredMediaId ?? this.allocateMediaId('photo');
        const bytes = new Uint8Array(still.image.bytes);
        const record = {
            id,
            kind: 'photo',
            createdAtMs: Date.now(),
            mimeType: still.image.mimeType,
            format: still.image.format,
            width: still.image.width,
            height: still.image.height,
            byteLength: bytes.byteLength,
            favorite: false,
            profileId,
            captureSource: still.captureSource,
            metadata: still.image.metadata,
            thumbnailStatus: 'pending',
            bytes,
        };
        return this.commitRecord(record, true);
    }
    async saveVideo(recording, preferredMediaId) {
        const id = preferredMediaId ?? this.allocateMediaId('video');
        const bytes = new Uint8Array(recording.bytes);
        const record = {
            id,
            kind: 'video',
            createdAtMs: Date.now(),
            mimeType: recording.mimeType,
            format: recording.mimeType,
            width: 0,
            height: 0,
            byteLength: bytes.byteLength,
            favorite: false,
            thumbnailStatus: 'placeholder',
            bytes,
        };
        return this.commitRecord(record, false);
    }
    /**
     * Returns true if the bounded recovery buffer still has room to retain a failed save.
     * Once exhausted (unsavedFallbackBytes >= maxUnsavedFallbackBytes), further captures
     * are blocked upfront rather than risking silent photo loss.
     */
    hasRecoveryCapacity() {
        return this.unsavedFallbackBytes < this.maxUnsavedFallbackBytes;
    }
    async refreshPostCommitMetadata(committedRecord) {
        try {
            this.totalCount = await this.backend.count();
        }
        catch {
            // Committed write already succeeded; keep optimistic count increment and do not revert save status
        }
        try {
            await this.reconcilePlaybackSelection(this.totalCount);
        }
        catch {
            // Non-fatal metadata refresh failure; photo remains durably persisted
        }
        const { bytes: _b, ...summary } = committedRecord;
        this.latestThumbnail = summary;
    }
    async commitRecord(record, generateThumbnail) {
        try {
            await this.backend.put(record);
        }
        catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            this.retainUnsavedFallback(record, message);
            this.lastError = message;
            this.onChange();
            return {
                persisted: false,
                mediaId: null,
                error: message,
                fallbackDownloadId: record.id,
            };
        }
        // Transaction committed: never revert persisted status if metadata refresh fails
        this.totalCount += 1;
        this.lastError = null;
        await this.refreshPostCommitMetadata(record);
        this.onChange();
        if (generateThumbnail) {
            this.enqueueThumbnail(record.id, record.bytes, record.mimeType);
        }
        return { persisted: true, mediaId: record.id };
    }
    retainUnsavedFallback(record, reason) {
        const existing = this.unsavedFallbacks.get(record.id);
        if (existing) {
            existing.reason = reason;
            return;
        }
        // Always retain an already-accepted encoded result so a photo is never silently lost;
        // pushing unsavedFallbackBytes >= maxUnsavedFallbackBytes blocks subsequent captures upfront.
        this.unsavedFallbacks.set(record.id, {
            id: record.id,
            record,
            createdAtMs: record.createdAtMs,
            reason,
        });
        this.unsavedFallbackBytes += record.bytes.byteLength;
    }
    /**
     * Retries saving a previously failed photo/video using the EXACT SAME mediaId,
     * guaranteeing zero duplicates.
     */
    async retryFailedSave(mediaId) {
        const entry = this.unsavedFallbacks.get(mediaId);
        if (!entry) {
            throw new CameraEngineError('INVALID_PARAMS', `No failed save entry found for '${mediaId}'`);
        }
        try {
            await this.backend.put(entry.record);
        }
        catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            entry.reason = message;
            this.lastError = message;
            this.onChange();
            return {
                persisted: false,
                mediaId: null,
                error: message,
                fallbackDownloadId: mediaId,
            };
        }
        this.unsavedFallbacks.delete(mediaId);
        this.unsavedFallbackBytes = Math.max(0, this.unsavedFallbackBytes - entry.record.bytes.byteLength);
        this.totalCount += 1;
        this.lastError = null;
        await this.refreshPostCommitMetadata(entry.record);
        this.onChange();
        if (entry.record.kind === 'photo') {
            this.enqueueThumbnail(entry.record.id, entry.record.bytes, entry.record.mimeType);
        }
        return { persisted: true, mediaId: entry.record.id };
    }
    discardFailedSave(mediaId) {
        const entry = this.unsavedFallbacks.get(mediaId);
        if (!entry)
            return false;
        this.unsavedFallbacks.delete(mediaId);
        this.unsavedFallbackBytes = Math.max(0, this.unsavedFallbackBytes - entry.record.bytes.byteLength);
        this.onChange();
        return true;
    }
    listFailedSaves() {
        return Array.from(this.unsavedFallbacks.values()).map((e) => ({
            id: e.id,
            kind: e.record.kind,
            mimeType: e.record.mimeType,
            byteLength: e.record.bytes.byteLength,
            createdAtMs: e.createdAtMs,
            reason: e.reason,
        }));
    }
    enqueueThumbnail(id, bytes, mimeType) {
        // Bound queue length so rapid bursts never blow mobile RAM
        if (this.thumbQueue.length >= 16) {
            this.thumbQueue.shift();
        }
        this.thumbQueue.push({ id, bytes, mimeType });
        void this.pumpThumbnailQueue();
    }
    async pumpThumbnailQueue() {
        if (this.activeThumbJobs >= MAX_CONCURRENT_THUMBNAILS)
            return;
        const job = this.thumbQueue.shift();
        if (!job)
            return;
        this.activeThumbJobs++;
        try {
            let thumb;
            try {
                thumb = await this.thumbnailGenerator(job.bytes, job.mimeType, 240);
            }
            catch {
                thumb = {
                    bytes: new Uint8Array(PLACEHOLDER_SVG_BYTES),
                    mimeType: 'image/svg+xml',
                    status: 'placeholder',
                };
            }
            // Check existence & write ONLY to thumbs store so we NEVER resurrect deleted media or overwrite favorite!
            let wrote = false;
            if (this.backend.putThumbnail) {
                wrote = await this.backend.putThumbnail(job.id, thumb.bytes, thumb.mimeType, thumb.status);
            }
            else {
                const current = await this.backend.get(job.id);
                if (current) {
                    current.thumbnailBytes = thumb.bytes;
                    current.thumbnailMimeType = thumb.mimeType;
                    current.thumbnailStatus = thumb.status;
                    await this.backend.put(current);
                    wrote = true;
                }
            }
            if (wrote && this.latestThumbnail?.id === job.id) {
                this.latestThumbnail = {
                    ...this.latestThumbnail,
                    thumbnailBytes: thumb.bytes,
                    thumbnailMimeType: thumb.mimeType,
                    thumbnailStatus: thumb.status,
                };
                this.onChange();
            }
        }
        catch {
            // Non-fatal thumbnail error
        }
        finally {
            this.activeThumbJobs--;
            if (this.thumbQueue.length > 0) {
                void this.pumpThumbnailQueue();
            }
        }
    }
    async listMedia(offset = 0, limit = 24) {
        const safeOffset = Math.max(0, Math.floor(offset));
        const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
        return this.backend.listSummaries(safeOffset, safeLimit);
    }
    async listMediaPage(cursor = null, limit = 20) {
        const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
        if (this.backend.listPage) {
            return this.backend.listPage(cursor, safeLimit);
        }
        const { items, total } = await this.backend.listSummaries(0, safeLimit);
        return { items, nextCursor: null, total };
    }
    async getMediaMeta(id) {
        if (this.backend.getMeta) {
            return this.backend.getMeta(id);
        }
        const rec = await this.backend.get(id);
        if (!rec)
            return null;
        const { bytes: _b, ...meta } = rec;
        return meta;
    }
    async getThumbnail(id) {
        if (this.backend.getThumbnail) {
            return this.backend.getThumbnail(id);
        }
        const rec = await this.backend.get(id);
        if (!rec || !rec.thumbnailBytes || !rec.thumbnailMimeType)
            return null;
        return {
            id: rec.id,
            bytes: rec.thumbnailBytes,
            mimeType: rec.thumbnailMimeType,
            status: rec.thumbnailStatus === 'placeholder' ? 'placeholder' : 'ready',
        };
    }
    async getMediaRecord(id) {
        const record = await this.backend.get(id);
        if (!record)
            return null;
        if (!(record.bytes instanceof Uint8Array) || record.bytes.byteLength === 0) {
            return { ...record, corrupted: true };
        }
        return record;
    }
    getUnsavedFallback(fallbackId) {
        return this.unsavedFallbacks.get(fallbackId) ?? null;
    }
    async getPlaybackObjectUrl(mediaId) {
        // Revoke previous playback URL automatically on replacement
        if (this.playbackObjectUrl) {
            this.revokeObjectUrl(this.playbackObjectUrl);
            this.playbackObjectUrl = null;
        }
        const url = await this.createDownloadObjectUrl(mediaId);
        this.playbackObjectUrl = url;
        return url;
    }
    async createDownloadObjectUrl(id) {
        const fallback = this.unsavedFallbacks.get(id);
        let bytes = null;
        let mimeType = 'application/octet-stream';
        if (fallback) {
            bytes = fallback.record.bytes;
            mimeType = fallback.record.mimeType;
        }
        else if (this.backend.getOriginal) {
            const orig = await this.backend.getOriginal(id);
            if (!orig || orig.bytes.byteLength === 0)
                return null;
            bytes = orig.bytes;
            mimeType = orig.mimeType;
        }
        else {
            const record = await this.backend.get(id);
            if (!record || record.bytes.byteLength === 0)
                return null;
            bytes = record.bytes;
            mimeType = record.mimeType;
        }
        const copy = new Uint8Array(bytes.byteLength);
        copy.set(bytes);
        const blob = new Blob([copy.buffer], { type: mimeType });
        if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
            const url = URL.createObjectURL(blob);
            this.activeObjectUrls.add(url);
            return url;
        }
        return null;
    }
    revokeObjectUrl(url) {
        const existed = this.activeObjectUrls.delete(url);
        if (this.playbackObjectUrl === url) {
            this.playbackObjectUrl = null;
        }
        if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
            URL.revokeObjectURL(url);
        }
        return existed;
    }
    getActiveObjectUrlCount() {
        return this.activeObjectUrls.size;
    }
    revokeAllObjectUrls() {
        for (const url of this.activeObjectUrls) {
            if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
                URL.revokeObjectURL(url);
            }
        }
        this.activeObjectUrls.clear();
        this.playbackObjectUrl = null;
    }
    async shareMedia(mediaId) {
        if (!this.isNativeShareSupported()) {
            throw new CameraEngineError('UNSUPPORTED_CAPABILITY', 'Web Share API is not supported in this browser');
        }
        const fallback = this.unsavedFallbacks.get(mediaId);
        let bytes = null;
        let mimeType = 'image/jpeg';
        if (fallback) {
            bytes = fallback.record.bytes;
            mimeType = fallback.record.mimeType;
        }
        else if (this.backend.getOriginal) {
            const orig = await this.backend.getOriginal(mediaId);
            if (orig) {
                bytes = orig.bytes;
                mimeType = orig.mimeType;
            }
        }
        else {
            const rec = await this.backend.get(mediaId);
            if (rec) {
                bytes = rec.bytes;
                mimeType = rec.mimeType;
            }
        }
        if (!bytes || bytes.byteLength === 0) {
            throw new CameraEngineError('INVALID_PARAMS', `Media '${mediaId}' not found`);
        }
        const ext = mimeType.includes('png') ? 'png' : mimeType.includes('webm') ? 'webm' : 'jpg';
        const copy = new Uint8Array(bytes.byteLength);
        copy.set(bytes);
        const file = new File([copy.buffer], `${mediaId}.${ext}`, { type: mimeType });
        if (typeof navigator.canShare === 'function' && !navigator.canShare({ files: [file] })) {
            throw new CameraEngineError('UNSUPPORTED_CAPABILITY', 'Browser does not support sharing this media file');
        }
        await navigator.share({ files: [file], title: mediaId });
        return true;
    }
    /**
     * Opens playback on ANY photo directly by ID, irrespective of total gallery size (no 500-item cap).
     */
    async openPlayback(mediaId) {
        const total = await this.backend.count();
        this.totalCount = total;
        if (total === 0) {
            this.playback = {
                active: true,
                currentMediaId: null,
                currentIndex: -1,
                totalCount: 0,
                zoom: 1,
                panX: 0,
                panY: 0,
            };
            this.onChange();
            return { ...this.playback };
        }
        if (mediaId) {
            const loc = this.backend.getIndexOf ? await this.backend.getIndexOf(mediaId) : null;
            if (loc) {
                this.playback = {
                    active: true,
                    currentMediaId: loc.item.id,
                    currentIndex: loc.index,
                    totalCount: loc.total,
                    zoom: 1,
                    panX: 0,
                    panY: 0,
                };
                this.onChange();
                return { ...this.playback };
            }
            // Fallback if custom backend didn't implement getIndexOf
            const meta = await this.getMediaMeta(mediaId);
            if (meta) {
                this.playback = {
                    active: true,
                    currentMediaId: meta.id,
                    currentIndex: 0,
                    totalCount: total,
                    zoom: 1,
                    panX: 0,
                    panY: 0,
                };
                this.onChange();
                return { ...this.playback };
            }
        }
        const first = this.backend.getAtIndex
            ? await this.backend.getAtIndex(0)
            : (await this.backend.listSummaries(0, 1)).items[0] ?? null;
        this.playback = {
            active: true,
            currentMediaId: first?.id ?? null,
            currentIndex: first ? 0 : -1,
            totalCount: total,
            zoom: 1,
            panX: 0,
            panY: 0,
        };
        this.onChange();
        return { ...this.playback };
    }
    closePlayback() {
        if (this.playbackObjectUrl) {
            this.revokeObjectUrl(this.playbackObjectUrl);
            this.playbackObjectUrl = null;
        }
        this.playback = {
            ...this.playback,
            active: false,
            zoom: 1,
            panX: 0,
            panY: 0,
        };
        this.onChange();
        return { ...this.playback };
    }
    async stepPlayback(direction) {
        if (!this.playback.active)
            return { ...this.playback };
        const total = await this.backend.count();
        this.totalCount = total;
        if (total === 0) {
            this.playback = { ...this.playback, currentMediaId: null, currentIndex: -1, totalCount: 0, zoom: 1, panX: 0, panY: 0 };
            this.onChange();
            return { ...this.playback };
        }
        let currentIdx = this.playback.currentIndex >= 0 ? this.playback.currentIndex : 0;
        if (this.playback.currentMediaId && this.backend.getIndexOf) {
            const loc = await this.backend.getIndexOf(this.playback.currentMediaId);
            if (loc)
                currentIdx = loc.index;
        }
        const nextIdx = (currentIdx + direction + total) % total;
        const nextItem = this.backend.getAtIndex
            ? await this.backend.getAtIndex(nextIdx)
            : (await this.backend.listSummaries(nextIdx, 1)).items[0] ?? null;
        this.playback = {
            active: true,
            currentMediaId: nextItem?.id ?? null,
            currentIndex: nextItem ? nextIdx : -1,
            totalCount: total,
            zoom: 1,
            panX: 0,
            panY: 0,
        };
        this.onChange();
        return { ...this.playback };
    }
    /**
     * Preserves the currently selected playback item when new photos arrive or
     * neighboring photos are deleted.
     */
    async reconcilePlaybackSelection(total) {
        this.playback.totalCount = total;
        if (!this.playback.active)
            return;
        if (total === 0) {
            this.playback.currentMediaId = null;
            this.playback.currentIndex = -1;
            return;
        }
        if (this.playback.currentMediaId && this.backend.getIndexOf) {
            const loc = await this.backend.getIndexOf(this.playback.currentMediaId);
            if (loc) {
                this.playback.currentIndex = loc.index;
                this.playback.totalCount = loc.total;
                return;
            }
        }
        // Current item itself was deleted — select nearest remaining item by clamped index
        const fallbackIdx = Math.max(0, Math.min(total - 1, this.playback.currentIndex));
        const item = this.backend.getAtIndex
            ? await this.backend.getAtIndex(fallbackIdx)
            : (await this.backend.listSummaries(fallbackIdx, 1)).items[0] ?? null;
        this.playback.currentMediaId = item?.id ?? null;
        this.playback.currentIndex = item ? fallbackIdx : -1;
    }
    /**
     * Playback magnification is strictly isolated from live camera hardware & digital zoom.
     */
    setPlaybackZoom(zoom, panX = 0, panY = 0) {
        if (typeof zoom !== 'number' || !Number.isFinite(zoom) || zoom < 1) {
            throw new CameraEngineError('INVALID_PARAMS', `Playback zoom must be finite >= 1, got ${String(zoom)}`);
        }
        if (typeof panX !== 'number' || !Number.isFinite(panX) || typeof panY !== 'number' || !Number.isFinite(panY)) {
            throw new CameraEngineError('INVALID_PARAMS', 'Playback panX/panY must be finite numbers');
        }
        if (!this.playback.active) {
            return { ...this.playback };
        }
        const clampedZoom = Math.max(1, Math.min(8, zoom));
        const maxPan = clampedZoom > 1 ? 0.5 * (clampedZoom - 1) : 0;
        this.playback = {
            ...this.playback,
            zoom: clampedZoom,
            panX: Math.max(-maxPan, Math.min(maxPan, panX)),
            panY: Math.max(-maxPan, Math.min(maxPan, panY)),
        };
        this.onChange();
        return { ...this.playback };
    }
    async toggleFavorite(mediaId) {
        const meta = await this.getMediaMeta(mediaId);
        if (!meta)
            return false;
        const next = !meta.favorite;
        const ok = await this.backend.updateFavorite(mediaId, next);
        if (ok && this.latestThumbnail?.id === mediaId) {
            this.latestThumbnail = { ...this.latestThumbnail, favorite: next };
        }
        this.onChange();
        return ok;
    }
    async deleteMedia(mediaId) {
        const ok = await this.backend.delete(mediaId);
        if (!ok)
            return false;
        await this.refreshSummary();
        return true;
    }
    dispose() {
        this.thumbQueue.length = 0;
        this.revokeAllObjectUrls();
    }
}
