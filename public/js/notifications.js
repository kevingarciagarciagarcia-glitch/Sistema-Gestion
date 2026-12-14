// Campana de avisos de pedidos: muestra el número de avisos nuevos y los últimos cambios
// de estado. Se actualiza cada minuto y al volver a la pestaña.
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

    function render(data) {
      unread = data.unread || 0;
      count.textContent = unread > 99 ? '99+' : String(unread);
      count.hidden = unread === 0;
      bell.classList.toggle('has-unread', unread > 0);
      if (!data.items || data.items.length === 0) {
        list.innerHTML = '<li class="notif-empty">Todavía no hay avisos.</li>';
        return;
      }
      list.innerHTML = data.items.map(function (n) {
        return '<li class="notif-item tone-' + esc(n.tone) + (n.unread ? ' unread' : '') + '">' +
          '<a href="' + esc(n.url) + '">' +
            '<span class="notif-icon">' + esc(n.icon) + '</span>' +
            '<span class="notif-body">' +
              '<span class="notif-order">Pedido #' + esc(n.orderId) + (n.client ? ' · ' + esc(n.client) : '') + '</span>' +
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

    function markSeen() {
      if (unread === 0) return;
      fetch('/notificaciones/vistas', { method: 'POST', headers: { accept: 'application/json' }, credentials: 'same-origin' })
        .then(function () {
          unread = 0;
          count.hidden = true;
          bell.classList.remove('has-unread');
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
