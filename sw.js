/* Waymark service worker: the app works offline, and map areas you've already looked at are kept. */
const SHELL = 'waymark-shell-v4';
const TILES = 'waymark-tiles-v2';
const MAX_TILES = 900; // vector tiles and map fonts, each small
const PRECACHE = [
  './', 'index.html', 'styles.css', 'app.js', 'mapstyle.js', 'manifest.webmanifest',
  'icons/icon-192.png', 'icons/icon-512.png',
  'https://unpkg.com/maplibre-gl@5.24.2/dist/maplibre-gl.css',
  'https://unpkg.com/maplibre-gl@5.24.2/dist/maplibre-gl.js',
];

self.addEventListener('install', e => {
  // The map's index (where the current tiles live) is asked for before this worker is in charge on a first
  // visit, so fetch a copy now; without it a saved map can't draw offline. Best effort: never blocks install.
  const index = 'https://tiles.openfreemap.org/planet';
  const mapIndex = fetch(index).then(res => res.ok && caches.open(TILES).then(c => c.put(index, res))).catch(() => {});
  e.waitUntil(Promise.all([caches.open(SHELL).then(c => c.addAll(PRECACHE)), mapIndex]).then(() => self.skipWaiting()));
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
async function savedFirst(req) {
  const cache = await caches.open(SHELL);
  const hit = await cache.match(req, { ignoreSearch: req.mode === 'navigate' }) || (req.mode === 'navigate' && await cache.match('index.html'));
  return hit || networkFirst(req);
}
async function networkFirst(req, cacheName = SHELL) {
  const cache = await caches.open(cacheName);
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
  if (url.hostname === 'tiles.openfreemap.org') {
    // Map tiles and fonts never change at a given address, so keep them. The small index that says where
    // the current tiles live does change, so ask for a fresh one and fall back to the saved copy offline.
    return e.respondWith(url.pathname.endsWith('.pbf') ? cacheFirst(req, TILES, MAX_TILES) : networkFirst(req, TILES));
  }
  if (url.origin === location.origin) {
    // The app opens from its saved copy at once, never waiting on the network. Its own update check (and a
    // reload) asks with cache "no-cache", which goes to the server and saves what comes back for next time.
    const fresh = req.cache === 'no-cache' || req.cache === 'reload' || req.cache === 'no-store';
    return e.respondWith(fresh ? networkFirst(req) : savedFirst(req));
  }
  e.respondWith(cacheFirst(req, SHELL));                                       // the map engine and fonts
});
