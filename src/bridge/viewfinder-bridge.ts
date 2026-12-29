import { parseAspectRatio } from '../resolutions.js';
import type { AspectRatioPreset, FocusAnalysisFrame, ImagingConfig, RawFrame } from '../types.js';
import type { EngineAdapter } from './engine-adapter.js';
import type {
  ViewfinderFocusBracket,
  ViewfinderFramePacket,
  ViewfinderGeometry,
  ViewfinderGridMode,
  ViewfinderPreviewMode,
  ViewfinderState,
  ViewfinderSurface,
} from './types.js';

/**
 * Pure shared geometry computation so viewfinder framing, AF brackets, touch-to-focus,
 * and final saved output agree across every skin.
 *
 * Example: 1920x1080 with 4:3 -> cropPx { x: 240, y: 0, width: 1440, height: 1080 }.
 */
export function computeViewfinderGeometry(
  sourceWidth: number,
  sourceHeight: number,
  outputAspectRatio: AspectRatioPreset,
  rotationDeg: 0 | 90 | 180 | 270,
  mirroredPreview: boolean,
  mirroredOutput: boolean,
  stillFramingVerified = true,
  digitalZoom = 1,
): ViewfinderGeometry {
  const sw = Math.max(1, Math.round(sourceWidth));
  const sh = Math.max(1, Math.round(sourceHeight));
  const orientedWidth = rotationDeg === 90 || rotationDeg === 270 ? sh : sw;
  const orientedHeight = rotationDeg === 90 || rotationDeg === 270 ? sw : sh;

  let { num, den } = parseAspectRatio(outputAspectRatio);
  // Match portrait orientation envelope just like CaptureManager
  if (orientedHeight > orientedWidth && num > den) {
    [num, den] = [den, num];
  }

  let cropX = 0;
  let cropY = 0;
  let cropW = orientedWidth;
  let cropH = orientedHeight;

  if (num > 0 && den > 0) {
    const targetRatio = num / den;
    const srcRatio = orientedWidth / orientedHeight;
    if (Math.abs(srcRatio - targetRatio) >= 1e-4) {
      if (srcRatio > targetRatio) {
        cropW = Math.max(1, Math.min(orientedWidth, Math.round(orientedHeight * targetRatio)));
        cropX = Math.floor((orientedWidth - cropW) / 2);
      } else {
        cropH = Math.max(1, Math.min(orientedHeight, Math.round(orientedWidth / targetRatio)));
        cropY = Math.floor((orientedHeight - cropH) / 2);
      }
    }
  }

  const safeDigitalZoom = Number.isFinite(digitalZoom) && digitalZoom >= 1 ? digitalZoom : 1;
  if (safeDigitalZoom > 1.0001) {
    let zw = Math.max(2, Math.min(cropW, Math.floor(cropW / safeDigitalZoom)));
    let zh = Math.max(2, Math.min(cropH, Math.floor(cropH / safeDigitalZoom)));
    if (zw > 2 && zw % 2 === 1) zw -= 1;
    if (zh > 2 && zh % 2 === 1) zh -= 1;
    cropW = zw;
    cropH = zh;
    cropX = Math.floor((orientedWidth - cropW) / 2);
    cropY = Math.floor((orientedHeight - cropH) / 2);
  }

  return {
    sourceWidth: sw,
    sourceHeight: sh,
    orientedWidth,
    orientedHeight,
    cropPx: { x: cropX, y: cropY, width: cropW, height: cropH },
    cropNormalized: {
      x: Number((cropX / orientedWidth).toFixed(6)),
      y: Number((cropY / orientedHeight).toFixed(6)),
      width: Number((cropW / orientedWidth).toFixed(6)),
      height: Number((cropH / orientedHeight).toFixed(6)),
    },
    outputAspectRatio,
    effectiveAspect: Number((cropW / cropH).toFixed(6)),
    digitalZoom: safeDigitalZoom,
    rotationDeg,
    mirroredPreview,
    mirroredOutput,
    stillFramingVerified,
  };
}

