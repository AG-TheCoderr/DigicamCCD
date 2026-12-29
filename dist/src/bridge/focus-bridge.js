import { CameraEngineError, } from '../types.js';
import { mapViewfinderPointToSource } from './viewfinder-bridge.js';
/**
 * Module 5: Focus Bridge
 *
 * Connects V0.3.1 FocusAnalyzer and hardware focus capabilities into one universal controller:
 * - 3x3 Multi-AF, 5x3 Multi-AF, center-weighted, spot, and touch-to-focus coordinate mapping.
 * - Manual focus distance where hardware supports it (honestly rejected otherwise).
 * - Never fakes hardware AF lock or focus distances.
 */
export class FocusBridge {
    adapter;
    getGeometry;
    onAnalysis;
    onChange;
    mode = 'grid-3x3';
    spotPoint = { x: 0.5, y: 0.5 };
    latestAnalysis = null;
    unsubEngine = [];
    constructor(adapter, deps) {
        this.adapter = adapter;
        this.getGeometry = deps.getGeometry;
        this.onAnalysis = deps.onAnalysis;
        this.onChange = deps.onChange;
        this.unsubEngine.push(this.adapter.on('focus', (analysis) => {
            if (analysis.sessionId !== this.adapter.sessionId)
                return;
            this.latestAnalysis = analysis;
            this.onAnalysis(analysis);
            this.notify();
        }), this.adapter.on('state', ({ current }) => {
            if (current === 'opening' || current === 'idle' || current === 'disposed') {
                this.latestAnalysis = null;
                this.onAnalysis(null);
                this.notify();
            }
        }));
    }
    getState() {
        const caps = this.adapter.isWasmReady ? this.adapter.getCapabilities() : null;
        const hw = caps?.hardware ?? null;
        const lens = this.adapter.getSnapshot().lens;
        const sensorState = this.adapter.getSensorState();
        const hwFocusSupported = (hw?.focusMode.length ?? 0) > 0;
        const manualFocusSupported = Boolean(hw?.focusMode.includes('manual') && hw?.focusDistance);
        return {
            mode: this.mode,
            spotPoint: { ...this.spotPoint },
            analysisState: this.latestAnalysis?.state ?? 'unavailable',
            motionStatus: this.latestAnalysis?.motionStatus ?? sensorState.motionStatus,
            hardwareFocusSupported: hwFocusSupported,
            hardwareFocusLockConfirmed: this.latestAnalysis?.hardwareFocusLockConfirmed ?? false,
            activeZoneIds: this.latestAnalysis ? [...this.latestAnalysis.activeZoneIds] : [],
            overallSharpness: this.latestAnalysis?.overallSharpness ?? 0,
            overallConfidence: this.latestAnalysis?.overallConfidence ?? 0,
            hardwareFocusMode: lens.focusMode ?? null,
            hardwareFocusDistance: lens.focusDistance ?? null,
            manualFocusSupported,
            focusDistanceRange: hw?.focusDistance ? { ...hw.focusDistance } : null,
            latestAnalysis: this.latestAnalysis,
        };
    }
    setZoneMode(mode, spotPoint) {
        this.adapter.setFocusZones(mode, spotPoint);
        this.mode = mode;
        if (spotPoint) {
            this.spotPoint = { x: spotPoint.x, y: spotPoint.y };
        }
        this.latestAnalysis = null;
        this.onAnalysis(null);
        this.notify();
        return this.getState();
    }
    /**
     * Maps a normalized [0..1] touch-to-focus coordinate inside the displayed viewfinder
     * into source-frame space, sets spot focus, and triggers half-press analysis.
     */
    async touchToFocus(nx, ny) {
        if (!Number.isFinite(nx) || !Number.isFinite(ny) || nx < 0 || nx > 1 || ny < 0 || ny > 1) {
            throw new CameraEngineError('INVALID_PARAMS', 'Touch-to-focus coordinates must be finite in [0, 1]');
        }
        const geom = this.getGeometry();
        const mapped = geom ? mapViewfinderPointToSource(nx, ny, geom) : { x: nx, y: ny };
        this.setZoneMode('spot', mapped);
        if (this.adapter.lifecycleState === 'running') {
            const hp = await this.adapter.halfPressFocus();
            if (hp.analysis) {
                this.latestAnalysis = hp.analysis;
                this.onAnalysis(hp.analysis);
            }
        }
        this.notify();
        return this.getState();
    }
    async setHardwareFocusMode(focusMode, strict = false) {
        const res = await this.adapter.setLensControls({ focusMode }, strict);
        this.notify();
        return res;
    }
    async setManualFocusDistance(distance) {
        const hw = this.adapter.getCapabilities().hardware;
        if (!hw?.focusMode.includes('manual') || !hw?.focusDistance) {
            throw new CameraEngineError('UNSUPPORTED_CAPABILITY', 'Manual focus distance is not supported by the active camera hardware');
        }
        const res = await this.adapter.setLensControls({ focusMode: 'manual', focusDistance: distance }, true);
        this.notify();
        return res;
    }
    dispose() {
        for (const fn of this.unsubEngine)
            fn();
        this.unsubEngine = [];
    }
    notify() {
        this.onChange(this.getState());
    }
}
