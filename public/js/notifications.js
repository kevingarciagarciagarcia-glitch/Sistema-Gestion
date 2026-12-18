// Campana de avisos y ventana flotante.
// - Campana: número de avisos sin leer y los últimos avisos del usuario (proformas, pedidos,
//   producción, despachos y facturas), con el color de cada módulo.
// - Ventana flotante: cada aviso nuevo aparece arriba a la derecha con una barra que muestra el
//   tiempo que le queda (Administración › Conf. Notificaciones). Al pasar el mouse se detiene.
// Se consulta cada 30 segundos y al volver a la pestaña.
(function () {
  var REFRESH_MS = 30 * 1000;
  var MAX_TOASTS = 3;

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  // Solo colores #rrggbb: el valor va a un atributo style.
  function color(value) {
    return /^#[0-9a-f]{6}$/i.test(value || '') ? value : '#64748b';
  }
  var reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // ------------------------------------------------------------ Ventana flotante
  var stack = null;
  function getStack() {
    if (!stack) {
      stack = document.createElement('div');
      stack.className = 'notif-toasts';
      stack.setAttribute('role', 'region');
      stack.setAttribute('aria-label', 'Avisos nuevos');
      stack.setAttribute('aria-live', 'polite');
      document.body.appendChild(stack);
    }
    return stack;
  }

  function closeToast(el) {
    if (!el || el.dataset.closing) return;
    el.dataset.closing = '1';
    el.classList.add('leaving');
    setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, reduceMotion ? 0 : 220);
  }

  // n: aviso como lo entrega /notificaciones/resumen. seconds: tiempo en pantalla.
  function showToast(n, seconds) {
    var box = getStack();
    while (box.children.length >= MAX_TOASTS) box.removeChild(box.firstChild);
    var el = document.createElement('div');
    el.className = 'notif-toast tone-' + esc(n.tone || 'info');
    el.style.setProperty('--mod', color(n.color));
    var href = n.id ? '/notificaciones/' + encodeURIComponent(n.id) : (n.url || '#');
    el.innerHTML =
      '<a class="notif-toast-body" href="' + esc(href) + '">' +
        '<span class="notif-toast-icon" aria-hidden="true">' + esc(n.icon) + '</span>' +
        '<span class="notif-toast-main">' +
          '<span class="notif-toast-module">' + esc(n.moduleLabel) + '<span class="notif-toast-time">' + esc(n.time) + '</span></span>' +
          '<span class="notif-toast-title">' + esc(n.title) + '</span>' +
          '<span class="notif-toast-text">' + esc(n.text) + '</span>' +
          (n.by ? '<span class="notif-toast-by">' + esc(n.by) + '</span>' : '') +
        '</span>' +
      '</a>' +
      '<button type="button" class="notif-toast-close" aria-label="Cerrar aviso">×</button>' +
      '<span class="notif-toast-bar"><i></i></span>';
    box.appendChild(el);

    // Cuenta regresiva que se pausa con el mouse encima o con el foco dentro.
    var total = Math.max(1, seconds) * 1000;
    var left = total;
    var startedAt = Date.now();
    var timer = null;
    var bar = el.querySelector('.notif-toast-bar i');
    function run() {
      startedAt = Date.now();
      bar.style.transition = 'none';
      bar.style.width = (left / total * 100) + '%';
      void bar.offsetWidth;
      bar.style.transition = 'width ' + left + 'ms linear';
      bar.style.width = '0%';
      timer = setTimeout(function () { closeToast(el); }, left);
    }
    function pause() {
      if (!timer) return;
      clearTimeout(timer);
      timer = null;
      left = Math.max(0, left - (Date.now() - startedAt));
      bar.style.transition = 'none';
      bar.style.width = (left / total * 100) + '%';
    }
    el.addEventListener('mouseenter', pause);
    el.addEventListener('mouseleave', function () { if (!timer && !el.contains(document.activeElement)) run(); });
    el.addEventListener('focusin', pause);
    el.addEventListener('focusout', function () { if (!timer && !el.matches(':hover')) run(); });
    el.querySelector('.notif-toast-close').addEventListener('click', function () { clearTimeout(timer); closeToast(el); });
    requestAnimationFrame(function () { el.classList.add('shown'); run(); });
  }

  // Aviso resumido cuando llegan más de los que caben.
  function showSummary(count, seconds) {
    showToast({ icon: '🔔', color: '#475569', moduleLabel: 'Avisos', title: 'Tienes ' + count + ' avisos nuevos más', text: 'Ábrelos en la lista de avisos.', url: '/notificaciones', time: '' }, seconds);
  }

  // Para «Probar» en Conf. Notificaciones.
  window.notifToast = { show: showToast };

  // ------------------------------------------------------------ Campana
  document.addEventListener('DOMContentLoaded', function () {
    var root = document.getElementById('notif');
    if (!root) return;
    var bell = document.getElementById('notifBell');
    var panel = document.getElementById('notifPanel');
    var list = document.getElementById('notifList');
    var count = document.getElementById('notifCount');
    var unread = 0;
    var shownUnread = [];
    // Último aviso que ya salió en ventana flotante (compartido entre pestañas).
    var KEY = 'notifToastLast:' + (root.getAttribute('data-user') || '');

    function lastToasted() {
      try { var v = localStorage.getItem(KEY); return v === null ? null : Number(v) || 0; } catch (e) { return 0; }
    }
    function setLastToasted(id) {
      try { localStorage.setItem(KEY, String(id)); } catch (e) {}
    }

    function toastNew(data) {
      var items = data.items || [];
      var maxId = items.reduce(function (m, n) { return Math.max(m, n.id); }, 0);
      var last = lastToasted();
      // Primera vez en este navegador: no se muestran los avisos viejos.
      if (last === null) { setLastToasted(maxId); return; }
      if (maxId <= last) return;
      setLastToasted(maxId);
      var seconds = Number(data.toastSeconds) || 0;
      if (!seconds || !panel.hidden) return;
      var fresh = items.filter(function (n) { return n.unread && n.id > last; }).reverse();
      // Si no caben todos: los más recientes y una tarjeta con el resto.
      var room = fresh.length > MAX_TOASTS ? MAX_TOASTS - 1 : MAX_TOASTS;
      if (fresh.length > room) showSummary(fresh.length - room, seconds);
      fresh.slice(-room).forEach(function (n) { showToast(n, seconds); });
    }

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
        return '<li class="notif-item tone-' + esc(n.tone) + (n.unread ? ' unread' : '') + '" style="--mod: ' + color(n.color) + '">' +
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
        .then(function (data) { if (data) { render(data); toastNew(data); } })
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