/**
 * Maps a normalized [0..1] touch-to-focus point inside the displayed viewfinder
 * (accounting for mirrored preview and aspect crop) into oriented source-frame [0..1] coordinates.
 */
export function mapViewfinderPointToSource(
  nx: number,
  ny: number,
  geom: ViewfinderGeometry,
): { x: number; y: number } {
  const clampedX = Math.max(0, Math.min(1, nx));
  const clampedY = Math.max(0, Math.min(1, ny));
  const unmirroredX = geom.mirroredPreview ? 1 - clampedX : clampedX;
  const srcX = geom.cropNormalized.x + unmirroredX * geom.cropNormalized.width;
  const srcY = geom.cropNormalized.y + clampedY * geom.cropNormalized.height;
  return {
    x: Number(Math.max(0, Math.min(1, srcX)).toFixed(6)),
    y: Number(Math.max(0, Math.min(1, srcY)).toFixed(6)),
  };
}

/**
 * Maps FocusAnalyzer normalized source-frame boxes into viewfinder-relative [0..1] coordinates
 * (accounting for crop and mirrored preview) so every skin draws identical AF bracket positions.
 */
export function mapFocusZonesToViewfinder(
  analysis: FocusAnalysisFrame | null,
  geom: ViewfinderGeometry | null,
): ViewfinderFocusBracket[] {
  if (!analysis || analysis.zones.length === 0) return [];
  const crop = geom?.cropNormalized ?? { x: 0, y: 0, width: 1, height: 1 };
  const mirrored = geom?.mirroredPreview ?? false;
  const out: ViewfinderFocusBracket[] = [];

  for (const z of analysis.zones) {
    const vx0 = (z.x - crop.x) / crop.width;
    const vy0 = (z.y - crop.y) / crop.height;
    const vw = z.width / crop.width;
    const vh = z.height / crop.height;
    // Clip to visible viewfinder [0..1]
    const cx0 = Math.max(0, Math.min(1, vx0));
    const cy0 = Math.max(0, Math.min(1, vy0));
    const cx1 = Math.max(0, Math.min(1, vx0 + vw));
    const cy1 = Math.max(0, Math.min(1, vy0 + vh));
    const cw = cx1 - cx0;
    const ch = cy1 - cy0;
    if (cw <= 0.005 || ch <= 0.005) continue;

    const finalX = mirrored ? 1 - (cx0 + cw) : cx0;
    out.push({
      id: z.id,
      x: Number(finalX.toFixed(4)),
      y: Number(cy0.toFixed(4)),
      width: Number(cw.toFixed(4)),
      height: Number(ch.toFixed(4)),
      active: z.active,
      suppressed: z.suppressed,
      sharpness: z.sharpness,
      confidence: z.confidence,
    });
  }
  return out;
}

/**
 * Module 3: Viewfinder Bridge
 *
 * Reusable backpressure-aware viewfinder frame router:
 * - Single subscription to EngineAdapter frame pipeline shared by any number of surfaces.
 * - Suspends automatically when hidden or zero surfaces attached.
 * - Preserves last frame during temporary still-capture interruptions.
 * - Crops to exact shared output framing before optional lightweight CCD preview approximation.
 * - Never runs full-resolution WASM CCD development on preview frames.
 */
export class ViewfinderBridge {
  private readonly adapter: EngineAdapter;
  private readonly getAspectRatio: () => AspectRatioPreset;
  private readonly getDigitalZoom: () => number;
  private readonly getImagingConfig: () => ImagingConfig;
  private readonly onChange: (state: ViewfinderState) => void;
  private readonly onGeometry: (geom: ViewfinderGeometry) => void;

