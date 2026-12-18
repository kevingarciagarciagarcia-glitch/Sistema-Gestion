// Desplegables que dependen de la base de datos, siempre al día.
// Un <select data-catalog="categorias"> se vuelve a llenar desde /api/catalogos:
//   · al volver a la pestaña o a la ventana (por ejemplo, después de crear una categoría en otra pestaña);
//   · al instante, cuando otra pestaña abre la pantalla de ese catálogo (tras crear o eliminar);
//   · cada 60 s mientras la pestaña está visible (cambios hechos por otras personas).
// Se conservan las opciones fijas (las de value="" o data-static) y lo elegido. Si lo elegido ya no
// está en la lista, se mantiene para no perder datos. Al terminar se emite «catalog:updated» en el select.
(function () {
  const script = document.currentScript;
  const channel = 'BroadcastChannel' in window ? new BroadcastChannel('catalogos') : null;
  const STORAGE_KEY = 'catalogos:cambio';
  const POLL_MS = 60000;
  let pending = null;
  let lastFetch = 0;

  const selects = () => [...document.querySelectorAll('select[data-catalog]')];
  const namesOf = (list) => [...new Set(list.flatMap((s) => s.dataset.catalog.split(',')).map((n) => n.trim()).filter(Boolean))];

  // Listas que no son un <select> (por ejemplo, el buscador de transportes): la página
  // registra una función que recibe la lista nueva. Se pueden registrar antes de cargar
  // este archivo con: (window.CatalogSyncWatchers = window.CatalogSyncWatchers || []).push([nombre, fn]).
  const watchers = {};
  function watch(name, callback) {
    (watchers[name] = watchers[name] || []).push(callback);
  }
  (window.CatalogSyncWatchers || []).forEach(([name, callback]) => watch(name, callback));

  function fill(select, options) {
    const keep = [...select.options].filter((o) => o.value === '' || o.hasAttribute('data-static'));
    const selected = new Set([...select.selectedOptions].map((o) => o.value));
    const before = new Set([...select.options].map((o) => o.value));
    const incoming = new Set(options.map((o) => String(o.value)));
    // Lo elegido que ya no está en la lista se conserva tal cual.
    const orphans = [...select.options].filter((o) => o.value !== '' && selected.has(o.value) && !incoming.has(o.value) && !o.hasAttribute('data-static'));
    const fragment = document.createDocumentFragment();
    keep.forEach((o) => fragment.appendChild(o));
    let added = false;
    options.forEach((item) => {
      const option = document.createElement('option');
      option.value = String(item.value);
      option.textContent = item.label;
      Object.entries(item.attrs || {}).forEach(([key, value]) => option.setAttribute(key, value));
      if (selected.has(option.value)) option.selected = true;
      if (!before.has(option.value)) added = true;
      fragment.appendChild(option);
    });
    orphans.forEach((o) => fragment.appendChild(o));
    select.replaceChildren(fragment);
    // Las opciones fijas movidas pueden perder la marca: se vuelve a elegir lo que estaba.
    [...select.options].forEach((o) => { if (selected.has(o.value)) o.selected = true; });
    if (added) {
      select.classList.remove('catalog-updated');
      void select.offsetWidth;
      select.classList.add('catalog-updated');
    }
    select.dispatchEvent(new CustomEvent('catalog:updated', { bubbles: true, detail: { added } }));
  }

  async function refresh(onlyNames) {
    const list = selects().filter((s) => !onlyNames || namesOf([s]).some((n) => onlyNames.includes(n)));
    const watched = Object.keys(watchers).filter((n) => !onlyNames || onlyNames.includes(n));
    if (!list.length && !watched.length) return;
    const names = [...new Set([...namesOf(list), ...watched])];
    lastFetch = Date.now();
    try {
      const res = await fetch(`/api/catalogos?c=${encodeURIComponent(names.join(','))}`, {
        headers: { Accept: 'application/json' }, credentials: 'same-origin', cache: 'no-store'
      });
      if (!res.ok || !(res.headers.get('content-type') || '').includes('json')) return;
      const data = await res.json();
      list.forEach((select) => {
        // Un select con varios catálogos (a,b) junta sus listas en ese orden.
        const parts = namesOf([select]).map((n) => data[n]).filter(Boolean);
        if (parts.length) fill(select, parts.flat());
      });
      watched.forEach((name) => {
        if (!data[name]) return;
        (watchers[name] || []).forEach((callback) => {
          try { callback(data[name]); } catch (e) { /* un error de la página no detiene el resto */ }
        });
      });
    } catch (e) { /* sin conexión: se intenta en el próximo aviso */ }
  }

  // Evita pedir dos veces seguidas (focus + visibilitychange llegan juntos).
  function schedule(onlyNames, delay = 150) {
    clearTimeout(pending);
    pending = setTimeout(() => refresh(onlyNames), delay);
  }

  window.addEventListener('focus', () => schedule());
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') schedule(); });
  window.addEventListener('pageshow', (e) => { if (e.persisted) schedule(); });
  setInterval(() => {
    if (document.visibilityState === 'visible' && Date.now() - lastFetch >= POLL_MS - 1000) refresh();
  }, POLL_MS);

  const onChange = (names) => schedule(Array.isArray(names) && names.length ? names : undefined, 50);
  if (channel) channel.addEventListener('message', (e) => onChange(e.data?.names));
  window.addEventListener('storage', (e) => {
    if (e.key !== STORAGE_KEY || !e.newValue) return;
    try { onChange(JSON.parse(e.newValue).names); } catch (err) { onChange(); }
  });

  // Avisa a las otras pestañas (BroadcastChannel y, de respaldo, el evento «storage»).
  function notify(names) {
    const message = { names, at: Date.now() };
    if (channel) channel.postMessage(message);
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(message));
    } catch (e) { /* almacenamiento bloqueado */ }
  }

  // Esta pantalla administra un catálogo: las otras pestañas refrescan esas listas.
  const changed = (script?.dataset.changed || '').split(',').filter(Boolean);
  if (changed.length) notify(changed);

  window.CatalogSync = { refresh, notify, watch };
})();
