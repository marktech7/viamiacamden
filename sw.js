const CACHE_NAME = 'via-mia-v33';
const ASSETS = [
  '/',
  '/index.html',
  '/css/styles.css',
  '/js/scripts.js',
  '/js/config.js',
  '/js/cart.js',
  '/img/hero-pizza.webp',
  '/img/new logo.jpeg',
  '/img/coupons.webp',
  '/img/favicon.ico',
  '/img/favicon-16x16.png',
  '/img/favicon-32x32.png',
  '/img/apple-touch-icon.png',
  '/img/android-chrome-192x192.png',
  '/img/android-chrome-512x512.png',
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(cache => cache.addAll(ASSETS))
  );
  self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys =>
      Promise.all(keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', event => {
  // Only serve same-origin GET requests via the cache/network logic below.
  // Let checkout POSTs and cross-origin requests (Stripe JS, the charge
  // endpoint) go straight to network, untouched.
  if (event.request.method !== 'GET' ||
      new URL(event.request.url).origin !== self.location.origin) {
    return;
  }
  // NETWORK-FIRST as of 2026-09-15 (was cache-first). Cache-first meant a
  // deploy was invisible to any browser with a prior visit until a whole
  // new service-worker install+activate cycle finished - in practice that
  // took 1-2 manual reloads, which repeatedly looked like "the fix didn't
  // go out" during tonight's incident even when it had. Network-first shows
  // the latest deployed version immediately whenever the device is online,
  // and still falls back to the cache so the site keeps working if the
  // connection drops - just no longer serves stale content by default.
  event.respondWith(
    fetch(event.request)
      .then(response => {
        const copy = response.clone();
        caches.open(CACHE_NAME).then(cache => cache.put(event.request, copy));
        return response;
      })
      .catch(() => caches.match(event.request))
  );
});