  private readonly surfaces = new Map<string, ViewfinderSurface>();
  private stopFrameSub: (() => void) | null = null;
  private hidden = false;
  private previewMode: ViewfinderPreviewMode = 'unprocessed';
  private maxPreviewEdge = 480;
  private targetFps = 24;
  private gridMode: ViewfinderGridMode = 'off';
  private showHorizon = false;
  private showHistogram = false;
  private mirrorFrontPreview = true;
  private mirrorFrontOutput = false;
  private preservingLastFrame = false;
  private lastDeliverMs = 0;
  private geometry: ViewfinderGeometry | null = null;
  private lastPacket: ViewfinderFramePacket | null = null;
  private lastFocusAnalysis: FocusAnalysisFrame | null = null;
  private focusBrackets: ViewfinderFocusBracket[] = [];
  private histogram: number[] | null = null;
  private scratchRgba = new Uint8ClampedArray(0);

  constructor(
    adapter: EngineAdapter,
    deps: {
      getAspectRatio: () => AspectRatioPreset;
      getDigitalZoom?: () => number;
      getImagingConfig: () => ImagingConfig;
      onChange: (state: ViewfinderState) => void;
      onGeometry: (geom: ViewfinderGeometry) => void;
    },
  ) {
    this.adapter = adapter;
    this.getAspectRatio = deps.getAspectRatio;
    this.getDigitalZoom = deps.getDigitalZoom ?? (() => 1);
    this.getImagingConfig = deps.getImagingConfig;
    this.onChange = deps.onChange;
    this.onGeometry = deps.onGeometry;
  }

  getState(): ViewfinderState {
    return {
      active: this.stopFrameSub !== null,
      hidden: this.hidden,
      surfaceCount: this.surfaces.size,
      previewMode: this.previewMode,
      previewQuality: this.previewMode === 'ccd-approx' ? 'ccd-approx-fast' : 'native-preview',
      maxPreviewEdge: this.maxPreviewEdge,
      targetFps: this.targetFps,
      gridMode: this.gridMode,
      showHorizon: this.showHorizon,
      showHistogram: this.showHistogram,
      mirrorFrontPreview: this.mirrorFrontPreview,
      mirrorFrontOutput: this.mirrorFrontOutput,
      preservingLastFrame: this.preservingLastFrame,
      geometry: this.geometry ? { ...this.geometry, cropPx: { ...this.geometry.cropPx }, cropNormalized: { ...this.geometry.cropNormalized } } : null,
      focusBrackets: this.focusBrackets.map((b) => ({ ...b })),
      histogram: this.histogram ? [...this.histogram] : null,
    };
  }

  attachSurface(surface: ViewfinderSurface): () => void {
    this.surfaces.set(surface.id, surface);
    if (this.geometry) {
      try {
        surface.onGeometry?.(this.geometry);
      } catch {
        // isolate surface errors
      }
    }
    this.syncSubscription();
    this.notify();
    return () => {
      this.surfaces.delete(surface.id);
      this.syncSubscription();
      this.notify();
    };
  }

  setOptions(
    patch: Partial<
      Pick<
        ViewfinderState,
        | 'previewMode'
        | 'gridMode'
        | 'showHorizon'
        | 'showHistogram'
        | 'mirrorFrontPreview'
        | 'mirrorFrontOutput'
        | 'hidden'
        | 'maxPreviewEdge'
        | 'targetFps'
      >
    >,
  ): ViewfinderState {
    if (patch.previewMode !== undefined) this.previewMode = patch.previewMode;
    if (patch.gridMode !== undefined) this.gridMode = patch.gridMode;
    if (patch.showHorizon !== undefined) this.showHorizon = patch.showHorizon;
    if (patch.showHistogram !== undefined) {
      this.showHistogram = patch.showHistogram;
      if (!this.showHistogram) this.histogram = null;
    }
    if (patch.mirrorFrontPreview !== undefined) this.mirrorFrontPreview = patch.mirrorFrontPreview;
    if (patch.mirrorFrontOutput !== undefined) this.mirrorFrontOutput = patch.mirrorFrontOutput;
    if (patch.hidden !== undefined) this.hidden = patch.hidden;
    if (patch.maxPreviewEdge !== undefined && Number.isFinite(patch.maxPreviewEdge)) {
      this.maxPreviewEdge = Math.max(120, Math.min(960, Math.round(patch.maxPreviewEdge)));
    }
    if (patch.targetFps !== undefined && Number.isFinite(patch.targetFps)) {
      this.targetFps = Math.max(5, Math.min(60, Math.round(patch.targetFps)));
    }
    this.syncSubscription();
    this.recomputeFocusBrackets();
    this.notify();
    return this.getState();
  }

