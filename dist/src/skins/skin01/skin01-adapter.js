import { SKIN01_MANIFEST } from './skin01-manifest.js';
const SHOOTING_MODES = [
    { id: 'auto', short: 'AUTO' },
    { id: 'program', short: 'P' },
    { id: 'portrait', short: 'PORT' },
    { id: 'landscape', short: 'LAND' },
    { id: 'night', short: 'NIGHT' },
    { id: 'macro', short: 'MACRO' },
    { id: 'sports', short: 'SPORT' },
    { id: 'monochrome', short: 'B&W' },
    { id: 'video', short: 'VID' },
    { id: 'custom', short: 'CUST' },
];
const MENU_TABS = [
    { id: 'shooting', label: 'SHOOT' },
    { id: 'focus', label: 'AF' },
    { id: 'flash', label: 'FLASH' },
    { id: 'resolution', label: 'SIZE' },
    { id: 'quality', label: 'QUAL' },
    { id: 'profile', label: 'CCD' },
    { id: 'processing', label: 'DEV' },
    { id: 'video', label: 'VID' },
    { id: 'timer', label: 'TMR' },
    { id: 'burst', label: 'BURST' },
    { id: 'gallery', label: 'GAL' },
    { id: 'general', label: 'SYS' },
];
/**
 * DIGICAMCCD — Skin 01 (C-100 Compact)
 * Production Y2K compact digital camera SkinAdapter bound strictly to SkinContext.
 * Zero direct getUserMedia calls, zero duplicated bridge logic, full D-pad/touch/keyboard parity.
 */
