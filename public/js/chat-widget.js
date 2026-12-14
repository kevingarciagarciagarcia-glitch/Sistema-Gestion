// Chat flotante: botón 💬 en la esquina de cada pantalla con una ventana pequeña para
// ver las conversaciones y chatear sin salir de la página. También mantiene al día el
// contador de no leídos del menú. Recuerda si estaba abierto al cambiar de página.
(function () {
  if (window.__chatWidgetStarted || !window.ChatUI) return;
  window.__chatWidgetStarted = true;
  var UI = window.ChatUI;
  var el = UI.el;
  var onMessagesPage = /^\/mensajes(\/|$)/.test(location.pathname);
  var STORE = 'chatWidget';

  var state = { open: false, convId: null, isGroup: false, lastId: 0, busy: false, users: null };
  try { Object.assign(state, JSON.parse(sessionStorage.getItem(STORE) || '{}')); } catch (e) {}
  state.lastId = 0;
  state.busy = false;
  function save() {
    try { sessionStorage.setItem(STORE, JSON.stringify({ open: state.open, convId: state.convId, isGroup: state.isGroup })); } catch (e) {}
  }

  // En la página de Mensajes solo se actualiza el contador.
  if (onMessagesPage) {
    refreshBadge();
    setInterval(refreshBadge, 20000);
    return;
  }

  // ---------- Estructura ----------
  var fab = el('button', 'chat-fab');
  fab.type = 'button';
  fab.title = 'Mensajes';
  fab.setAttribute('aria-label', 'Abrir mensajes');
  fab.appendChild(el('span', null, '💬'));
  var fabBadge = el('span', 'msg-badge msg-badge-total');
  fabBadge.hidden = true;
  fab.appendChild(fabBadge);

  var panel = el('section', 'chat-pop');
  panel.hidden = true;
  panel.setAttribute('aria-label', 'Mensajes');

  var head = el('header', 'chat-pop-head');
  var back = el('button', 'chat-pop-icon', '‹');
  back.type = 'button';
  back.title = 'Volver a las conversaciones';
  var titleBox = el('div', 'chat-pop-title');
  var title = el('strong', null, 'Mensajes');
  var subtitle = el('span', 'muted');
  titleBox.appendChild(title);
  titleBox.appendChild(subtitle);
  var full = el('a', 'chat-pop-icon', '↗');
  full.title = 'Abrir en la página de Mensajes';
  full.href = '/mensajes';
  var close = el('button', 'chat-pop-icon', '✕');
  close.type = 'button';
  close.title = 'Cerrar';
  head.appendChild(back);
  head.appendChild(titleBox);
  head.appendChild(full);
  head.appendChild(close);

  // Vista: lista
  var listView = el('div', 'chat-pop-body');
  var tools = el('div', 'chat-pop-tools');
  var pick = el('select');
  pick.appendChild(new Option('Nuevo chat…', ''));
  var groupLink = el('a', 'chat-pop-link', '👥 Nuevo grupo');
  groupLink.href = '/mensajes?nuevo=grupo';
  tools.appendChild(pick);
  tools.appendChild(groupLink);
  var list = el('ul', 'chat-conversations');
  listView.appendChild(tools);
  listView.appendChild(list);

  // Vista: conversación
  var chatView = el('div', 'chat-pop-body chat-pop-chat');
  var box = el('div', 'chat-messages');
  var form = el('form', 'chat-form');
  var input = el('textarea');
  input.rows = 2;
  input.maxLength = 2000;
  input.placeholder = 'Escribe un mensaje…';
  var send = el('button', 'btn', 'Enviar');
  send.type = 'submit';
  form.appendChild(input);
  form.appendChild(send);
  var readonly = el('p', 'muted chat-readonly', 'Solo lectura en esta conversación.');
  var errorBox = el('div', 'chat-error');
  errorBox.hidden = true;
  chatView.appendChild(box);
  chatView.appendChild(form);
  chatView.appendChild(readonly);
  chatView.appendChild(errorBox);

  panel.appendChild(head);
  panel.appendChild(listView);
  panel.appendChild(chatView);
  document.body.appendChild(panel);
  document.body.appendChild(fab);

  // ---------- Comportamiento ----------
  function showError(text) {
    errorBox.textContent = text || '';
    errorBox.hidden = !text;
  }

  function render() {
    panel.hidden = !state.open;
    fab.classList.toggle('open', state.open);
    var inChat = Boolean(state.convId);
    listView.hidden = inChat;
    chatView.hidden = !inChat;
    back.hidden = !inChat;
    full.href = inChat ? '/mensajes/c/' + state.convId : '/mensajes';
    if (!inChat) {
      title.textContent = 'Mensajes';
      subtitle.textContent = '';
    }
  }

  function refreshBadge() {
    if (document.hidden) return Promise.resolve();
    var wantList = state.open && !state.convId && !onMessagesPage;
    return UI.getJson('/mensajes/api/resumen' + (wantList ? '?lista=1' : ''))
      .then(function (data) {
        if (!data) return;
        UI.setBadges(data.unread);
        if (wantList && data.conversations) UI.renderList(list, data.conversations, null);
      })
      .catch(function () {});
  }

  function loadUsers() {
    if (state.users) return;
    UI.getJson('/mensajes/api/usuarios').then(function (data) {
      if (!data) return;
      state.users = data.users;
      data.users.forEach(function (u) { pick.appendChild(new Option(u.name + ' (' + u.username + ')', u.id)); });
    }).catch(function () {});
  }

  function pollChat() {
    if (!state.convId || document.hidden || state.busy) return Promise.resolve();
    var id = state.convId;
    var info = state.lastId === 0 ? '&info=1' : '';
    return UI.getJson('/mensajes/api/c/' + id + '?after=' + state.lastId + info).then(function (data) {
      if (id !== state.convId) return;
      if (!data) { openList(); return; }
      if (data.conversation) {
        state.isGroup = data.conversation.isGroup;
        title.textContent = (state.isGroup ? '👥 ' : '') + data.conversation.name;
        subtitle.textContent = data.conversation.subtitle;
        form.hidden = !data.conversation.canSend;
        readonly.hidden = data.conversation.canSend;
        if (!data.messages.length && !box.children.length) box.appendChild(el('p', 'empty chat-empty-msg', 'Aún no hay mensajes. Escribe el primero.'));
      }
      if (!data.messages.length) return;
      var atEnd = box.scrollHeight - box.scrollTop - box.clientHeight < 60;
      var firstLoad = state.lastId === 0;
      state.lastId = UI.appendMessages(box, data.messages, state.isGroup, state.lastId);
      if (atEnd || firstLoad || state.forceScroll) box.scrollTop = box.scrollHeight;
      state.forceScroll = false;
    }).then(refreshBadge).catch(function () {});
  }

  function openChat(id) {
    state.convId = String(id);
    state.lastId = 0;
    box.textContent = '';
    showError('');
    form.hidden = true;
    readonly.hidden = true;
    title.textContent = '…';
    subtitle.textContent = '';
    save();
    render();
    pollChat().then(function () { if (!form.hidden) input.focus(); });
  }

  function openList() {
    state.convId = null;
    save();
    render();
    loadUsers();
    refreshBadge();
  }

  fab.addEventListener('click', function () {
    state.open = !state.open;
    save();
    render();
    if (state.open) { if (state.convId) openChat(state.convId); else openList(); }
  });
  close.addEventListener('click', function () { state.open = false; save(); render(); });
  back.addEventListener('click', openList);

  list.addEventListener('click', function (e) {
    var a = e.target.closest('a[data-id]');
    if (!a || e.ctrlKey || e.metaKey || e.shiftKey) return;
    e.preventDefault();
    openChat(a.dataset.id);
  });

  pick.addEventListener('change', function () {
    var user = pick.value;
    pick.value = '';
    if (!user) return;
    UI.postForm('/mensajes/api/directa', { user: user }).then(function (res) {
      if (res.ok) openChat(res.data.id);
    }).catch(function () {});
  });

  form.addEventListener('submit', function (e) {
    e.preventDefault();
    if (!input.value.trim() || state.busy || !state.convId) return;
    state.busy = true;
    showError('');
    UI.postForm('/mensajes/c/' + state.convId, { body: input.value }).then(function (res) {
      if (!res.ok) { showError(res.data.error || 'No se pudo enviar el mensaje.'); return; }
      input.value = '';
      state.forceScroll = true;
    }).catch(function () {
      showError('No se pudo enviar el mensaje. Revisa tu conexión.');
    }).then(function () {
      state.busy = false;
      input.focus();
      pollChat();
    });
  });
  UI.enterToSend(input, form);

  render();
  if (state.open) { if (state.convId) openChat(state.convId); else openList(); } else refreshBadge();

  // Abierta: cada 4 s; cerrada: solo el contador, cada 20 s.
  var ticks = 0;
  setInterval(function () {
    ticks += 1;
    if (state.open && state.convId) pollChat();
    else if (state.open || ticks % 5 === 0) refreshBadge();
  }, 4000);
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) return;
    if (state.open && state.convId) pollChat(); else refreshBadge();
  });
})();
