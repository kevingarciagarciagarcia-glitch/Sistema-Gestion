// App del celular: paneles, volver, buscador de ventanas, instalación, tablas en tarjetas y filtros plegables.
// En escritorio solo agrega marcas y clases que no tienen efecto (los estilos están en css/mobile.css).
(function () {
  var root = document.documentElement;
  var narrow = window.matchMedia('(max-width: 860px)');
  var byId = function (id) { return document.getElementById(id); };

  // ---------- Paneles ----------
  document.addEventListener('click', function (e) {
    var opener = e.target.closest('[data-m-open]');
    if (opener) byId(opener.getAttribute('data-m-open')).showModal();
    else if (e.target.closest('[data-m-close]')) e.target.closest('dialog').close();
    else if (e.target.matches('dialog.m-sheet')) e.target.close(); // el fondo oscuro
  });

  // ---------- Volver ----------
  var back = byId('mBack');
  if (back) back.addEventListener('click', function (e) {
    var cameFrom = document.referrer && new URL(document.referrer);
    // Tras guardar un formulario el navegador vuelve a la misma pantalla: ahí se usa la principal del módulo.
    if (cameFrom && cameFrom.origin === location.origin && cameFrom.pathname !== location.pathname && cameFrom.pathname !== '/login' && history.length > 1) {
      e.preventDefault();
      history.back();
    } else if (back.pathname === location.pathname) {
      e.preventDefault();
      location.href = '/';
    }
  });

  // ---------- Buscador de ventanas ----------
  var plain = function (text) { return text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase(); };
  var search = byId('mSearch');
  if (search) search.addEventListener('input', function () {
    var words = plain(search.value).split(/\s+/).filter(Boolean);
    var results = byId('mResults');
    var found = 0;
    byId('mModuleGrid').hidden = words.length > 0;
    byId('mModuleGrid').style.display = words.length ? 'none' : '';
    results.hidden = words.length === 0;
    results.querySelectorAll('li:not(.m-none)').forEach(function (li) {
      var text = plain(li.textContent);
      li.hidden = !words.every(function (w) { return text.includes(w); });
      if (!li.hidden) found += 1;
    });
    results.querySelector('.m-none').hidden = found > 0;
  });

  // ---------- Ventana activa a la vista en la fila de pestañas ----------
  var active = document.querySelector('.main-nav a.active');
  if (active && narrow.matches) active.parentElement.scrollLeft = active.offsetLeft - (active.parentElement.clientWidth - active.offsetWidth) / 2;

  // ---------- Número de avisos (lo calcula notifications.js) ----------
  var source = byId('notifCount');
  var target = byId('mNotifCount');
  if (source && target) {
    var copy = function () { target.textContent = source.textContent; target.hidden = source.hidden; };
    new MutationObserver(copy).observe(source, { attributes: true, childList: true, characterData: true, subtree: true });
    copy();
  }

  // ---------- Instalar ----------
  var install = byId('mInstall');
  var installed = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  if (install && !installed) {
    var offer = function () { install.hidden = !window.appInstallPrompt; };
    window.addEventListener('beforeinstallprompt', offer);
    offer();
    install.addEventListener('click', function () {
      window.appInstallPrompt.prompt();
      window.appInstallPrompt = null;
      install.hidden = true;
    });
    if (/iphone|ipad|ipod/i.test(navigator.userAgent)) byId('mInstallIos').hidden = false;
  }

  // ---------- Teclado abierto ----------
  var isText = function (el) { return el.matches('textarea, input:not([type="checkbox"]):not([type="radio"]):not([type="button"]):not([type="submit"]):not([type="file"])'); };
  document.addEventListener('focusin', function (e) { root.classList.toggle('m-typing', isText(e.target)); });
  document.addEventListener('focusout', function () { root.classList.remove('m-typing'); });

  // ---------- Tablas en tarjetas ----------
  var CONTROLS = 'input:not([type="hidden"]), select, textarea, button, a.btn, img, svg, canvas';
  var MIN_COLUMNS = 4;
  // Se repiten en casi todas las filas: no sirven de título de la tarjeta.
  var GENERIC = /^(tipo|proceso|ruc)/i;

  function headers(table) {
    var rows = table.tHead ? table.tHead.rows : [];
    if (rows.length !== 1) return null;
    var list = [];
    Array.prototype.forEach.call(rows[0].cells, function (th) {
      var label = th.cloneNode(true);
      label.querySelectorAll('.sort-indicator, input, button').forEach(function (x) { x.remove(); });
      for (var i = 0; i < th.colSpan; i += 1) list.push(label.textContent.trim().replace(/\s+/g, ' '));
    });
    return list;
  }

  // Una matriz de casillas (permisos, avisos por usuario) se entiende mejor como tabla.
  function isMatrix(row) {
    var boxes = row.querySelectorAll(':scope > td > input[type="checkbox"], :scope > td > label > input, :scope > td > input[type="radio"]').length;
    return boxes >= 3 && boxes >= row.cells.length - 2;
  }

  function markRow(row, labels) {
    var column = 0;
    var titled = false;
    var code = false;
    var count = row.cells.length;
    Array.prototype.forEach.call(row.cells, function (td, index) {
      var label = labels[column] || '';
      column += td.colSpan;
      var text = td.textContent.trim();
      var controls = td.querySelector(CONTROLS);
      var fields = td.querySelector('input:not([type="hidden"]):not([type="checkbox"]), select, textarea');
      var kind = '';
      if (count === 1 || td.querySelector('table')) kind = 'm-wide';
      else if (!controls && (text === '' || text === '—' || text === '-')) kind = 'm-empty';
      else if (index <= 1 && !titled && controls && !fields && text.length <= 2) kind = 'm-corner'; // casilla o botón de desplegar
      else if (controls && !fields && (!label || /^acci/i.test(label) || td.classList.contains('actions-cell'))) kind = 'm-actions';
      else if (!titled && !fields && !GENERIC.test(label)) { kind = 'm-title'; titled = true; code = text.length <= 16; }
      // «#12» o un código dicen poco: el nombre que sigue acompaña al título.
      else if (code && !controls && /^(cliente|nombre|producto|proveedor)/i.test(label)) { kind = 'm-name'; code = false; }
      else if (td.querySelector('input[type="text"][placeholder], .ss, .rm-picker')) kind = 'm-wide';
      else if (text.length > 30 && !fields) kind = 'm-wide';
      ['m-wide', 'm-empty', 'm-corner', 'm-actions', 'm-title', 'm-name'].forEach(function (c) { td.classList.toggle(c, c === kind); });
      if (label && count > 1 && !td.querySelector('table')) td.setAttribute('data-label', label); else td.removeAttribute('data-label');
    });
  }

  function sorter(table) {
    var options = Array.prototype.filter.call(table.tHead.rows[0].cells, function (th) { return th.hasAttribute('data-sort'); });
    if (!table.classList.contains('sortable-table') || !options.length || table.tBodies[0].rows.length < 3) return;
    var wrap = document.createElement('label');
    wrap.className = 'm-sort';
    wrap.textContent = 'Ordenar por ';
    var select = document.createElement('select');
    select.appendChild(new Option('—', ''));
    options.forEach(function (th, i) {
      select.appendChild(new Option(th.textContent.trim() + ' ↓', i + ':desc'));
      select.appendChild(new Option(th.textContent.trim() + ' ↑', i + ':asc'));
    });
    select.addEventListener('change', function () {
      if (!select.value) return;
      var parts = select.value.split(':');
      var th = options[parts[0]];
      // table-sort.js alterna el sentido con cada clic.
      for (var i = 0; i < 2 && th.getAttribute('data-sort-dir') !== parts[1]; i += 1) th.click();
    });
    wrap.appendChild(select);
    table.parentNode.insertBefore(wrap, table);
  }

  function setupTable(table) {
    var labels = headers(table);
    var body = table.tBodies[0];
    var fits = labels && body && labels.length >= MIN_COLUMNS && !table.querySelector('[rowspan]') && !(body.rows[0] && isMatrix(body.rows[0]));
    if (fits) {
      if (!table.classList.contains('m-cards')) { table.classList.add('m-cards'); sorter(table); }
      Array.prototype.forEach.call(table.tBodies, function (tb) { Array.prototype.forEach.call(tb.rows, function (row) { markRow(row, labels); }); });
    } else if (narrow.matches && !table.parentElement.classList.contains('m-scroll') && !table.closest('.m-cards')) {
      var box = document.createElement('div');
      box.className = 'm-scroll';
      table.parentNode.insertBefore(box, table);
      box.appendChild(table);
    }
  }

  var main = document.querySelector('main');
  if (main) {
    main.querySelectorAll('table').forEach(setupTable);
    // Filas agregadas o recalculadas por la pantalla (líneas de un pedido, totales).
    var pending = new Set();
    new MutationObserver(function (changes) {
      changes.forEach(function (c) {
        var el = c.target.nodeType === 1 ? c.target : c.target.parentElement;
        var table = el && el.closest('table');
        if (table) pending.add(table);
        c.addedNodes.forEach(function (n) { if (n.nodeType === 1) { if (n.matches('table')) pending.add(n); n.querySelectorAll('table').forEach(function (t) { pending.add(t); }); } });
      });
      if (!pending.size) return;
      requestAnimationFrame(function () {
        var list = Array.from(pending);
        pending.clear();
        list.forEach(function (t) { if (t.isConnected) setupTable(t); });
      });
    }).observe(main, { childList: true, characterData: true, subtree: true });

    // ---------- Filtros plegables ----------
    main.querySelectorAll('form').forEach(function (form, i) {
      if (form.method !== 'get' || form.closest('table, dialog')) return;
      var fields = Array.prototype.filter.call(form.elements, function (f) { return f.name && f.type !== 'hidden' && !/^(submit|button)$/.test(f.type); });
      if (new Set(fields.map(function (f) { return f.name; })).size < 3) return;
      var params = new URLSearchParams(location.search);
      var used = new Set(fields.map(function (f) { return f.name; }).filter(function (name) { return (params.get(name) || '').trim(); })).size;
      if (!form.id) form.id = 'mFilters' + i;
      var button = document.createElement('button');
      button.type = 'button';
      button.className = 'm-filter-btn';
      button.setAttribute('aria-controls', form.id);
      button.innerHTML = '<span aria-hidden="true">🔍</span> Buscar y filtrar' + (used ? ' <b>' + used + '</b>' : '');
      var fold = function (folded) { form.classList.toggle('m-folded', folded); button.setAttribute('aria-expanded', String(!folded)); };
      button.addEventListener('click', function () { fold(!form.classList.contains('m-folded')); });
      form.parentNode.insertBefore(button, form);
      fold(true);
    });
  }
})();
