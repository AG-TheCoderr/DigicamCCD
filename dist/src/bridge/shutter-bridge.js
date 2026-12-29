import { CameraEngineError, } from '../types.js';
export const MAX_BURST_COUNT = 20;
/**
 * Module 4: Universal Shutter Bridge (Bridge 01.1)
 *
 * Authoritative single-operation capture state machine:
 * - Unique operationId, gestureId, and sessionId ownership per capture.
 * - Rejects duplicate or overlapping shutter operations across acquisition,
 *   development, encoding, AND persistence (never relying on UI button disabling).
 * - Derives next-shot readiness from real pipeline admission AND live track health
 *   (temporarily muted streams never claim capture readiness).
 * - Cancels unacquired captures when session changes; preserves accepted photos
 *   through development and saving even during skin replacement.
 * - Tracks burst requested/acquired/developed/saved/failed/cancelled independently.
 * - Makes concurrent stopVideo() calls idempotent at the bridge level.
 */
export class ShutterBridge {
    adapter;
    deps;
    opSeq = 0;
    gestureSeq = 1;
    activeGestureId = 0;
    activeHalfPressSessionId = null;
    activeOp = null;
    activeVideoStopPromise = null;
    phase = 'idle';
    timerActive = false;
    timerRemainingMs = 0;
    timerTotalMs = 0;
    burstActive = false;
    burstCompleted = 0;
    burstRequested = 0;
    lastBurstSummary = null;
    lastShutterAcquireMs = null;
    lastTotalCaptureMs = null;
    unsubEngine = [];
    constructor(adapter, deps) {
        this.adapter = adapter;
        this.deps = deps;
        this.unsubEngine.push(this.adapter.on('capture:phase', ({ phase }) => {
            if (!this.activeOp)
                return;
            if (phase === 'developing' || phase === 'encoding') {
                this.activeOp.acquired = true;
            }
            this.setPhaseForOp(this.activeOp, phase);
        }), this.adapter.on('timer:tick', ({ remainingMs, totalMs }) => {
            if (!this.activeOp || this.activeOp.kind !== 'timer')
                return;
            this.timerRemainingMs = remainingMs;
            this.timerTotalMs = totalMs;
            if (remainingMs > 0) {
                this.deps.onFeedback('timer-tick');
            }
            this.notify();
        }), this.adapter.on('capture:progress', ({ completed, total }) => {
            if (!this.activeOp || this.activeOp.kind !== 'burst')
                return;
            this.burstCompleted = completed;
            this.burstRequested = total;
            this.notify();
        }));
    }
    allocateGestureId() {
        return ++this.gestureSeq;
    }
    allocateOperationId(kind) {
        return `b01-${kind}-${++this.opSeq}-${Date.now()}`;
    }
    getState() {
        const snap = this.adapter.getSnapshot();
        const isBusy = this.activeOp !== null ||
            this.adapter.isBusy ||
            this.phase === 'acquiring' ||
            this.phase === 'developing' ||
            this.phase === 'encoding' ||
            this.phase === 'saving';
        const hasRecovery = this.deps.hasRecoveryCapacity ? this.deps.hasRecoveryCapacity() : true;
        const readyForNextCapture = snap.lifecycleState === 'running' &&
            this.deps.isStreamLive() &&
            hasRecovery &&
            !isBusy &&
            !this.adapter.isRecording &&
            !this.timerActive &&
            !this.burstActive;
        return {
            activeOperationId: this.activeOp?.operationId ?? null,
            activeSessionId: this.activeOp?.sessionId ?? null,
            gestureId: this.activeOp?.gestureId ?? (this.activeGestureId || snap.shutterGestureId),
            shutterState: snap.shutterState,
            capturePhase: this.phase,
            readyForNextCapture,
            isBusy,
            isRecording: this.adapter.isRecording || this.activeOp?.kind === 'video',
            timerActive: this.timerActive,
            timerRemainingMs: this.timerRemainingMs,
            timerTotalMs: this.timerTotalMs,
            burstActive: this.burstActive,
            burstCompleted: this.burstCompleted,
            burstRequested: this.burstRequested,
            lastBurstSummary: this.lastBurstSummary
                ? { ...this.lastBurstSummary, failedMediaIds: [...this.lastBurstSummary.failedMediaIds] }
                : null,
            lastShutterAcquireMs: this.lastShutterAcquireMs,
            lastTotalCaptureMs: this.lastTotalCaptureMs,
        };
    }
    /**
     * Cancels ONLY pending half-press focus (never cancels an already-acquired saving photo).
     * Used during skin replacement so accepted photos finish saving cleanly.
     */
    cancelPendingFocusOnly() {
        const cancelled = this.adapter.cancelHalfPress();
        this.activeHalfPressSessionId = null;
        if (cancelled)
            this.notify();
        return cancelled;
    }
    /**
     * Called on camera close or switch: invalidates pending half-press focus and any
     * unacquired capture, while preserving an already-acquired photo that is developing/saving.
     */
    onSessionClosing() {
        this.adapter.cancelHalfPress();
        this.activeHalfPressSessionId = null;
        if (this.activeOp) {
            if (this.activeOp.kind === 'video') {
                const op = this.activeOp;
                this.activeOp = null;
                this.activeVideoStopPromise = null;
                this.phase = 'cancelled';
                this.deps.onPhase('cancelled', op.gestureId, op.operationId);
                this.phase = 'idle';
            }
            else if (!this.activeOp.acquired) {
                this.adapter.cancelCapture();
            }
        }
        this.notify();
    }
    async prepareFocus(gestureId) {
        if (!this.deps.isStreamLive()) {
            throw new CameraEngineError('INVALID_STATE', 'Cannot prepare focus while camera stream is not live');
        }
        const gid = gestureId ?? this.allocateGestureId();
        const sessionBefore = this.adapter.sessionId;
        this.activeGestureId = gid;
        this.activeHalfPressSessionId = sessionBefore;
        this.notify();
        const res = await this.adapter.halfPressFocus(gid);
        // Stale focus result after camera switch/close must not trigger feedback or mutate newer gesture
        if (this.adapter.sessionId !== sessionBefore || this.activeGestureId !== gid) {
            return { ...res, state: 'cancelled' };
        }
        if (res.state === 'locked') {
            this.deps.onFeedback(res.focusState === 'stable' ? 'focus-ready' : 'focus-uncertain');
        }
        this.notify();
        return res;
    }
    releaseFocus(gestureId) {
        const cancelled = this.adapter.cancelHalfPress(gestureId);
        if (cancelled)
            this.activeHalfPressSessionId = null;
        this.notify();
        return cancelled;
    }
    cancelShutter(gestureId) {
        const c1 = this.adapter.cancelHalfPress(gestureId);
        this.activeHalfPressSessionId = null;
        const c2 = this.adapter.cancelCapture();
        if (c1 || c2) {
            this.timerActive = false;
            this.burstActive = false;
            if (this.activeOp && !this.activeOp.acquired) {
                this.setPhaseForOp(this.activeOp, 'cancelled');
            }
            else {
                this.phase = 'cancelled';
                this.deps.onPhase('cancelled', gestureId ?? this.activeGestureId);
                this.notify();
            }
        }
        return c1 || c2;
    }
    assertCanAdmitCapture(kind) {
        if (!this.deps.isStreamLive()) {
            throw new CameraEngineError('INVALID_STATE', `Cannot start ${kind}: camera stream is not live or is muted`);
        }
        if (this.deps.hasRecoveryCapacity && !this.deps.hasRecoveryCapacity()) {
            throw new CameraEngineError('MEMORY_LIMIT_EXCEEDED', `Cannot start ${kind}: unsaved recovery buffer is full; retry, download, or discard failed saves first`);
        }
        if (this.activeOp !== null || this.adapter.isBusy || this.adapter.isRecording) {
            throw new CameraEngineError('CAPTURE_BUSY', `Cannot start ${kind}: operation '${this.activeOp?.operationId ?? 'engine-busy'}' is already in phase '${this.phase}'`);
        }
    }
    async capturePhoto(gestureId, options) {
        this.assertCanAdmitCapture('still');
        // If caller supplied a gestureId that belonged to a prior closed/switched camera session, reject!
        const sessionBefore = this.adapter.sessionId;
        if (gestureId !== undefined &&
            this.activeGestureId === gestureId &&
            this.activeHalfPressSessionId !== null &&
            this.activeHalfPressSessionId !== sessionBefore) {
            throw new CameraEngineError('STALE_OPERATION', 'Shutter gesture belonged to a previous camera session');
        }
        const gid = gestureId ?? this.allocateGestureId();
        const opId = this.allocateOperationId('still');
        const profileAtPress = this.deps.getActiveProfileId();
        const mergedOpts = {
            ...this.deps.getDefaultCaptureOptions(),
            ...(options ?? {}),
        };
        const op = {
            operationId: opId,
            gestureId: gid,
            sessionId: sessionBefore,
            kind: 'still',
            phase: 'acquiring',
            acquired: false,
        };
        this.activeOp = op;
        this.activeGestureId = gid;
        this.setPhaseForOp(op, 'acquiring');
        this.deps.setViewfinderHold(true);
        try {
            const still = await this.adapter.fullPressCapture(mergedOpts, gid);
            // Photo is now intentionally acquired & developed: preserve through saving even if skin swaps!
            op.acquired = true;
            this.lastShutterAcquireMs = still.timings.shutterReadyMs;
            this.lastTotalCaptureMs = still.timings.totalMs;
            this.deps.onFeedback('shutter');
            this.deps.onFeedback('capture-flash');
            // Explicit saving phase — never claim saved before persistence completes
            this.setPhaseForOp(op, 'saving');
            const persist = await this.deps.persistPhoto(still, profileAtPress);
            const outcome = {
                operationId: opId,
                gestureId: gid,
                sessionId: sessionBefore,
                still,
                mediaId: persist.mediaId,
                persisted: persist.persisted,
                persistenceError: persist.error,
                fallbackDownloadId: persist.fallbackId,
            };
            this.setPhaseForOp(op, persist.persisted ? 'saved' : 'failed');
            if (!persist.persisted) {
                this.deps.onFeedback('error');
            }
            this.deps.onCaptured(outcome);
            return outcome;
        }
        catch (err) {
            const code = err instanceof CameraEngineError ? err.code : 'UNKNOWN';
            if (code === 'CAPTURE_ABORTED' || code === 'STALE_OPERATION') {
                this.setPhaseForOp(op, 'cancelled');
            }
            else {
                this.setPhaseForOp(op, 'failed');
                this.deps.onFeedback('error');
            }
            throw err;
        }
        finally {
            this.deps.setViewfinderHold(false);
            if (this.activeOp?.operationId === opId) {
                this.activeOp = null;
                this.phase = 'idle';
                this.notify();
            }
        }
    }
    async startTimer(seconds, options) {
        if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0 || seconds > 60) {
            throw new CameraEngineError('INVALID_PARAMS', `Timer seconds must be finite in [0, 60], got ${String(seconds)}`);
        }
        this.assertCanAdmitCapture('timer');
        const gid = this.allocateGestureId();
        const opId = this.allocateOperationId('timer');
        const sessionBefore = this.adapter.sessionId;
        const profileAtPress = this.deps.getActiveProfileId();
        const delayMs = Math.round(seconds * 1000);
        const mergedOpts = {
            ...this.deps.getDefaultCaptureOptions(),
            ...(options ?? {}),
            delayMs,
            tickIntervalMs: delayMs >= 1000 ? 1000 : Math.max(50, delayMs),
        };
        const op = {
            operationId: opId,
            gestureId: gid,
            sessionId: sessionBefore,
            kind: 'timer',
            phase: 'acquiring',
            acquired: false,
        };
        this.activeOp = op;
        this.activeGestureId = gid;
        this.timerActive = true;
        this.timerRemainingMs = delayMs;
        this.timerTotalMs = delayMs;
        this.setPhaseForOp(op, 'acquiring');
        try {
            const still = await this.adapter.captureTimer(mergedOpts);
            this.timerActive = false;
            this.timerRemainingMs = 0;
            op.acquired = true;
            this.lastShutterAcquireMs = still.timings.shutterReadyMs;
            this.lastTotalCaptureMs = still.timings.totalMs;
            this.deps.onFeedback('shutter');
            this.deps.onFeedback('capture-flash');
            this.setPhaseForOp(op, 'saving');
            const persist = await this.deps.persistPhoto(still, profileAtPress);
            const outcome = {
                operationId: opId,
                gestureId: gid,
                sessionId: sessionBefore,
                still,
                mediaId: persist.mediaId,
                persisted: persist.persisted,
                persistenceError: persist.error,
                fallbackDownloadId: persist.fallbackId,
            };
            this.setPhaseForOp(op, persist.persisted ? 'saved' : 'failed');
            if (!persist.persisted) {
                this.deps.onFeedback('error');
            }
            this.deps.onCaptured(outcome);
            return outcome;
        }
        catch (err) {
            this.timerActive = false;
            this.timerRemainingMs = 0;
            const code = err instanceof CameraEngineError ? err.code : 'UNKNOWN';
            this.setPhaseForOp(op, code === 'CAPTURE_ABORTED' || code === 'STALE_OPERATION' ? 'cancelled' : 'failed');
            if (code !== 'CAPTURE_ABORTED' && code !== 'STALE_OPERATION') {
                this.deps.onFeedback('error');
            }
            throw err;
        }
        finally {
            if (this.activeOp?.operationId === opId) {
                this.activeOp = null;
                this.phase = 'idle';
                this.notify();
            }
        }
    }
    cancelTimer() {
        if (!this.timerActive)
            return false;
        this.timerActive = false;
        this.timerRemainingMs = 0;
        const cancelled = this.adapter.cancelCapture();
        if (this.activeOp && this.activeOp.kind === 'timer') {
            this.setPhaseForOp(this.activeOp, 'cancelled');
        }
        this.notify();
        return cancelled;
    }
    async startBurst(count, intervalMs = 0, options) {
        if (typeof count !== 'number' || !Number.isFinite(count) || count < 1 || count > MAX_BURST_COUNT) {
            throw new CameraEngineError('INVALID_PARAMS', `Burst count must be finite in [1, ${MAX_BURST_COUNT}], got ${String(count)}`);
        }
        if (typeof intervalMs !== 'number' || !Number.isFinite(intervalMs) || intervalMs < 0) {
            throw new CameraEngineError('INVALID_PARAMS', `Burst intervalMs must be finite >= 0, got ${String(intervalMs)}`);
        }
        this.assertCanAdmitCapture('burst');
        const safeCount = Math.floor(count);
        const gid = this.allocateGestureId();
        const opId = this.allocateOperationId('burst');
        const sessionBefore = this.adapter.sessionId;
        const profileAtPress = this.deps.getActiveProfileId();
        const op = {
            operationId: opId,
            gestureId: gid,
            sessionId: sessionBefore,
            kind: 'burst',
            phase: 'acquiring',
            acquired: false,
        };
        this.activeOp = op;
        this.activeGestureId = gid;
        this.burstActive = true;
        this.burstCompleted = 0;
        this.burstRequested = safeCount;
        this.setPhaseForOp(op, 'acquiring');
        try {
            const burst = await this.adapter.captureBurst({
                ...this.deps.getDefaultCaptureOptions(),
                ...(options ?? {}),
                count: safeCount,
                intervalMs,
            });
            this.burstActive = false;
            op.acquired = burst.captures.length > 0;
            const outcomes = [];
            let savedCount = 0;
            let failedCount = 0;
            const failedMediaIds = [];
            if (burst.captures.length > 0) {
                this.setPhaseForOp(op, 'saving');
            }
            for (const still of burst.captures) {
                const persist = await this.deps.persistPhoto(still, profileAtPress);
                if (persist.persisted) {
                    savedCount++;
                }
                else {
                    failedCount++;
                    if (persist.fallbackId)
                        failedMediaIds.push(persist.fallbackId);
                }
                const outcome = {
                    operationId: opId,
                    gestureId: gid,
                    sessionId: sessionBefore,
                    still,
                    mediaId: persist.mediaId,
                    persisted: persist.persisted,
                    persistenceError: persist.error,
                    fallbackDownloadId: persist.fallbackId,
                };
                outcomes.push(outcome);
                this.deps.onCaptured(outcome);
            }
            const acquiredCount = burst.captures.length;
            const cancelledCount = burst.cancelled ? Math.max(0, safeCount - acquiredCount) : 0;
            const summary = {
                operationId: opId,
                requested: safeCount,
                acquired: acquiredCount,
                developed: acquiredCount,
                saved: savedCount,
                failed: failedCount,
                cancelled: cancelledCount,
                failedMediaIds,
            };
            this.lastBurstSummary = summary;
            // Honest terminal phase: zero committed photos MUST NEVER report 'saved'!
            if (savedCount === 0) {
                const phase = failedCount > 0 ? 'failed' : 'cancelled';
                this.setPhaseForOp(op, phase);
                if (phase === 'failed')
                    this.deps.onFeedback('error');
            }
            else {
                this.deps.onFeedback('shutter');
                this.setPhaseForOp(op, 'saved');
            }
            return { burst, outcomes, summary };
        }
        catch (err) {
            this.burstActive = false;
            this.setPhaseForOp(op, 'failed');
            this.deps.onFeedback('error');
            throw err;
        }
        finally {
            if (this.activeOp?.operationId === opId) {
                this.activeOp = null;
                this.phase = 'idle';
                this.notify();
            }
        }
    }
    stopBurst() {
        if (!this.burstActive)
            return false;
        return this.adapter.cancelCapture();
    }
    async startVideo(options) {
        this.assertCanAdmitCapture('video');
        const gid = this.allocateGestureId();
        const opId = this.allocateOperationId('video');
        const op = {
            operationId: opId,
            gestureId: gid,
            sessionId: this.adapter.sessionId,
            kind: 'video',
            phase: 'acquiring',
            acquired: false,
        };
        this.activeOp = op;
        this.activeVideoStopPromise = null;
        try {
            const res = await this.adapter.startRecording(options);
            this.deps.onFeedback('button-click');
            this.notify();
            return res;
        }
        catch (err) {
            if (this.activeOp?.operationId === opId) {
                this.activeOp = null;
                this.phase = 'idle';
            }
            this.notify();
            throw err;
        }
    }
    /**
     * Idempotent bridge-level video stop: concurrent callers share the exact same
     * finalization & persistence promise, producing one recording and one gallery entry.
     */
    async stopVideo() {
        if (this.activeVideoStopPromise) {
            return this.activeVideoStopPromise;
        }
        const op = this.activeOp;
        const opId = op?.operationId ?? this.allocateOperationId('video');
        this.activeVideoStopPromise = (async () => {
            try {
                const recording = await this.adapter.stopRecording();
                if (op) {
                    op.acquired = true;
                    this.setPhaseForOp(op, 'saving');
                }
                const persist = await this.deps.persistVideo(recording);
                if (op) {
                    this.setPhaseForOp(op, persist.persisted ? 'saved' : 'failed');
                }
                this.deps.onFeedback(persist.persisted ? 'button-click' : 'error');
                return {
                    operationId: opId,
                    recording,
                    mediaId: persist.mediaId,
                    persisted: persist.persisted,
                    persistenceError: persist.error,
                    fallbackDownloadId: persist.fallbackId,
                };
            }
            finally {
                this.activeVideoStopPromise = null;
                if (this.activeOp?.operationId === opId) {
                    this.activeOp = null;
                    this.phase = 'idle';
                }
                this.notify();
            }
        })();
        return this.activeVideoStopPromise;
    }
    dispose() {
        for (const fn of this.unsubEngine)
            fn();
        this.unsubEngine = [];
        this.activeOp = null;
        this.activeVideoStopPromise = null;
    }
    setPhaseForOp(op, phase) {
        if (this.activeOp?.operationId !== op.operationId)
            return;
        op.phase = phase;
        this.phase = phase;
        this.deps.onPhase(phase, op.gestureId, op.operationId);
        this.notify();
    }
    notify() {
        this.deps.onChange(this.getState());
    }
}
