import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CameraEngine } from '../dist/src/index.js';
import { createFakeMediaHarness } from '../dist/tests/helpers/fake-media.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const mode = process.argv[2] ?? 'fresh-2mp-scalar';
const useSimd = mode.includes('simd');
const wasmPath = path.resolve(
  __dirname,
  useSimd ? '../pkg/imaging_wasm_simd.wasm' : '../pkg/imaging_wasm.wasm',
);

const mb = (b) => Number((b / (1024 * 1024)).toFixed(1));

function startRssSampler() {
  let peak = process.memoryUsage().rss;
  const timer = setInterval(() => {
    const r = process.memoryUsage().rss;
    if (r > peak) peak = r;
  }, 5);
  return {
    getPeak: () => peak,
    stop: () => {
      clearInterval(timer);
      return peak;
    },
  };
}

async function runSingle(w, h, preset, aspectRatio) {
  const harness = createFakeMediaHarness({ width: w, height: h });
  const engine = new CameraEngine({
    wasmSource: wasmPath,
    env: harness.env,
    profileId: 'classic-ccd',
    outputResolution: { preset, aspectRatio },
  });
  await engine.init();
  await engine.openCamera({ width: w, height: h });
  const preRss = process.memoryUsage().rss;
  const sampler = startRssSampler();
  const res = await engine.fullPressCapture({ format: 'jpeg', quality: 88 });
  const peakRss = sampler.stop();
  const postRss = process.memoryUsage().rss;
  engine.dispose();
  await new Promise((r) => setTimeout(r, 80));
  const idleRss = process.memoryUsage().rss;
  return {
    mode,
    dims: `${res.acquiredResolution.width}x${res.acquiredResolution.height}->${res.actualResolution.width}x${res.actualResolution.height}`,
    preRssMB: mb(preRss),
    peakRssMB: mb(peakRss),
    postRssMB: mb(postRss),
    idleRssMB: mb(idleRss),
    shutterReadyMs: res.timings.shutterReadyMs,
    resizeMs: res.timings.resizeMs,
    imagingMs: res.timings.imagingMs,
    encodeMs: res.timings.encodeMs,
    totalMs: res.timings.totalMs,
    bytesKB: Number((res.image.bytes.byteLength / 1024).toFixed(1)),
  };
}

async function runPost12Mp30() {
  const harness = createFakeMediaHarness({ width: 4032, height: 3024 });
  const engine = new CameraEngine({
    wasmSource: wasmPath,
    env: harness.env,
    profileId: 'classic-ccd',
    outputResolution: { preset: 'native', aspectRatio: '4:3' },
  });
  await engine.init();
  await engine.openCamera({ width: 4032, height: 3024 });
  const pre12 = process.memoryUsage().rss;
  const sampler12 = startRssSampler();
  const r12 = await engine.fullPressCapture({ format: 'jpeg', quality: 88 });
  const peak12 = sampler12.stop();

  // Switch to 2 MP / 4:3 and run 10 consecutive shots (representative post-12MP trend)
  engine.setResolutionPreset('2mp', '4:3');
  const trend = [];
  for (let i = 1; i <= 10; i++) {
    const t = await engine.fullPressCapture({ format: 'jpeg', quality: 88 });
    trend.push({ shot: i, rssMB: mb(process.memoryUsage().rss), totalMs: t.timings.totalMs, resizeMs: t.timings.resizeMs });
  }
  engine.dispose();
  await new Promise((r) => setTimeout(r, 80));
  return {
    mode,
    twelveMp: {
      preRssMB: mb(pre12),
      peakRssMB: mb(peak12),
      totalMs: r12.timings.totalMs,
      resizeMs: r12.timings.resizeMs,
      imagingMs: r12.timings.imagingMs,
      encodeMs: r12.timings.encodeMs,
    },
    post12Mp2MpTrend: trend,
    finalIdleRssMB: mb(process.memoryUsage().rss),
  };
}

let out;
if (mode === 'fresh-2mp-scalar' || mode === 'fresh-2mp-simd') {
  out = await runSingle(1600, 1200, '2mp', '4:3');
} else if (mode === 'fresh-12mp-scalar') {
  out = await runSingle(4032, 3024, 'native', '4:3');
} else if (mode === 'post-12mp-2mp-scalar') {
  out = await runPost12Mp30();
} else {
  throw new Error(`Unknown mode: ${mode}`);
}
console.log(JSON.stringify(out, null, 2));
