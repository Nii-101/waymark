/* Waymark service worker: app shell works offline; map tiles you've already seen are kept. */
const SHELL = 'waymark-shell-v2';
const TILES = 'waymark-tiles-v1';
const MAX_TILES = 600;
const PRECACHE = [
  './', 'index.html', 'styles.css', 'app.js', 'manifest.webmanifest',
  'icons/icon-192.png', 'icons/icon-512.png',
  'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css',
  'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js',
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(SHELL).then(c => c.addAll(PRECACHE)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k !== SHELL && k !== TILES).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

async function cacheFirst(req, cacheName, limit) {
  const cache = await caches.open(cacheName);
  const hit = await cache.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok) {
    cache.put(req, res.clone());
    if (limit) cache.keys().then(keys => { if (keys.length > limit) keys.slice(0, keys.length - limit).forEach(k => cache.delete(k)); });
  }
  return res;
}
async function networkFirst(req) {
  const cache = await caches.open(SHELL);
  try {
    const res = await fetch(req, { cache: 'no-cache' }); // always check for a newer version, so updates show up at once
    if (res.ok) cache.put(req, res.clone());
    return res;
  } catch (err) {
    const hit = await cache.match(req, { ignoreSearch: true }) || (req.mode === 'navigate' && await cache.match('index.html'));
    if (hit) return hit;
    throw err;
  }
}

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.hostname === 'routing.openstreetmap.de' || url.hostname === 'api.open-meteo.com') return;                    // live path and height lookups: never cached
  if (url.hostname.endsWith('tile.openstreetmap.org')) return e.respondWith(cacheFirst(req, TILES, MAX_TILES));
  if (url.origin === location.origin) return e.respondWith(networkFirst(req)); // fresh when online, cached when not
  e.respondWith(cacheFirst(req, SHELL));                                       // Leaflet and fonts
});
