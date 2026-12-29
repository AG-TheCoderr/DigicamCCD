import { CameraEngineError, } from '../types.js';
/**
 * Module 6: Exposure & Lens Bridge
 *
 * Unifies hardware camera controls with honest capability states
 * (applied, clamped, unconfirmed, unsupported, pending), track readback verification,
 * semantic increment/decrement stepping, and separate digital zoom.
 */
export class ExposureLensBridge {
    adapter;
    onChange;
    digitalZoom = 1.0;
    aeLocked = false;
    afLocked = false;
    pendingKeys = new Set();
    lastStatus = new Map();
    lastRequested = new Map();
    constructor(adapter, onChange) {
        this.adapter = adapter;
        this.onChange = onChange;
    }
    getState() {
        const caps = this.adapter.isWasmReady ? this.adapter.getCapabilities() : null;
        const hw = caps?.hardware ?? null;
        const lens = this.adapter.getSnapshot().lens;
        const descRange = (key, range, applied, reason) => {
            const supported = Boolean(range);
            return {
                key,
                supported,
                status: this.resolveStatus(key, supported),
                requested: this.lastRequested.get(key),
                applied,
                range: range ? { ...range } : undefined,
                reason: supported ? undefined : reason,
            };
        };
        const descEnum = (key, choices, applied, reason) => {
            const supported = Boolean(choices && choices.length > 0);
            return {
                key,
                supported,
                status: this.resolveStatus(key, supported),
                requested: this.lastRequested.get(key),
                applied,
                choices: choices ? [...choices] : undefined,
                reason: supported ? undefined : reason,
            };
        };
        const torchSupported = Boolean(hw?.torch);
        const aeLockSupported = Boolean(hw?.exposureMode.includes('manual'));
        const afLockSupported = Boolean(hw?.focusMode.includes('manual') || hw?.focusMode.includes('single-shot'));
        return {
            zoom: descRange('zoom', hw?.zoom, lens.zoom, 'Optical/hardware zoom not exposed by camera track'),
            digitalZoom: this.digitalZoom,
            exposureMode: descEnum('exposureMode', hw?.exposureMode, lens.exposureMode, 'Exposure mode control unavailable'),
            exposureCompensation: descRange('exposureCompensation', hw?.exposureCompensation, lens.exposureCompensation, 'Exposure compensation unavailable'),
            iso: descRange('iso', hw?.iso, lens.iso, 'Manual ISO unavailable'),
            exposureTime: descRange('exposureTime', hw?.exposureTime, lens.exposureTime, 'Shutter speed control unavailable'),
            whiteBalanceMode: descEnum('whiteBalanceMode', hw?.whiteBalanceMode, lens.whiteBalanceMode, 'White balance mode unavailable'),
            colorTemperature: descRange('colorTemperature', hw?.colorTemperature, lens.colorTemperature, 'Color temperature control unavailable'),
            focusMode: descEnum('focusMode', hw?.focusMode, lens.focusMode, 'Hardware focus mode unavailable'),
            focusDistance: descRange('focusDistance', hw?.focusDistance, lens.focusDistance, 'Manual focus distance unavailable'),
            flashMode: {
                key: 'flashMode',
                supported: torchSupported,
                status: this.resolveStatus('flashMode', torchSupported),
                requested: this.lastRequested.get('flashMode'),
                applied: lens.flashMode,
                choices: torchSupported ? ['off', 'on', 'auto', 'torch'] : ['off'],
                reason: torchSupported ? undefined : 'Hardware flash/torch not supported on this device',
            },
            torch: {
                key: 'torch',
                supported: torchSupported,
                status: this.resolveStatus('torch', torchSupported),
                requested: this.lastRequested.get('torch'),
                applied: lens.torch,
                reason: torchSupported ? undefined : 'Hardware torch not supported on this device',
            },
            aeLockSupported,
            aeLocked: this.aeLocked && aeLockSupported,
            afLockSupported,
            afLocked: this.afLocked && afLockSupported,
        };
    }
    async apply(patch, strict = false) {
        const keys = Object.keys(patch);
        for (const k of keys) {
            this.pendingKeys.add(k);
            this.lastRequested.set(k, patch[k]);
        }
        this.notify();
        try {
            const res = await this.adapter.setLensControls(patch, strict);
            for (const k of keys) {
                this.pendingKeys.delete(k);
                if (res.unsupported.includes(k)) {
                    this.lastStatus.set(k, 'unsupported');
                }
                else if (k in res.unconfirmed) {
                    this.lastStatus.set(k, 'unconfirmed');
                }
                else if (k in res.clamped) {
                    this.lastStatus.set(k, 'clamped');
                }
                else if (k in res.applied) {
                    this.lastStatus.set(k, 'applied');
                }
            }
            this.notify();
            return res;
        }
        catch (err) {
            for (const k of keys) {
                this.pendingKeys.delete(k);
            }
            this.notify();
            throw err;
        }
    }
    /**
     * Semantic increment/decrement for W/T rockers, dials, D-pads, and sliders.
     */
    async stepControl(key, direction) {
        const state = this.getState();
        const desc = state[key];
        if (!desc.supported || !desc.range) {
            if (key === 'zoom') {
                const next = Math.max(1, Math.min(4, Number((this.digitalZoom + direction * 0.25).toFixed(2))));
                this.setDigitalZoom(next);
                return { digitalZoom: this.digitalZoom };
            }
            throw new CameraEngineError('UNSUPPORTED_CAPABILITY', `Hardware control "${key}" is not supported`);
        }
        const step = desc.range.step && desc.range.step > 0
            ? desc.range.step
            : Number(((desc.range.max - desc.range.min) / 10).toFixed(3)) || 1;
        const current = typeof desc.applied === 'number' ? desc.applied : desc.range.min;
        const next = Math.max(desc.range.min, Math.min(desc.range.max, Number((current + direction * step).toFixed(4))));
        return this.apply({ [key]: next }, false);
    }
    setDigitalZoom(zoom) {
        if (!Number.isFinite(zoom) || zoom < 1 || zoom > 8) {
            throw new CameraEngineError('INVALID_PARAMS', 'Digital zoom must be a finite number in [1, 8]');
        }
        this.digitalZoom = Number(zoom.toFixed(2));
        this.notify();
        return this.digitalZoom;
    }
    async setAeLock(locked) {
        const state = this.getState();
        if (!state.aeLockSupported) {
            throw new CameraEngineError('UNSUPPORTED_CAPABILITY', 'AE lock is not supported by active camera hardware');
        }
        const targetMode = locked ? 'manual' : 'continuous';
        const res = await this.apply({ exposureMode: targetMode }, true);
        this.aeLocked = locked && res.applied.exposureMode === 'manual';
        this.notify();
        return this.aeLocked;
    }
    async setAfLock(locked) {
        const state = this.getState();
        if (!state.afLockSupported) {
            throw new CameraEngineError('UNSUPPORTED_CAPABILITY', 'AF lock is not supported by active camera hardware');
        }
        const hw = this.adapter.getCapabilities().hardware;
        const targetMode = locked
            ? hw?.focusMode.includes('manual')
                ? 'manual'
                : 'single-shot'
            : hw?.focusMode.includes('continuous')
                ? 'continuous'
                : 'single-shot';
        const res = await this.apply({ focusMode: targetMode }, true);
        this.afLocked = locked && res.applied.focusMode === targetMode;
        this.notify();
        return this.afLocked;
    }
    resetTransientLocks() {
        this.aeLocked = false;
        this.afLocked = false;
        this.pendingKeys.clear();
        this.lastStatus.clear();
        this.lastRequested.clear();
        this.notify();
    }
    resolveStatus(key, supported) {
        if (!supported)
            return 'unsupported';
        if (this.pendingKeys.has(key))
            return 'pending';
        return this.lastStatus.get(key) ?? 'applied';
    }
    notify() {
        this.onChange(this.getState());
    }
}
