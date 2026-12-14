// Desplegable de selección múltiple con buscador.
// Convierte <select multiple data-multi> en un botón con las opciones elegidas (como etiquetas)
// y un panel con casillas. El <select> original queda oculto y es el que se envía con el formulario,
// así que sigue funcionando con catalog-sync.js (al recibir «catalog:updated» se vuelve a dibujar).
// Uso: MultiSelect.enhance(select) o automático para todos los select[data-multi] al cargar.
(function () {
  const normalize = (text) => String(text || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

  function enhance(select) {
    if (select._multi) return select._multi;
    const placeholder = select.dataset.placeholder || 'Selecciona…';
    const wrap = document.createElement('div');
    wrap.className = 'ms';
    wrap.innerHTML = `
      <div class="ms-toggle" tabindex="0" role="button" aria-haspopup="listbox" aria-expanded="false">
        <span class="ms-chips"></span><span class="ms-arrow" aria-hidden="true">▾</span>
      </div>
      <div class="ms-panel" hidden>
        <input type="search" class="ms-search" placeholder="Buscar…" autocomplete="off">
        <div class="ms-options" role="listbox" aria-multiselectable="true"></div>
        <div class="ms-empty muted" hidden>Sin resultados</div>
        <div class="ms-actions"><button type="button" class="ms-clear">Quitar todo</button><button type="button" class="ms-done">Listo</button></div>
      </div>`;
    select.hidden = true;
    select.insertAdjacentElement('afterend', wrap);
    if (select.id) {
      const label = document.querySelector(`label[for="${CSS.escape(select.id)}"]`);
      if (label) label.addEventListener('click', (e) => { e.preventDefault(); open(); });
    }

    const toggle = wrap.querySelector('.ms-toggle');
    const chips = wrap.querySelector('.ms-chips');
    const panel = wrap.querySelector('.ms-panel');
    const search = wrap.querySelector('.ms-search');
    const list = wrap.querySelector('.ms-options');
    const empty = wrap.querySelector('.ms-empty');

    function changed() {
      select.dispatchEvent(new Event('change', { bubbles: true }));
      render();
    }

    function render() {
      const options = [...select.options].filter((o) => o.value !== '');
      const chosen = options.filter((o) => o.selected);
      chips.replaceChildren();
      if (!chosen.length) {
        const ph = document.createElement('span');
        ph.className = 'ms-placeholder';
        ph.textContent = placeholder;
        chips.appendChild(ph);
      }
      chosen.forEach((o) => {
        const chip = document.createElement('span');
        chip.className = 'ms-chip';
        chip.textContent = o.textContent;
        if (!select.disabled) {
          const x = document.createElement('button');
          x.type = 'button';
          x.className = 'ms-chip-x';
          x.title = `Quitar ${o.textContent}`;
          x.setAttribute('aria-label', x.title);
          x.textContent = '×';
          x.addEventListener('click', (e) => { e.stopPropagation(); o.selected = false; changed(); });
          chip.appendChild(x);
        }
        chips.appendChild(chip);
      });
      list.replaceChildren();
      options.forEach((o) => {
        const row = document.createElement('label');
        row.className = 'ms-option';
        row.dataset.text = normalize(o.textContent);
        const box = document.createElement('input');
        box.type = 'checkbox';
        box.checked = o.selected;
        box.addEventListener('change', () => { o.selected = box.checked; changed(); });
        row.append(box, document.createTextNode(o.textContent));
        list.appendChild(row);
      });
      filter();
      wrap.classList.toggle('is-disabled', select.disabled);
      toggle.tabIndex = select.disabled ? -1 : 0;
    }

    function filter() {
      const words = normalize(search.value).split(/\s+/).filter(Boolean);
      let visible = 0;
      list.querySelectorAll('.ms-option').forEach((row) => {
        const show = words.every((w) => row.dataset.text.includes(w));
        row.hidden = !show;
        if (show) visible += 1;
      });
      empty.hidden = visible > 0;
    }

    function open() {
      if (select.disabled || !panel.hidden) return;
      panel.hidden = false;
      toggle.setAttribute('aria-expanded', 'true');
      wrap.classList.add('is-open');
      search.value = '';
      filter();
      search.focus();
    }
    function close() {
      if (panel.hidden) return;
      panel.hidden = true;
      toggle.setAttribute('aria-expanded', 'false');
      wrap.classList.remove('is-open');
    }

    toggle.addEventListener('click', () => (panel.hidden ? open() : close()));
    toggle.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown') { e.preventDefault(); open(); }
    });
    search.addEventListener('input', filter);
    search.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.preventDefault(); close(); toggle.focus(); }
      if (e.key === 'Enter') {
        // Enter marca la primera opción visible (no envía el formulario).
        e.preventDefault();
        const first = [...list.querySelectorAll('.ms-option')].find((row) => !row.hidden);
        if (first) first.querySelector('input').click();
      }
    });
    wrap.querySelector('.ms-clear').addEventListener('click', () => {
      [...select.options].forEach((o) => { o.selected = false; });
      changed();
    });
    wrap.querySelector('.ms-done').addEventListener('click', () => { close(); toggle.focus(); });
    document.addEventListener('mousedown', (e) => { if (!wrap.contains(e.target)) close(); });
    select.addEventListener('catalog:updated', render);
    const form = select.form;
    if (form) {
      // Al reiniciar el formulario vuelve a lo marcado de inicio (selected en el HTML).
      form.addEventListener('reset', () => setTimeout(() => {
        [...select.options].forEach((o) => { o.selected = o.defaultSelected; });
        render();
      }));
    }

    render();
    select._multi = { refresh: render, open, close, wrap };
    return select._multi;
  }

  window.MultiSelect = { enhance };
  document.querySelectorAll('select[multiple][data-multi]').forEach(enhance);
})();
