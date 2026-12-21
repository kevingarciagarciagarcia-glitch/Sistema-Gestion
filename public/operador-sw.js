// Modo operador sin internet: guarda la pantalla y los últimos datos para abrirla sin conexión.
// Solo atiende /operador y lo que esa pantalla usa. Los registros (POST) no pasan por aquí:
// la pantalla los guarda en el equipo y los sube sola al volver la conexión.
const CACHE = 'modo-operador-v1';
const SHELL = ['/operador', '/css/style.css'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).catch(() => {}).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('modo-operador-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

const CACHED_PATHS = new Set(['/operador', '/operador/', '/operador/datos', '/css/style.css']);

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin || !CACHED_PATHS.has(url.pathname)) return;
  // Primero la red (datos al día); sin conexión, lo último guardado.
  event.respondWith((async () => {
    const key = url.pathname === '/operador/' ? '/operador' : url.pathname + url.search;
    try {
      const res = await fetch(req);
      // Solo se guarda una respuesta buena de la propia pantalla (no la del inicio de sesión).
      if (res.ok && !res.redirected) {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(key, copy)).catch(() => {});
      }
      return res;
    } catch (err) {
      const cached = await caches.match(key);
      if (cached) return cached;
      throw err;
    }
  })());
});
