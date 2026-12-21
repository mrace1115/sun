// Offline support. Every same-origin GET is answered from the cache at once and refreshed in the
// background (stale-while-revalidate): the app opens offline, and a new timetable or app version
// shows up on the launch after it was fetched.
const CACHE = 'sun-v3'; // bump when app files must update together (routes.json format)
const PRECACHE = ['./', 'index.html', 'app.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png',
  '../proto/lib.mjs', '../data/meta.json', '../data/plan.json', '../data/stops.json', '../data/routes.json', '../data/types.json'];

self.addEventListener('install', e => e.waitUntil(
  caches.open(CACHE).then(c => c.addAll(PRECACHE)).then(() => self.skipWaiting())));

self.addEventListener('activate', e => e.waitUntil(
  caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim())));

self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || !e.request.url.startsWith(self.location.origin)) return;
  e.respondWith(caches.open(CACHE).then(async cache => {
    const hit = await cache.match(e.request);
    const fresh = fetch(e.request).then(r => { if (r.ok) cache.put(e.request, r.clone()); return r; });
    if (!hit) return fresh;
    e.waitUntil(fresh.catch(() => {})); // offline: keep the cached copy
    return hit;
  }));
});
