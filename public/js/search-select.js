// Desplegable con buscador para elegir una opción.
// Convierte <select data-search-select> en un campo de texto que filtra las opciones mientras se escribe
// (por el texto de la opción y por sus data-search-*). El <select> queda debajo, invisible, y es el que
// se envía y se valida (required); sigue funcionando con catalog-sync.js («catalog:updated»).
// Uso: SearchSelect.enhance(select) o automático para todos los select[data-search-select] al cargar.
(function () {
  const normalize = (text) => String(text || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const escapeHtml = (text) => String(text ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function enhance(select) {
    if (select._search) return select._search;
    const wrap = document.createElement('div');
    wrap.className = 'ss';
    select.parentNode.insertBefore(wrap, select);
    wrap.appendChild(select);
    select.classList.add('ss-native');
    select.tabIndex = -1;
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'ss-input';
    input.autocomplete = 'off';
    input.placeholder = select.dataset.placeholder || 'Buscar…';
    input.setAttribute('role', 'combobox');
    input.setAttribute('aria-expanded', 'false');
    if (select.id) { input.id = `${select.id}-buscar`; document.querySelector(`label[for="${CSS.escape(select.id)}"]`)?.setAttribute('for', input.id); }
    const clear = document.createElement('button');
    clear.type = 'button';
    clear.className = 'ss-clear';
    clear.title = 'Quitar selección';
    clear.setAttribute('aria-label', 'Quitar selección');
    clear.textContent = '×';
    const list = document.createElement('div');
    list.className = 'ss-list';
    list.setAttribute('role', 'listbox');
    list.hidden = true;
    wrap.append(input, clear, list);

    let matches = [];
    let active = -1;
    let typing = false;

    const options = () => [...select.options].filter((o) => o.value !== '');
    const selected = () => options().find((o) => o.selected) || null;
    const searchText = (o) => normalize([o.textContent, ...Object.entries(o.dataset).filter(([k]) => k.startsWith('search')).map(([, v]) => v)].join(' '));

    function showSelected() {
      const o = selected();
      input.value = o ? o.textContent.trim() : '';
      input.classList.toggle('has-value', Boolean(o));
      clear.hidden = !o || select.disabled;
      input.disabled = select.disabled;
    }

    function renderList() {
      const words = typing ? normalize(input.value).split(/\s+/).filter(Boolean) : [];
      matches = options().filter((o) => { const text = searchText(o); return words.every((w) => text.includes(w)); });
      if (active >= matches.length) active = matches.length - 1;
      if (!matches.length) {
        list.innerHTML = `<div class="ss-empty">${options().length ? 'Ninguna opción coincide con la búsqueda.' : 'No hay opciones.'}</div>`;
        return;
      }
      const current = selected();
      list.innerHTML = matches.map((o, i) => {
        const [main, ...rest] = o.textContent.trim().split(' · ');
        return `<button type="button" class="ss-option${i === active ? ' is-active' : ''}${o === current ? ' is-selected' : ''}" data-index="${i}" role="option">
          <span class="ss-main">${escapeHtml(main)}</span>${rest.length ? `<span class="ss-sub">${escapeHtml(rest.join(' · '))}</span>` : ''}
        </button>`;
      }).join('');
    }

    function open() {
      if (select.disabled || !list.hidden) return;
      typing = false;
      active = -1;
      list.hidden = false;
      input.setAttribute('aria-expanded', 'true');
      renderList();
    }
    function close() {
      if (list.hidden) return;
      list.hidden = true;
      input.setAttribute('aria-expanded', 'false');
      showSelected();
    }
    function choose(option) {
      select.value = option ? option.value : '';
      select.dispatchEvent(new Event('change', { bubbles: true }));
      showSelected();
    }

    input.addEventListener('focus', () => { input.select(); open(); });
    input.addEventListener('click', open);
    input.addEventListener('input', () => { typing = true; active = 0; if (list.hidden) { list.hidden = false; input.setAttribute('aria-expanded', 'true'); } renderList(); });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        if (list.hidden) open();
        if (!matches.length) return;
        active = (active + (e.key === 'ArrowDown' ? 1 : -1) + matches.length) % matches.length;
        renderList();
        list.querySelector('.is-active')?.scrollIntoView({ block: 'nearest' });
      } else if (e.key === 'Enter') {
        e.preventDefault();
        if (!list.hidden && matches.length) { choose(matches[active >= 0 ? active : 0]); close(); }
      } else if (e.key === 'Escape' && !list.hidden) {
        e.preventDefault();
        close();
      }
    });
    input.addEventListener('blur', () => setTimeout(close, 120));
    list.addEventListener('mousedown', (e) => e.preventDefault());
    list.addEventListener('click', (e) => {
      const button = e.target.closest('.ss-option');
      if (!button) return;
      choose(matches[Number(button.dataset.index)]);
      close();
      input.blur();
    });
    clear.addEventListener('click', () => { choose(null); input.focus(); });
    // Si el formulario lo marca como obligatorio sin elegir, el foco va al buscador.
    select.addEventListener('invalid', () => input.focus());
    select.addEventListener('change', showSelected);
    select.addEventListener('catalog:updated', () => { showSelected(); if (!list.hidden) renderList(); });
    if (select.form) select.form.addEventListener('reset', () => setTimeout(showSelected));

    showSelected();
    select._search = { refresh: showSelected, open, close };
    return select._search;
  }

  window.SearchSelect = { enhance };
  document.querySelectorAll('select[data-search-select]').forEach(enhance);
})();
