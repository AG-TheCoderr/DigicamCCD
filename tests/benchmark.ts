import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CameraEngine, CameraProfileId, ResolutionPresetId } from '../src/index.js';
import { createFakeMediaHarness } from './helpers/fake-media.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WASM_PATH = path.resolve(__dirname, '../../pkg/imaging_wasm.wasm');

interface BenchRow {
  preset: string;
  resolution: string;
  pipeline: 'neutral' | 'color-only' | 'full-ccd';
  format: 'jpeg' | 'png';
  acquireMs: number;
  orientMs: number;
  resizeMs: number;
  imagingMs: number;
  encodeMs: number;
  transferMs: number;
  totalMs: number;
  outputKB: number;
  peakRssMB: number;
  retainedRssMB: number;
}

/**
 * Sample process RSS continuously at 5 ms intervals during work so peakRssMB reflects
 * actual in-flight peak memory rather than a single post-capture snapshot.
 */
async function measureWithRssSampler<T>(fn: () => Promise<T>): Promise<{ result: T; peakRssMB: number; retainedRssMB: number }> {
  let peak = process.memoryUsage().rss;
  const timer = setInterval(() => {
    const r = process.memoryUsage().rss;
    if (r > peak) peak = r;
  }, 5);
  timer.unref();
  try {
    const result = await fn();
    const after = process.memoryUsage().rss;
    if (after > peak) peak = after;
    return {
      result,
      peakRssMB: Number((peak / (1024 * 1024)).toFixed(1)),
      retainedRssMB: Number((after / (1024 * 1024)).toFixed(1)),
    };
  } finally {
    clearInterval(timer);
  }
}

async function runOne(
  preset: ResolutionPresetId,
  width: number,
  height: number,
  pipeline: 'neutral' | 'color-only' | 'full-ccd',
  format: 'jpeg' | 'png',
): Promise<BenchRow> {
  const harness = createFakeMediaHarness({ width, height });
  const profileId: CameraProfileId =
    pipeline === 'neutral' ? 'neutral-digital' : 'classic-ccd';
  const engine = new CameraEngine({
    wasmSource: WASM_PATH,
    env: harness.env,
    profileId,
    outputResolution: { preset: 'native', aspectRatio: 'native' },
  });

  if (pipeline === 'color-only') {
    // Disable spatial optical/noise passes, keep full fused CCD color science
    engine.setImagingConfig({
      bloom: { threshold: 0.85, strength: 0, radius: 4 },
      halation: { strength: 0, radius: 6 },
      diffusion: { strength: 0, radius: 4 },
      sharpen: { amount: 0, radius: 1, threshold: 0.02 },
      noise: { amount: 0, chroma: 0, readNoise: 0, fixedPatternNoise: 0, seed: 1 },
      lens: { distortionK1: 0, chromaticAberration: 0, vignetteStrength: 0.16, vignetteSoftness: 0.65 },
      opticalSoftness: 0,
    });
  }

  try {
    await engine.init();
    await engine.openCamera({ width, height });
    // Warm up worker once
    await engine.captureStill({ format, quality: 90 });

    const { result, peakRssMB, retainedRssMB } = await measureWithRssSampler(() =>
      engine.captureStill({ format, quality: 90 }),
    );

    return {
      preset,
      resolution: `${width}x${height}`,
      pipeline,
      format,
      acquireMs: result.timings.acquireMs,
      orientMs: result.timings.orientMs,
      resizeMs: result.timings.resizeMs,
      imagingMs: result.timings.imagingMs,
      encodeMs: result.timings.encodeMs,
      transferMs: result.timings.transferMs,
      totalMs: result.timings.totalMs,
      outputKB: Number((result.image.bytes.byteLength / 1024).toFixed(1)),
      peakRssMB,
      retainedRssMB,
    };
  } finally {
    engine.dispose();
  }
}

async function run30CaptureGrowth(): Promise<{
  resolution: string;
  profile: string;
  capture1RssMB: number;
  capture15RssMB: number;
  capture30RssMB: number;
  peakRssMB: number;
  avgTotalMs: number;
}> {
  const harness = createFakeMediaHarness({ width: 1600, height: 1200 });
  const engine = new CameraEngine({
    wasmSource: WASM_PATH,
    env: harness.env,
    profileId: 'classic-ccd',
    outputResolution: { preset: '2mp', aspectRatio: '4:3' },
  });
  let c1 = 0;
  let c15 = 0;
  let c30 = 0;
  let peak = 0;
  let sumMs = 0;

  try {
    await engine.init();
    await engine.openCamera({ width: 1600, height: 1200 });
    for (let i = 1; i <= 30; i++) {
      const m = await measureWithRssSampler(() => engine.captureStill({ format: 'jpeg', quality: 90 }));
      sumMs += m.result.timings.totalMs;
      if (m.peakRssMB > peak) peak = m.peakRssMB;
      if (i === 1) c1 = m.retainedRssMB;
      if (i === 15) c15 = m.retainedRssMB;
      if (i === 30) c30 = m.retainedRssMB;
    }
    return {
      resolution: '1600x1200',
      profile: 'classic-ccd',
      capture1RssMB: c1,
      capture15RssMB: c15,
      capture30RssMB: c30,
      peakRssMB: peak,
      avgTotalMs: Number((sumMs / 30).toFixed(2)),
    };
  } finally {
    engine.dispose();
  }
}

async function main(): Promise<void> {
  const rows: BenchRow[] = [];
  const specs: Array<[ResolutionPresetId, number, number]> = [
    ['qvga', 320, 240],
    ['vga', 640, 480],
    ['0.5mp', 800, 600],
    ['1mp', 1152, 864],
    ['2mp', 1600, 1200],
    ['4mp', 2304, 1728],
    ['5mp', 2592, 1944],
    ['8mp', 3264, 2448],
    ['native', 4032, 3024],
  ];

  for (const [preset, w, h] of specs) {
    rows.push(await runOne(preset, w, h, 'neutral', 'jpeg'));
    rows.push(await runOne(preset, w, h, 'color-only', 'jpeg'));
    rows.push(await runOne(preset, w, h, 'full-ccd', 'jpeg'));
  }

  const repeated30 = await run30CaptureGrowth();

  console.log(
    JSON.stringify(
      {
        environment: 'sandbox-node-wasm-worker-v0.3',
        note: 'Sandbox Node/WASM measurements with 5ms continuous RSS sampling; NOT physical Android handset benchmarks.',
        rows,
        repeated30,
      },
      null,
      2,
    ),
  );
}

void main();
