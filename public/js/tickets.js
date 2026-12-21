// Tickets: votar sin recargar, tickets parecidos al escribir el título, ventanas del módulo elegido,
// guía para errores, límite de capturas y campos del formulario de gestión.
(function () {
  function post(url) {
    return fetch(url, { method: 'POST', headers: { 'X-Requested-With': 'fetch', Accept: 'application/json' }, credentials: 'same-origin' })
      .then(function (r) { return r.json().then(function (data) { if (!r.ok) throw new Error(data.error || 'Error'); return data; }); });
  }

  // ---------- Votar ----------
  document.querySelectorAll('[data-vote]').forEach(function (btn) {
    var form = btn.closest('form');
    if (!form) return;
    form.addEventListener('submit', function (ev) {
      ev.preventDefault();
      if (btn.disabled) return;
      btn.disabled = true;
      post('/tickets/' + btn.dataset.vote + '/votar').then(function (data) {
        btn.classList.toggle('voted', data.voted);
        btn.querySelector('.tk-vote-count').textContent = data.votes;
        btn.title = data.voted ? 'Quitar mi voto' : 'Votar: también lo necesito';
        var hint = form.querySelector('.muted');
        if (hint) hint.textContent = data.voted ? 'Votaste este ticket' : 'Vota si también lo necesitas';
      }).catch(function (err) {
        (window.appAlert || window.alert)(err.message);
      }).then(function () { btn.disabled = false; });
    });
  });

  // ---------- Formulario: ventanas del módulo ----------
  var modulesData = document.getElementById('tkModules');
  var moduleSel = document.getElementById('tkModule');
  var windowSel = document.getElementById('tkWindow');
  if (modulesData && moduleSel && windowSel) {
    var modules = JSON.parse(modulesData.textContent);
    var fillWindows = function (keep) {
      var mod = modules.find(function (m) { return m.key === moduleSel.value; });
      var selected = keep ? windowSel.dataset.selected : '';
      windowSel.innerHTML = '';
      var empty = document.createElement('option');
      empty.value = '';
      empty.textContent = mod && mod.windows.length ? 'Toda la sección / no sé' : '—';
      windowSel.appendChild(empty);
      (mod ? mod.windows : []).forEach(function (w) {
        var o = document.createElement('option');
        o.value = w.key;
        o.textContent = w.label;
        if (w.key === selected) o.selected = true;
        windowSel.appendChild(o);
      });
      windowSel.disabled = !mod || !mod.windows.length;
    };
    fillWindows(true);
    moduleSel.addEventListener('change', function () { fillWindows(false); findSimilar(); });
  }

  // ---------- Formulario: guía para errores ----------
  var guide = document.getElementById('tkErrorGuide');
  document.querySelectorAll('input[name="kind"]').forEach(function (r) {
    r.addEventListener('change', function () { if (guide) guide.hidden = r.value !== 'error' || !r.checked; });
  });

  // ---------- Formulario: tickets parecidos ----------
  var titleInput = document.getElementById('tkTitle');
  var similarBox = document.getElementById('tkSimilar');
  var similarList = document.getElementById('tkSimilarList');
  var timer = null;
  var lastQuery = '';
  function findSimilar() {
    if (!titleInput || !similarBox) return;
    clearTimeout(timer);
    timer = setTimeout(function () {
      var title = titleInput.value.trim();
      var q = title + '|' + (moduleSel ? moduleSel.value : '');
      if (title.length < 5) { similarBox.hidden = true; return; }
      if (q === lastQuery) return;
      lastQuery = q;
      var url = '/tickets/api/parecidos?titulo=' + encodeURIComponent(title) + '&modulo=' + encodeURIComponent(moduleSel ? moduleSel.value : '');
      fetch(url, { headers: { Accept: 'application/json' }, credentials: 'same-origin' })
        .then(function (r) { return r.ok ? r.json() : { tickets: [] }; })
        .then(function (data) {
          similarList.innerHTML = '';
          (data.tickets || []).forEach(function (t) {
            var li = document.createElement('li');
            var a = document.createElement('a');
            a.href = t.url;
            a.target = '_blank';
            a.rel = 'noopener';
            a.textContent = t.code + ' · ' + t.title;
            var votes = document.createElement('span');
            votes.className = 'muted';
            votes.textContent = ' (▲ ' + t.vote_count + ')';
            var btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'btn secondary tk-same';
            btn.textContent = 'Es el mismo, votar';
            btn.addEventListener('click', function () {
              btn.disabled = true;
              post('/tickets/' + t.code + '/votar').then(function (res) {
                if (!res.voted) return post('/tickets/' + t.code + '/votar'); // ya lo había votado: se deja votado
                return res;
              }).then(function () { location.href = t.url + '?ok=' + encodeURIComponent('Votaste este ticket: es el mismo que querías reportar.'); })
                .catch(function (err) { btn.disabled = false; (window.appAlert || window.alert)(err.message); });
            });
            li.appendChild(a);
            li.appendChild(votes);
            li.appendChild(btn);
            similarList.appendChild(li);
          });
          similarBox.hidden = !(data.tickets || []).length;
        }).catch(function () {});
    }, 400);
  }
  if (titleInput) titleInput.addEventListener('input', findSimilar);
  if (titleInput && titleInput.value) findSimilar();

  // ---------- Capturas: cantidad y tamaño ----------
  document.querySelectorAll('input[type="file"][data-max]').forEach(function (input) {
    var form = input.closest('form');
    var errorEl = (form && form.querySelector('#tkFilesError')) || (form && form.querySelector('.tk-error[hidden]'));
    var check = function () {
      var max = Number(input.dataset.max);
      var maxBytes = Number(input.dataset.maxMb) * 1024 * 1024;
      var msg = '';
      if (input.files.length > max) msg = 'Se admiten hasta ' + max + ' imágenes.';
      Array.prototype.forEach.call(input.files, function (f) { if (!msg && f.size > maxBytes) msg = f.name + ' supera ' + input.dataset.maxMb + ' MB.'; });
      if (errorEl) { errorEl.textContent = msg; errorEl.hidden = !msg; }
      return !msg;
    };
    input.addEventListener('change', check);
    if (form) form.addEventListener('submit', function (ev) { if (!check()) ev.preventDefault(); });
  });

  // ---------- Gestión: motivo y ticket original según el estado ----------
  var statusSel = document.getElementById('mStatus');
  if (statusSel) {
    var toggle = function () {
      document.querySelectorAll('[data-show-for]').forEach(function (el) {
        var on = el.dataset.showFor === statusSel.value;
        el.hidden = !on;
        el.querySelectorAll('input, textarea').forEach(function (f) { f.required = on; });
      });
    };
    statusSel.addEventListener('change', toggle);
    toggle();
  }
})();
