/* Service worker: permite usar la app sin conexión.
   Estrategia "red primero": si hay internet, siempre carga la última versión publicada;
   si no, usa la copia guardada. */
const CACHE = 'miscuentas-v1.12';
const ASSETS = ['./', './index.html', './styles.css', './app.js', './import.js', './tickets.js', './analysis.js', './lib/xlsx.full.min.js', './manifest.json',
  './icons/icon-180.png', './icons/icon-192.png', './icons/icon-512.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(ASSETS)));
  self.skipWaiting();
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))));
  self.clients.claim();
});
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.search) return;   // con parámetros (p. ej. comprobar versión): directo a la red
  e.respondWith(
    // "no-cache": pregunta siempre al servidor si hay versión nueva (evita la espera de 10 min de GitHub)
    fetch(e.request.url, {cache:'no-cache', credentials:'same-origin'}).then(res => {
      if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); }
      return res;
    }).catch(() => caches.match(e.request, {ignoreSearch: true}).then(r => r || caches.match('./index.html')))
  );
});
