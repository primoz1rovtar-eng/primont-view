// PriMont View service worker: samo za namestitev kot app (Brave/Chrome) in rezervo brez povezave.
// Stran vedno najprej z mreže (nova verzija takoj); predpomnilnik le, če ni povezave.
// Ostalih zahtev (Deribit, data/*.json, version.txt) ne prestreza.
const CACHE = 'pv-shell-v1';
self.addEventListener('install', e => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(
  caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())
));
self.addEventListener('fetch', e => {
  const r = e.request;
  if (r.method !== 'GET' || r.mode !== 'navigate') return;
  e.respondWith(
    fetch(r).then(res => {
      if (res.ok) { const cp = res.clone(); caches.open(CACHE).then(c => c.put('./', cp)); }
      return res;
    }).catch(() => caches.match('./'))
  );
});
