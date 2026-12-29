import { CameraEngineError, } from './types.js';
export const VALID_FOCUS_ZONE_MODES = [
    'grid-3x3',
    'grid-5x3',
    'center-weighted',
    'spot',
];
/**
 * Lightweight multi-zone contrast/sharpness focus analyzer for future digicam AF-bracket overlays.
 *
 * - Anti-aliased box-averaged luminance proxy downsampling (<= 160px long edge).
 * - Multi-scale coherent edge detection + local gradient orientation coherence + noise-floor
 *   estimation so static random noise, changing noise, flat surfaces, saturated highlights,
 *   repetitive checkerboard aliasing, and motion blur never receive active focus brackets.
 * - Distinguishes unknown motion sensor availability from measured stationary motion.
 * - Resets temporal statistics automatically on session change or mode change.
 * - HONESTY: Contrast stability is an analysis result, never a confirmed hardware AF lock.
 */
export class FocusAnalyzer {
    mode = 'grid-3x3';
    spotPoint = { x: 0.5, y: 0.5 };
    listeners = new Set();
    lastAnalyzedMs = 0;
    minIntervalMs = 120;
    lastFrame = null;
    lastSessionId = -1;
    emaSharpness = 0;
    prevLuma = new Uint8Array(0);
    prevLumaW = 0;
    prevLumaH = 0;
    stableStreak = 0;
    lumaBuf = new Uint8Array(0);
    coarseBuf = new Uint8Array(0);
    forceActive = false;
    get zoneMode() {
        return this.mode;
    }
    get latestAnalysis() {
        return this.lastFrame;
    }
    get isActive() {
        return this.listeners.size > 0 || this.forceActive;
    }
    setMode(mode, spotPoint) {
        if (!VALID_FOCUS_ZONE_MODES.includes(mode)) {
            throw new CameraEngineError('INVALID_PARAMS', `Invalid focus zone mode "${String(mode)}"`, {
                valid: VALID_FOCUS_ZONE_MODES,
            });
        }
        if (spotPoint) {
            if (!Number.isFinite(spotPoint.x) ||
                !Number.isFinite(spotPoint.y) ||
                spotPoint.x < 0 ||
                spotPoint.x > 1 ||
                spotPoint.y < 0 ||
                spotPoint.y > 1) {
                throw new CameraEngineError('INVALID_PARAMS', 'spotPoint coordinates must be finite in [0, 1]');
            }
            this.spotPoint = { x: spotPoint.x, y: spotPoint.y };
        }
        this.mode = mode;
        this.resetTemporal();
    }
    setForceActive(active) {
        this.forceActive = active;
    }
    subscribe(listener) {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    }
    resetTemporal() {
        this.emaSharpness = 0;
        this.stableStreak = 0;
        this.lastFrame = null;
        this.lastAnalyzedMs = 0;
        this.prevLumaW = 0;
        this.prevLumaH = 0;
    }
    ingestFrame(frame, stability, hardwareFocusSupported, bypassThrottle = false) {
        if (!this.isActive && !bypassThrottle)
            return null;
        if (frame && frame.sessionId !== this.lastSessionId) {
            this.resetTemporal();
            this.lastSessionId = frame.sessionId;
        }
        const now = performance.now();
        const cadence = this.stableStreak >= 3 ? this.minIntervalMs * 2 : this.minIntervalMs;
        if (!bypassThrottle && now - this.lastAnalyzedMs < cadence) {
            return null;
        }
        this.lastAnalyzedMs = now;
        const result = this.analyzeRawFrame(frame, stability, hardwareFocusSupported);
        this.lastFrame = result;
        for (const fn of [...this.listeners]) {
            try {
                fn(result);
            }
            catch {
                // Isolate subscriber errors
            }
        }
        return result;
    }
    analyzeRawFrame(frame, stability, hardwareFocusSupported) {
        const motionStatus = !stability || stability.motionMeasured === false
            ? 'unknown'
            : stability.motion.angularSpeedDegPerSec > 25 || stability.motion.linearAccelMps2 > 2.5
                ? 'moving'
                : 'stationary';
        const motionHigh = motionStatus === 'moving';
        if (!frame || frame.width < 8 || frame.height < 8 || frame.rgba.byteLength < frame.width * frame.height * 4) {
            this.resetTemporal();
            return {
                sessionId: frame?.sessionId ?? 0,
                frameTimestampMs: frame?.timestampMs ?? performance.now(),
                mode: this.mode,
                state: 'unavailable',
                motionStatus,
                hardwareFocusSupported,
                hardwareFocusLockConfirmed: false,
                overallSharpness: 0,
                overallConfidence: 0,
                activeZoneIds: [],
                zones: [],
            };
        }
        // Auto-reset temporal statistics on session change
        if (frame.sessionId !== this.lastSessionId) {
            this.resetTemporal();
            this.lastSessionId = frame.sessionId;
        }
        // 1. Anti-aliased box-averaged RGBA -> compact luminance proxy (max 160px long edge)
        const maxEdge = 160;
        const fw = frame.width;
        const fh = frame.height;
        const longEdge = Math.max(fw, fh);
        const scale = longEdge > maxEdge ? longEdge / maxEdge : 1;
        const lw = Math.max(8, Math.round(fw / scale));
        const lh = Math.max(8, Math.round(fh / scale));
        const needed = lw * lh;
        if (this.lumaBuf.length < needed) {
            this.lumaBuf = new Uint8Array(needed);
        }
        const luma = this.lumaBuf;
        const rgba = frame.rgba;
        if (scale === 1 && lw === fw && lh === fh) {
            for (let i = 0, p = 0; i < needed; i++, p += 4) {
                luma[i] = (rgba[p] * 77 + rgba[p + 1] * 150 + rgba[p + 2] * 29) >> 8;
            }
        }
        else {
            for (let y = 0; y < lh; y++) {
                const sy0 = Math.floor((y * fh) / lh);
                const sy1 = Math.max(sy0 + 1, Math.floor(((y + 1) * fh) / lh));
                const dstRow = y * lw;
                for (let x = 0; x < lw; x++) {
                    const sx0 = Math.floor((x * fw) / lw);
                    const sx1 = Math.max(sx0 + 1, Math.floor(((x + 1) * fw) / lw));
                    let acc = 0;
                    let cnt = 0;
                    for (let sy = sy0; sy < sy1; sy++) {
                        let si = (sy * fw + sx0) * 4;
                        for (let sx = sx0; sx < sx1; sx++) {
                            acc += (rgba[si] * 77 + rgba[si + 1] * 150 + rgba[si + 2] * 29) >> 8;
                            si += 4;
                            cnt++;
                        }
                    }
                    luma[dstRow + x] = cnt > 0 ? Math.round(acc / cnt) : 0;
                }
            }
        }
        // 2. Build 2x box-smoothed coarse scale for multi-scale coherent edge confirmation
        const cw = Math.max(4, lw >> 1);
        const ch = Math.max(4, lh >> 1);
        const cNeeded = cw * ch;
        if (this.coarseBuf.length < cNeeded) {
            this.coarseBuf = new Uint8Array(cNeeded);
        }
        const coarse = this.coarseBuf;
        for (let y = 0; y < ch; y++) {
            const y0 = y * 2;
            const y1 = Math.min(lh - 1, y0 + 1);
            const r0 = y0 * lw;
            const r1 = y1 * lw;
            const dr = y * cw;
            for (let x = 0; x < cw; x++) {
                const x0 = x * 2;
                const x1 = Math.min(lw - 1, x0 + 1);
                coarse[dr + x] = (luma[r0 + x0] + luma[r0 + x1] + luma[r1 + x0] + luma[r1 + x1] + 2) >> 2;
            }
        }
        // Detect global changing random noise via mean absolute frame-to-frame pixel delta
        let frameNoiseDelta = 0;
        const hasPrev = this.prevLumaW === lw && this.prevLumaH === lh && this.prevLuma.length >= needed;
        if (hasPrev) {
            let diffSum = 0;
            const stride = Math.max(1, Math.floor(needed / 1024));
            let samples = 0;
            for (let i = 0; i < needed; i += stride) {
                diffSum += Math.abs(luma[i] - this.prevLuma[i]);
                samples++;
            }
            frameNoiseDelta = samples > 0 ? diffSum / samples : 0;
        }
        const boxes = this.buildZoneBoxes();
        const zones = [];
        let bestScore = -1;
        let bestIdx = -1;
        for (let bi = 0; bi < boxes.length; bi++) {
            const box = boxes[bi];
            const x0 = Math.max(1, Math.floor(box.x * lw));
            const y0 = Math.max(1, Math.floor(box.y * lh));
            const x1 = Math.min(lw - 2, Math.max(x0 + 1, Math.floor((box.x + box.width) * lw)));
            const y1 = Math.min(lh - 2, Math.max(y0 + 1, Math.floor((box.y + box.height) * lh)));
            let count = 0;
            let sumL = 0;
            let sumL2 = 0;
            let clippedCount = 0;
            let tenengradSum = 0;
            let lapNoiseSum = 0;
            let magSum = 0;
            let coherentEdges = 0;
            let neighborDiffSame = 0;
            let neighborDiffTotal = 0;
            for (let y = y0; y <= y1; y++) {
                const row = y * lw;
                const rowUp = (y - 1) * lw;
                const rowDn = (y + 1) * lw;
                for (let x = x0; x <= x1; x++) {
                    const c = luma[row + x];
                    sumL += c;
                    sumL2 += c * c;
                    if (c >= 248)
                        clippedCount++;
                    const ul = luma[rowUp + x - 1];
                    const uc = luma[rowUp + x];
                    const ur = luma[rowUp + x + 1];
                    const ml = luma[row + x - 1];
                    const mr = luma[row + x + 1];
                    const dl = luma[rowDn + x - 1];
                    const dc = luma[rowDn + x];
                    const dr = luma[rowDn + x + 1];
                    const gx = -ul + ur - 2 * ml + 2 * mr - dl + dr;
                    const gy = -ul - 2 * uc - ur + dl + 2 * dc + dr;
                    const gradSq = gx * gx + gy * gy;
                    tenengradSum += gradSq;
                    const mag = Math.sqrt(gradSq);
                    magSum += mag;
                    // Local gradient coherence: real edges extend along a consistent direction to neighbors,
                    // whereas IID random noise or checkerboard aliasing reverses sign rapidly.
                    if (mag > 40) {
                        const gxr = mr - ml;
                        const gyr = dc - uc;
                        const gN_x = ur - ul;
                        const gN_y = (c - uc) * 2;
                        const gS_x = dr - dl;
                        const gS_y = (dc - c) * 2;
                        const alignN = (gxr * gN_x + gyr * gN_y);
                        const alignS = (gxr * gS_x + gyr * gS_y);
                        if (alignN > 0 || alignS > 0) {
                            coherentEdges++;
                        }
                    }
                    // Adjacent-pixel sign consistency (detects high-frequency random noise / 1px checkerboard)
                    const dh = mr - c;
                    const dhl = c - ml;
                    const dv = dc - c;
                    const dvu = c - uc;
                    if (Math.abs(dh) > 6 && Math.abs(dhl) > 6) {
                        neighborDiffTotal++;
                        if (dh * dhl > 0)
                            neighborDiffSame++;
                    }
                    if (Math.abs(dv) > 6 && Math.abs(dvu) > 6) {
                        neighborDiffTotal++;
                        if (dv * dvu > 0)
                            neighborDiffSame++;
                    }
                    // High-frequency noise estimator (Immerkaer 3x3 mask)
                    const hf = Math.abs(ul - 2 * uc + ur - 2 * ml + 4 * c - 2 * mr + dl - 2 * dc + dr);
                    lapNoiseSum += hf;
                    count++;
                }
            }
            if (count === 0) {
                zones.push({
                    id: box.id,
                    row: box.row,
                    col: box.col,
                    x: box.x,
                    y: box.y,
                    width: box.width,
                    height: box.height,
                    sharpness: 0,
                    confidence: 0,
                    active: false,
                    suppressed: true,
                });
                continue;
            }
            // Coarse-scale gradient energy (real structures survive 2x downsampling; random noise drops ~4x)
            const cx0 = Math.max(1, Math.floor(x0 / 2));
            const cy0 = Math.max(1, Math.floor(y0 / 2));
            const cx1 = Math.min(cw - 2, Math.max(cx0, Math.floor(x1 / 2)));
            const cy1 = Math.min(ch - 2, Math.max(cy0, Math.floor(y1 / 2)));
            let coarseGradSum = 0;
            let coarseCount = 0;
            for (let cy = cy0; cy <= cy1; cy++) {
                const crUp = (cy - 1) * cw;
                const cr = cy * cw;
                const crDn = (cy + 1) * cw;
                for (let cx = cx0; cx <= cx1; cx++) {
                    const cgx = -coarse[crUp + cx - 1] + coarse[crUp + cx + 1] -
                        2 * coarse[cr + cx - 1] + 2 * coarse[cr + cx + 1] -
                        coarse[crDn + cx - 1] + coarse[crDn + cx + 1];
                    const cgy = -coarse[crUp + cx - 1] - 2 * coarse[crUp + cx] - coarse[crUp + cx + 1] +
                        coarse[crDn + cx - 1] + 2 * coarse[crDn + cx] + coarse[crDn + cx + 1];
                    coarseGradSum += cgx * cgx + cgy * cgy;
                    coarseCount++;
                }
            }
            const meanCoarseGradSq = coarseCount > 0 ? coarseGradSum / coarseCount : 0;
            const mean = sumL / count;
            const variance = Math.max(0, sumL2 / count - mean * mean);
            const stdDev = Math.sqrt(variance);
            const clippedFrac = clippedCount / count;
            const meanGradSq = tenengradSum / count;
            const estNoiseSigma = (lapNoiseSum / count) * 0.21;
            const noiseFloorSq = estNoiseSigma * estNoiseSigma * 14.0;
            const netSharpness = Math.max(0, meanGradSq - noiseFloorSq) / 1000.0;
            const snr = meanGradSq / Math.max(1, noiseFloorSq + 16);
            // Multi-scale survival ratio: true edges keep >= ~0.25 of fine energy at 2x scale;
            // IID random noise averages out and collapses.
            const multiscaleRatio = meanGradSq > 1 ? meanCoarseGradSq / meanGradSq : 0;
            // Monotonic slope ratio across adjacent pixels: random noise/checkerboard is < 0.35;
            // coherent edges & real blurred/sharp gradients are > 0.45.
            const slopeCoherence = neighborDiffTotal > 8 ? neighborDiffSame / neighborDiffTotal : 0;
            const edgeCoherence = magSum > 0 ? coherentEdges / Math.max(1, count * 0.12) : 0;
            // Suppression gates
            const flatSuppressed = stdDev < 6.0;
            const highlightSuppressed = clippedFrac > 0.65;
            const highFreqNoiseSuppressed = (estNoiseSigma > 10.0 && snr < 1.8) ||
                (neighborDiffTotal > 8 && slopeCoherence < 0.42 && multiscaleRatio < 0.35) ||
                (estNoiseSigma > 6.0 && multiscaleRatio < 0.22);
            const aliasingSuppressed = neighborDiffTotal > 8 && slopeCoherence < 0.28;
            const temporalNoiseSuppressed = hasPrev && frameNoiseDelta > 28 && slopeCoherence < 0.5;
            const suppressed = flatSuppressed ||
                highlightSuppressed ||
                highFreqNoiseSuppressed ||
                aliasingSuppressed ||
                temporalNoiseSuppressed ||
                motionHigh;
            let confidence = 0;
            if (!suppressed) {
                const texConf = Math.min(1, stdDev / 32.0);
                const snrConf = Math.min(1, Math.max(0, (snr - 1.15) / 3.0));
                const msConf = Math.min(1, Math.max(0, (multiscaleRatio - 0.12) / 0.45));
                const cohConf = Math.min(1, Math.max(edgeCoherence * 0.7, slopeCoherence));
                const clipPenalty = Math.max(0, 1 - clippedFrac * 1.4);
                confidence = Number((texConf * snrConf * msConf * cohConf * clipPenalty).toFixed(3));
            }
            const sharpRounded = Number(netSharpness.toFixed(3));
            const weightedScore = sharpRounded * box.weight * confidence;
            if (!suppressed && confidence >= 0.22 && weightedScore > bestScore) {
                bestScore = weightedScore;
                bestIdx = zones.length;
            }
            zones.push({
                id: box.id,
                row: box.row,
                col: box.col,
                x: box.x,
                y: box.y,
                width: box.width,
                height: box.height,
                sharpness: sharpRounded,
                confidence,
                active: false,
                suppressed,
            });
        }
        // Save current luminance proxy for temporal noise detection
        if (this.prevLuma.length < needed) {
            this.prevLuma = new Uint8Array(needed);
        }
        this.prevLuma.set(luma.subarray(0, needed));
        this.prevLumaW = lw;
        this.prevLumaH = lh;
        const activeZoneIds = [];
        let overallSharpness = 0;
        let overallConfidence = 0;
        if (bestIdx >= 0) {
            const best = zones[bestIdx];
            best.active = true;
            activeZoneIds.push(best.id);
            overallSharpness = best.sharpness;
            overallConfidence = best.confidence;
            if (this.mode === 'grid-3x3' || this.mode === 'grid-5x3') {
                for (let i = 0; i < zones.length; i++) {
                    const z = zones[i];
                    if (i !== bestIdx &&
                        !z.suppressed &&
                        z.confidence >= 0.35 &&
                        z.sharpness >= overallSharpness * 0.85) {
                        z.active = true;
                        activeZoneIds.push(z.id);
                    }
                }
            }
        }
        // Temporal consistency assessment
        if (overallConfidence < 0.22 || motionHigh || (hasPrev && frameNoiseDelta > 28)) {
            this.stableStreak = 0;
        }
        else if (this.emaSharpness <= 1e-4) {
            this.emaSharpness = overallSharpness;
            this.stableStreak = 1;
        }
        else {
            const relDelta = Math.abs(overallSharpness - this.emaSharpness) / Math.max(1, this.emaSharpness);
            this.emaSharpness = this.emaSharpness * 0.7 + overallSharpness * 0.3;
            if (relDelta < 0.15) {
                this.stableStreak = Math.min(10, this.stableStreak + 1);
            }
            else {
                this.stableStreak = 0;
            }
        }
        let state;
        if (overallConfidence < 0.22 || activeZoneIds.length === 0) {
            state = 'uncertain';
        }
        else if (this.stableStreak >= 2) {
            state = 'stable';
        }
        else {
            state = 'analyzing';
        }
        return {
            sessionId: frame.sessionId,
            frameTimestampMs: frame.timestampMs,
            mode: this.mode,
            state,
            motionStatus,
            hardwareFocusSupported,
            hardwareFocusLockConfirmed: false,
            overallSharpness,
            overallConfidence,
            activeZoneIds,
            zones,
        };
    }
    buildZoneBoxes() {
        if (this.mode === 'spot') {
            const w = 0.18;
            const h = 0.18;
            const x = Math.max(0.05, Math.min(0.95 - w, this.spotPoint.x - w / 2));
            const y = Math.max(0.05, Math.min(0.95 - h, this.spotPoint.y - h / 2));
            return [{ id: 'spot', row: 0, col: 0, x, y, width: w, height: h, weight: 1.0 }];
        }
        if (this.mode === 'center-weighted') {
            return [
                { id: 'center', row: 0, col: 0, x: 0.35, y: 0.35, width: 0.3, height: 0.3, weight: 1.3 },
                { id: 'mid-ring', row: 0, col: 1, x: 0.2, y: 0.2, width: 0.6, height: 0.6, weight: 0.85 },
            ];
        }
        const cols = this.mode === 'grid-5x3' ? 5 : 3;
        const rows = 3;
        const marginX = 0.12;
        const marginY = 0.14;
        const cellW = (1 - 2 * marginX) / cols;
        const cellH = (1 - 2 * marginY) / rows;
        const boxes = [];
        const midCol = (cols - 1) / 2;
        const midRow = (rows - 1) / 2;
        for (let r = 0; r < rows; r++) {
            for (let c = 0; c < cols; c++) {
                const dist = Math.hypot((c - midCol) / Math.max(1, midCol), (r - midRow) / Math.max(1, midRow));
                const weight = Math.max(0.75, 1.15 - dist * 0.25);
                boxes.push({
                    id: `z-${r}-${c}`,
                    row: r,
                    col: c,
                    x: Number((marginX + c * cellW).toFixed(4)),
                    y: Number((marginY + r * cellH).toFixed(4)),
                    width: Number(cellW.toFixed(4)),
                    height: Number(cellH.toFixed(4)),
                    weight,
                });
            }
        }
        return boxes;
    }
}
