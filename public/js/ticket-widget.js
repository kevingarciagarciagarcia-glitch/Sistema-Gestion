// Botón flotante «🎫 Reportar» en todas las pantallas (junto al 💬 del chat). Abre el formulario
// de nuevo ticket en una ventana emergente sobre la pantalla actual, con la página de origen
// para que se elijan solos el módulo y la ventana. Con Ctrl/clic central sigue abriendo una pestaña.
(function () {
  if (window.__ticketWidgetStarted) return;
  window.__ticketWidgetStarted = true;
  if (/^\/tickets\/nuevo(\/|$)/.test(location.pathname)) return;
  if (window.parent !== window) return; // dentro de otra ventana emergente no se repite el botón

  var overlay = null;
  var lastFocus = null;

  function closePopup() {
    if (!overlay) return;
    overlay.remove();
    overlay = null;
    document.documentElement.classList.remove('ticket-pop-open');
    if (lastFocus) lastFocus.focus();
  }

  function openPopup(url) {
    if (overlay) return;
    lastFocus = document.activeElement;
    overlay = document.createElement('div');
    overlay.className = 'ticket-pop-overlay';
    overlay.innerHTML =
      '<div class="ticket-pop" role="dialog" aria-modal="true" aria-labelledby="ticketPopTitle">' +
        '<div class="ticket-pop-head">' +
          '<strong id="ticketPopTitle">🎫 Nuevo ticket</strong>' +
          '<button type="button" class="ticket-pop-close" aria-label="Cerrar" title="Cerrar">✕</button>' +
        '</div>' +
        '<iframe class="ticket-pop-frame" title="Formulario de nuevo ticket"></iframe>' +
      '</div>';
    overlay.querySelector('iframe').src = url + '&ventana=1';
    overlay.querySelector('.ticket-pop-close').addEventListener('click', closePopup);
    overlay.addEventListener('mousedown', function (e) { if (e.target === overlay) closePopup(); });
    document.body.appendChild(overlay);
    document.documentElement.classList.add('ticket-pop-open');
    overlay.querySelector('.ticket-pop-close').focus();
  }

  function showCreated(code) {
    var toast = document.createElement('div');
    toast.className = 'ticket-toast';
    toast.setAttribute('role', 'status');
    var link = document.createElement('a');
    link.href = '/tickets/' + encodeURIComponent(code);
    link.textContent = 'Ver el ticket';
    toast.append('✅ Ticket ' + code + ' creado. Te avisaremos de cada cambio. ', link);
    document.body.appendChild(toast);
    setTimeout(function () { toast.remove(); }, 8000);
  }

  window.addEventListener('message', function (e) {
    if (e.origin !== location.origin || !e.data || !overlay) return;
    if (e.data.type === 'ticket-close') closePopup();
    if (e.data.type === 'ticket-created') { closePopup(); showCreated(String(e.data.code || '')); }
  });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && overlay) closePopup(); });

  function start() {
    var link = document.createElement('a');
    link.className = 'ticket-fab' + (document.querySelector('script[src="/js/chat-widget.js"]') ? ' with-chat' : '');
    link.href = '/tickets/nuevo?desde=' + encodeURIComponent(location.pathname + location.search);
    link.title = 'Reportar un requerimiento, una observación o un error de esta pantalla';
    link.setAttribute('aria-label', 'Reportar un ticket de esta pantalla');
    link.setAttribute('aria-haspopup', 'dialog');
    link.innerHTML = '<span aria-hidden="true">🎫</span><span class="ticket-fab-text">Reportar</span>';
    link.addEventListener('click', function (e) {
      if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      openPopup(link.href);
    });
    document.body.appendChild(link);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
