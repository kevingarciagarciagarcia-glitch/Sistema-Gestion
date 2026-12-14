// Piezas comunes de la Mensajería (página /mensajes y chat flotante). Todo el texto
// se inserta con textContent: los mensajes nunca se interpretan como HTML.
window.ChatUI = (function () {
  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  function messageEl(m, isGroup) {
    var row = el('div', 'chat-msg ' + (m.mine ? 'mine' : 'theirs'));
    row.dataset.id = m.id;
    if (isGroup && !m.mine) row.appendChild(el('span', 'chat-sender', m.sender));
    row.appendChild(el('div', 'chat-bubble', m.body));
    var time = el('time', null, m.time);
    time.dateTime = m.at;
    row.appendChild(time);
    return row;
  }

  // Agrega los mensajes que todavía no están en la caja; devuelve el id más alto visto.
  function appendMessages(box, messages, isGroup, lastId) {
    messages.forEach(function (m) {
      if (box.querySelector('[data-id="' + m.id + '"]')) return;
      var empty = box.querySelector('.chat-empty-msg, #chatEmpty');
      if (empty) empty.remove();
      box.appendChild(messageEl(m, isGroup));
      lastId = Math.max(lastId, m.id);
    });
    return lastId;
  }

  function conversationItem(c, currentId) {
    var a = el('a');
    a.href = '/mensajes/c/' + c.id;
    a.dataset.id = c.id;
    if (String(c.id) === String(currentId)) a.className = 'active';
    var top = el('span', 'chat-conv-top');
    top.appendChild(el('strong', null, (c.isGroup ? '👥 ' : '') + c.name));
    top.appendChild(el('span', 'muted', c.time));
    var bottom = el('span', 'chat-conv-bottom');
    bottom.appendChild(el('span', 'chat-preview', c.preview));
    if (c.unread > 0 && String(c.id) !== String(currentId)) bottom.appendChild(el('span', 'msg-badge', c.unread > 99 ? '99+' : c.unread));
    a.appendChild(top);
    a.appendChild(bottom);
    var li = el('li');
    li.appendChild(a);
    return li;
  }

  function renderList(list, conversations, currentId) {
    list.textContent = '';
    if (!conversations.length) {
      list.appendChild(el('li', 'empty', 'Todavía no tienes conversaciones.'));
      return;
    }
    conversations.forEach(function (c) { list.appendChild(conversationItem(c, currentId)); });
  }

  function getJson(url) {
    return fetch(url, { headers: { Accept: 'application/json' }, credentials: 'same-origin' })
      .then(function (r) { return r.ok ? r.json() : null; });
  }

  function postForm(url, data) {
    return fetch(url, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json', 'X-Requested-With': 'fetch' },
      body: new URLSearchParams(data).toString()
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (body) { return { ok: r.ok, data: body }; });
    });
  }

  function setBadges(n) {
    var badges = document.querySelectorAll('.msg-badge-total');
    for (var i = 0; i < badges.length; i++) {
      badges[i].textContent = n > 99 ? '99+' : String(n);
      badges[i].hidden = !(n > 0);
    }
  }

  // Enter envía; Shift+Enter hace un salto de línea.
  function enterToSend(input, form) {
    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        form.requestSubmit();
      }
    });
  }

  return {
    el: el, messageEl: messageEl, appendMessages: appendMessages, renderList: renderList,
    getJson: getJson, postForm: postForm, setBadges: setBadges, enterToSend: enterToSend
  };
})();