export class DigicamSkin01Adapter {
    manifest = SKIN01_MANIFEST;
    mountTarget;
    ctx = null;
    unsubs = [];
    domCleanups = [];
    clockInterval = null;
    recInterval = null;
    recStartedAtMs = 0;
    // Local presentation-only UI state (never authoritative camera state)
    hudLevel = 'full';
    galleryOpen = false;
    galleryItems = [];
    galleryCursorStack = [null];
    galleryNextCursor = null;
    gallerySelectedIndex = 0;
    thumbUrlById = new Map();
    activePlaybackUrl = null;
    activePlaybackMediaId = null;
    failedSaves = [];
    confirmDeleteId = null;
    devFocusIndex = 0;
    toastTimer = null;
    curtainTimer = null;
    // Two-stage shutter pointer state
    activeShutterPointerId = null;
    activeShutterGestureId = null;
    shutterHoldTimer = null;
    shutterHalfPressed = false;
    shutterCancelled = false;
    // Web Audio synthesizer for restrained Y2K shutter click & button tick
    audioCtx = null;
    // Key DOM refs
    rootEl;
    canvasEl;
    canvasCtx = null;
    curtainEl;
    overlaySvgEl;
    hudEl;
    hudTopLeftEl;
    hudTopRightEl;
    hudBotLeftEl;
    hudBotRightEl;
    histCanvasEl;
    countdownEl;
    toastEl;
    stateScreenEl;
    menuEl;
    galleryEl;
    ledEl;
    dialCapEl;
    zoomReadoutEl;
    shutterBtns = [];
    modeChips = new Map();
    playBtn;
    menuBtn;
    dispBtn;
    constructor(mountTarget) {
        this.mountTarget = mountTarget;
    }
    mount(ctx) {
        this.ctx = ctx;
        this.buildDom();
        this.bindControls();
        // Attach viewfinder canvas to shared Bridge 01.1 frame packets
        const detachVf = ctx.attachViewfinder({
            id: this.manifest.viewfinder.regionId,
            onFrame: (packet) => this.renderFramePacket(packet),
        });
        this.unsubs.push(detachVf);
        this.unsubs.push(ctx.subscribe((snap) => this.renderSnapshot(snap)), ctx.on('shutter:phase', ({ phase }) => {
            if (phase === 'acquiring') {
                this.triggerShutterCurtain();
                this.playTone('shutter');
            }
            else if (phase === 'failed') {
                this.showToast('SAVE FAILED — RETRY IN PLAY');
                this.playTone('error');
            }
        }), ctx.on('gallery:updated', () => {
            if (this.galleryOpen) {
                void this.refreshGalleryPage(false);
            }
        }), ctx.on('error', ({ message }) => {
            this.showToast(message.slice(0, 42));
        }));
        this.clockInterval = setInterval(() => {
            if (this.ctx)
                this.renderClock(this.ctx.getSnapshot());
        }, 1000);
        this.renderSnapshot(ctx.getSnapshot());
    }
    unmount() {
        this.clearShutterTimers();
        if (this.clockInterval)
            clearInterval(this.clockInterval);
        if (this.recInterval)
            clearInterval(this.recInterval);
        if (this.toastTimer)
            clearTimeout(this.toastTimer);
        if (this.curtainTimer)
            clearTimeout(this.curtainTimer);
        this.clockInterval = null;
        this.recInterval = null;
        this.toastTimer = null;
        this.curtainTimer = null;
        for (const fn of this.domCleanups)
            fn();
        this.domCleanups = [];
        for (const fn of this.unsubs)
            fn();
        this.unsubs = [];
        this.revokeAllLocalUrls();
        if (this.audioCtx) {
            void this.audioCtx.close().catch(() => { });
            this.audioCtx = null;
        }
        this.mountTarget.innerHTML = '';
        this.ctx = null;
    }
    buildDom() {
        this.mountTarget.innerHTML = `
      <div class="dc-camera" data-skin="skin01">
        <header class="dc-top-plate">
          <div class="dc-brand">
            <span class="dc-brand-name">DIGICAMCCD</span>
            <span class="dc-brand-model">C-100 DIGITAL</span>
          </div>
          <div class="dc-top-controls">
            <span class="dc-led" data-ref="led" data-state="off" title="Camera status"></span>
            <button type="button" class="dc-btn dc-btn-metal dc-btn-power" data-action="power" aria-label="Power">POWER</button>
            <button type="button" class="dc-btn dc-btn-metal" data-action="switch" aria-label="Switch Camera">LENS</button>
            <button type="button" class="dc-btn dc-btn-shutter" data-action="shutter" aria-label="Shutter">SHOT</button>
          </div>
        </header>

        <main class="dc-rear">
          <section class="dc-lcd-bezel" aria-label="Viewfinder LCD">
            <div class="dc-lcd" data-ref="lcd">
              <canvas class="dc-canvas" data-ref="canvas" width="640" height="480"></canvas>
              <svg class="dc-overlay-svg" data-ref="svg" viewBox="0 0 100 100" preserveAspectRatio="none"></svg>
              <div class="dc-hud" data-ref="hud" data-level="full">
                <div class="dc-hud-row">
                  <div class="dc-hud-group" data-ref="hud-tl"></div>
                  <div class="dc-hud-group" data-ref="hud-tr"></div>
                </div>
                <div class="dc-hud-row">
                  <div class="dc-hud-group" data-ref="hud-bl"></div>
                  <div class="dc-hud-group" data-ref="hud-br"></div>
                </div>
              </div>
              <canvas class="dc-histogram" data-ref="hist" width="84" height="36" hidden></canvas>
              <div class="dc-countdown" data-ref="countdown" hidden></div>
              <div class="dc-toast" data-ref="toast" hidden></div>
              <div class="dc-state-screen" data-ref="state-screen" hidden></div>
              <div class="dc-menu" data-ref="menu" hidden></div>
              <div class="dc-gallery" data-ref="gallery" hidden></div>
              <div class="dc-curtain" data-ref="curtain"></div>
            </div>
          </section>

          <aside class="dc-deck" aria-label="Camera Controls">
            <div class="dc-zoom-rocker" role="group" aria-label="Zoom">
              <button type="button" class="dc-zoom-btn" data-action="zoom-w" aria-label="Wide">W</button>
              <span class="dc-zoom-readout" data-ref="zoom-readout">1.0x</span>
              <button type="button" class="dc-zoom-btn" data-action="zoom-t" aria-label="Telephoto">T</button>
            </div>

            <div class="dc-dial-wrap">
              <button type="button" class="dc-dial" data-action="cycle-mode" aria-label="Mode Dial">
                <span class="dc-dial-cap" data-ref="dial-cap">AUTO</span>
              </button>
              <div class="dc-mode-grid" data-ref="mode-grid">
                ${SHOOTING_MODES.map((m) => `<button type="button" class="dc-mode-chip" data-mode="${m.id}">${m.short}</button>`).join('')}
              </div>
            </div>

            <div class="dc-fn-grid">
              <button type="button" class="dc-btn dc-fn-btn" data-action="play">PLAY</button>
              <button type="button" class="dc-btn dc-fn-btn" data-action="disp">DISP</button>
              <button type="button" class="dc-btn dc-fn-btn" data-action="menu">MENU</button>
              <button type="button" class="dc-btn dc-fn-btn" data-action="back">BACK</button>
            </div>

            <div class="dc-portrait-shutter-row">
              <div></div>
              <button type="button" class="dc-btn dc-btn-shutter" data-action="shutter" aria-label="Shutter">SHOT</button>
              <div></div>
            </div>

            <div class="dc-dpad-zone">
              <div class="dc-dpad" role="group" aria-label="Directional Pad">
                <button type="button" class="dc-dpad-dir dc-dpad-up" data-dpad="up" aria-label="Up">▲</button>
                <button type="button" class="dc-dpad-dir dc-dpad-down" data-dpad="down" aria-label="Down">▼</button>
                <button type="button" class="dc-dpad-dir dc-dpad-left" data-dpad="left" aria-label="Left">◀</button>
                <button type="button" class="dc-dpad-dir dc-dpad-right" data-dpad="right" aria-label="Right">▶</button>
                <button type="button" class="dc-dpad-ok" data-dpad="confirm" aria-label="OK">OK</button>
              </div>
            </div>
          </aside>
        </main>
      </div>
    `;
        this.rootEl = this.mountTarget.querySelector('.dc-camera');
        this.canvasEl = this.q('[data-ref="canvas"]');
        this.canvasCtx = this.canvasEl.getContext('2d');
        this.curtainEl = this.q('[data-ref="curtain"]');
        this.overlaySvgEl = this.q('[data-ref="svg"]');
        this.hudEl = this.q('[data-ref="hud"]');
        this.hudTopLeftEl = this.q('[data-ref="hud-tl"]');
        this.hudTopRightEl = this.q('[data-ref="hud-tr"]');
        this.hudBotLeftEl = this.q('[data-ref="hud-bl"]');
        this.hudBotRightEl = this.q('[data-ref="hud-br"]');
        this.histCanvasEl = this.q('[data-ref="hist"]');
        this.countdownEl = this.q('[data-ref="countdown"]');
        this.toastEl = this.q('[data-ref="toast"]');
        this.stateScreenEl = this.q('[data-ref="state-screen"]');
        this.menuEl = this.q('[data-ref="menu"]');
        this.galleryEl = this.q('[data-ref="gallery"]');
        this.ledEl = this.q('[data-ref="led"]');
        this.dialCapEl = this.q('[data-ref="dial-cap"]');
        this.zoomReadoutEl = this.q('[data-ref="zoom-readout"]');
        this.playBtn = this.q('[data-action="play"]');
        this.menuBtn = this.q('[data-action="menu"]');
        this.dispBtn = this.q('[data-action="disp"]');
        this.shutterBtns = Array.from(this.rootEl.querySelectorAll('[data-action="shutter"]'));
        this.modeChips.clear();
        for (const btn of Array.from(this.rootEl.querySelectorAll('[data-mode]'))) {
            const id = btn.dataset.mode;
            this.modeChips.set(id, btn);
        }
    }
    q(selector) {
        return this.rootEl.querySelector(selector);
    }
    listen(el, type, handler) {
        el.addEventListener(type, handler);
        this.domCleanups.push(() => el.removeEventListener(type, handler));
    }
    bindControls() {
        // Power & Lens Switch
        this.listen(this.q('[data-action="power"]'), 'click', () => void this.handlePowerToggle());
        this.listen(this.q('[data-action="switch"]'), 'click', () => void this.handleSwitchCamera());
        // Two-stage tactile shutter (supports tap, hold-to-focus, and safe pointercancel)
        for (const btn of this.shutterBtns) {
            this.listen(btn, 'pointerdown', (ev) => this.handleShutterDown(ev, btn));
            this.listen(btn, 'pointerup', (ev) => this.handleShutterUp(ev, btn));
            this.listen(btn, 'pointercancel', (ev) => this.handleShutterCancel(ev, btn));
            this.listen(btn, 'lostpointercapture', () => this.cancelActiveShutterIfPending(btn));
        }
        // Zoom W / T Rocker
        this.listen(this.q('[data-action="zoom-w"]'), 'click', () => void this.handleZoomStep(-1));
        this.listen(this.q('[data-action="zoom-t"]'), 'click', () => void this.handleZoomStep(1));
        // Mode Dial + Chips
        this.listen(this.q('[data-action="cycle-mode"]'), 'click', () => void this.handleCycleMode());
        for (const [modeId, chip] of this.modeChips.entries()) {
            this.listen(chip, 'click', () => void this.selectMode(modeId));
        }
        // Function buttons
        this.listen(this.playBtn, 'click', () => void this.handlePlayToggle());
        this.listen(this.dispBtn, 'click', () => this.handleDispCycle());
        this.listen(this.menuBtn, 'click', () => void this.handleMenuToggle());
        this.listen(this.q('[data-action="back"]'), 'click', () => void this.handleBack());
        // D-Pad + OK
        for (const btn of Array.from(this.rootEl.querySelectorAll('[data-dpad]'))) {
            const dir = btn.dataset.dpad;
            this.listen(btn, 'click', () => void this.handleDpad(dir));
        }
        // Touch-to-focus on live LCD canvas
        this.listen(this.canvasEl, 'pointerdown', (ev) => {
            const pe = ev;
            if (!this.ctx || this.galleryOpen)
                return;
            const snap = this.ctx.getSnapshot();
            if (snap.menu.open || !snap.session.operationalReady)
                return;
            const rect = this.canvasEl.getBoundingClientRect();
            if (rect.width <= 0 || rect.height <= 0)
                return;
            const x = Math.max(0, Math.min(1, (pe.clientX - rect.left) / rect.width));
            const y = Math.max(0, Math.min(1, (pe.clientY - rect.top) / rect.height));
            this.playTone('click');
            void this.ctx.dispatch({ type: 'touchFocus', x, y }).catch(() => { });
        });
        // Keyboard parity
        if (typeof window !== 'undefined') {
            this.listen(window, 'keydown', (ev) => this.handleKeyDown(ev));
        }
    }
    handleKeyDown(ev) {
        if (!this.ctx)
            return;
        if (ev.target instanceof HTMLInputElement || ev.target instanceof HTMLTextAreaElement)
            return;
        const key = ev.key;
        if (key === 'ArrowUp') {
            ev.preventDefault();
            void this.handleDpad('up');
        }
        else if (key === 'ArrowDown') {
            ev.preventDefault();
            void this.handleDpad('down');
        }
        else if (key === 'ArrowLeft') {
            ev.preventDefault();
            void this.handleDpad('left');
        }
        else if (key === 'ArrowRight') {
            ev.preventDefault();
            void this.handleDpad('right');
        }
        else if (key === 'Enter') {
            ev.preventDefault();
            const snap = this.ctx.getSnapshot();
            if (snap.menu.open || this.galleryOpen)
                void this.handleDpad('confirm');
            else
                void this.fireImmediateShutter();
        }
        else if (key === ' ') {
            ev.preventDefault();
            void this.fireImmediateShutter();
        }
        else if (key === 'Escape' || key === 'Backspace') {
            ev.preventDefault();
            void this.handleBack();
        }
        else if (key === 'm' || key === 'M') {
            ev.preventDefault();
            void this.handleMenuToggle();
        }
        else if (key === 'p' || key === 'P') {
            ev.preventDefault();
            void this.handlePlayToggle();
        }
        else if (key === 'd' || key === 'D') {
            ev.preventDefault();
            this.handleDispCycle();
        }
        else if (key === '+' || key === '=') {
            ev.preventDefault();
            void this.handleZoomStep(1);
        }
        else if (key === '-' || key === '_') {
            ev.preventDefault();
            void this.handleZoomStep(-1);
        }
        else if (key === 'c' || key === 'C') {
            ev.preventDefault();
            void this.handleSwitchCamera();
        }
    }
    // ---- Semantic Action Handlers (Strictly via SkinContext) ----
    async handlePowerToggle() {
        if (!this.ctx)
            return;
        this.playTone('click');
        const snap = this.ctx.getSnapshot();
        if (snap.session.lifecycleState === 'running' || snap.session.streamHealth === 'starting') {
            await this.ctx.dispatch({ type: 'closeCamera' }).catch(() => { });
        }
        else {
            await this.ctx
                .dispatch({ type: 'openCamera', options: { facingMode: 'environment' } })
                .catch(() => { });
        }
    }
    async handleSwitchCamera() {
        if (!this.ctx)
            return;
        this.playTone('click');
        const snap = this.ctx.getSnapshot();
        const currentFacing = snap.session.activeDevice?.facingMode;
        const nextFacing = currentFacing === 'user' ? 'environment' : 'user';
        await this.ctx
            .dispatch({ type: 'switchCamera', options: { facingMode: nextFacing } })
            .catch(() => { });
    }
    handleShutterDown(ev, btn) {
        if (!this.ctx)
            return;
        if (this.activeShutterPointerId !== null)
            return;
        ev.preventDefault();
        try {
            btn.setPointerCapture?.(ev.pointerId);
        }
        catch { /* jsdom/node safe */ }
        this.activeShutterPointerId = ev.pointerId;
        this.shutterCancelled = false;
        this.shutterHalfPressed = false;
        btn.classList.add('is-half');
        const snap = this.ctx.getSnapshot();
        if (snap.shootingMode.activeMode === 'video' || snap.shutter.timerActive || snap.shutter.burstActive) {
            return;
        }
        const gid = this.ctx.allocateGestureId();
        this.activeShutterGestureId = gid;
        // Optional long-press (>= 260ms) triggers real half-press AF
        this.shutterHoldTimer = setTimeout(() => {
            if (!this.ctx || this.shutterCancelled || this.activeShutterGestureId !== gid)
                return;
            this.shutterHalfPressed = true;
            void this.ctx.dispatch({ type: 'prepareFocus', gestureId: gid }).catch(() => { });
        }, 260);
    }
    handleShutterUp(ev, btn) {
        if (this.activeShutterPointerId !== ev.pointerId)
            return;
        const gid = this.activeShutterGestureId;
        const wasCancelled = this.shutterCancelled;
        this.clearShutterTimers();
        this.activeShutterPointerId = null;
        this.activeShutterGestureId = null;
        btn.classList.remove('is-half');
        btn.classList.add('is-pressed');
        setTimeout(() => btn.classList.remove('is-pressed'), 110);
        if (wasCancelled || !this.ctx)
            return;
        void this.fireImmediateShutter(gid ?? undefined);
    }
    handleShutterCancel(ev, btn) {
        if (this.activeShutterPointerId !== ev.pointerId)
            return;
        this.cancelActiveShutterIfPending(btn);
    }
    cancelActiveShutterIfPending(btn) {
        if (this.activeShutterPointerId === null)
            return;
        const gid = this.activeShutterGestureId;
        this.shutterCancelled = true;
        this.clearShutterTimers();
        this.activeShutterPointerId = null;
        this.activeShutterGestureId = null;
        btn.classList.remove('is-half', 'is-pressed');
        if (this.ctx && (this.shutterHalfPressed || gid !== null)) {
            void this.ctx.dispatch({ type: 'cancelShutter', gestureId: gid ?? undefined }).catch(() => { });
        }
        this.shutterHalfPressed = false;
    }
    clearShutterTimers() {
        if (this.shutterHoldTimer) {
            clearTimeout(this.shutterHoldTimer);
            this.shutterHoldTimer = null;
        }
    }
    async fireImmediateShutter(gestureId) {
        if (!this.ctx)
            return;
        const snap = this.ctx.getSnapshot();
        // Pressing shutter exits gallery or menu just like a real compact camera
        if (this.galleryOpen) {
            await this.closeGallery();
            return;
        }
        if (snap.menu.open) {
            await this.ctx.dispatch({ type: 'closeMenu' });
            return;
        }
        if (snap.shutter.timerActive) {
            await this.ctx.dispatch({ type: 'cancelTimer' });
            return;
        }
        if (snap.shutter.burstActive) {
            await this.ctx.dispatch({ type: 'stopBurst' });
            return;
        }
        if (snap.shootingMode.activeMode === 'video' || snap.shutter.isRecording) {
            if (snap.shutter.isRecording) {
                this.stopRecClock();
                await this.ctx.dispatch({ type: 'stopVideo' }).catch(() => { });
            }
            else {
                try {
                    await this.ctx.dispatch({ type: 'startVideo' });
                    this.startRecClock();
                }
                catch {
                    // Error event already surfaces toast
                }
            }
            return;
        }
        // Check timer/burst menu settings
        const timerItem = snap.menu.items.find((i) => i.id === 'timer.seconds');
        const timerSec = typeof timerItem?.value === 'number' ? timerItem.value : 0;
        const burstItem = snap.menu.items.find((i) => i.id === 'burst.count');
        const burstCount = typeof burstItem?.value === 'number' ? burstItem.value : 1;
        if (timerSec > 0) {
            await this.ctx.dispatch({ type: 'startTimer', seconds: timerSec }).catch(() => { });
            return;
        }
        if (burstCount > 1) {
            await this.ctx.dispatch({ type: 'startBurst', count: burstCount, intervalMs: 250 }).catch(() => { });
            return;
        }
        const gid = gestureId ?? this.ctx.allocateGestureId();
        const res = await this.ctx
            .dispatch({ type: 'capturePhoto', gestureId: gid })
            .catch(() => null);
        if (res && !res.persisted) {
            this.showToast('STORAGE FULL — SAVED TO RECOVERY');
        }
    }
    async handleZoomStep(direction) {
        if (!this.ctx)
            return;
        this.playTone('click');
        const snap = this.ctx.getSnapshot();
        // Separate playback magnification when viewing a photo
        if (this.galleryOpen && snap.gallery.playback.active) {
            const nextZoom = Math.max(1, Math.min(4, Number((snap.gallery.playback.zoom + direction * 0.5).toFixed(2))));
            await this.ctx.dispatch({
                type: 'playbackZoom',
                zoom: nextZoom,
                panX: nextZoom === 1 ? 0 : snap.gallery.playback.panX,
                panY: nextZoom === 1 ? 0 : snap.gallery.playback.panY,
            });
            return;
        }
        if (snap.exposureLens.zoom.supported) {
            await this.ctx.dispatch({ type: 'stepLensControl', key: 'zoom', direction }).catch(() => { });
        }
        else {
            const current = snap.exposureLens.digitalZoom;
            const next = Math.max(1, Math.min(4, Number((current + direction * 0.25).toFixed(2))));
            await this.ctx.dispatch({ type: 'setDigitalZoom', zoom: next }).catch(() => { });
        }
    }
    async handleCycleMode() {
        if (!this.ctx)
            return;
        const current = this.ctx.getSnapshot().shootingMode.activeMode;
        const idx = SHOOTING_MODES.findIndex((m) => m.id === current);
        const next = SHOOTING_MODES[(idx + 1) % SHOOTING_MODES.length];
        await this.selectMode(next.id);
    }
    async selectMode(mode) {
        if (!this.ctx)
            return;
        this.playTone('click');
        await this.ctx.dispatch({ type: 'setShootingMode', mode }).catch(() => { });
    }
    handleDispCycle() {
        this.playTone('click');
        this.hudLevel = this.hudLevel === 'full' ? 'minimal' : this.hudLevel === 'minimal' ? 'off' : 'full';
        if (this.ctx)
            this.renderSnapshot(this.ctx.getSnapshot());
    }
    async handleMenuToggle() {
        if (!this.ctx)
            return;
        this.playTone('click');
        if (this.galleryOpen)
            await this.closeGallery();
        const snap = this.ctx.getSnapshot();
        if (snap.menu.open) {
            await this.ctx.dispatch({ type: 'closeMenu' });
        }
        else {
            await this.ctx.dispatch({ type: 'openMenu' });
        }
    }
    async handlePlayToggle() {
        if (!this.ctx)
            return;
        this.playTone('click');
        const snap = this.ctx.getSnapshot();
        if (snap.menu.open) {
            await this.ctx.dispatch({ type: 'closeMenu' });
        }
        if (this.galleryOpen) {
            await this.closeGallery();
        }
        else {
            this.galleryOpen = true;
            this.confirmDeleteId = null;
            this.galleryCursorStack = [null];
            await this.refreshGalleryPage(true);
            this.renderSnapshot(this.ctx.getSnapshot());
        }
    }
    async closeGallery() {
        if (!this.ctx)
            return;
        this.galleryOpen = false;
        this.confirmDeleteId = null;
        if (this.ctx.getSnapshot().gallery.playback.active) {
            await this.ctx.dispatch({ type: 'closePlayback' });
        }
        this.revokeActivePlaybackUrl();
        this.renderSnapshot(this.ctx.getSnapshot());
    }
    async handleBack() {
        if (!this.ctx)
            return;
        this.playTone('click');
        const snap = this.ctx.getSnapshot();
        if (this.confirmDeleteId) {
            this.confirmDeleteId = null;
            this.renderGallery(snap);
            return;
        }
        if (this.galleryOpen) {
            if (snap.gallery.playback.active) {
                await this.ctx.dispatch({ type: 'closePlayback' });
                this.revokeActivePlaybackUrl();
                this.renderSnapshot(this.ctx.getSnapshot());
            }
            else {
                await this.closeGallery();
            }
            return;
        }
        if (snap.menu.open) {
            await this.ctx.dispatch({ type: 'closeMenu' });
            return;
        }
        if (snap.shutter.timerActive) {
            await this.ctx.dispatch({ type: 'cancelTimer' });
        }
        else if (snap.shutter.burstActive) {
            await this.ctx.dispatch({ type: 'stopBurst' });
        }
    }
    async handleDpad(dir) {
        if (!this.ctx)
            return;
        this.playTone('click');
        const snap = this.ctx.getSnapshot();
        // 1. Delete confirmation prompt
        if (this.confirmDeleteId) {
            if (dir === 'confirm') {
                const id = this.confirmDeleteId;
                this.confirmDeleteId = null;
                await this.ctx.dispatch({ type: 'deleteMedia', mediaId: id });
                this.revokeActivePlaybackUrl();
                await this.refreshGalleryPage(false);
                this.renderSnapshot(this.ctx.getSnapshot());
            }
            else if (dir === 'back') {
                this.confirmDeleteId = null;
                this.renderGallery(snap);
            }
            return;
        }
        // 2. Authentic Menu Navigation
        if (snap.menu.open) {
            if (snap.menu.activeCategory === 'processing') {
                await this.handleDevMenuDpad(dir, snap);
                return;
            }
            await this.ctx.dispatch({ type: 'menuNavigate', direction: dir });
            return;
        }
        // 3. Gallery & Playback Navigation
        if (this.galleryOpen) {
            if (snap.gallery.playback.active) {
                if (snap.gallery.playback.zoom > 1 && (dir === 'left' || dir === 'right' || dir === 'up' || dir === 'down')) {
                    const step = 0.2;
                    const panX = dir === 'left' ? snap.gallery.playback.panX + step : dir === 'right' ? snap.gallery.playback.panX - step : snap.gallery.playback.panX;
                    const panY = dir === 'up' ? snap.gallery.playback.panY + step : dir === 'down' ? snap.gallery.playback.panY - step : snap.gallery.playback.panY;
                    await this.ctx.dispatch({
                        type: 'playbackZoom',
                        zoom: snap.gallery.playback.zoom,
                        panX: Math.max(-1, Math.min(1, panX)),
                        panY: Math.max(-1, Math.min(1, panY)),
                    });
                    return;
                }
                if (dir === 'left') {
                    await this.ctx.dispatch({ type: 'playbackStep', direction: -1 });
                    await this.syncPlaybackMediaUrl();
                }
                else if (dir === 'right') {
                    await this.ctx.dispatch({ type: 'playbackStep', direction: 1 });
                    await this.syncPlaybackMediaUrl();
                }
                else if (dir === 'back') {
                    await this.handleBack();
                }
                return;
            }
            // Grid navigation
            const len = this.galleryItems.length;
            if (len === 0)
                return;
            if (dir === 'right')
                this.gallerySelectedIndex = Math.min(len - 1, this.gallerySelectedIndex + 1);
            else if (dir === 'left')
                this.gallerySelectedIndex = Math.max(0, this.gallerySelectedIndex - 1);
            else if (dir === 'down')
                this.gallerySelectedIndex = Math.min(len - 1, this.gallerySelectedIndex + 3);
            else if (dir === 'up')
                this.gallerySelectedIndex = Math.max(0, this.gallerySelectedIndex - 3);
            else if (dir === 'confirm') {
                const chosen = this.galleryItems[this.gallerySelectedIndex];
                if (chosen)
                    await this.openMediaPlayback(chosen.id);
                return;
            }
            this.renderGallery(snap);
            return;
        }
        // 4. Shooting Mode D-pad Quick Shortcuts (classic compact digicam)
        if (dir === 'up') {
            this.handleDispCycle();
        }
        else if (dir === 'right') {
            // Quick flash/torch cycle
            if (snap.exposureLens.torch.supported) {
                const next = !snap.exposureLens.torch.applied;
                await this.ctx.dispatch({ type: 'setLensControl', patch: { torch: next } }).catch(() => { });
            }
            else {
                this.showToast('FLASH / TORCH N/A');
            }
        }
        else if (dir === 'left') {
            // Quick macro toggle
            const next = snap.shootingMode.activeMode === 'macro' ? 'auto' : 'macro';
            await this.selectMode(next);
        }
        else if (dir === 'down') {
            // Quick EV bias step or timer menu shortcut
            if (snap.exposureLens.exposureCompensation.supported) {
                await this.ctx.dispatch({ type: 'stepLensControl', key: 'exposureCompensation', direction: 1 }).catch(() => { });
            }
            else {
                await this.ctx.dispatch({ type: 'openMenu', category: 'timer' });
            }
        }
        else if (dir === 'confirm') {
            await this.ctx.dispatch({ type: 'openMenu', category: 'profile' });
        }
    }
    async handleDevMenuDpad(dir, snap) {
        if (!this.ctx)
            return;
        const params = snap.development.parameters;
        if (params.length === 0)
            return;
        if (dir === 'up') {
            this.devFocusIndex = (this.devFocusIndex - 1 + params.length) % params.length;
            this.renderMenu(snap);
        }
        else if (dir === 'down') {
            this.devFocusIndex = (this.devFocusIndex + 1) % params.length;
            this.renderMenu(snap);
        }
        else if (dir === 'left' || dir === 'right') {
            const p = params[this.devFocusIndex];
            const cur = this.readDevParamValue(snap.development.config, p.key, p.defaultValue);
            const next = Math.max(p.min, Math.min(p.max, Number((cur + (dir === 'right' ? p.step : -p.step)).toFixed(3))));
            await this.ctx.dispatch({ type: 'setDevelopmentParam', key: p.key, value: next });
        }
        else if (dir === 'confirm') {
            const p = params[this.devFocusIndex];
            await this.ctx.dispatch({ type: 'resetDevelopmentParam', key: p.key });
        }
        else if (dir === 'back') {
            await this.ctx.dispatch({ type: 'closeMenu' });
        }
    }
    // ---- Viewfinder Rendering ----
    renderFramePacket(packet) {
        if (!this.canvasCtx)
            return;
        if (this.canvasEl.width !== packet.width || this.canvasEl.height !== packet.height) {
            this.canvasEl.width = packet.width;
            this.canvasEl.height = packet.height;
        }
        if (typeof ImageData !== 'undefined') {
            const imgData = new ImageData(new Uint8ClampedArray(packet.rgba), packet.width, packet.height);
            this.canvasCtx.putImageData(imgData, 0, 0);
        }
        if (packet.histogram) {
            this.renderHistogram(packet.histogram);
        }
    }
    renderHistogram(bins) {
        const ctx = this.histCanvasEl.getContext('2d');
        if (!ctx)
            return;
        const w = this.histCanvasEl.width;
        const h = this.histCanvasEl.height;
        ctx.clearRect(0, 0, w, h);
        let maxVal = 1;
        for (let i = 0; i < bins.length; i++) {
            if ((bins[i] ?? 0) > maxVal)
                maxVal = bins[i];
        }
        ctx.fillStyle = 'rgba(235, 242, 250, 0.85)';
        const barW = w / Math.max(1, bins.length);
        for (let i = 0; i < bins.length; i++) {
            const norm = (bins[i] ?? 0) / maxVal;
            const barH = Math.max(1, Math.round(norm * (h - 4)));
            ctx.fillRect(Math.floor(i * barW), h - barH - 1, Math.max(1, Math.ceil(barW)), barH);
        }
    }
    // ---- Snapshot Rendering ----
    renderSnapshot(snap) {
        // 1. Physical LED
        const ledState = snap.shutter.isRecording
            ? 'rec'
            : snap.shutter.isBusy
                ? 'busy'
                : snap.session.streamHealth === 'error'
                    ? 'error'
                    : snap.session.operationalReady
                        ? 'live'
                        : 'off';
        this.ledEl.dataset.state = ledState;
        // 2. Shutter button rec state
        for (const btn of this.shutterBtns) {
            btn.dataset.rec = String(snap.shootingMode.activeMode === 'video' || snap.shutter.isRecording);
            btn.textContent = snap.shutter.isRecording ? 'STOP' : snap.shootingMode.activeMode === 'video' ? 'REC' : 'SHOT';
        }
        // 3. Mode dial & chips
        const activeModeObj = SHOOTING_MODES.find((m) => m.id === snap.shootingMode.activeMode);
        this.dialCapEl.textContent = activeModeObj?.short ?? 'AUTO';
        for (const [id, chip] of this.modeChips.entries()) {
            chip.classList.toggle('is-active', id === snap.shootingMode.activeMode);
        }
        // 4. Function button highlights
        this.playBtn.classList.toggle('is-active', this.galleryOpen);
        this.menuBtn.classList.toggle('is-active', snap.menu.open);
        this.dispBtn.classList.toggle('is-active', this.hudLevel !== 'off');
        // 5. Zoom readout (honest OPT vs DIG vs PLAY)
        if (this.galleryOpen && snap.gallery.playback.active) {
            this.zoomReadoutEl.textContent = `MAG ${snap.gallery.playback.zoom.toFixed(1)}x`;
        }
        else if (snap.exposureLens.zoom.supported && typeof snap.exposureLens.zoom.applied === 'number') {
            this.zoomReadoutEl.textContent = `OPT ${snap.exposureLens.zoom.applied.toFixed(1)}x`;
        }
        else {
            this.zoomReadoutEl.textContent = `DIG ${snap.exposureLens.digitalZoom.toFixed(1)}x`;
        }
        // 6. Countdown overlay
        if (snap.shutter.timerActive && snap.shutter.timerRemainingMs > 0) {
            this.countdownEl.hidden = false;
            this.countdownEl.textContent = String(Math.ceil(snap.shutter.timerRemainingMs / 1000));
        }
        else {
            this.countdownEl.hidden = true;
        }
        // 7. HUD, AF brackets, Grid, Horizon, Histogram
        this.hudEl.dataset.level = this.hudLevel;
        this.histCanvasEl.hidden = !snap.viewfinder.showHistogram || this.hudLevel === 'off' || snap.menu.open || this.galleryOpen;
        this.renderHud(snap);
        this.renderOverlaySvg(snap);
        // 8. State / Permission / Standby screen
        this.renderStateScreen(snap);
        // 9. Menu & Gallery overlays
        this.menuEl.hidden = !snap.menu.open;
        if (snap.menu.open)
            this.renderMenu(snap);
        this.galleryEl.hidden = !this.galleryOpen;
        if (this.galleryOpen)
            this.renderGallery(snap);
    }
    renderHud(snap) {
        const modeShort = SHOOTING_MODES.find((m) => m.id === snap.shootingMode.activeMode)?.short ?? 'AUTO';
        const resLabel = `${snap.resolutionFormat.outputResolution.preset.toUpperCase()} ${snap.resolutionFormat.outputResolution.aspectRatio}`;
        const ev = snap.exposureLens.exposureCompensation.applied;
        const evText = typeof ev === 'number' ? `EV ${ev >= 0 ? '+' : ''}${ev.toFixed(1)}` : 'EV 0.0';
        const zoomLabel = snap.exposureLens.zoom.supported && typeof snap.exposureLens.zoom.applied === 'number'
            ? `OPT ${snap.exposureLens.zoom.applied.toFixed(1)}x`
            : snap.exposureLens.digitalZoom > 1
                ? `DIG ${snap.exposureLens.digitalZoom.toFixed(1)}x`
                : '';
        const tlPills = [
            `<span class="dc-pill dc-pill-mode">${modeShort}</span>`,
            `<span class="dc-pill">${resLabel}</span>`,
            `<span class="dc-pill">${snap.development.activeProfileId.replace('ccd-', '').toUpperCase()}</span>`,
        ];
        if (snap.viewfinder.previewMode === 'ccd-approx') {
            tlPills.push(`<span class="dc-pill dc-pill-warn">CCD APPROX</span>`);
        }
        if (snap.shutter.isRecording) {
            const elapsedSec = Math.max(0, Math.floor((Date.now() - this.recStartedAtMs) / 1000));
            const mm = String(Math.floor(elapsedSec / 60)).padStart(2, '0');
            const ss = String(elapsedSec % 60).padStart(2, '0');
            tlPills.push(`<span class="dc-pill dc-pill-rec">● REC ${mm}:${ss}</span>`);
        }
        const storageTag = snap.gallery.storageDurability === 'durable-indexeddb' ? 'SD' : 'RAM';
        const trPills = [
            `<span class="dc-pill">${storageTag} ${snap.gallery.totalCount}</span>`,
        ];
        if (snap.gallery.unsavedFallbackCount > 0) {
            trPills.push(`<span class="dc-pill dc-pill-warn">!${snap.gallery.unsavedFallbackCount}</span>`);
        }
        if (snap.session.streamHealth === 'muted') {
            trPills.push(`<span class="dc-pill dc-pill-warn">MUTED</span>`);
        }
        const afTag = snap.focus.hardwareFocusLockConfirmed
            ? `<span class="dc-pill dc-pill-ok">AF-HW</span>`
            : snap.focus.analysisState === 'stable'
                ? `<span class="dc-pill dc-pill-ok">AF-EST</span>`
                : `<span class="dc-pill">AF ${snap.focus.mode.toUpperCase()}</span>`;
        const blPills = this.hudLevel === 'minimal'
            ? [afTag]
            : [
                afTag,
                `<span class="dc-pill">${evText}</span>`,
                ...(zoomLabel ? [`<span class="dc-pill">${zoomLabel}</span>`] : []),
                `<span class="dc-pill">${snap.resolutionFormat.stillFormat.toUpperCase()}</span>`,
            ];
        this.hudTopLeftEl.innerHTML = tlPills.join('');
        this.hudTopRightEl.innerHTML = trPills.join('');
        this.hudBotLeftEl.innerHTML = blPills.join('');
        this.renderClock(snap);
    }
    renderClock(snap) {
        const now = new Date();
        const hh = String(now.getHours()).padStart(2, '0');
        const mm = String(now.getMinutes()).padStart(2, '0');
        const phase = snap.shutter.capturePhase !== 'idle' ? `<span class="dc-pill dc-pill-warn">${snap.shutter.capturePhase.toUpperCase()}</span>` : '';
        this.hudBotRightEl.innerHTML = `${phase}<span class="dc-pill">${hh}:${mm}</span>`;
    }
    renderOverlaySvg(snap) {
        if (this.hudLevel === 'off' || snap.menu.open || this.galleryOpen) {
            this.overlaySvgEl.innerHTML = '';
            return;
        }
        const parts = [];
        // Framing grid
        if (snap.viewfinder.gridMode === 'rule-of-thirds') {
            parts.push(`<line x1="33.33" y1="0" x2="33.33" y2="100" stroke="rgba(255,255,255,0.3)" stroke-width="0.35"/>`, `<line x1="66.66" y1="0" x2="66.66" y2="100" stroke="rgba(255,255,255,0.3)" stroke-width="0.35"/>`, `<line x1="0" y1="33.33" x2="100" y2="33.33" stroke="rgba(255,255,255,0.3)" stroke-width="0.35"/>`, `<line x1="0" y1="66.66" x2="100" y2="66.66" stroke="rgba(255,255,255,0.3)" stroke-width="0.35"/>`);
        }
        else if (snap.viewfinder.gridMode === 'golden') {
            parts.push(`<line x1="38.2" y1="0" x2="38.2" y2="100" stroke="rgba(255,255,255,0.3)" stroke-width="0.35"/>`, `<line x1="61.8" y1="0" x2="61.8" y2="100" stroke="rgba(255,255,255,0.3)" stroke-width="0.35"/>`, `<line x1="0" y1="38.2" x2="100" y2="38.2" stroke="rgba(255,255,255,0.3)" stroke-width="0.35"/>`, `<line x1="0" y1="61.8" x2="100" y2="61.8" stroke="rgba(255,255,255,0.3)" stroke-width="0.35"/>`);
        }
        else if (snap.viewfinder.gridMode === 'crosshair') {
            parts.push(`<line x1="50" y1="42" x2="50" y2="58" stroke="rgba(255,255,255,0.55)" stroke-width="0.45"/>`, `<line x1="42" y1="50" x2="58" y2="50" stroke="rgba(255,255,255,0.55)" stroke-width="0.45"/>`);
        }
        // Sensor-supported horizon indicator
        if (snap.viewfinder.showHorizon && snap.sensor.availability.deviceOrientation) {
            const roll = Math.max(-45, Math.min(45, snap.sensor.horizonRollDeg));
            const level = Math.abs(roll) < 1.5;
            const stroke = level ? '#46df6c' : '#e5b82e';
            parts.push(`<g transform="rotate(${roll.toFixed(1)} 50 50)">`, `<line x1="36" y1="50" x2="45" y2="50" stroke="${stroke}" stroke-width="0.6"/>`, `<line x1="55" y1="50" x2="64" y2="50" stroke="${stroke}" stroke-width="0.6"/>`, `</g>`);
        }
        // Authentic Y2K multi-zone corner AF brackets from real bridge data
        const confirmedOrStable = snap.focus.hardwareFocusLockConfirmed || snap.focus.analysisState === 'stable';
        for (const b of snap.viewfinder.focusBrackets) {
            const x = b.x * 100;
            const y = b.y * 100;
            const w = b.width * 100;
            const h = b.height * 100;
            const c = Math.min(w, h) * 0.28;
            const color = b.active && confirmedOrStable
                ? '#46df6c'
                : b.active
                    ? '#f0b429'
                    : 'rgba(255,255,255,0.45)';
            const sw = b.active ? '0.85' : '0.45';
            parts.push(`<path d="M${x},${y + c} L${x},${y} L${x + c},${y} M${x + w - c},${y} L${x + w},${y} L${x + w},${y + c} M${x},${y + h - c} L${x},${y + h} L${x + c},${y + h} M${x + w - c},${y + h} L${x + w},${y + h} L${x + w},${y + h - c}" fill="none" stroke="${color}" stroke-width="${sw}"/>`);
        }
        this.overlaySvgEl.innerHTML = parts.join('');
    }
    renderStateScreen(snap) {
        if (this.galleryOpen || snap.menu.open) {
            this.stateScreenEl.hidden = true;
            return;
        }
        if (snap.session.operationalReady && snap.session.streamHealth === 'live') {
            this.stateScreenEl.hidden = true;
            return;
        }
        const isSecure = typeof window === 'undefined' || window.isSecureContext !== false;
        if (!isSecure) {
            this.stateScreenEl.hidden = false;
            this.stateScreenEl.innerHTML = `
        <div class="dc-state-title">HTTPS REQUIRED</div>
        <div class="dc-state-sub">Browser camera access requires HTTPS or localhost.</div>
      `;
            return;
        }
        if (snap.session.lastError) {
            const code = snap.session.lastError.code;
            const title = code === 'PERMISSION_DENIED'
                ? 'CAMERA ACCESS DENIED'
                : code === 'DEVICE_NOT_FOUND'
                    ? 'NO CAMERA DETECTED'
                    : 'CAMERA UNAVAILABLE';
            this.stateScreenEl.hidden = false;
            this.stateScreenEl.innerHTML = `
        <div class="dc-state-title">${title}</div>
        <div class="dc-state-sub">${this.escapeHtml(snap.session.lastError.message)}</div>
        <div class="dc-state-actions">
          <button type="button" class="dc-lcd-btn is-accent" data-state-action="retry">RETRY</button>
          <button type="button" class="dc-lcd-btn" data-state-action="play">PLAYBACK</button>
        </div>
      `;
            this.stateScreenEl.querySelector('[data-state-action="retry"]')?.addEventListener('click', () => {
                void this.ctx?.dispatch({ type: 'openCamera', options: { facingMode: 'environment' } }).catch(() => { });
            });
            this.stateScreenEl.querySelector('[data-state-action="play"]')?.addEventListener('click', () => {
                void this.handlePlayToggle();
            });
            return;
        }
        if (snap.session.streamHealth === 'muted') {
            this.stateScreenEl.hidden = false;
            this.stateScreenEl.innerHTML = `
        <div class="dc-state-title">STREAM MUTED</div>
        <div class="dc-state-sub">Waiting for camera hardware to resume.</div>
      `;
            return;
        }
        if (snap.session.streamHealth === 'starting') {
            this.stateScreenEl.hidden = false;
            this.stateScreenEl.innerHTML = `<div class="dc-state-title">LENS EXTENDING...</div>`;
            return;
        }
        // Standby / powered off
        this.stateScreenEl.hidden = false;
        this.stateScreenEl.innerHTML = `
      <div class="dc-state-title">DIGICAMCCD C-100</div>
      <div class="dc-state-sub">Press POWER to extend lens.</div>
      <div class="dc-state-actions">
        <button type="button" class="dc-lcd-btn is-accent" data-state-action="power-on">POWER ON</button>
        <button type="button" class="dc-lcd-btn" data-state-action="play">PLAY (${snap.gallery.totalCount})</button>
      </div>
    `;
        this.stateScreenEl.querySelector('[data-state-action="power-on"]')?.addEventListener('click', () => {
            void this.handlePowerToggle();
        });
        this.stateScreenEl.querySelector('[data-state-action="play"]')?.addEventListener('click', () => {
            void this.handlePlayToggle();
        });
    }
    // ---- Authentic Digicam LCD Menu ----
    renderMenu(snap) {
        const activeCat = snap.menu.activeCategory;
        const tabsHtml = MENU_TABS.map((t) => `<button type="button" class="dc-menu-tab ${t.id === activeCat ? 'is-active' : ''}" data-menu-tab="${t.id}">${t.label}</button>`).join('');
        let rowsHtml = '';
        if (activeCat === 'processing') {
            const params = snap.development.parameters;
            if (this.devFocusIndex >= params.length)
                this.devFocusIndex = 0;
            rowsHtml = params
                .map((p, idx) => {
                const val = this.readDevParamValue(snap.development.config, p.key, p.defaultValue);
                const focused = idx === this.devFocusIndex;
                return `
            <div class="dc-menu-row ${focused ? 'is-focused' : ''}" data-dev-idx="${idx}" data-dev-key="${p.key}">
              <span>${this.escapeHtml(p.label)}</span>
              <span class="dc-menu-val">
                <button type="button" class="dc-lcd-btn" data-dev-step="-1" data-dev-key="${p.key}">-</button>
                <span>${val.toFixed(2)}${p.unit ?? ''}</span>
                <button type="button" class="dc-lcd-btn" data-dev-step="1" data-dev-key="${p.key}">+</button>
              </span>
            </div>
          `;
            })
                .join('');
        }
        else {
            rowsHtml = snap.menu.items
                .map((item, idx) => {
                const focused = idx === snap.menu.focusedIndex;
                const valLabel = this.formatMenuValue(item);
                const reason = !item.enabled && item.availabilityReason ? ` (${item.availabilityReason})` : '';
                return `
            <div class="dc-menu-row ${focused ? 'is-focused' : ''} ${!item.enabled ? 'is-disabled' : ''}" data-menu-item="${item.id}" data-menu-idx="${idx}">
              <span>${this.escapeHtml(item.label)}${this.escapeHtml(reason)}</span>
              <span class="dc-menu-val">${this.escapeHtml(valLabel)}</span>
            </div>
          `;
            })
                .join('');
        }
        this.menuEl.innerHTML = `
      <div class="dc-menu-tabs">${tabsHtml}</div>
      <div class="dc-menu-list">${rowsHtml}</div>
      <div class="dc-menu-footer">
        <span>▲▼ SELECT  ◀▶ ADJUST</span>
        <span>OK SET  BACK EXIT</span>
      </div>
    `;
        // Bind tab clicks
        for (const tab of Array.from(this.menuEl.querySelectorAll('[data-menu-tab]'))) {
            tab.addEventListener('click', () => {
                this.playTone('click');
                void this.ctx?.dispatch({ type: 'openMenu', category: tab.dataset.menuTab });
            });
        }
        if (activeCat === 'processing') {
            for (const btn of Array.from(this.menuEl.querySelectorAll('[data-dev-step]'))) {
                btn.addEventListener('click', (ev) => {
                    ev.stopPropagation();
                    const key = btn.dataset.devKey;
                    const dir = Number(btn.dataset.devStep);
                    const p = snap.development.parameters.find((x) => x.key === key);
                    if (!p || !this.ctx)
                        return;
                    const cur = this.readDevParamValue(snap.development.config, p.key, p.defaultValue);
                    const next = Math.max(p.min, Math.min(p.max, Number((cur + dir * p.step).toFixed(3))));
                    this.playTone('click');
                    void this.ctx.dispatch({ type: 'setDevelopmentParam', key, value: next });
                });
            }
            for (const row of Array.from(this.menuEl.querySelectorAll('[data-dev-idx]'))) {
                row.addEventListener('click', () => {
                    this.devFocusIndex = Number(row.dataset.devIdx);
                    if (this.ctx)
                        this.renderMenu(this.ctx.getSnapshot());
                });
            }
        }
        else {
            for (const row of Array.from(this.menuEl.querySelectorAll('[data-menu-item]'))) {
                row.addEventListener('click', () => {
                    const itemId = row.dataset.menuItem;
                    const item = snap.menu.items.find((i) => i.id === itemId);
                    if (!item || !item.enabled || !this.ctx)
                        return;
                    this.playTone('click');
                    if (item.controlType === 'toggle') {
                        void this.ctx.dispatch({ type: 'menuSelect', itemId, value: !item.value });
                    }
                    else if (item.controlType === 'choice' && item.choices && item.choices.length > 0) {
                        const curIdx = item.choices.findIndex((c) => c.value === item.value);
                        const nextChoice = item.choices[(curIdx + 1) % item.choices.length];
                        void this.ctx.dispatch({ type: 'menuSelect', itemId, value: nextChoice.value });
                    }
                    else if (item.controlType === 'range' && item.range) {
                        const cur = typeof item.value === 'number' ? item.value : item.range.min;
                        const next = cur + item.range.step > item.range.max ? item.range.min : Number((cur + item.range.step).toFixed(3));
                        void this.ctx.dispatch({ type: 'menuSelect', itemId, value: next });
                    }
                    else {
                        void this.ctx.dispatch({ type: 'menuSelect', itemId });
                    }
                });
            }
        }
    }
    formatMenuValue(item) {
        if (item.controlType === 'action')
            return '▶';
        if (item.controlType === 'toggle')
            return item.value ? 'ON' : 'OFF';
        if (item.choices) {
            const match = item.choices.find((c) => c.value === item.value);
            if (match)
                return match.label;
        }
        if (typeof item.value === 'number' && item.range?.unit) {
            return `${item.value}${item.range.unit}`;
        }
        return item.value === null || item.value === undefined ? 'N/A' : String(item.value);
    }
    // ---- Paginated Gallery & Full-Screen Playback ----
    async refreshGalleryPage(resetCursor) {
        if (!this.ctx)
            return;
        if (resetCursor) {
            this.galleryCursorStack = [null];
            this.gallerySelectedIndex = 0;
        }
        const cursor = this.galleryCursorStack[this.galleryCursorStack.length - 1] ?? null;
        const page = await this.ctx.dispatch({ type: 'listMedia', cursor, limit: 9 });
        this.galleryItems = page.items;
        this.galleryNextCursor = page.nextCursor;
        if (this.gallerySelectedIndex >= this.galleryItems.length) {
            this.gallerySelectedIndex = Math.max(0, this.galleryItems.length - 1);
        }
        // Load failed saves for recovery bar
        this.failedSaves = await this.ctx.dispatch({ type: 'listFailedSaves' });
        // Load actual thumbnails (never originals) for items on this page
        for (const item of this.galleryItems) {
            if (!this.thumbUrlById.has(item.id)) {
                const thumb = await this.ctx
                    .dispatch({
                    type: 'getThumbnail',
                    mediaId: item.id,
                })
                    .catch(() => null);
                if (thumb?.url) {
                    this.thumbUrlById.set(item.id, thumb.url);
                }
            }
        }
        if (this.ctx.getSnapshot().gallery.playback.active) {
            await this.syncPlaybackMediaUrl();
        }
    }
    async openMediaPlayback(mediaId) {
        if (!this.ctx)
            return;
        await this.ctx.dispatch({ type: 'openPlayback', mediaId });
        await this.syncPlaybackMediaUrl();
        this.renderSnapshot(this.ctx.getSnapshot());
    }
    async syncPlaybackMediaUrl() {
        if (!this.ctx)
            return;
        const mediaId = this.ctx.getSnapshot().gallery.playback.currentMediaId;
        if (!mediaId) {
            this.revokeActivePlaybackUrl();
            return;
        }
        if (mediaId === this.activePlaybackMediaId && this.activePlaybackUrl)
            return;
        this.revokeActivePlaybackUrl();
        const url = await this.ctx
            .dispatch({ type: 'getPlaybackUrl', mediaId })
            .catch(() => null);
        this.activePlaybackMediaId = mediaId;
        this.activePlaybackUrl = url;
    }
    renderGallery(snap) {
        const recoveryHtml = this.failedSaves.length > 0
            ? `<div class="dc-recovery-strip">
            <span>UNSAVED (${this.failedSaves.length})</span>
            <span>
              <button type="button" class="dc-lcd-btn is-accent" data-rec-act="retry">RETRY</button>
              <button type="button" class="dc-lcd-btn" data-rec-act="dl">SAVE</button>
              <button type="button" class="dc-lcd-btn is-danger" data-rec-act="drop">DROP</button>
            </span>
          </div>`
            : '';
        if (snap.gallery.playback.active && snap.gallery.playback.currentMediaId) {
            const id = snap.gallery.playback.currentMediaId;
            const item = this.galleryItems.find((x) => x.id === id) ?? snap.gallery.latestThumbnail;
            const isVideo = item?.kind === 'video';
            const zoom = snap.gallery.playback.zoom;
            const tx = (snap.gallery.playback.panX * 40).toFixed(1);
            const ty = (snap.gallery.playback.panY * 40).toFixed(1);
            const mediaTag = this.activePlaybackUrl
                ? isVideo
                    ? `<video class="dc-playback-media" src="${this.activePlaybackUrl}" controls playsinline></video>`
                    : `<img class="dc-playback-media" src="${this.activePlaybackUrl}" alt="Captured photo" style="transform:scale(${zoom}) translate(${tx}%, ${ty}%)"/>`
                : `<div class="dc-state-sub">LOADING...</div>`;
            const confirmBar = this.confirmDeleteId
                ? `<div class="dc-gal-actions">
            <span>DELETE FILE?</span>
            <span>
              <button type="button" class="dc-lcd-btn is-danger" data-pb-act="del-yes">OK DELETE</button>
              <button type="button" class="dc-lcd-btn" data-pb-act="del-no">CANCEL</button>
            </span>
          </div>`
                : `<div class="dc-gal-actions">
            <button type="button" class="dc-lcd-btn" data-pb-act="prev">◀</button>
            <button type="button" class="dc-lcd-btn" data-pb-act="fav">${item?.favorite ? '★ FAV' : '☆ FAV'}</button>
            <button type="button" class="dc-lcd-btn" data-pb-act="dl">SAVE</button>
            <button type="button" class="dc-lcd-btn" data-pb-act="share" ${snap.gallery.nativeShareSupported ? '' : 'disabled'}>SHARE</button>
            <button type="button" class="dc-lcd-btn is-danger" data-pb-act="del">DEL</button>
            <button type="button" class="dc-lcd-btn" data-pb-act="next">▶</button>
          </div>`;
            this.galleryEl.innerHTML = `
        ${recoveryHtml}
        <div class="dc-gal-bar">
          <span>PLAY ${snap.gallery.playback.currentIndex + 1}/${snap.gallery.playback.totalCount}</span>
          <span>${zoom > 1 ? `${zoom.toFixed(1)}x` : item ? `${item.width}x${item.height}` : ''}</span>
        </div>
        <div class="dc-playback-stage">${mediaTag}</div>
        ${confirmBar}
      `;
            this.bindRecoveryButtons();
            this.galleryEl.querySelector('[data-pb-act="prev"]')?.addEventListener('click', () => void this.handleDpad('left'));
            this.galleryEl.querySelector('[data-pb-act="next"]')?.addEventListener('click', () => void this.handleDpad('right'));
            this.galleryEl.querySelector('[data-pb-act="fav"]')?.addEventListener('click', async () => {
                await this.ctx?.dispatch({ type: 'toggleFavorite', mediaId: id });
                await this.refreshGalleryPage(false);
                if (this.ctx)
                    this.renderGallery(this.ctx.getSnapshot());
            });
            this.galleryEl.querySelector('[data-pb-act="dl"]')?.addEventListener('click', () => void this.triggerDownload(id));
            this.galleryEl.querySelector('[data-pb-act="share"]')?.addEventListener('click', () => {
                void this.ctx?.dispatch({ type: 'shareMedia', mediaId: id }).catch(() => { });
            });
            this.galleryEl.querySelector('[data-pb-act="del"]')?.addEventListener('click', () => {
                this.confirmDeleteId = id;
                this.renderGallery(snap);
            });
            this.galleryEl.querySelector('[data-pb-act="del-yes"]')?.addEventListener('click', () => void this.handleDpad('confirm'));
            this.galleryEl.querySelector('[data-pb-act="del-no"]')?.addEventListener('click', () => void this.handleDpad('back'));
            return;
        }
        // Paginated 3x3 Thumbnail Grid
        const pageNum = this.galleryCursorStack.length;
        const gridHtml = this.galleryItems.length === 0
            ? `<div class="dc-state-screen" style="position:relative;flex:1"><div class="dc-state-title">NO PHOTOS</div><div class="dc-state-sub">Press PLAY or SHUTTER to return.</div></div>`
            : `<div class="dc-gal-grid">${this.galleryItems
                .map((item, idx) => {
                const thumbUrl = this.thumbUrlById.get(item.id) ?? '';
                const sel = idx === this.gallerySelectedIndex ? 'is-selected' : '';
                return `
                <button type="button" class="dc-thumb ${sel}" data-thumb-id="${item.id}" data-thumb-idx="${idx}">
                  ${thumbUrl ? `<img src="${thumbUrl}" alt="${item.id}" />` : `<span>${item.kind.toUpperCase()}</span>`}
                  ${item.favorite ? `<span class="dc-thumb-badge">★</span>` : ''}
                </button>
              `;
            })
                .join('')}</div>`;
        this.galleryEl.innerHTML = `
      ${recoveryHtml}
      <div class="dc-gal-bar">
        <span>INDEX P.${pageNum} (${snap.gallery.totalCount})</span>
        <span>${snap.gallery.storageDurability === 'durable-indexeddb' ? 'IDB' : 'MEM'}</span>
      </div>
      ${gridHtml}
      <div class="dc-gal-actions">
        <button type="button" class="dc-lcd-btn" data-gal-page="prev" ${pageNum <= 1 ? 'disabled' : ''}>◀ PREV</button>
        <button type="button" class="dc-lcd-btn is-accent" data-gal-page="open" ${this.galleryItems.length === 0 ? 'disabled' : ''}>OK VIEW</button>
        <button type="button" class="dc-lcd-btn" data-gal-page="next" ${!this.galleryNextCursor ? 'disabled' : ''}>NEXT ▶</button>
      </div>
    `;
        this.bindRecoveryButtons();
        for (const tile of Array.from(this.galleryEl.querySelectorAll('[data-thumb-id]'))) {
            tile.addEventListener('click', () => {
                this.gallerySelectedIndex = Number(tile.dataset.thumbIdx);
                void this.openMediaPlayback(tile.dataset.thumbId);
            });
        }
        this.galleryEl.querySelector('[data-gal-page="prev"]')?.addEventListener('click', async () => {
            if (this.galleryCursorStack.length > 1) {
                this.galleryCursorStack.pop();
                await this.refreshGalleryPage(false);
                if (this.ctx)
                    this.renderGallery(this.ctx.getSnapshot());
            }
        });
        this.galleryEl.querySelector('[data-gal-page="next"]')?.addEventListener('click', async () => {
            if (this.galleryNextCursor) {
                this.galleryCursorStack.push(this.galleryNextCursor);
                await this.refreshGalleryPage(false);
                if (this.ctx)
                    this.renderGallery(this.ctx.getSnapshot());
            }
        });
        this.galleryEl.querySelector('[data-gal-page="open"]')?.addEventListener('click', () => {
            const item = this.galleryItems[this.gallerySelectedIndex];
            if (item)
                void this.openMediaPlayback(item.id);
        });
    }
    bindRecoveryButtons() {
        const first = this.failedSaves[0];
        if (!first)
            return;
        this.galleryEl.querySelector('[data-rec-act="retry"]')?.addEventListener('click', async () => {
            const res = await this.ctx?.dispatch({ type: 'retryFailedSave', mediaId: first.id });
            this.showToast(res?.persisted ? 'RECOVERED TO GALLERY' : 'RETRY FAILED');
            await this.refreshGalleryPage(false);
            if (this.ctx)
                this.renderGallery(this.ctx.getSnapshot());
        });
        this.galleryEl.querySelector('[data-rec-act="dl"]')?.addEventListener('click', () => void this.triggerDownload(first.id));
        this.galleryEl.querySelector('[data-rec-act="drop"]')?.addEventListener('click', async () => {
            await this.ctx?.dispatch({ type: 'discardFailedSave', mediaId: first.id });
            await this.refreshGalleryPage(false);
            if (this.ctx)
                this.renderGallery(this.ctx.getSnapshot());
        });
    }
    async triggerDownload(mediaId) {
        if (!this.ctx)
            return;
        const url = await this.ctx.dispatch({ type: 'createDownloadUrl', mediaId });
        if (!url)
            return;
        const a = document.createElement('a');
        a.href = url;
        a.download = `DIGICAM_${mediaId}.jpg`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => {
            void this.ctx?.dispatch({ type: 'revokeManagedUrl', url }).catch(() => { });
        }, 1500);
    }
    // ---- Helpers: Curtains, Audio, Timers, URLs ----
    triggerShutterCurtain() {
        if (this.ctx?.getSnapshot().feedback.reducedMotion)
            return;
        this.curtainEl.classList.add('is-active');
        if (this.curtainTimer)
            clearTimeout(this.curtainTimer);
        this.curtainTimer = setTimeout(() => {
            this.curtainEl.classList.remove('is-active');
        }, 95);
    }
    showToast(msg) {
        this.toastEl.textContent = msg;
        this.toastEl.hidden = false;
        if (this.toastTimer)
            clearTimeout(this.toastTimer);
        this.toastTimer = setTimeout(() => {
            this.toastEl.hidden = true;
        }, 2200);
    }
    startRecClock() {
        this.recStartedAtMs = Date.now();
        this.stopRecClock();
        this.recInterval = setInterval(() => {
            if (this.ctx)
                this.renderHud(this.ctx.getSnapshot());
        }, 500);
    }
    stopRecClock() {
        if (this.recInterval) {
            clearInterval(this.recInterval);
            this.recInterval = null;
        }
    }
    playTone(kind) {
        const fb = this.ctx?.getSnapshot().feedback;
        if (fb?.muted)
            return;
        if (fb?.hapticsEnabled && typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
            try {
                navigator.vibrate(kind === 'shutter' ? 18 : 8);
            }
            catch { /* ignore */ }
        }
        if (typeof AudioContext === 'undefined')
            return;
        try {
            if (!this.audioCtx)
                this.audioCtx = new AudioContext();
            if (this.audioCtx.state === 'suspended')
                void this.audioCtx.resume();
            const now = this.audioCtx.currentTime;
            const osc = this.audioCtx.createOscillator();
            const gain = this.audioCtx.createGain();
            osc.connect(gain);
            gain.connect(this.audioCtx.destination);
            if (kind === 'shutter') {
                osc.type = 'triangle';
                osc.frequency.setValueAtTime(1400, now);
                osc.frequency.exponentialRampToValueAtTime(220, now + 0.045);
                gain.gain.setValueAtTime(0.12, now);
                gain.gain.exponentialRampToValueAtTime(0.001, now + 0.05);
                osc.start(now);
                osc.stop(now + 0.055);
            }
            else if (kind === 'click') {
                osc.type = 'sine';
                osc.frequency.setValueAtTime(1850, now);
                gain.gain.setValueAtTime(0.04, now);
                gain.gain.exponentialRampToValueAtTime(0.001, now + 0.02);
                osc.start(now);
                osc.stop(now + 0.022);
            }
            else {
                osc.type = 'square';
                osc.frequency.setValueAtTime(320, now);
                gain.gain.setValueAtTime(0.06, now);
                gain.gain.exponentialRampToValueAtTime(0.001, now + 0.12);
                osc.start(now);
                osc.stop(now + 0.13);
            }
        }
        catch {
            // Audio unavailable in headless environments
        }
    }
    readDevParamValue(config, pathKey, fallback) {
        const parts = pathKey.split('.');
        let cur = config;
        for (const part of parts) {
            if (cur && typeof cur === 'object' && part in cur) {
                cur = cur[part];
            }
            else {
                return fallback;
            }
        }
        return typeof cur === 'number' ? cur : fallback;
    }
    revokeActivePlaybackUrl() {
        if (this.activePlaybackUrl && this.ctx) {
            const u = this.activePlaybackUrl;
            this.activePlaybackUrl = null;
            this.activePlaybackMediaId = null;
            void this.ctx.dispatch({ type: 'revokeManagedUrl', url: u }).catch(() => { });
        }
    }
    revokeAllLocalUrls() {
        this.revokeActivePlaybackUrl();
        if (this.ctx) {
            for (const u of this.thumbUrlById.values()) {
                void this.ctx.dispatch({ type: 'revokeManagedUrl', url: u }).catch(() => { });
            }
        }
        this.thumbUrlById.clear();
    }
    escapeHtml(s) {
        return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }
}
