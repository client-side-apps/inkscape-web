// Offline-first PWA Service Worker for Inkweb
const CACHE_NAME = 'inkweb-v10';
const CORE_ASSETS = [
  './',
  './index.html',
  './about.html',
  './style.css',
  './app.js',
  './favicon.ico',
  './favicon-32x32.png',
  './apple-touch-icon.png',
  './icon.svg',
  './icon-192.png',
  './icon-512.png',
  './manifest.webmanifest',
  './inkscape-core.js',
  './inkscape-core.wasm',
  './inkscape-core.data',
  './js/worker.js',
  './js/engine-client.js',
  './js/state.js',
  './js/persistence.js',
  './js/canvas.js',
  './js/dialogs.js',
  './js/menus.js',
  './js/pro-tools.js',
  './js/importers.js',
  './js/pyodide-ext.js',
  './js/collab.js',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(CORE_ASSETS).catch(() => {}))
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;

  // Cache-first for heavy WASM & data binaries
  if (url.pathname.endsWith('.wasm') || url.pathname.endsWith('.data')) {
    event.respondWith(
      caches.match(event.request).then((cached) => {
        if (cached) return cached;
        return fetch(event.request).then((resp) => {
          if (resp.ok) {
            const copy = resp.clone();
            caches.open(CACHE_NAME).then((c) => c.put(event.request, copy));
          }
          return resp;
        });
      })
    );
    return;
  }

  // Network-first with offline cache fallback for HTML/JS/CSS
  event.respondWith(
    fetch(event.request)
      .then((resp) => {
        if (resp.ok && event.request.method === 'GET') {
          const copy = resp.clone();
          caches.open(CACHE_NAME).then((c) => c.put(event.request, copy));
        }
        return resp;
      })
      .catch(() => caches.match(event.request))
  );
});
