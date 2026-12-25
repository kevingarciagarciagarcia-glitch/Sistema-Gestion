// Trabajo en línea: la pantalla sabe si hay conexión y si otra persona guardó datos nuevos (en el celular
// o en el computador). La marca de /api/sincronizacion cambia cuando cambian los datos de este módulo.
//   · En el celular, si nadie está escribiendo, la pantalla se actualiza sola.
//   · Con algo a medio llenar, o en escritorio, se avisa y la persona decide cuándo actualizar.
(function () {
  var POLL_MS = 10000;
  var QUIET_MS = 8000; // sin tocar la pantalla
  var pill = document.getElementById('syncPill');
  if (!pill) return;
  var text = document.getElementById('syncPillText');
  var button = document.getElementById('syncPillBtn');
  var status = document.getElementById('mSync');
  // Mensajes y Triage ya se actualizan por su cuenta.
  var watched = !/^\/(mensajes|triage$|notificaciones)/.test(location.pathname) && location.pathname !== '/';
  var narrow = window.matchMedia('(max-width: 860px)');
  var token = null;
  var stale = false;
  var dirty = false;
  var offline = false;
  var lastTouch = Date.now();

  function paint() {
    if (status) {
      status.textContent = offline ? 'Sin conexión' : 'En línea';
      status.classList.toggle('is-offline', offline);
    }
    pill.classList.toggle('is-offline', offline);
    button.hidden = offline;
    text.textContent = offline ? 'Sin conexión: no se puede guardar' : 'Hay datos nuevos';
    pill.hidden = !(offline || stale);
  }

  function busy() {
    return dirty || document.querySelector('dialog[open]') || /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName) || Date.now() - lastTouch < QUIET_MS;
  }

  // Una página que llegó por POST no se recarga: repetiría el envío.
  function reload() { location.replace(location.href); }

  function check() {
    if (document.hidden) return Promise.resolve();
    return fetch('/api/sincronizacion?ruta=' + encodeURIComponent(location.pathname), { credentials: 'same-origin', headers: { accept: 'application/json' } })
      .then(function (r) {
        offline = false;
        if (r.status === 401) return location.reload(); // la sesión terminó: va al inicio de sesión
        return r.ok ? r.json() : null;
      })
      .then(function (data) {
        if (data && watched) {
          if (token === null) token = data.token;
          else if (data.token !== token) stale = true;
        }
        if (stale && narrow.matches && !busy()) return reload();
        paint();
      })
      .catch(function () { offline = true; paint(); });
  }

  ['pointerdown', 'keydown', 'scroll'].forEach(function (name) { window.addEventListener(name, function () { lastTouch = Date.now(); }, { passive: true }); });
  document.addEventListener('input', function (e) { if (e.isTrusted && !e.target.closest('dialog.m-sheet')) dirty = true; });
  button.addEventListener('click', reload);
  // Sin conexión no se envía nada: lo escrito se queda en la pantalla.
  document.addEventListener('submit', function (e) {
    if (!offline && navigator.onLine) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    offline = true;
    paint();
    check();
  }, true);
  window.addEventListener('online', check);
  window.addEventListener('offline', function () { offline = true; paint(); });
  document.addEventListener('visibilitychange', check);
  setInterval(check, POLL_MS);
  check();
})();
