/* Offline-Cache für das Partienarchiv. Version erhöhen, wenn sich Dateien ändern. */
const V = 'partien-v2';
const CORE = ["./", "index.html", "app.js", "core.js", "pieces.css", "manifest.webmanifest", "icon-192.png", "icon-512.png", "apple-touch-icon.png", "vendor/chess.js", "vendor/stockfish.asm.js"];
self.addEventListener('install', e => { e.waitUntil(caches.open(V).then(c => c.addAll(CORE)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== V).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
// Erst Netz (damit Updates ankommen), bei Offline aus dem Cache; Texterkennung wird beim ersten Gebrauch mitgecacht
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(fetch(e.request).then(r => { if (r.ok) { const cp = r.clone(); caches.open(V).then(c => c.put(e.request, cp)); } return r; })
    .catch(() => caches.match(e.request, { ignoreSearch: true }).then(r => r || caches.match('index.html'))));
});
