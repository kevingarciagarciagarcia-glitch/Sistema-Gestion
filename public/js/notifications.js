// Campana de avisos: muestra el número de avisos sin leer y los últimos avisos del usuario
// (proformas, pedidos, producción, despachos y facturas). Se actualiza cada minuto y al volver a la pestaña.
(function () {
  var REFRESH_MS = 60 * 1000;

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  document.addEventListener('DOMContentLoaded', function () {
    var root = document.getElementById('notif');
    if (!root) return;
    var bell = document.getElementById('notifBell');
    var panel = document.getElementById('notifPanel');
    var list = document.getElementById('notifList');
    var count = document.getElementById('notifCount');
    var unread = 0;
    var shownUnread = [];

    function render(data) {
      unread = data.unread || 0;
      count.textContent = unread > 99 ? '99+' : String(unread);
      count.hidden = unread === 0;
      bell.classList.toggle('has-unread', unread > 0);
      shownUnread = (data.items || []).filter(function (n) { return n.unread; }).map(function (n) { return n.id; });
      if (!data.items || data.items.length === 0) {
        list.innerHTML = '<li class="notif-empty">No tienes avisos.</li>';
        return;
      }
      list.innerHTML = data.items.map(function (n) {
        return '<li class="notif-item tone-' + esc(n.tone) + (n.unread ? ' unread' : '') + '">' +
          '<a href="/notificaciones/' + esc(n.id) + '">' +
            '<span class="notif-icon" title="' + esc(n.moduleLabel) + '">' + esc(n.icon) + '</span>' +
            '<span class="notif-body">' +
              '<span class="notif-order">' + esc(n.title) + '</span>' +
              '<span class="notif-text">' + esc(n.text) + '</span>' +
              '<span class="notif-meta">' + esc(n.time) + (n.by ? ' · ' + esc(n.by) : '') + '</span>' +
            '</span>' +
          '</a></li>';
      }).join('');
    }

    function load() {
      return fetch('/notificaciones/resumen', { headers: { accept: 'application/json' }, credentials: 'same-origin' })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (data) { if (data) render(data); })
        .catch(function () {});
    }

    // Al abrir la campana se marcan como leídos los avisos que se ven en el panel.
    function markSeen() {
      if (shownUnread.length === 0) return;
      var ids = shownUnread;
      shownUnread = [];
      fetch('/notificaciones/vistas', {
        method: 'POST',
        headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' },
        credentials: 'same-origin',
        body: 'ids=' + encodeURIComponent(ids.join(','))
      })
        .then(function () {
          unread = Math.max(0, unread - ids.length);
          count.textContent = unread > 99 ? '99+' : String(unread);
          count.hidden = unread === 0;
          bell.classList.toggle('has-unread', unread > 0);
        })
        .catch(function () {});
    }

    function setOpen(open) {
      panel.hidden = !open;
      bell.setAttribute('aria-expanded', open ? 'true' : 'false');
      if (open) load().then(markSeen);
    }

    bell.addEventListener('click', function (e) {
      e.stopPropagation();
      setOpen(panel.hidden);
    });
    document.addEventListener('click', function (e) {
      if (!panel.hidden && !root.contains(e.target)) setOpen(false);
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && !panel.hidden) setOpen(false);
    });
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible') load();
    });

    load();
    setInterval(function () { if (document.visibilityState === 'visible') load(); }, REFRESH_MS);
  });
})();
