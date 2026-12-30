const CACHE_NAME = 'email-aja-v15';
const APP_SHELL = [
  '/',
  '/css/rois-tokens.css?v=20261230v1',
  '/styles.css?v=2.1.0',
  '/css/email-telemetry-v2.css?v=2.1.0',
  '/js/theme-init.js?v=2.1.0',
  '/js/studio-webgl-3d.js?v=2.1.0',
  '/js/studio-ux.js?v=2.1.0',
  '/js/email-telemetry-lab.js?v=2.1.0',
  '/app.js?v=2.1.0',
  '/media/email-hero.jpg',
  '/media/email-relay.jpg',
  '/manifest.json',
  '/icon.svg',
  '/icon-192.png',
  '/icon-512.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      // addAll() gagal total jika ada satu URL 404 — tambahkan per URL & abaikan yang gagal
      .then((cache) => Promise.allSettled(APP_SHELL.map((url) => cache.add(url))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

function isCacheable(res) {
  // Jangan pernah menyimpan error 4xx/5xx, redirect, atau response opaque ke cache
  return Boolean(res) && res.ok && res.status === 200 && res.type !== 'opaque';
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return; // font/CDN eksternal: langsung ke network
  if (url.pathname.startsWith('/api/')) return; // API selalu real-time

  // Navigasi halaman: network-first, fallback ke shell yang di-cache saat offline
  if (request.mode === 'navigate' || url.pathname === '/' || url.pathname === '/index.html') {
    event.respondWith(
      fetch(request)
        .then((res) => {
          if (isCacheable(res)) {
            const clone = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put('/index.html', clone)).catch(() => {});
          }
          return res;
        })
        .catch(() => caches.match('/index.html').then((cached) => cached || caches.match('/')))
    );
    return;
  }

  // Aset statis: exact URL match (query ?v= wajib menembus cache lama) + stale-while-revalidate
  event.respondWith(
    caches.match(request).then((cached) => {
      const network = fetch(request)
        .then((res) => {
          if (isCacheable(res)) {
            const clone = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, clone)).catch(() => {});
          }
          return res;
        })
        .catch(() => cached);
      return cached || network;
    })
  );
});