  setCapturingHold(active: boolean): void {
    if (this.preservingLastFrame === active) return;
    this.preservingLastFrame = active;
    if (active && this.lastPacket && this.surfaces.size > 0 && !this.hidden) {
      const held: ViewfinderFramePacket = { ...this.lastPacket, preservedLastFrame: true };
      for (const s of this.surfaces.values()) {
        try {
          s.onFrame(held);
        } catch {
          // isolate
        }
      }
    }
    this.notify();
  }

  updateFocusAnalysis(analysis: FocusAnalysisFrame | null): void {
    this.lastFocusAnalysis = analysis;
    this.recomputeFocusBrackets();
    this.notify();
  }

  refreshGeometryForAspect(): void {
    if (!this.geometry) return;
    const next = computeViewfinderGeometry(
      this.geometry.sourceWidth,
      this.geometry.sourceHeight,
      this.getAspectRatio(),
      this.geometry.rotationDeg,
      this.geometry.mirroredPreview,
      this.mirrorFrontOutput,
      this.geometry.stillFramingVerified,
      this.getDigitalZoom(),
    );
    this.applyGeometry(next);
  }

  /** Direct frame ingestion helper (also useful for deterministic framing tests). */
  processFrame(frame: RawFrame): ViewfinderFramePacket | null {
    if (this.hidden || this.surfaces.size === 0) return null;
    if (frame.sessionId !== this.adapter.sessionId) return null;

    const now = performance.now();
    const minInterval = 1000 / Math.max(1, this.targetFps);
    if (this.lastDeliverMs > 0 && now - this.lastDeliverMs < minInterval * 0.75) {
      return null;
    }
    this.lastDeliverMs = now;

    const device = this.adapter.getCapabilities().device;
    const isFront = device?.facingMode === 'user';
    const mirroredPreview = isFront ? this.mirrorFrontPreview : false;
    const mirroredOutput = isFront ? this.mirrorFrontOutput : false;
    const caps = this.adapter.getCapabilities();

    const geom = computeViewfinderGeometry(
      frame.width,
      frame.height,
      this.getAspectRatio(),
      0, // FramePipeline frames are already oriented
      mirroredPreview,
      mirroredOutput,
      !caps.takePhotoSupported,
      this.getDigitalZoom(),
    );
    this.applyGeometry(geom);

    // Crop & adaptively downsample to maxPreviewEdge (never upscaling)
    const { x: cx, y: cy, width: cw, height: ch } = geom.cropPx;
    const longEdge = Math.max(cw, ch);
    const scale = longEdge > this.maxPreviewEdge ? longEdge / this.maxPreviewEdge : 1;
    const outW = Math.max(1, Math.round(cw / scale));
    const outH = Math.max(1, Math.round(ch / scale));
    const needed = outW * outH * 4;
    if (this.scratchRgba.length < needed) {
      this.scratchRgba = new Uint8ClampedArray(needed);
    }
    const dst = this.scratchRgba.subarray(0, needed);
    const src = frame.rgba;
    const fw = frame.width;

    const doCcdApprox = this.previewMode === 'ccd-approx';
    const imgCfg = doCcdApprox ? this.getImagingConfig() : null;
    const m = imgCfg?.colorMatrix;
    const evGain = imgCfg ? Math.pow(2, imgCfg.exposureEv) : 1;
    const contrast = imgCfg ? imgCfg.contrast : 1;
    const hist = this.showHistogram ? new Uint16Array(16) : undefined;

    for (let dy = 0; dy < outH; dy++) {
      const sy = Math.min(frame.height - 1, cy + Math.floor((dy * ch) / outH));
      const dstRow = dy * outW * 4;
      for (let dx = 0; dx < outW; dx++) {
        const mappedDx = mirroredPreview ? outW - 1 - dx : dx;
        const sx = Math.min(fw - 1, cx + Math.floor((mappedDx * cw) / outW));
        const si = (sy * fw + sx) * 4;
        let r = src[si]!;
        let g = src[si + 1]!;
        let b = src[si + 2]!;

        if (doCcdApprox && imgCfg?.enabled && m) {
          const nr = (r / 255) * evGain;
          const ng = (g / 255) * evGain;
          const nb = (b / 255) * evGain;
          const cr = ((m[0] * nr + m[1] * ng + m[2] * nb - 0.5) * contrast + 0.5) * 255;
          const cg = ((m[3] * nr + m[4] * ng + m[5] * nb - 0.5) * contrast + 0.5) * 255;
          const cb = ((m[6] * nr + m[7] * ng + m[8] * nb - 0.5) * contrast + 0.5) * 255;
          r = cr < 0 ? 0 : cr > 255 ? 255 : cr | 0;
          g = cg < 0 ? 0 : cg > 255 ? 255 : cg | 0;
          b = cb < 0 ? 0 : cb > 255 ? 255 : cb | 0;
        }

        const di = dstRow + dx * 4;
        dst[di] = r;
        dst[di + 1] = g;
        dst[di + 2] = b;
        dst[di + 3] = 255;

        if (hist) {
          const luma = (r * 77 + g * 150 + b * 29) >> 8;
          hist[luma >> 4]!++;
        }
      }
    }

    if (hist) {
      this.histogram = Array.from(hist);
    }

    const packet: ViewfinderFramePacket = {
      sessionId: frame.sessionId,
      frameId: frame.id,
      timestampMs: frame.timestampMs,
      width: outW,
      height: outH,
      rgba: new Uint8ClampedArray(dst),
      previewMode: this.previewMode,
      previewQuality: doCcdApprox ? 'ccd-approx-fast' : 'native-preview',
      geometry: geom,
      preservedLastFrame: false,
      histogram: hist,
    };
    this.lastPacket = packet;

    for (const s of this.surfaces.values()) {
      try {
        s.onFrame(packet);
      } catch {
        // Isolate surface errors
      }
    }
    return packet;
  }

