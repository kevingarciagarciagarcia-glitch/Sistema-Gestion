// App instalable. El sistema trabaja en línea: las pantallas y los datos siempre se piden al servidor y nunca
// se guardan en el equipo. Aquí solo quedan los estilos, los programas y la página «Sin conexión».
// El Modo operador tiene su propio service worker (operador-sw.js), que sí guarda para trabajar sin internet.
const CACHE = 'app-gestion-v1';
const OFFLINE = '/sin-conexion.html';
const ASSETS = /^\/(css|js|icons|vendor)\//;

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll([OFFLINE, '/icons/app-192.png'])).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('app-gestion-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin) return;
  if (req.mode === 'navigate') {
    event.respondWith(fetch(req).catch(() => caches.match(OFFLINE)));
  } else if (ASSETS.test(url.pathname)) {
    // Primero la red, para no mezclar versiones después de actualizar el sistema.
    event.respondWith(fetch(req).then((res) => {
      if (res.ok) {
        const copy = res.clone();
        event.waitUntil(caches.open(CACHE).then((c) => c.put(req, copy)));
      }
      return res;
    }).catch(async () => (await caches.match(req)) || Response.error()));
  }
});
