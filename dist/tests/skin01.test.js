import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { CameraController, CameraEngine, DigicamSkin01Adapter, MemoryGalleryBackend, MemorySettingsStorage, SKIN01_ID, SKIN01_MANIFEST, SkinRegistry, } from '../src/index.js';
import { createFakeMediaHarness } from './helpers/fake-media.js';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WASM_PATH = path.resolve(__dirname, '../../pkg/imaging_wasm.wasm');
const CSS_PATH = path.resolve(__dirname, '../../src/skins/skin01/skin01.css');
/**
 * Minimal real DOM element tree for Node.js UI integration tests of DigicamSkin01Adapter
 * without external dependencies. Parses HTML attributes/tags cleanly enough to support
 * querySelector / querySelectorAll / dataset / classList / addEventListener / click / dispatchEvent.
 */
class MiniElement {
    tagName;
    attrs = new Map();
    children = [];
    parent = null;
    textContent = '';
    hidden = false;
    width = 640;
    height = 480;
    _classes = new Set();
    _listeners = new Map();
    constructor(tagName) {
        this.tagName = tagName.toUpperCase();
    }
    get dataset() {
        const self = this;
        return new Proxy({}, {
            get(_t, prop) {
                const attr = 'data-' + prop.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
                return self.attrs.get(attr);
            },
            set(_t, prop, val) {
                const attr = 'data-' + prop.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
                self.attrs.set(attr, String(val));
                return true;
            },
        });
    }
    get classList() {
        const classes = this._classes;
        return {
            add: (...cs) => cs.forEach((c) => classes.add(c)),
            remove: (...cs) => cs.forEach((c) => classes.delete(c)),
            contains: (c) => classes.has(c),
            toggle: (c, force) => {
                if (force === undefined) {
                    if (classes.has(c))
                        classes.delete(c);
                    else
                        classes.add(c);
                }
                else if (force)
                    classes.add(c);
                else
                    classes.delete(c);
            },
        };
    }
    set innerHTML(html) {
        this.children = [];
        this.textContent = '';
        if (!html.trim())
            return;
        parseInto(this, html);
    }
    get innerHTML() {
        return this.children.map((c) => c.outerText()).join('');
    }
    outerText() {
        return `${this.textContent} ${this.children.map((c) => c.outerText()).join(' ')}`.trim();
    }
    getContext() {
        return {
            putImageData() { },
            clearRect() { },
            fillRect() { },
            fillStyle: '',
        };
    }
    getBoundingClientRect() {
        return { left: 0, top: 0, width: 400, height: 300 };
    }
    setPointerCapture() { }
    addEventListener(type, fn) {
        let set = this._listeners.get(type);
        if (!set) {
            set = new Set();
            this._listeners.set(type, set);
        }
        set.add(fn);
    }
    removeEventListener(type, fn) {
        this._listeners.get(type)?.delete(fn);
    }
    dispatchEvent(ev) {
        const type = String(ev.type);
        const eventObj = {
            preventDefault() { },
            stopPropagation() { },
            ...ev,
        };
        const set = this._listeners.get(type);
        if (set) {
            for (const fn of Array.from(set))
                fn(eventObj);
        }
        return true;
    }
    click() {
        this.dispatchEvent({ type: 'click' });
    }
    matches(selector) {
        const parts = selector.trim().split(/\s+/);
        const last = parts[parts.length - 1];
        return matchSimple(this, last);
    }
    querySelectorAll(selector) {
        const out = [];
        const parts = selector.trim().split(/\s+/);
        const walk = (node) => {
            for (const ch of node.children) {
                if (matchDescendant(ch, parts))
                    out.push(ch);
                walk(ch);
            }
        };
        walk(this);
        return out;
    }
    querySelector(selector) {
        return this.querySelectorAll(selector)[0] ?? null;
    }
}
function matchSimple(el, sel) {
    const attrMatches = Array.from(sel.matchAll(/\[([^\]=]+)(?:="([^"]*)")?\]/g));
    for (const m of attrMatches) {
        const k = m[1];
        const v = m[2];
        if (!el.attrs.has(k))
            return false;
        if (v !== undefined && el.attrs.get(k) !== v)
            return false;
    }
    const stripped = sel.replace(/\[[^\]]+\]/g, '');
    const classMatches = Array.from(stripped.matchAll(/\.([a-zA-Z0-9_-]+)/g));
    for (const m of classMatches) {
        if (!el.classList.contains(m[1]))
            return false;
    }
    const tagMatch = stripped.match(/^([a-zA-Z0-9]+)/);
    if (tagMatch && el.tagName !== tagMatch[1].toUpperCase())
        return false;
    return true;
}
function matchDescendant(el, parts) {
    if (!matchSimple(el, parts[parts.length - 1]))
        return false;
    if (parts.length === 1)
        return true;
    let cur = el.parent;
    let idx = parts.length - 2;
    while (cur && idx >= 0) {
        if (matchSimple(cur, parts[idx]))
            idx--;
        cur = cur.parent;
    }
    return idx < 0;
}
function parseInto(root, html) {
    const voidTags = new Set(['IMG', 'INPUT', 'BR', 'HR', 'LINE', 'PATH']);
    const stack = [root];
    const tokenRe = /<\/?([a-zA-Z0-9-]+)([^>]*)>|([^<]+)/g;
    let m;
    while ((m = tokenRe.exec(html)) !== null) {
        const cur = stack[stack.length - 1];
        if (m[3] !== undefined) {
            const txt = m[3].trim();
            if (txt)
                cur.textContent = cur.textContent ? `${cur.textContent} ${txt}` : txt;
            continue;
        }
        const raw = m[0];
        const tag = m[1].toUpperCase();
        if (raw.startsWith('</')) {
            if (stack.length > 1)
                stack.pop();
            continue;
        }
        const attrStr = m[2] ?? '';
        const el = new MiniElement(tag);
        el.parent = cur;
        const attrRe = /([a-zA-Z0-9_-]+)(?:="([^"]*)")?/g;
        let am;
        while ((am = attrRe.exec(attrStr)) !== null) {
            const k = am[1];
            const v = am[2] ?? '';
            el.attrs.set(k, v);
            if (k === 'class') {
                v.split(/\s+/).filter(Boolean).forEach((c) => el.classList.add(c));
            }
            else if (k === 'hidden') {
                el.hidden = true;
            }
        }
        cur.children.push(el);
        if (!raw.endsWith('/>') && !voidTags.has(tag)) {
            stack.push(el);
        }
    }
}
async function bootSkin01(opts) {
    const harness = createFakeMediaHarness({
        width: 320,
        height: 240,
        takePhotoResolution: null,
    });
    if (opts?.permissionDenied)
        harness.setPermissionDenied(true);
    const engine = new CameraEngine({ env: harness.env, useWorker: false });
    const galleryBackend = opts?.galleryBackend ?? new MemoryGalleryBackend();
    const controller = new CameraController({
        engine,
        galleryBackend,
        settingsStorage: new MemorySettingsStorage(),
    });
    const registry = new SkinRegistry();
    registry.register({
        manifest: SKIN01_MANIFEST,
        create: (target) => new DigicamSkin01Adapter(target),
    });
    const mountEl = new MiniElement('div');
    const skin = registry.create(SKIN01_ID, mountEl);
    controller.mountSkin(skin);
    await controller.dispatch({ type: 'init', wasmSource: WASM_PATH });
    if (!opts?.permissionDenied) {
        await controller.dispatch({ type: 'openCamera', options: { facingMode: 'environment' } });
    }
    else {
        await controller.dispatch({ type: 'openCamera', options: { facingMode: 'environment' } }).catch(() => { });
    }
    return { controller, registry, mountEl: mountEl, skin, galleryBackend };
}
test('Skin 01 #1: Registry mount/unmount, normal tap shutter, pointercancel abort, and rapid tap safety', async () => {
    const { controller, registry, mountEl } = await bootSkin01();
    try {
        assert.equal(registry.list().length, 1);
        assert.equal(controller.getSnapshot().activeSkinId, SKIN01_ID);
        const shutter = mountEl.querySelector('.dc-top-controls [data-action="shutter"]');
        assert.ok(shutter);
        // 1. Normal quick tap captures 1 photo immediately
        shutter.dispatchEvent({ type: 'pointerdown', pointerId: 1 });
        shutter.dispatchEvent({ type: 'pointerup', pointerId: 1 });
        await new Promise((r) => setTimeout(r, 140));
        assert.equal(controller.getSnapshot().gallery.totalCount, 1);
        // 2. pointercancel aborts safely — NO photo taken even if pointerup follows
        shutter.dispatchEvent({ type: 'pointerdown', pointerId: 2 });
        shutter.dispatchEvent({ type: 'pointercancel', pointerId: 2 });
        shutter.dispatchEvent({ type: 'pointerup', pointerId: 2 });
        await new Promise((r) => setTimeout(r, 100));
        assert.equal(controller.getSnapshot().gallery.totalCount, 1);
        // 3. Rapid duplicate taps do not crash or leave shutter stuck
        shutter.dispatchEvent({ type: 'pointerdown', pointerId: 3 });
        shutter.dispatchEvent({ type: 'pointerup', pointerId: 3 });
        shutter.dispatchEvent({ type: 'pointerdown', pointerId: 4 });
        shutter.dispatchEvent({ type: 'pointerup', pointerId: 4 });
        await new Promise((r) => setTimeout(r, 200));
        assert.ok(controller.getSnapshot().gallery.totalCount >= 2);
        assert.equal(controller.getSnapshot().shutter.readyForNextCapture, true);
        // 4. Unmounting cleans up DOM and preserves active camera session
        const sessionBefore = controller.getSnapshot().session.sessionId;
        controller.unmountSkin();
        assert.equal(controller.getSnapshot().activeSkinId, null);
        assert.equal(controller.getSnapshot().session.sessionId, sessionBefore);
        assert.equal(controller.getSnapshot().viewfinder.surfaceCount, 0);
    }
    finally {
        controller.dispose();
    }
});
test('Skin 01 #2: W/T zoom rocker, Mode Dial, authentic D-Pad menu navigation, and DEV params', async () => {
    const { controller, mountEl } = await bootSkin01();
    try {
        // Mode Dial chip selection
        mountEl.querySelector('[data-mode="portrait"]').click();
        await new Promise((r) => setTimeout(r, 40));
        assert.equal(controller.getSnapshot().shootingMode.activeMode, 'portrait');
        // W/T Zoom rocker
        mountEl.querySelector('[data-action="zoom-t"]').click();
        await new Promise((r) => setTimeout(r, 30));
        const snapZoom = controller.getSnapshot();
        assert.ok(snapZoom.exposureLens.zoom.supported
            ? (snapZoom.exposureLens.zoom.applied ?? 1) > 1
            : snapZoom.exposureLens.digitalZoom > 1);
        // Menu open + D-pad navigation + DEV tab parameter change + Back close
        mountEl.querySelector('[data-action="menu"]').click();
        await new Promise((r) => setTimeout(r, 30));
        assert.equal(controller.getSnapshot().menu.open, true);
        mountEl.querySelector('[data-menu-tab="resolution"]').click();
        await new Promise((r) => setTimeout(r, 25));
        mountEl.querySelector('[data-dpad="down"]').click();
        await new Promise((r) => setTimeout(r, 25));
        assert.equal(controller.getSnapshot().menu.focusedIndex, 1);
        // Switch to DEV ('processing') tab and bump exposureEv via D-pad right
        mountEl.querySelector('[data-menu-tab="processing"]').click();
        await new Promise((r) => setTimeout(r, 30));
        const evBefore = controller.getSnapshot().development.config.exposureEv;
        mountEl.querySelector('[data-dpad="right"]').click();
        await new Promise((r) => setTimeout(r, 30));
        assert.ok(controller.getSnapshot().development.config.exposureEv > evBefore);
        // Close menu with BACK
        mountEl.querySelector('[data-action="back"]').click();
        await new Promise((r) => setTimeout(r, 20));
        assert.equal(controller.getSnapshot().menu.open, false);
    }
    finally {
        controller.dispose();
    }
});
test('Skin 01 #3: Paginated gallery, playback zoom isolation, favorite, delete confirm, video mode, and failed-save recovery', async () => {
    let failOnce = true;
    const mem = new MemoryGalleryBackend();
    const flaky = {
        kind: 'memory',
        durability: 'temporary-memory',
        async put(rec) {
            if (failOnce) {
                failOnce = false;
                throw new Error('Quota full');
            }
            return mem.put(rec);
        },
        get: (id) => mem.get(id),
        getMeta: (id) => mem.getMeta(id),
        getOriginal: (id) => mem.getOriginal(id),
        getThumbnail: (id) => mem.getThumbnail(id),
        putThumbnail: (id, b, m, s) => mem.putThumbnail(id, b, m, s),
        listSummaries: (o, l) => mem.listSummaries(o, l),
        listPage: (c, l) => mem.listPage(c, l),
        getIndexOf: (id) => mem.getIndexOf(id),
        getAtIndex: (i) => mem.getAtIndex(i),
        updateFavorite: (id, f) => mem.updateFavorite(id, f),
        delete: (id) => mem.delete(id),
        count: () => mem.count(),
    };
    const { controller, mountEl } = await bootSkin01({ galleryBackend: flaky });
    try {
        const shutter = mountEl.querySelector('.dc-top-controls [data-action="shutter"]');
        // 1. First shot fails save -> retained in failed-save recovery
        shutter.dispatchEvent({ type: 'pointerdown', pointerId: 10 });
        shutter.dispatchEvent({ type: 'pointerup', pointerId: 10 });
        await new Promise((r) => setTimeout(r, 120));
        assert.equal(controller.getSnapshot().gallery.unsavedFallbackCount, 1);
        // 2. Open PLAY gallery -> click RETRY -> photo recovers cleanly
        mountEl.querySelector('[data-action="play"]').click();
        await new Promise((r) => setTimeout(r, 60));
        const retryBtn = mountEl.querySelector('[data-rec-act="retry"]');
        assert.ok(retryBtn, 'Failed-save RETRY button must be visible in gallery');
        retryBtn.click();
        await new Promise((r) => setTimeout(r, 80));
        assert.equal(controller.getSnapshot().gallery.unsavedFallbackCount, 0);
        assert.equal(controller.getSnapshot().gallery.totalCount, 1);
        // 3. Open playback via OK -> zoom playback via T without changing camera digitalZoom
        const camDigitalBefore = controller.getSnapshot().exposureLens.digitalZoom;
        mountEl.querySelector('[data-dpad="confirm"]').click();
        await new Promise((r) => setTimeout(r, 60));
        assert.equal(controller.getSnapshot().gallery.playback.active, true);
        mountEl.querySelector('[data-action="zoom-t"]').click();
        await new Promise((r) => setTimeout(r, 30));
        assert.equal(controller.getSnapshot().gallery.playback.zoom, 1.5);
        assert.equal(controller.getSnapshot().exposureLens.digitalZoom, camDigitalBefore);
        // 4. Delete confirmation (DEL -> OK) removes item cleanly
        mountEl.querySelector('[data-pb-act="del"]').click();
        await new Promise((r) => setTimeout(r, 20));
        mountEl.querySelector('[data-dpad="confirm"]').click();
        await new Promise((r) => setTimeout(r, 60));
        assert.equal(controller.getSnapshot().gallery.totalCount, 0);
        // 5. Exit playback and record a short video in VID mode
        mountEl.querySelector('[data-action="play"]').click();
        await new Promise((r) => setTimeout(r, 30));
        mountEl.querySelector('[data-mode="video"]').click();
        await new Promise((r) => setTimeout(r, 30));
        shutter.dispatchEvent({ type: 'pointerdown', pointerId: 11 });
        shutter.dispatchEvent({ type: 'pointerup', pointerId: 11 });
        await new Promise((r) => setTimeout(r, 60));
        assert.equal(controller.getSnapshot().shutter.isRecording, true);
        shutter.dispatchEvent({ type: 'pointerdown', pointerId: 12 });
        shutter.dispatchEvent({ type: 'pointerup', pointerId: 12 });
        await new Promise((r) => setTimeout(r, 120));
        assert.equal(controller.getSnapshot().shutter.isRecording, false);
        assert.equal(controller.getSnapshot().gallery.totalCount, 1);
    }
    finally {
        controller.dispose();
    }
});
test('Skin 01 #4: Permission denial state screen and responsive portrait/landscape/reduced-motion CSS coverage', async () => {
    const { controller, mountEl } = await bootSkin01({ permissionDenied: true });
    try {
        const stateScreen = mountEl.querySelector('[data-ref="state-screen"]');
        assert.equal(stateScreen.hidden, false);
        assert.match(stateScreen.outerText(), /CAMERA ACCESS DENIED/);
        assert.ok(mountEl.querySelector('[data-state-action="retry"]'));
        assert.ok(mountEl.querySelector('[data-state-action="play"]'));
    }
    finally {
        controller.dispose();
    }
    // Verify responsive portrait (390x844), landscape phone (844x390), desktop (1366x768), and reduced-motion rules
    const css = fs.readFileSync(CSS_PATH, 'utf8');
    assert.match(css, /@media\s*\(max-height:\s*520px\)\s*and\s*\(orientation:\s*landscape\)/);
    assert.match(css, /@media\s*\(orientation:\s*portrait\)/);
    assert.match(css, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);
    assert.match(css, /aspect-ratio:\s*4\s*\/\s*3/);
});
