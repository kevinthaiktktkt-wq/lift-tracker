/*
 * Service Worker: legt die App-Dateien beim ersten Besuch im Cache ab,
 * danach startet die App auch ohne Internet.
 *
 * WICHTIG: Bei JEDER Änderung an App-Dateien die Zahl bei VERSION erhöhen
 * (z. B. 'v2'). Nur dann erkennt der Browser, dass es eine neue Version gibt,
 * und lädt alles neu.
 */
const VERSION = 'v10';
const CACHE = 'lift-tracker-' + VERSION;

// Pfade sind relativ zu dieser Datei, damit es auch unter /REPONAME/ funktioniert.
const ASSETS = [
  './',
  'index.html',
  'style.css',
  'storage.js',
  'app.js',
  'manifest.json',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/apple-touch-icon.png'
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE)
      // cache: 'reload' umgeht den normalen HTTP-Cache, damit wirklich frische Dateien geladen werden
      .then(cache => Promise.all(ASSETS.map(url => cache.add(new Request(url, { cache: 'reload' })))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(
        keys.filter(k => k.startsWith('lift-tracker-') && k !== CACHE).map(k => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

// Erst im Cache nachsehen, sonst aus dem Netz. Ohne Netz: Startseite aus dem Cache.
self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  if (new URL(req.url).origin !== self.location.origin) return;

  event.respondWith(
    caches.match(req, { ignoreSearch: true }).then(hit => {
      if (hit) return hit;
      return fetch(req).catch(() =>
        req.mode === 'navigate' ? caches.match('index.html') : Response.error()
      );
    })
  );
});
