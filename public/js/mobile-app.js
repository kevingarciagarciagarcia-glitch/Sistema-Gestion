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
    var cells = Array.prototype.slice.call(row.cells, 1).filter(function (td) { return !td.classList.contains('m-sum'); });
    var boxes = cells.filter(function (td) { return td.querySelector('input[type="checkbox"], input[type="radio"]') && !td.textContent.trim(); }).length;
    return boxes > 0 && cells.every(function (td) { return td.querySelector('input[type="checkbox"], input[type="radio"]') || /^[—–-]?$/.test(td.textContent.trim()); });
  }

  // ---------- Cuadros plegados: qué se ve antes de tocarlos (mobile-cards.js) ----------
  var clean = function (text) { return plain(text).replace(/\s+/g, ' ').trim(); };

  // Número de columna según el comienzo de su título; el título exacto gana («Color» antes que «Color de Impresión»).
  function columnOf(labels, name) {
    var wanted = clean(name);
    var list = labels.map(clean);
    var exact = list.indexOf(wanted);
    return exact >= 0 || wanted.length < 3 ? exact : list.findIndex(function (l) { return l.startsWith(wanted); });
  }

  function ruleFor(table, labels) {
    var rule = (window.MobileCards || []).find(function (r) { return r.si.every(function (name) { return columnOf(labels, name) >= 0; }); });
    if (rule) return rule;
    // Con campos para escribir y sin regla no se pliega: se llenaría a ciegas.
    if (table.tBodies[0].querySelector('td input:not([type="hidden"]):not([type="checkbox"]), td select, td textarea')) return null;
    var first = labels.findIndex(function (l) { return l && !GENERIC.test(l); });
    if (first < 0) return null;
    // Tableros del Dashboard: el nombre y su cifra principal.
    var next = labels[first + 1];
    if (!table.classList.contains('db-table') || !next) return { titulo: [labels[first]] };
    var sample = table.tBodies[0].rows[0];
    var isFigure = sample && /^[$\d−-]/.test(cellText(sample.cells[first + 1]));
    return isFigure ? { titulo: [labels[first]], derecha: [next] } : { titulo: [labels[first], next], derecha: labels[first + 2] ? [labels[first + 2]] : [] };
  }

  function cellText(td, short) {
    if (!td) return '';
    var field = td.querySelector('select, input:not([type="hidden"]):not([type="checkbox"]), textarea');
    if (field) {
      // Un producto ya elegido se muestra en un recuadro y su buscador queda oculto.
      var value = field.tagName === 'SELECT' ? (field.value && field.selectedOptions[0] ? field.selectedOptions[0].textContent : '') : field.value;
      if (value.trim()) return value.trim();
    }
    var copy = td.cloneNode(true);
    copy.querySelectorAll('button, input, select, textarea, script, style, .suggestions-list, [hidden], [style*="display: none"], [style*="display:none"]').forEach(function (x) { x.remove(); });
    if (short) {
      var bare = copy.cloneNode(true);
      bare.querySelectorAll('small, .muted').forEach(function (x) { x.remove(); });
      if (bare.textContent.trim()) copy = bare;
    }
    var text = copy.textContent.replace(/\s+/g, ' ').trim();
    return /^[—–-]?$/.test(text) ? '' : text;
  }

  function summaryParts(row, labels, names) {
    return (names || []).map(function (name) {
      var sign = /^[+−]/.test(name) ? name[0] : '';
      var texts = name.replace(/^[+−]/, '').split(' × ').map(function (n) { return cellText(row.cells[columnOf(labels, n)], true); });
      var text = texts.filter(Boolean).join(' × ');
      if (sign && !/[1-9]/.test(text)) return '';
      // «1 · Cliente»: el número de ítem está en los detalles.
      if (/cliente/i.test(name)) text = text.replace(/^\d+ · /, '');
      if (/producto/i.test(name)) text = text.replace(/\s*Color:.*$/, ''); // las medidas van en los detalles
      return text ? sign + text : '';
    }).filter(Boolean);
  }

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }

  function buildSummary(row, labels, rule) {
    var face = el('button', 'm-face');
    face.type = 'button';
    var title = el('span', 'm-face-title');
    summaryParts(row, labels, rule.titulo).forEach(function (text, i) { title.appendChild(el(i ? 'span' : 'b', '', text)); title.append(' '); });
    if (!title.textContent.trim()) title.appendChild(el('b', '', 'Sin completar'));
    face.appendChild(title);
    var add = function (className, names) {
      var text = summaryParts(row, labels, names).join(' · ');
      if (text) face.appendChild(el('span', className, text));
    };
    add('m-face-side', rule.derecha);
    var side = face.querySelector('.m-face-side');
    if (side && rule.antes) side.prepend(el('small', '', rule.antes));
    var state = rule.estado && row.cells[columnOf(labels, rule.estado)];
    var badge = state && state.querySelector('.badge');
    if (badge) {
      if (!side) side = face.appendChild(el('span', 'm-face-side'));
      var mark = el('i', 'm-face-state');
      mark.style.background = badge.style.color;
      mark.setAttribute('role', 'img');
      mark.setAttribute('aria-label', 'Estado: ' + badge.textContent.trim());
      side.prepend(mark);
    }
    add('m-face-sub', rule.abajo);
    add('m-face-subside', rule.abajoDerecha);
    if (rule.color) {
      var td = row.cells[columnOf(labels, rule.color[0])];
      var dots = td ? td.querySelectorAll('span[style*="border-radius: 50%"], .color-swatch') : [];
      if (dots.length) {
        var box = el('span', 'm-face-color');
        box.setAttribute('role', 'img');
        box.setAttribute('aria-label', 'Color: ' + td.textContent.trim().replace(/\s+/g, ' '));
        dots.forEach(function (d) { var dot = el('i'); dot.style.background = d.style.background || d.style.backgroundColor; box.appendChild(dot); });
        face.appendChild(box);
      }
    }
    return face;
  }

  function setOpen(row, open) {
    var face = row.querySelector(':scope > .m-sum .m-face');
    row.classList.toggle('m-open', open);
    if (face) face.setAttribute('aria-expanded', String(open));
  }

  function foldRow(row, labels, rule) {
    var sum = row.querySelector(':scope > .m-sum');
    var data = Array.prototype.filter.call(row.cells, function (td) { return td !== sum; });
    if (data.length < 2 || row.querySelector(':scope > td > table, :scope > td > div > table') || data.some(function (td) { return td.colSpan > 1; })) return;
    var face = buildSummary(row, labels, rule);
    // Árbol de cuentas: el botón que abre las subcuentas sigue a la mano.
    var branch = row.querySelector('.ac-toggle');
    var key = face.innerHTML + (branch ? branch.getAttribute('aria-expanded') : '');
    if (sum && sum.mKey === key) return;
    if (!sum) {
      sum = el('td', 'm-sum');
      // El clic no llega a la fila: algunas pantallas ya abren su detalle con ella y se abriría dos veces.
      sum.addEventListener('click', function (e) {
        e.stopPropagation();
        if (e.target.closest('.m-branch')) return row.querySelector('.ac-toggle').click();
        if (!e.target.closest('.m-face')) return;
        setOpen(row, !row.classList.contains('m-open'));
        // Filas con su propio detalle (productos de un pedido): se abre y se cierra junto.
        var inner = row.querySelector(':scope > .m-corner button');
        if (inner) inner.click();
      });
      row.appendChild(sum);
      row.classList.add('m-fold');
      if (rule.abierto && !summaryParts(row, labels, rule.titulo.slice(-1)).length || row.querySelector('.input-error')) row.classList.add('m-open');
    }
    sum.mKey = key;
    sum.replaceChildren();
    if (branch) {
      var copy = el('button', 'm-branch', '▸');
      copy.type = 'button';
      copy.setAttribute('aria-label', branch.getAttribute('aria-label'));
      copy.setAttribute('aria-expanded', branch.getAttribute('aria-expanded'));
      sum.appendChild(copy);
    }
    sum.appendChild(face);
    setOpen(row, row.classList.contains('m-open'));
    // Lo que ya se lee completo en la línea tocada no se repite abajo.
    var shown = [].concat(rule.titulo || [], rule.derecha || [], rule.abajo || [], rule.abajoDerecha || []);
    data.forEach(function (td) { td.classList.remove('m-dup'); });
    shown.forEach(function (name) {
      var td = row.cells[columnOf(labels, name)];
      if (td && !td.querySelector('input, select, textarea, a, .ac-toggle') && cellText(td) === summaryParts(row, labels, [name])[0]) td.classList.add('m-dup');
    });
    (rule.campo || []).forEach(function (name) { var td = row.cells[columnOf(labels, name)]; if (td) td.classList.add('m-keep'); });
  }

  function markRow(row, labels) {
    var column = 0;
    var titled = false;
    var code = false;
    var cells = Array.prototype.filter.call(row.cells, function (td) { return !td.classList.contains('m-sum'); });
    var count = cells.length;
    cells.forEach(function (td, index) {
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
      if (kind === 'm-corner' && td.querySelector('input')) td.setAttribute('data-label', 'Seleccionar');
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
      var rule = narrow.matches && ruleFor(table, labels);
      Array.prototype.forEach.call(table.tBodies, function (tb) {
        Array.prototype.forEach.call(tb.rows, function (row) {
          markRow(row, labels);
          if (rule) foldRow(row, labels, rule);
        });
      });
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
        if (c.target.nodeType === 1 && c.target.closest('.m-sum')) return;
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
    }).observe(main, { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ['aria-expanded'] });
    // Lo que se escribe en una línea se refleja en su resumen.
    main.addEventListener('change', function (e) { var table = e.target.closest('table.m-cards'); if (table) setupTable(table); });
    // Un campo obligatorio vacío dentro de un cuadro cerrado: se abre para poder verlo.
    main.addEventListener('invalid', function (e) { var row = e.target.closest('tr.m-fold'); if (row) setOpen(row, true); }, true);
    narrow.addEventListener('change', function () { main.querySelectorAll('table').forEach(setupTable); });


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

  // ---------- Planificar producción: la lista de máquinas se pliega si ya hay alguna elegida ----------
  document.querySelectorAll('.pb-picker, .ps-picker').forEach(function (picker) {
    var boxes = Array.prototype.slice.call(picker.querySelectorAll('input[type="checkbox"]'));
    if (!boxes.length) return;
    var button = el('button', 'm-filter-btn m-picker-btn');
    button.type = 'button';
    var codes = function () { return boxes.filter(function (b) { return b.checked; }).map(function (b) { return b.closest('label').querySelector('strong').textContent.trim(); }); };
    var fold = function (folded) {
      picker.classList.toggle('m-picker-folded', folded);
      button.setAttribute('aria-expanded', String(!folded));
      var chosen = codes();
      button.style.display = chosen.length ? '' : 'none';
      button.textContent = folded
        ? '🏭 ' + (chosen.length > 3 ? chosen.length + ' máquinas' : chosen.join(', ')) + ' · Cambiar'
        : 'Listo, plegar la lista';
    };
    var refold = function () { fold(picker.classList.contains('m-picker-folded')); };
    button.addEventListener('click', function () { fold(!picker.classList.contains('m-picker-folded') && codes().length > 0); });
    picker.classList.add('m-picker');
    picker.prepend(button);
    picker.addEventListener('change', refold);
    picker.addEventListener('click', function (e) { if (e.target.closest('[data-pb-all], [data-pb-none], [data-ps-all], [data-ps-none]')) setTimeout(refold); });
    // La página marca las máquinas guardadas al terminar de cargar.
    var start = function () { fold(codes().length > 0); };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
  });

  // ---------- Triage: cada pedido se abre al tocarlo ----------
  var board = byId('tsBoard');
  if (board) {
    var opened = new Set();
    var idOf = function (row) { return row.querySelector('.ts-id').textContent.trim(); };
    board.addEventListener('click', function (e) {
      var row = e.target.closest('.ts-row');
      if (!row || e.target.closest('a')) return;
      if (row.classList.toggle('m-open')) opened.add(idOf(row)); else opened.delete(idOf(row));
    });
    // La pantalla se renueva cada minuto: lo que estaba abierto sigue abierto.
    new MutationObserver(function () {
      board.querySelectorAll('.ts-row').forEach(function (row) { row.classList.toggle('m-open', opened.has(idOf(row))); });
    }).observe(board, { childList: true });
  }
})();
