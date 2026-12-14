// Aviso de mensajes no leídos en el menú: consulta el total cada 20 s mientras la pestaña está visible.
(function () {
  var badge = document.getElementById('msgBadge');
  if (!badge || window.__msgBadgeStarted) return;
  window.__msgBadgeStarted = true;

  function show(n) {
    var badges = document.querySelectorAll('#msgBadge');
    for (var i = 0; i < badges.length; i++) {
      badges[i].textContent = n > 99 ? '99+' : String(n);
      badges[i].hidden = !(n > 0);
    }
  }

  function refresh() {
    if (document.hidden) return;
    fetch('/mensajes/api/resumen', { headers: { Accept: 'application/json' }, credentials: 'same-origin' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (data) { if (data) show(data.unread); })
      .catch(function () {});
  }

  window.msgBadgeRefresh = refresh;
  refresh();
  setInterval(refresh, 20000);
  document.addEventListener('visibilitychange', refresh);
})();