  dispose(): void {
    this.surfaces.clear();
    this.syncSubscription();
    this.lastPacket = null;
    this.geometry = null;
    this.focusBrackets = [];
  }

  private syncSubscription(): void {
    const shouldRun = !this.hidden && this.surfaces.size > 0;
    if (shouldRun && !this.stopFrameSub) {
      this.stopFrameSub = this.adapter.subscribeFrames((frame) => {
        if (!this.preservingLastFrame) {
          this.processFrame(frame);
        }
      });
    } else if (!shouldRun && this.stopFrameSub) {
      this.stopFrameSub();
      this.stopFrameSub = null;
    }
  }

  private applyGeometry(next: ViewfinderGeometry): void {
    const changed =
      !this.geometry ||
      this.geometry.sourceWidth !== next.sourceWidth ||
      this.geometry.sourceHeight !== next.sourceHeight ||
      this.geometry.cropPx.x !== next.cropPx.x ||
      this.geometry.cropPx.y !== next.cropPx.y ||
      this.geometry.cropPx.width !== next.cropPx.width ||
      this.geometry.cropPx.height !== next.cropPx.height ||
      this.geometry.mirroredPreview !== next.mirroredPreview ||
      this.geometry.outputAspectRatio !== next.outputAspectRatio;

    this.geometry = next;
    this.recomputeFocusBrackets();
    if (changed) {
      for (const s of this.surfaces.values()) {
        try {
          s.onGeometry?.(next);
        } catch {
          // isolate
        }
      }
      this.onGeometry(next);
      this.notify();
    }
  }

  private recomputeFocusBrackets(): void {
    this.focusBrackets = mapFocusZonesToViewfinder(this.lastFocusAnalysis, this.geometry);
  }

  private notify(): void {
    this.onChange(this.getState());
  }
}
