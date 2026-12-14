// Conversación abierta: envía sin recargar y trae los mensajes nuevos cada 4 s.
(function () {
  var box = document.getElementById('chatMessages');
  var list = document.getElementById('chatConversations');
  var form = document.getElementById('chatForm');
  var input = document.getElementById('chatBody');
  var errorBox = document.getElementById('chatError');
  var userId = box ? box.dataset.user : null;
  var lastId = box ? Number(box.dataset.last) || 0 : 0;
  var busy = false;
  var forceScroll = false;

  function scrollToEnd() { if (box) box.scrollTop = box.scrollHeight; }

  function append(m) {
    if (!box || box.querySelector('[data-id="' + m.id + '"]')) return;
    var empty = document.getElementById('chatEmpty');
    if (empty) empty.remove();
    var row = document.createElement('div');
    row.className = 'chat-msg ' + (m.mine ? 'mine' : 'theirs');
    row.dataset.id = m.id;
    var bubble = document.createElement('div');
    bubble.className = 'chat-bubble';
    bubble.textContent = m.body;
    var time = document.createElement('time');
    time.dateTime = m.at;
    time.textContent = m.time;
    row.appendChild(bubble);
    row.appendChild(time);
    box.appendChild(row);
    lastId = Math.max(lastId, m.id);
  }

  function showError(text) {
    if (!errorBox) return;
    errorBox.textContent = text || '';
    errorBox.hidden = !text;
  }

  function renderList(conversations) {
    if (!list || !conversations) return;
    var current = list.dataset.current;
    list.textContent = '';
    if (conversations.length === 0) {
      var li0 = document.createElement('li');
      li0.className = 'empty';
      li0.textContent = 'Todavía no tienes conversaciones.';
      list.appendChild(li0);
      return;
    }
    conversations.forEach(function (c) {
      var li = document.createElement('li');
      var a = document.createElement('a');
      a.href = '/mensajes/u/' + c.otherId;
      if (String(c.otherId) === current) a.className = 'active';
      var top = document.createElement('span');
      top.className = 'chat-conv-top';
      var name = document.createElement('strong');
      name.textContent = c.name;
      var when = document.createElement('span');
      when.className = 'muted';
      when.textContent = c.time;
      top.appendChild(name);
      top.appendChild(when);
      var bottom = document.createElement('span');
      bottom.className = 'chat-conv-bottom';
      var preview = document.createElement('span');
      preview.className = 'chat-preview';
      preview.textContent = c.preview;
      bottom.appendChild(preview);
      if (c.unread > 0 && String(c.otherId) !== current) {
        var badge = document.createElement('span');
        badge.className = 'msg-badge';
        badge.textContent = c.unread;
        bottom.appendChild(badge);
      }
      a.appendChild(top);
      a.appendChild(bottom);
      li.appendChild(a);
      list.appendChild(li);
    });
  }

  function poll() {
    if (document.hidden || busy) return;
    var requests = [];
    if (userId) {
      requests.push(fetch('/mensajes/api/u/' + userId + '?after=' + lastId, { headers: { Accept: 'application/json' }, credentials: 'same-origin' })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (data) {
          if (!data || !data.messages.length) return;
          var atEnd = box.scrollHeight - box.scrollTop - box.clientHeight < 60;
          data.messages.forEach(append);
          if (atEnd || forceScroll) scrollToEnd();
          forceScroll = false;
        }));
    }
    Promise.all(requests).then(function () {
      return fetch('/mensajes/api/resumen?lista=1', { headers: { Accept: 'application/json' }, credentials: 'same-origin' });
    }).then(function (r) { return r && r.ok ? r.json() : null; })
      .then(function (data) { if (data) renderList(data.conversations); if (window.msgBadgeRefresh) window.msgBadgeRefresh(); })
      .catch(function () {});
  }

  if (form && input) {
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var text = input.value.trim();
      if (!text || busy) return;
      busy = true;
      showError('');
      fetch(form.action, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json', 'X-Requested-With': 'fetch' },
        body: new URLSearchParams({ body: input.value }).toString()
      }).then(function (r) {
        return r.json().then(function (data) { return { ok: r.ok, data: data }; });
      }).then(function (res) {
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

    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        form.requestSubmit();
      }
    });
    input.focus();
  }

  scrollToEnd();
  setInterval(poll, 4000);
  document.addEventListener('visibilitychange', function () { if (!document.hidden) poll(); });
})();
