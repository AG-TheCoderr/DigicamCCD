/* DIGICAMCCD Offline PWA Service Worker — Versioned App-Scoped Cache */
const CACHE_PREFIX = 'digicamccd-static-';
const CACHE_NAME = `${CACHE_PREFIX}v1.1.1`;

const PRECACHE_ASSETS = [
  './',
  './index.html',
  './manifest.webmanifest',
  './assets/icon-192.png',
  './assets/icon-512.png',
  './src/skins/skin01/skin01.css',
  './pkg/imaging_wasm.wasm',
  './pkg/imaging_wasm_simd.wasm',
  './dist/src/app/main.js',
  './dist/src/index.js',
  './dist/src/camera-engine.js',
  './dist/src/capture-manager.js',
  './dist/src/device-manager.js',
  './dist/src/encoder.js',
  './dist/src/exposure-lens-controller.js',
  './dist/src/focus-analyzer.js',
  './dist/src/frame-pipeline.js',
  './dist/src/imaging-engine.js',
  './dist/src/imaging-worker.js',
  './dist/src/profiles.js',
  './dist/src/resolutions.js',
  './dist/src/sensor-fusion.js',
  './dist/src/types.js',
  './dist/src/wasm-bridge.js',
  './dist/src/worker-host.js',
  './dist/src/bridge/index.js',
  './dist/src/bridge/types.js',
  './dist/src/bridge/camera-controller.js',
  './dist/src/bridge/development-bridge.js',
  './dist/src/bridge/engine-adapter.js',
  './dist/src/bridge/exposure-lens-bridge.js',
  './dist/src/bridge/focus-bridge.js',
  './dist/src/bridge/gallery-bridge.js',
  './dist/src/bridge/menu-bridge.js',
  './dist/src/bridge/resolution-bridge.js',
  './dist/src/bridge/sensor-feedback-bridge.js',
  './dist/src/bridge/session-bridge.js',
  './dist/src/bridge/shooting-mode-bridge.js',
  './dist/src/bridge/shutter-bridge.js',
  './dist/src/bridge/skin-contract.js',
  './dist/src/bridge/viewfinder-bridge.js',
  './dist/src/skins/registry.js',
  './dist/src/skins/skin01/skin01-manifest.js',
  './dist/src/skins/skin01/skin01-adapter.js',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE_ASSETS.map(path => new Request(new URL(path, self.registration.scope), { cache: 'reload' }))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k.startsWith(CACHE_PREFIX) && k !== CACHE_NAME)
            .map((k) => caches.delete(k)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin || !url.href.startsWith(self.registration.scope)) return;

  event.respondWith(
    caches.open(CACHE_NAME).then(cache => cache.match(req, { ignoreSearch: true })).then((cached) => {
      if (cached) return cached;
      return fetch(req)
        .then((res) => {
          if (res && res.status === 200 && res.type === 'basic') {
            const copy = res.clone();
            void caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
          }
          return res;
        })
        .catch(() => {
          if (req.mode === 'navigate') {
            return caches.open(CACHE_NAME).then(cache => cache.match('./index.html'));
          }
          return new Response('Offline', { status: 503 });
        });
    }),
  );
});
