const CACHE = 'finances-v4-shell-__CACHE_VERSION__';
const PRECACHE = [
  '/',
  '/manifest.webmanifest',
  '/ui/styles.css',
  '/ui/app.js',
  '/ui/api.js',
  '/ui/money.js',
  '/ui/ledger-state.js',
  '/ui/format.js',
  '/ui/color.js',
  '/ui/lucide.js',
  '/ui/category-icon.js',
  '/ui/refresh.js',
  '/ui/decide.js',
  '/ui/haptic.js',
  '/ui/sheet.js',
  '/ui/swipe.js',
  '/ui/summary.js',
  '/ui/trends.js',
  '/ui/trends-view.js',
  '/ui/category-picker.js',
  '/ui/bills-view.js',
  '/ui/el.js',
  '/ui/category-avatar.js',
  '/ui/accordion.js',
  '/ui/segmented.js',
  '/ui/buckets.js',
  '/ui/bills.js',
  '/ui/icon.svg',
  '/ui/icons/icon-192.png',
  '/ui/icons/icon-512.png',
  '/ui/icons/icon-512-maskable.png',
  '/ui/icons/apple-touch-icon.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(PRECACHE)));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  if (event.data === 'skipWaiting') self.skipWaiting();
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;
  const path = url.pathname;
  if (path === '/agent/v1' || path.startsWith('/agent/v1/')) return;
  if (path === '/healthz' || path === '/version') {
    event.respondWith(fetch(event.request));
    return;
  }
  if (path === '/ui/v1' || path.startsWith('/ui/v1/')) {
    event.respondWith(fetch(event.request));
    return;
  }
  event.respondWith(cacheFirst(event.request));
});

async function cacheFirst(request) {
  const cached = await caches.match(request);
  if (cached) return cached;
  return fetch(request);
}
