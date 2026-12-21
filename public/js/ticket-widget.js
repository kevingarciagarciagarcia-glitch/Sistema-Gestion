// Botón flotante «🎫 Reportar» en todas las pantallas (junto al 💬 del chat). Abre el formulario
// de nuevo ticket con la página actual, para que se elijan solos el módulo y la ventana.
(function () {
  if (window.__ticketWidgetStarted) return;
  window.__ticketWidgetStarted = true;
  if (/^\/tickets\/nuevo(\/|$)/.test(location.pathname)) return;

  function start() {
    var link = document.createElement('a');
    link.className = 'ticket-fab' + (document.querySelector('script[src="/js/chat-widget.js"]') ? ' with-chat' : '');
    link.href = '/tickets/nuevo?desde=' + encodeURIComponent(location.pathname + location.search);
    link.title = 'Reportar un requerimiento, una observación o un error de esta pantalla';
    link.setAttribute('aria-label', 'Reportar un ticket de esta pantalla');
    link.innerHTML = '<span aria-hidden="true">🎫</span><span class="ticket-fab-text">Reportar</span>';
    document.body.appendChild(link);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
