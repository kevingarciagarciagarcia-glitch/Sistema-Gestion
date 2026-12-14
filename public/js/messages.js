// Página /mensajes: envía sin recargar y trae los mensajes nuevos cada 4 s.
(function () {
  var UI = window.ChatUI;
  var box = document.getElementById('chatMessages');
  var list = document.getElementById('chatConversations');
  var form = document.getElementById('chatForm');
  var input = document.getElementById('chatBody');
  var errorBox = document.getElementById('chatError');
  var convId = box ? box.dataset.conv : null;
  var isGroup = box ? box.dataset.group === '1' : false;
  var lastId = 0;
  var busy = false;
  var forceScroll = false;

  if (box) {
    box.querySelectorAll('[data-id]').forEach(function (n) { lastId = Math.max(lastId, Number(n.dataset.id)); });
  }

  function scrollToEnd() { if (box) box.scrollTop = box.scrollHeight; }

  function showError(text) {
    if (!errorBox) return;
    errorBox.textContent = text || '';
    errorBox.hidden = !text;
  }

  function poll() {
    if (document.hidden || busy) return;
    var first = convId
      ? UI.getJson('/mensajes/api/c/' + convId + '?after=' + lastId).then(function (data) {
        if (!data || !data.messages.length) return;
        var atEnd = box.scrollHeight - box.scrollTop - box.clientHeight < 60;
        lastId = UI.appendMessages(box, data.messages, isGroup, lastId);
        if (atEnd || forceScroll) scrollToEnd();
        forceScroll = false;
      })
      : Promise.resolve();
    first.then(function () { return UI.getJson('/mensajes/api/resumen?lista=1'); })
      .then(function (data) {
        if (!data) return;
        UI.setBadges(data.unread);
        if (list && data.conversations) UI.renderList(list, data.conversations, list.dataset.current);
      })
      .catch(function () {});
  }

  if (form && input) {
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      if (!input.value.trim() || busy) return;
      busy = true;
      showError('');
      UI.postForm(form.action, { body: input.value }).then(function (res) {
        if (!res.ok) { showError(res.data.error || 'No se pudo enviar el mensaje.'); return; }
        // El mensaje llega con el siguiente poll, en orden con los que hayan entrado mientras tanto.
        input.value = '';
        forceScroll = true;
      }).catch(function () {
        showError('No se pudo enviar el mensaje. Revisa tu conexión.');
      }).then(function () {
        busy = false;
        input.focus();
        poll();
      });
    });
    UI.enterToSend(input, form);
    input.focus();
  }

  scrollToEnd();
  setInterval(poll, 4000);
  document.addEventListener('visibilitychange', function () { if (!document.hidden) poll(); });
})();
