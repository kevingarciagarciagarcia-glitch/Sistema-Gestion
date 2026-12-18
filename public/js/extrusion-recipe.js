// Datos de Extrusión (ventana «Definir procesos» y orden de Extrusión):
//   · ancho del rollo bloqueado salvo «Ingresar manualmente»;
//   · kg reales producidos frente a los kg a fabricar;
//   · receta: solo los materiales elegidos en el desplegable, con su % y los kg a usar;
//   · cada material toma una materia prima de bodega con stock (buscador por caracteres),
//     mostrando lo disponible; lo pedido queda reservado al guardar.
// Uso: ExtrusionRecipe.init(contenedor, { prefix: 'recipe', excludeId: 12 }) → { update, reset }.
(function () {
  const normalize = (text) => String(text || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const fmt = (n) => Number(n || 0).toLocaleString('es-EC', { maximumFractionDigits: 2 });
  const round2 = (n) => Math.round(Number(n) * 100) / 100;
  const escapeHtml = (text) => String(text ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const readJson = (root, selector, fallback) => {
    const node = root.querySelector(selector);
    try { return node ? JSON.parse(node.textContent) : fallback; } catch { return fallback; }
  };
  const REFRESH_MS = 10000;

  function init(root, opts = {}) {
    const prefix = opts.prefix || 'recipe';
    const kgInput = root.querySelector('[data-kg]');
    const kgNote = root.querySelector('[data-kg-note]');
    const widthSource = root.querySelector('[data-width-source]');
    const widthInput = root.querySelector('[data-width-input]');
    const materialSelect = root.querySelector('select[data-material-select]');
    const body = root.querySelector('[data-recipe-body]');
    const emptyRow = root.querySelector('[data-recipe-empty]');
    const totalOut = root.querySelector('[data-recipe-total]');
    const messageOut = root.querySelector('[data-recipe-message]');
    const listeners = [];
    let rawMaterials = opts.rawMaterials || readJson(root, 'script[data-raw-materials]', []);
    let lastRefresh = Date.now();
    const initialLines = opts.lines || readJson(root, 'script[data-recipe-lines]', []);
    // Lo ingresado por material se recuerda aunque se quite y se vuelva a elegir.
    let memory = {};
    const rows = new Map();

    // ---------- Ancho del rollo ----------
    function lockWidth(fill) {
      if (!widthSource || !widthInput) return;
      const manual = widthSource.value === 'manual';
      widthInput.readOnly = !manual;
      widthInput.classList.toggle('is-locked', !manual);
      widthInput.title = manual ? '' : 'Se toma del pedido. Elige «Ingresar manualmente» para editarlo.';
      if (fill && !manual) {
        const value = widthSource.value === 'largo' ? widthSource.dataset.length : widthSource.dataset.width;
        if (value !== undefined && value !== '') widthInput.value = value;
      }
      if (fill && manual) widthInput.focus();
    }
    if (widthSource) widthSource.addEventListener('change', () => { lockWidth(true); notify(); });

    // ---------- Kg del pedido frente a kg a fabricar ----------
    function updateKgNote() {
      if (!kgNote || !kgNote.dataset.ordered) return;
      const ordered = Number(kgNote.dataset.ordered) || 0;
      const diff = round2((Number(kgInput?.value) || 0) - ordered);
      const detail = Math.abs(diff) < 0.005 ? 'igual al pedido' : diff > 0 ? `${fmt(diff)} kg más` : `${fmt(-diff)} kg menos`;
      kgNote.textContent = `(pedido ${fmt(ordered)} kg · ${detail})`;
      kgNote.classList.toggle('kg-short', diff < -0.005);
      kgNote.classList.toggle('kg-over', diff > 0.005);
    }

    // ---------- Materia prima ----------
    const productById = (id) => rawMaterials.find((p) => String(p.id) === String(id));
    const productLabel = (p) => (p ? `${p.name}${p.sku ? ` (${p.sku})` : ''}` : '');

    async function refreshRawMaterials(force) {
      if (!force && Date.now() - lastRefresh < REFRESH_MS) return;
      lastRefresh = Date.now();
      const keep = [...rows.values()].map((r) => r.productInput.value).filter(Boolean);
      const params = new URLSearchParams();
      if (opts.excludeId) params.set('excluir', opts.excludeId);
      if (keep.length) params.set('mantener', keep.join(','));
      try {
        const res = await fetch(`/produccion/materias-primas?${params}`, { headers: { Accept: 'application/json' }, cache: 'no-store' });
        if (!res.ok || !(res.headers.get('content-type') || '').includes('json')) return;
        rawMaterials = await res.json();
        rows.forEach((row) => { if (row.listOpen) row.renderList(); });
        update();
      } catch { /* sin conexión: se usa la lista que ya está */ }
    }

    function buildRow(key, label) {
      const saved = memory[key] || {};
      const tr = document.createElement('tr');
      tr.dataset.recipeRow = '';
      tr.dataset.key = key;
      const name = (field) => `${prefix}[${key}][${field}]`;
      tr.innerHTML = `
        <td><strong>${escapeHtml(label)}</strong>
          <input type="hidden" name="${name('enabled')}" value="1">
          <input type="hidden" name="${name('material')}" value="${escapeHtml(key)}"></td>
        <td><input type="number" name="${name('percentage')}" min="0.01" max="100" step="any" required data-recipe-pct class="recipe-pct" aria-label="% de uso de ${escapeHtml(label)}"></td>
        <td class="recipe-kg"><output data-recipe-kg>—</output></td>
        <td>
          <div class="rm-picker">
            <input type="hidden" name="${name('product_id')}" data-product-id>
            <input type="text" class="rm-search" placeholder="Buscar materia prima en bodega…" autocomplete="off" aria-label="Materia prima para ${escapeHtml(label)}">
            <button type="button" class="rm-clear" title="Quitar materia prima" aria-label="Quitar materia prima" hidden>×</button>
            <div class="rm-list" role="listbox" hidden></div>
          </div>
          <small class="rm-info" data-rm-info></small>
        </td>`;
      const pct = tr.querySelector('[data-recipe-pct]');
      const productInput = tr.querySelector('[data-product-id]');
      const search = tr.querySelector('.rm-search');
      const clear = tr.querySelector('.rm-clear');
      const list = tr.querySelector('.rm-list');
      const info = tr.querySelector('[data-rm-info]');
      pct.value = saved.percentage ?? '';
      const row = { tr, key, pct, productInput, search, list, info, listOpen: false, active: -1 };

      function setProduct(id) {
        productInput.value = id ? String(id) : '';
        const product = id ? productById(id) : null;
        search.value = product ? productLabel(product) : (id ? (saved.productLabel || `Materia prima #${id}`) : '');
        search.classList.toggle('has-value', Boolean(id));
        clear.hidden = !id;
        memory[key] = { ...memory[key], productId: productInput.value, productLabel: search.value };
        update();
      }
      row.setProduct = setProduct;

      row.renderList = () => {
        const words = normalize(search.classList.contains('has-value') && !row.typing ? '' : search.value).split(/\s+/).filter(Boolean);
        const matches = rawMaterials.filter((p) => {
          const text = normalize(`${p.name} ${p.sku || ''} ${p.brand || ''} ${p.code || ''} ${p.color || ''}`);
          return words.every((w) => text.includes(w));
        });
        row.matches = matches;
        if (row.active >= matches.length) row.active = matches.length - 1;
        if (!matches.length) {
          list.innerHTML = `<div class="rm-empty">${rawMaterials.length ? 'Ninguna materia prima coincide con la búsqueda.' : 'No hay materia prima con stock disponible en bodega.'}</div>`;
          return;
        }
        const usedByOthers = usage(key);
        list.innerHTML = matches.map((p, index) => {
          const free = round2(Number(p.available) - (usedByOthers[p.id] || 0));
          return `<button type="button" class="rm-option${index === row.active ? ' is-active' : ''}${String(p.id) === productInput.value ? ' is-selected' : ''}" data-id="${p.id}" role="option">
            <span class="rm-name">${escapeHtml(p.name)}</span>
            <span class="rm-meta">${escapeHtml([p.sku, p.brand, p.color].filter(Boolean).join(' · '))}</span>
            <span class="rm-stock${free <= 0 ? ' is-out' : ''}">Disponible: ${fmt(free)} ${escapeHtml(p.unit || 'kg')}</span>
          </button>`;
        }).join('');
      };

      function openList() {
        if (row.listOpen) return;
        row.listOpen = true;
        row.typing = false;
        row.active = -1;
        list.hidden = false;
        row.renderList();
        refreshRawMaterials(false);
      }
      function closeList() {
        row.listOpen = false;
        list.hidden = true;
        // Si se escribió algo sin elegir, se vuelve a mostrar lo elegido.
        const product = productById(productInput.value);
        if (productInput.value) search.value = product ? productLabel(product) : (memory[key]?.productLabel || '');
        else search.value = '';
      }

      search.addEventListener('focus', () => { search.select(); openList(); });
      search.addEventListener('click', openList);
      search.addEventListener('input', () => { row.typing = true; row.active = 0; if (!row.listOpen) openList(); row.renderList(); });
      search.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          if (!row.listOpen) openList();
          const count = row.matches?.length || 0;
          if (!count) return;
          row.active = (row.active + (e.key === 'ArrowDown' ? 1 : -1) + count) % count;
          row.renderList();
          list.querySelector('.is-active')?.scrollIntoView({ block: 'nearest' });
        } else if (e.key === 'Enter') {
          e.preventDefault();
          const pick = row.matches?.[row.active >= 0 ? row.active : 0];
          if (row.listOpen && pick) { setProduct(pick.id); closeList(); }
        } else if (e.key === 'Escape') {
          if (row.listOpen) { e.preventDefault(); closeList(); }
        }
      });
      list.addEventListener('mousedown', (e) => e.preventDefault());
      list.addEventListener('click', (e) => {
        const option = e.target.closest('.rm-option');
        if (!option) return;
        setProduct(option.dataset.id);
        closeList();
        search.blur();
      });
      search.addEventListener('blur', () => setTimeout(() => { if (row.listOpen) closeList(); }, 120));
      clear.addEventListener('click', () => { setProduct(''); search.focus(); });
      pct.addEventListener('input', () => { memory[key] = { ...memory[key], percentage: pct.value }; update(); });

      if (saved.productId) {
        productInput.value = saved.productId;
        const product = productById(saved.productId);
        search.value = product ? productLabel(product) : (saved.productLabel || '');
        search.classList.add('has-value');
        clear.hidden = false;
      }
      return row;
    }

    // Kg por materia prima que piden los demás materiales (para no ofrecer dos veces el mismo stock).
    function usage(exceptKey) {
      const kg = Number(kgInput?.value) || 0;
      const out = {};
      rows.forEach((row) => {
        if (row.key === exceptKey || !row.productInput.value) return;
        const pct = Number(row.pct.value) || 0;
        out[row.productInput.value] = (out[row.productInput.value] || 0) + kg * pct / 100;
      });
      return out;
    }

    function syncRows() {
      if (!materialSelect || !body) return;
      const chosen = [...materialSelect.options].filter((o) => o.selected && o.value !== '');
      const keys = chosen.map((o) => o.value);
      rows.forEach((row, key) => {
        if (!keys.includes(key)) { row.tr.remove(); rows.delete(key); }
      });
      chosen.forEach((option) => {
        let row = rows.get(option.value);
        if (!row) {
          row = buildRow(option.value, option.textContent);
          rows.set(option.value, row);
        }
        body.appendChild(row.tr); // respeta el orden de la lista
      });
      if (emptyRow) emptyRow.hidden = rows.size > 0;
      update();
    }

    function update() {
      const kg = Number(kgInput?.value) || 0;
      let total = 0;
      const perProduct = {};
      rows.forEach((row) => {
        const pct = Number(row.pct.value) || 0;
        total += pct;
        const kgLine = kg * pct / 100;
        row.kg = kgLine;
        row.tr.querySelector('[data-recipe-kg]').textContent = pct > 0 ? `${fmt(kgLine)} kg` : '—';
        if (row.productInput.value) perProduct[row.productInput.value] = (perProduct[row.productInput.value] || 0) + kgLine;
      });
      let stockError = '';
      rows.forEach((row) => {
        const id = row.productInput.value;
        row.info.className = 'rm-info';
        if (!id) { row.info.textContent = 'Sin materia prima asignada'; row.info.classList.add('muted'); return; }
        const product = productById(id);
        if (!product) { row.info.textContent = ''; return; }
        const asked = round2(perProduct[id] || 0);
        const unit = product.unit || 'kg';
        const enough = asked <= Number(product.available) + 0.0001;
        row.info.textContent = `Disponible: ${fmt(product.available)} ${unit} · se reservan ${fmt(asked)} kg`;
        row.info.classList.add(enough ? 'is-ok' : 'is-short');
        if (!enough && !stockError) stockError = `No hay stock suficiente de «${product.name}»: la receta pide ${fmt(asked)} y hay ${fmt(product.available)} ${unit} disponibles.`;
      });
      if (totalOut) totalOut.textContent = total.toFixed(2);
      const difference = Math.round((100 - total) * 10000) / 10000;
      if (messageOut) {
        messageOut.textContent = !rows.size ? 'Elige los materiales de la receta'
          : Math.abs(difference) < 0.0001 ? 'Receta completa'
            : difference > 0 ? `Falta ${difference}%` : `Excede ${Math.abs(difference)}%`;
        messageOut.style.color = rows.size && Math.abs(difference) < 0.0001 ? 'var(--success)' : 'var(--danger)';
      }
      updateKgNote();
      return { total, count: rows.size, difference, stockError };
    }

    function notify() { listeners.forEach((fn) => fn()); }

    function load(lines) {
      memory = {};
      lines.forEach((line) => {
        memory[line.material] = {
          percentage: line.percentage ?? '',
          productId: line.product_id ? String(line.product_id) : '',
          productLabel: line.product_name ? `${line.product_name}${line.product_sku ? ` (${line.product_sku})` : ''}` : ''
        };
      });
      rows.forEach((row) => row.tr.remove());
      rows.clear();
      if (materialSelect) {
        const keys = lines.map((l) => l.material);
        [...materialSelect.options].forEach((o) => { o.selected = keys.includes(o.value); });
        materialSelect._multi?.refresh();
      }
      syncRows();
    }

    if (materialSelect) {
      materialSelect.addEventListener('change', syncRows);
      materialSelect.addEventListener('catalog:updated', syncRows);
      if (window.MultiSelect) window.MultiSelect.enhance(materialSelect);
    }
    if (kgInput) kgInput.addEventListener('input', update);
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') refreshRawMaterials(true); });

    lockWidth(false);
    load(initialLines);

    return {
      update,
      reset() { load(initialLines); lockWidth(false); },
      onChange(fn) { listeners.push(fn); }
    };
  }

  window.ExtrusionRecipe = { init };
})();
