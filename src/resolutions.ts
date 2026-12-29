import {
  AspectRatioPreset,
  CameraEngineError,
  OutputResolutionConfig,
  ResolutionPlan,
  ResolutionPresetId,
  ResolutionPresetSpec,
} from './types.js';

/**
 * Authentic compact digicam 4:3 resolution presets plus native maximum.
 * Default is explicitly 2 MP / 4:3 for fast mobile development and classic digicam framing.
 */
export const DIGICAM_RESOLUTION_PRESETS: Readonly<Record<ResolutionPresetId, ResolutionPresetSpec>> = {
  '8mp': { id: '8mp', label: '8 MP', approxMegapixels: 8, width: 3264, height: 2448 },
  '5mp': { id: '5mp', label: '5 MP', approxMegapixels: 5, width: 2592, height: 1944 },
  '4mp': { id: '4mp', label: '4 MP', approxMegapixels: 4, width: 2304, height: 1728 },
  '2mp': { id: '2mp', label: '2 MP', approxMegapixels: 2, width: 1600, height: 1200 },
  '1mp': { id: '1mp', label: '1 MP', approxMegapixels: 1, width: 1152, height: 864 },
  '0.5mp': { id: '0.5mp', label: '0.5 MP', approxMegapixels: 0.5, width: 800, height: 600 },
  vga: { id: 'vga', label: 'VGA', approxMegapixels: 0.3, width: 640, height: 480 },
  qvga: { id: 'qvga', label: 'QVGA', approxMegapixels: 0.08, width: 320, height: 240 },
  native: { id: 'native', label: 'Native Max', approxMegapixels: null, width: null, height: null },
};

export const VALID_RESOLUTION_PRESETS = Object.keys(
  DIGICAM_RESOLUTION_PRESETS,
) as ResolutionPresetId[];

export const VALID_ASPECT_RATIOS: readonly AspectRatioPreset[] = [
  '4:3',
  '3:2',
  '16:9',
  '1:1',
  'native',
] as const;

export const DEFAULT_OUTPUT_RESOLUTION: OutputResolutionConfig = {
  preset: '2mp',
  aspectRatio: '4:3',
};

export function parseAspectRatio(ratio: AspectRatioPreset): { num: number; den: number } {
  switch (ratio) {
    case '4:3':
      return { num: 4, den: 3 };
    case '3:2':
      return { num: 3, den: 2 };
    case '16:9':
      return { num: 16, den: 9 };
    case '1:1':
      return { num: 1, den: 1 };
    case 'native':
      return { num: 0, den: 0 };
    default:
      throw new CameraEngineError('INVALID_PARAMS', `Unsupported aspect ratio: ${String(ratio)}`);
  }
}

export function validateResolutionPreset(preset: unknown): ResolutionPresetId {
  if (typeof preset !== 'string' || !(preset in DIGICAM_RESOLUTION_PRESETS)) {
    throw new CameraEngineError(
      'INVALID_PARAMS',
      `Invalid resolution preset "${String(preset)}"`,
      { valid: VALID_RESOLUTION_PRESETS },
    );
  }
  return preset as ResolutionPresetId;
}

export function validateAspectRatio(ratio: unknown): AspectRatioPreset {
  if (typeof ratio !== 'string' || !VALID_ASPECT_RATIOS.includes(ratio as AspectRatioPreset)) {
    throw new CameraEngineError(
      'INVALID_PARAMS',
      `Invalid aspect ratio "${String(ratio)}"`,
      { valid: VALID_ASPECT_RATIOS },
    );
  }
  return ratio as AspectRatioPreset;
}

/**
 * Computes the honest crop + downsample target for a preset and aspect ratio.
 * Fits inside the preset's 4:3 bounding box while maintaining exact aspect ratio
 * and NEVER upscaling beyond the acquired frame dimensions.
 * Rejects invalid or partial explicit width/height pairs consistently.
 */
export function buildResolutionPlan(
  preset: ResolutionPresetId,
  aspectRatio: AspectRatioPreset,
  explicitWidth?: number,
  explicitHeight?: number,
): ResolutionPlan {
  validateResolutionPreset(preset);
  validateAspectRatio(aspectRatio);
  const { num, den } = parseAspectRatio(aspectRatio);

  if (explicitWidth !== undefined || explicitHeight !== undefined) {
    if (explicitWidth === undefined || explicitHeight === undefined) {
      throw new CameraEngineError(
        'INVALID_PARAMS',
        'Both requestedWidth and requestedHeight must be provided together (partial dimensions rejected)',
      );
    }
    if (
      typeof explicitWidth !== 'number' ||
      typeof explicitHeight !== 'number' ||
      !Number.isFinite(explicitWidth) ||
      !Number.isFinite(explicitHeight) ||
      explicitWidth <= 0 ||
      explicitHeight <= 0
    ) {
      throw new CameraEngineError(
        'INVALID_PARAMS',
        'Requested width and height must be positive finite numbers',
      );
    }
    return {
      preset,
      aspectRatio,
      requestedWidth: Math.round(explicitWidth),
      requestedHeight: Math.round(explicitHeight),
      aspectNum: num,
      aspectDen: den,
    };
  }

  const spec = DIGICAM_RESOLUTION_PRESETS[preset];
  if (spec.width === null || spec.height === null) {
    return {
      preset,
      aspectRatio,
      requestedWidth: null,
      requestedHeight: null,
      aspectNum: num,
      aspectDen: den,
    };
  }

  // Fit target aspect ratio cleanly inside the preset's long-edge envelope (no stretching)
  if (num === 0 || den === 0 || (num === 4 && den === 3)) {
    return {
      preset,
      aspectRatio,
      requestedWidth: spec.width,
      requestedHeight: spec.height,
      aspectNum: num,
      aspectDen: den,
    };
  }

  const longEdge = spec.width;
  const targetRatio = num / den;
  let w: number;
  let h: number;
  if (targetRatio >= 1) {
    w = longEdge;
    h = Math.max(1, Math.round(longEdge / targetRatio));
  } else {
    h = longEdge;
    w = Math.max(1, Math.round(longEdge * targetRatio));
  }
  if (w > 2 && w % 2 === 1) w -= 1;
  if (h > 2 && h % 2 === 1) h -= 1;

  return {
    preset,
    aspectRatio,
    requestedWidth: w,
    requestedHeight: h,
    aspectNum: num,
    aspectDen: den,
  };
}
