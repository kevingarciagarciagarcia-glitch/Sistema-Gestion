// Dashboard: barra de rango, tarjetas de indicadores, gráficos (Chart.js), tablas, alertas y panel Personalizar.
(function () {
  var cfgEl = document.getElementById('dbConfig');
  if (!cfgEl) return;
  var cfg = JSON.parse(cfgEl.textContent);
  var theme = cfg.theme;
  var catalog = {};
  cfg.catalog.forEach(function (m) { catalog[m.key] = m; });
  var layout = cfg.layout.slice();
  var charts = [];

  // ---------- Utilidades ----------
  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined && text !== null) e.textContent = text;
    return e;
  }
  function hexToRgb(hex) {
    var h = String(hex || '#000000').replace('#', '');
    if (h.length === 3) h = h.split('').map(function (c) { return c + c; }).join('');
    var n = parseInt(h, 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  // Mezcla con blanco: t = 1 deja el color, t = 0 es blanco.
  function tint(hex, t) {
    var c = hexToRgb(hex);
    return 'rgb(' + c.map(function (v) { return Math.round(v * t + 255 * (1 - t)); }).join(',') + ')';
  }
  function alpha(hex, a) {
    var c = hexToRgb(hex);
    return 'rgba(' + c.join(',') + ',' + a + ')';
  }
  // Colores de ejes y rejilla según el tema (claro u oscuro).
  function cssVar(name, fallback) {
    var v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return v || fallback;
  }
  var UI = {};
  function readUi() {
    var dark = window.screenTheme && window.screenTheme.isDark();
    UI.grid = dark ? 'rgba(148, 163, 184, 0.14)' : '#eef2f0';
    UI.tick = dark ? '#96a4b6' : '#64748b';
    UI.label = dark ? '#e5e9f0' : '#1f2933';
    UI.slice = cssVar('--card', '#ffffff');
    UI.goal = dark ? '#94a3b8' : '#64748b';
    UI.neutral = dark ? '#94a3b8' : '#475569';
    // En oscuro los colores del logo se aclaran para que las líneas se vean sobre el fondo.
    UI.primary = dark ? cssVar('--brand-primary-on-dark', theme.primary) : theme.primary;
    UI.accent = dark ? cssVar('--brand-accent-on-dark', theme.accent) : theme.accent;
  }
  readUi();
  function palette() {
    return [UI.primary, UI.accent, tint(UI.primary, 0.7), tint(UI.accent, 0.7), tint(UI.primary, 0.45),
      tint(UI.accent, 0.45), UI.neutral, '#0891b2', '#7c3aed', '#db2777'];
  }

  function formatNumber(value, decimals) {
    var n = Number(value) || 0;
    var parts = Math.abs(n).toFixed(decimals || 0).split('.');
    var int = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, '.');
    var neg = n < 0 && Number(n.toFixed(decimals || 0)) !== 0;
    return (neg ? '−' : '') + int + (parts[1] ? ',' + parts[1] : '');
  }
  function formatValue(value, unit, decimals) {
    if (value === null || value === undefined) return '—';
    if (unit === '$') return '$ ' + formatNumber(value, decimals === undefined ? 2 : decimals);
    var text = formatNumber(value, decimals || 0);
    if (!unit) return text;
    return text + (unit === '%' ? ' %' : ' ' + unit);
  }
  function compact(value, unit) {
    var n = Number(value) || 0;
    var abs = Math.abs(n);
    var s = abs >= 1e6 ? formatNumber(n / 1e6, 1) + ' M' : abs >= 1e4 ? formatNumber(n / 1e3, 1) + ' k' : formatNumber(n, abs < 10 && n % 1 ? 1 : 0);
    return unit === '$' ? '$ ' + s : s;
  }
  function query(extra) {
    var params = new URLSearchParams(location.search);
    Object.keys(extra || {}).forEach(function (k) { params.set(k, extra[k]); });
    var s = params.toString();
    return s ? '?' + s : '';
  }

  // ---------- Barra de rango ----------
  var form = document.getElementById('dbRange');
  var presetInput = document.getElementById('dbPreset');
  function submitRange() {
    // Sin campos vacíos ni fechas que no aplican: la dirección queda corta y se puede compartir.
    var preset = presetInput.value;
    form.querySelectorAll('input, select').forEach(function (i) {
      var off = !i.value
        || ((i.name === 'desde' || i.name === 'hasta') && preset !== 'personalizado')
        || ((i.name === 'c_desde' || i.name === 'c_hasta') && form.comparar.value !== 'personalizado');
      i.disabled = off;
    });
    form.submit();
  }
  form.querySelectorAll('[data-preset]').forEach(function (b) {
    b.addEventListener('click', function () {
      presetInput.value = b.dataset.preset;
      form.querySelectorAll('[data-preset]').forEach(function (x) { x.classList.toggle('on', x === b); });
      if (b.dataset.preset === 'personalizado') {
        document.getElementById('dbCustom').classList.remove('is-hidden');
        form.desde.focus();
      } else {
        submitRange();
      }
    });
  });
  form.addEventListener('submit', function (e) { e.preventDefault(); submitRange(); });
  document.getElementById('dbCompare').addEventListener('change', function () {
    var custom = this.value === 'personalizado';
    document.getElementById('dbCompareCustom').classList.toggle('is-hidden', !custom);
    if (!custom) submitRange();
  });
  document.getElementById('dbBucket').addEventListener('change', submitRange);
  // Al cambiar de tablero se conserva el rango elegido.
  if (location.search) {
    document.querySelectorAll('a[data-keep-range]').forEach(function (a) {
      var params = new URLSearchParams(location.search);
      params.delete('widgets');
      a.href = a.getAttribute('href').split('?')[0] + (params.toString() ? '?' + params.toString() : '');
    });
  }
  document.getElementById('dbExport').href = cfg.exportUrl + query();
  document.getElementById('dbPrint').addEventListener('click', function () { window.print(); });

  // ---------- Esqueleto ----------
  var kpiBox = document.getElementById('dbKpis');
  var grid = document.getElementById('dbGrid');
  var nodes = {};
  function visibleKeys() {
    return layout.filter(function (w) { return w.visible && catalog[w.key]; }).map(function (w) { return w.key; });
  }
  function buildSkeleton() {
    kpiBox.innerHTML = '';
    grid.innerHTML = '';
    nodes = {};
    visibleKeys().forEach(function (key) {
      var m = catalog[key];
      var card = el('section', 'db-card is-loading db-t-' + m.type);
      card.dataset.key = key;
      var head = el('div', 'db-card-head');
      head.appendChild(el('h3', null, m.label));
      var menuBtn = el('button', 'db-menu-btn', '⋯');
      menuBtn.type = 'button';
      menuBtn.setAttribute('aria-label', 'Opciones de ' + m.label);
      menuBtn.addEventListener('click', function (e) { e.stopPropagation(); openMenu(card, key); });
      head.appendChild(menuBtn);
      card.appendChild(head);
      var body = el('div', 'db-card-body');
      body.appendChild(el('div', 'db-skel'));
      card.appendChild(body);
      (m.type === 'kpi' ? kpiBox : grid).appendChild(card);
      nodes[key] = card;
    });
    document.getElementById('dbEmpty').classList.toggle('is-hidden', visibleKeys().length > 0);
    kpiBox.classList.toggle('is-hidden', !kpiBox.children.length);
  }

  // ---------- Menú «⋯» ----------
  var openMenuEl = null;
  function closeMenu() {
    if (openMenuEl) { openMenuEl.remove(); openMenuEl = null; }
  }
  document.addEventListener('click', closeMenu);
  function openMenu(card, key) {
    closeMenu();
    var w = card._data || {};
    var menu = el('div', 'db-menu');
    if (w.href) {
      var a = el('a', null, 'Ver detalle');
      a.href = w.href;
      menu.appendChild(a);
    }
    var x = el('a', null, 'Exportar a Excel');
    x.href = cfg.exportUrl + query({ widgets: key });
    menu.appendChild(x);
    var hide = el('button', null, 'Ocultar');
    hide.type = 'button';
    hide.addEventListener('click', function () {
      layout.forEach(function (l) { if (l.key === key) l.visible = false; });
      var item = document.querySelector('.db-opt[data-key="' + key + '"]');
      if (item) { item.querySelector('input').checked = false; item.classList.add('off'); }
      card.remove();
      savePrefs(false);
    });
    menu.appendChild(hide);
    if (w.note) menu.appendChild(el('p', 'db-menu-note', w.note));
    card.appendChild(menu);
    openMenuEl = menu;
    menu.addEventListener('click', function (e) { e.stopPropagation(); });
  }

  // ---------- Componentes ----------
  function sparkline(values, color) {
    var pts = (values || []).map(function (v) { return v === null ? null : Number(v); });
    var nums = pts.filter(function (v) { return v !== null; });
    if (nums.length < 2) return null;
    var w = 96, h = 30, min = Math.min.apply(null, nums), max = Math.max.apply(null, nums);
    var span = max - min || 1;
    var step = w / (pts.length - 1);
    var d = '';
    pts.forEach(function (v, i) {
      if (v === null) return;
      var y = h - 3 - ((v - min) / span) * (h - 6);
      d += (d ? 'L' : 'M') + (i * step).toFixed(1) + ' ' + y.toFixed(1);
    });
    var ns = 'http://www.w3.org/2000/svg';
    var svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 ' + w + ' ' + h);
    svg.setAttribute('class', 'db-spark');
    svg.setAttribute('aria-hidden', 'true');
    var path = document.createElementNS(ns, 'path');
    path.setAttribute('d', d);
    path.setAttribute('fill', 'none');
    path.setAttribute('stroke', color);
    path.setAttribute('stroke-width', '2');
    path.setAttribute('stroke-linejoin', 'round');
    path.setAttribute('stroke-linecap', 'round');
    svg.appendChild(path);
    return svg;
  }

  function renderKpi(body, w) {
    var value = el(w.href ? 'a' : 'div', 'db-kpi-value', formatValue(w.value, w.unit, w.decimals));
    if (w.href) value.href = w.href;
    value.title = formatValue(w.value, w.unit, w.decimals);
    body.appendChild(value);
    var row = el('div', 'db-kpi-row');
    var delta = el('div', 'db-delta');
    if (w.snapshot) {
      delta.appendChild(el('span', 'db-now', 'Ahora'));
    } else if (w.variation) {
      var v = el('b', 'db-' + w.variation.tone, (w.variation.arrow === '=' ? '' : w.variation.arrow + ' ') + w.variation.text);
      delta.appendChild(v);
      delta.appendChild(el('span', null, ' vs. ' + formatValue(w.previous, w.unit, w.decimals)));
    } else if (!cfg.compare) {
      delta.appendChild(el('span', null, 'Sin comparación'));
    } else if (w.value === null) {
      delta.appendChild(el('span', null, 'Sin datos en el rango'));
    } else {
      delta.appendChild(el('span', null, 'Sin datos para comparar'));
    }
    row.appendChild(delta);
    var sp = sparkline(w.spark, UI.primary);
    if (sp) row.appendChild(sp);
    body.appendChild(row);
    if (w.goal) {
      var g = el('div', 'db-goal db-goal-' + w.goal.tone);
      var bar = el('div', 'db-goal-bar');
      var fill = el('i');
      fill.style.width = Math.min(100, w.goal.pct) + '%';
      bar.appendChild(fill);
      g.appendChild(bar);
      g.appendChild(el('small', null, 'Meta ' + formatValue(w.goal.goal, w.unit, w.decimals) + ' · ' + formatNumber(w.goal.pct, 1) + ' %'));
      body.appendChild(g);
    }
  }

  function baseChartOptions(unit) {
    return {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            label: function (c) {
              var u = c.dataset._unit !== undefined ? c.dataset._unit : unit;
              var d = c.dataset._decimals;
              return ' ' + c.dataset.label + ': ' + formatValue(c.parsed.y !== undefined && c.chart.options.indexAxis !== 'y' ? c.parsed.y : c.parsed.x, u, d);
            }
          }
        }
      }
    };
  }

  function legend(items) {
    var box = el('div', 'db-legend');
    items.forEach(function (it) {
      var s = el('span');
      var sw = el('i', it.dashed ? 'dashed' : '');
      sw.style.setProperty('--c', it.color);
      s.appendChild(sw);
      s.appendChild(document.createTextNode(it.label));
      box.appendChild(s);
    });
    return box;
  }

  function renderLine(body, w, data) {
    var units = w.series.map(function (s) { return s.unit; });
    var dual = w.series.length > 1 && units[0] !== units[1];
    var asBar = w.style === 'bar';
    var datasets = [];
    var legendItems = [];
    var colors = [UI.primary, tint(UI.primary, 0.5)];
    var prevColors = [UI.accent, tint(UI.accent, 0.55)];
    if (asBar) colors = [UI.primary, UI.accent];
    w.series.forEach(function (s, i) {
      var axis = dual && i === 1 ? 'y1' : 'y';
      datasets.push({
        label: s.label, data: s.current, borderColor: colors[i % 2], backgroundColor: asBar ? colors[i % 2] : alpha(UI.primary, i === 0 && !dual && w.series.length === 1 ? 0.08 : 0),
        fill: !asBar && w.series.length === 1, tension: 0.3, cubicInterpolationMode: 'monotone', borderWidth: 2.4, pointRadius: 0, pointHoverRadius: 4, yAxisID: axis,
        _unit: s.unit, _decimals: s.decimals, borderRadius: asBar ? 4 : 0, maxBarThickness: 34
      });
      legendItems.push({ label: s.label + (data.compare && s.previous ? ' (actual)' : ''), color: colors[i % 2] });
      if (s.previous) {
        datasets.push({
          label: s.label + ' (comparación)', data: s.previous, borderColor: prevColors[i % 2], backgroundColor: 'transparent',
          borderDash: [6, 5], borderWidth: 2, tension: 0.3, cubicInterpolationMode: 'monotone', pointRadius: 0, pointHoverRadius: 3, yAxisID: axis, _unit: s.unit, _decimals: s.decimals
        });
        legendItems.push({ label: s.label + ' (' + data.compare.label + ')', color: prevColors[i % 2], dashed: true });
      }
      if (s.goal) {
        datasets.push({
          label: 'Meta', data: s.goal, borderColor: UI.goal, borderDash: [2, 4], borderWidth: 1.6, pointRadius: 0, yAxisID: axis,
          type: 'line', _unit: s.unit, _decimals: s.decimals
        });
        legendItems.push({ label: 'Meta', color: UI.goal, dashed: true });
      }
    });
    body.appendChild(legend(legendItems));
    var box = el('div', 'db-chart');
    var canvas = el('canvas');
    box.appendChild(canvas);
    body.appendChild(box);
    var opts = baseChartOptions(units[0]);
    opts.scales = {
      x: { grid: { display: false }, ticks: { maxRotation: 0, autoSkip: true, maxTicksLimit: 12, color: UI.tick } },
      y: { beginAtZero: true, grid: { color: UI.grid }, ticks: { color: UI.tick, precision: w.series[0] && w.series[0].decimals ? undefined : 0, callback: function (v) { return compact(v, units[0]); } } }
    };
    if (dual) {
      opts.scales.y1 = { position: 'right', beginAtZero: true, grid: { display: false }, ticks: { color: UI.tick, precision: w.series[1].decimals ? undefined : 0, callback: function (v) { return compact(v, units[1]); } } };
    }
    charts.push(new Chart(canvas, { type: asBar ? 'bar' : 'line', data: { labels: w.labels, datasets: datasets }, options: opts }));
  }

  function renderBar(body, w, data) {
    if (!w.rows.length) { body.appendChild(el('p', 'db-nodata', 'Sin datos en el rango.')); return; }
    var hasPrev = w.rows.some(function (r) { return r.previous !== null && r.previous !== undefined; });
    var items = [{ label: 'Actual', color: UI.primary }];
    if (hasPrev) items.push({ label: data.compare.label, color: tint(UI.accent, 0.6) });
    body.appendChild(legend(items));
    var box = el('div', 'db-chart');
    box.style.height = Math.max(150, w.rows.length * (hasPrev ? 40 : 30) + 50) + 'px';
    var canvas = el('canvas');
    box.appendChild(canvas);
    body.appendChild(box);
    var datasets = [{
      label: 'Actual', data: w.rows.map(function (r) { return r.current; }),
      backgroundColor: w.rows.map(function (r) { return r.color || UI.primary; }), borderRadius: 4, maxBarThickness: 26, _unit: w.unit, _decimals: w.decimals
    }];
    if (hasPrev) {
      datasets.push({ label: data.compare.label, data: w.rows.map(function (r) { return r.previous; }), backgroundColor: tint(UI.accent, 0.6), borderRadius: 4, maxBarThickness: 26, _unit: w.unit, _decimals: w.decimals });
    }
    var opts = baseChartOptions(w.unit);
    opts.indexAxis = 'y';
    opts.scales = {
      x: { beginAtZero: true, grid: { color: UI.grid }, ticks: { color: UI.tick, precision: w.decimals ? undefined : 0, callback: function (v) { return compact(v, w.unit); } } },
      y: { grid: { display: false }, ticks: { color: UI.label, autoSkip: false, callback: function (v) { var l = this.getLabelForValue(v); return l.length > 22 ? l.slice(0, 21) + '…' : l; } } }
    };
    charts.push(new Chart(canvas, { type: 'bar', data: { labels: w.rows.map(function (r) { return r.label; }), datasets: datasets }, options: opts }));
  }

  function renderDonut(body, w) {
    if (!w.rows.length) { body.appendChild(el('p', 'db-nodata', w.snapshot ? 'Sin datos.' : 'Sin datos en el rango.')); return; }
    var wrap = el('div', 'db-donut');
    var box = el('div', 'db-donut-chart');
    var canvas = el('canvas');
    box.appendChild(canvas);
    var center = el('div', 'db-donut-center');
    center.appendChild(el('b', null, compact(w.total, w.unit)));
    center.appendChild(el('small', null, w.unit === 'kg' ? 'kg' : 'total'));
    box.appendChild(center);
    wrap.appendChild(box);
    var colors = w.rows.map(function (r, i) { return r.color || palette()[i % 10]; });
    var list = el('ul', 'db-donut-legend');
    w.rows.forEach(function (r, i) {
      var li = el('li');
      var sw = el('i');
      sw.style.background = colors[i];
      li.appendChild(sw);
      li.appendChild(el('span', null, r.label));
      li.appendChild(el('b', null, formatValue(r.value, w.unit === 'kg' ? '' : '', w.unit === 'kg' ? 1 : 0)));
      li.appendChild(el('small', null, formatNumber((r.value / w.total) * 100, 0) + ' %'));
      list.appendChild(li);
    });
    wrap.appendChild(list);
    body.appendChild(wrap);
    charts.push(new Chart(canvas, {
      type: 'doughnut',
      data: { labels: w.rows.map(function (r) { return r.label; }), datasets: [{ data: w.rows.map(function (r) { return r.value; }), backgroundColor: colors, borderWidth: 2, borderColor: UI.slice }] },
      options: {
        responsive: true, maintainAspectRatio: false, cutout: '68%',
        plugins: { legend: { display: false }, tooltip: { callbacks: { label: function (c) { return ' ' + c.label + ': ' + formatValue(c.parsed, w.unit, w.unit === 'kg' ? 1 : 0); } } } }
      }
    }));
  }

  function renderTable(body, w) {
    if (!w.rows.length) { body.appendChild(el('p', 'db-nodata', w.snapshot ? 'Sin datos.' : 'Sin datos en el rango.')); return; }
    var scroll = el('div', 'db-table-wrap');
    var table = el('table', 'db-table');
    var thead = el('thead');
    var hr = el('tr');
    w.columns.forEach(function (c) { hr.appendChild(el('th', c.unit || c.decimals !== undefined || /registros|pedidos|votos|acciones|facturas|adicionales/i.test(c.key) ? 'n' : '', c.label)); });
    if (w.hasVariation) hr.appendChild(el('th', 'n', 'Var.'));
    thead.appendChild(hr);
    table.appendChild(thead);
    var tbody = el('tbody');
    w.rows.forEach(function (r) {
      var tr = el('tr');
      w.columns.forEach(function (c) {
        var v = r[c.key];
        var numeric = typeof v === 'number' || (v !== null && v !== '' && !isNaN(v) && (c.unit || c.decimals !== undefined));
        var td = el('td', numeric ? 'n' : '');
        if (c.color && r[c.color]) {
          var pill = el('span', 'db-pill', v);
          pill.style.setProperty('--c', r[c.color]);
          td.appendChild(pill);
        } else if (c.link && r[c.link]) {
          var a = el('a', null, v);
          a.href = r[c.link];
          td.appendChild(a);
        } else {
          td.textContent = numeric ? formatValue(Number(v), c.unit, c.decimals) : (v === null || v === undefined ? '—' : v);
        }
        tr.appendChild(td);
      });
      if (w.hasVariation) {
        var vt = el('td', 'n');
        if (r.__var) vt.appendChild(el('b', 'db-' + r.__var.tone, r.__var.text));
        tr.appendChild(vt);
      }
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    scroll.appendChild(table);
    body.appendChild(scroll);
  }

  function renderAlert(body, w) {
    if (!w.rows.length) { body.appendChild(el('p', 'db-nodata db-ok', '✓ Nada pendiente.')); return; }
    var list = el('ul', 'db-alerts');
    w.rows.forEach(function (r) {
      var li = el('li', 'db-alert-' + (r.tone || 'warn'));
      var main = el(r.href ? 'a' : 'span', 'db-alert-text', r.text);
      if (r.href) main.href = r.href;
      li.appendChild(main);
      if (r.sub) li.appendChild(el('small', null, r.sub));
      list.appendChild(li);
    });
    body.appendChild(list);
  }

  var RENDER = { kpi: renderKpi, line: renderLine, bar: renderBar, donut: renderDonut, table: renderTable, alert: renderAlert };

  var lastData = null;
  function fill(data) {
    lastData = data;
    charts.forEach(function (c) { c.destroy(); });
    charts = [];
    data.widgets.forEach(function (w) {
      var card = nodes[w.key];
      if (!card) return;
      card._data = w;
      card.classList.remove('is-loading');
      if (w.wide) card.classList.add('db-wide');
      var body = card.querySelector('.db-card-body');
      body.innerHTML = '';
      if (w.note) card.title = w.note;
      if (w.snapshot && w.type !== 'kpi' && !card.querySelector('.db-tag')) card.querySelector('.db-card-head h3').appendChild(el('span', 'db-tag', 'Ahora'));
      if (w.error) {
        body.appendChild(el('p', 'db-error', w.error));
        return;
      }
      try {
        RENDER[w.type](body, w, data);
      } catch (err) {
        body.innerHTML = '';
        body.appendChild(el('p', 'db-error', 'No se pudo calcular'));
      }
    });
  }

  function load() {
    buildSkeleton();
    var keys = visibleKeys();
    if (!keys.length) return;
    fetch(cfg.apiUrl + query({ widgets: keys.join(',') }), { headers: { Accept: 'application/json' }, credentials: 'same-origin' })
      .then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); })
      .then(fill)
      .catch(function () {
        Object.keys(nodes).forEach(function (k) {
          var body = nodes[k].querySelector('.db-card-body');
          nodes[k].classList.remove('is-loading');
          body.innerHTML = '';
          body.appendChild(el('p', 'db-error', 'No se pudo calcular'));
        });
      });
  }

  // ---------- Personalizar ----------
  var panel = document.getElementById('dbPanel');
  var shade = document.getElementById('dbShade');
  function togglePanel(open) {
    panel.classList.toggle('is-hidden', !open);
    shade.classList.toggle('is-hidden', !open);
  }
  document.getElementById('dbCustomize').addEventListener('click', function () { togglePanel(true); });
  document.getElementById('dbPanelClose').addEventListener('click', function () { togglePanel(false); });
  shade.addEventListener('click', function () { togglePanel(false); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') { togglePanel(false); closeMenu(); } });

  panel.querySelectorAll('.db-opt input').forEach(function (input) {
    input.addEventListener('change', function () { input.closest('.db-opt').classList.toggle('off', !input.checked); });
  });

  // Arrastrar y soltar nativo (HTML5) dentro de cada lista.
  var dragged = null;
  panel.querySelectorAll('.db-opts').forEach(function (list) {
    list.addEventListener('dragstart', function (e) {
      dragged = e.target.closest('.db-opt');
      if (!dragged) return;
      dragged.classList.add('dragging');
      e.dataTransfer.effectAllowed = 'move';
      try { e.dataTransfer.setData('text/plain', dragged.dataset.key); } catch (err) {}
    });
    list.addEventListener('dragend', function () {
      if (dragged) dragged.classList.remove('dragging');
      dragged = null;
    });
    list.addEventListener('dragover', function (e) {
      if (!dragged || dragged.parentNode !== list) return;
      e.preventDefault();
      var after = null;
      var items = Array.prototype.slice.call(list.querySelectorAll('.db-opt:not(.dragging)'));
      for (var i = 0; i < items.length; i++) {
        var box = items[i].getBoundingClientRect();
        if (e.clientY < box.top + box.height / 2) { after = items[i]; break; }
      }
      if (after) list.insertBefore(dragged, after); else list.appendChild(dragged);
    });
  });

  function readPanel() {
    var out = [];
    panel.querySelectorAll('.db-opt').forEach(function (li) {
      out.push({ key: li.dataset.key, visible: li.querySelector('input').checked });
    });
    return out;
  }

  function savePrefs(reload) {
    var body = { widgets: reload ? readPanel() : layout, preset: document.getElementById('dbPrefPreset').value, compare: document.getElementById('dbPrefCompare').value };
    return fetch(cfg.prefsUrl, {
      method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    }).then(function (r) {
      if (!r.ok) throw new Error(r.status);
      if (reload) location.reload();
    }).catch(function () {
      alert('No se pudo guardar la configuración.');
    });
  }
  document.getElementById('dbSave').addEventListener('click', function () { savePrefs(true); });
  document.getElementById('dbReset').addEventListener('click', function () {
    fetch(cfg.prefsUrl, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reset: true }) })
      .then(function () { location.reload(); });
  });

  if (window.Chart) {
    Chart.defaults.font.family = getComputedStyle(document.body).fontFamily;
    Chart.defaults.font.size = 12;
    Chart.defaults.color = UI.tick;
  }
  // Al cambiar el tema se vuelven a dibujar los gráficos con los colores nuevos (sin pedir los datos otra vez).
  document.addEventListener('themechange', function () {
    readUi();
    if (window.Chart) Chart.defaults.color = UI.tick;
    if (lastData) fill(lastData);
  });
  window.addEventListener('beforeprint', function () { charts.forEach(function (c) { c.resize(); }); });
  load();
})();
