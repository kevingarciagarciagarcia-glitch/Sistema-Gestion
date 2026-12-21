// «Tipo de uso» del producto terminado: desplegable de selección múltiple + porcentaje de cada uno.
//   · Con un solo tipo elegido es el 100 % (no se escribe nada).
//   · Con varios, cada uno lleva su porcentaje y deben sumar 100 %.
// Marcado: <div data-use-picker [data-named]> con un <select multiple data-multi>, [data-ut-rows] y [data-ut-total].
// Con data-required hay que elegir al menos uno.
// Con data-named las filas llevan name="use_type" / name="use_pct" (se envían con el formulario).
// API: window.UseTypePicker.read(box) → { useTypes: [{ name, percent }] } o { error }
//      window.UseTypePicker.set(box, useTypes)   (reemplaza lo elegido; [] limpia)
(function () {
  const toNumber = (value) => Number(String(value ?? '').trim().replace(',', '.'));
  const fmt = (n) => String(Math.round(n * 100) / 100).replace('.', ',');

  function parts(box) {
    return { select: box.querySelector('select'), rows: box.querySelector('[data-ut-rows]'), total: box.querySelector('[data-ut-total]') };
  }
  const chosen = (select) => [...select.options].filter((o) => o.selected && o.value).map((o) => o.value);

  function makeRow(box, name, percent) {
    const row = document.createElement('div');
    row.className = 'ut-row';
    row.dataset.name = name;
    const label = document.createElement('span');
    label.className = 'ut-name';
    label.textContent = name;
    const hidden = document.createElement('input');
    hidden.type = 'hidden'; hidden.value = name; hidden.dataset.utName = '';
    const pct = document.createElement('input');
    pct.type = 'number'; pct.min = '0.01'; pct.max = '99.99'; pct.step = '0.01'; pct.dataset.utPct = '';
    pct.setAttribute('aria-label', `Porcentaje de ${name}`);
    if (percent !== undefined && percent !== null && percent !== '') pct.value = percent;
    if (box.hasAttribute('data-named')) { hidden.name = 'use_type'; pct.name = 'use_pct'; }
    const unit = document.createElement('span');
    unit.className = 'ut-unit'; unit.textContent = '%';
    const fixed = document.createElement('span');
    fixed.className = 'ut-fixed'; fixed.textContent = '100 %';
    row.append(label, hidden, pct, unit, fixed);
    return row;
  }

  function sync(box, initial) {
    const { select, rows } = parts(box);
    const names = chosen(select);
    const given = new Map((initial || []).map((u) => [u.name.toLowerCase(), u.percent]));
    [...rows.children].forEach((row) => { if (!names.includes(row.dataset.name)) row.remove(); });
    names.forEach((name) => {
      if (![...rows.children].some((row) => row.dataset.name === name)) rows.appendChild(makeRow(box, name, given.get(name.toLowerCase())));
    });
    // Mantiene el orden del desplegable.
    names.forEach((name) => rows.appendChild([...rows.children].find((row) => row.dataset.name === name)));
    const single = names.length === 1;
    box.classList.toggle('ut-single', single);
    rows.querySelectorAll('[data-ut-pct]').forEach((input) => {
      input.disabled = single || select.disabled;
      input.required = !single && !select.disabled;
      if (single) input.value = '';
    });
    rows.hidden = names.length === 0;
    showTotal(box);
  }

  function sum(box) {
    return Math.round([...parts(box).rows.querySelectorAll('[data-ut-pct]')].reduce((acc, i) => acc + (toNumber(i.value) || 0), 0) * 100) / 100;
  }

  function showTotal(box) {
    const { select, total } = parts(box);
    const n = chosen(select).length;
    total.hidden = n < 2;
    if (n < 2) return;
    const t = sum(box);
    const ok = Math.abs(t - 100) < 0.001;
    total.className = 'ut-total ' + (ok ? 'ok' : 'bad');
    total.textContent = `Total: ${fmt(t)} %` + (ok ? ' ✓' : ` · ${t < 100 ? 'faltan' : 'sobran'} ${fmt(Math.abs(100 - t))} %`);
  }

  function read(box) {
    const { select, rows } = parts(box);
    const names = chosen(select);
    if (!names.length && box.hasAttribute('data-required')) return { error: 'Selecciona el tipo de uso.', input: box.querySelector('.ms-toggle') };
    if (names.length === 1) return { useTypes: [{ name: names[0], percent: 100 }] };
    const useTypes = [];
    for (const row of rows.children) {
      const percent = toNumber(row.querySelector('[data-ut-pct]').value);
      if (!(percent > 0 && percent < 100)) return { error: `Escribe el porcentaje de uso de «${row.dataset.name}».`, input: row.querySelector('[data-ut-pct]') };
      useTypes.push({ name: row.dataset.name, percent });
    }
    if (useTypes.length && Math.abs(sum(box) - 100) >= 0.001) {
      return { error: `Los porcentajes del tipo de uso deben sumar 100 % (suman ${fmt(sum(box))} %).`, input: rows.querySelector('[data-ut-pct]') };
    }
    return { useTypes };
  }

  function set(box, useTypes) {
    const { select, rows } = parts(box);
    const list = useTypes || [];
    // Una opción que ya no está en la lista (se quitó en Configuración) se agrega para no perderla.
    list.forEach((u) => {
      if (![...select.options].some((o) => o.value.toLowerCase() === u.name.toLowerCase())) select.add(new Option(u.name, u.name));
    });
    [...select.options].forEach((o) => { o.selected = list.some((u) => u.name.toLowerCase() === o.value.toLowerCase()); });
    rows.replaceChildren();
    select._multi?.refresh();
    sync(box, list);
  }

  function init(box) {
    if (box._utReady) return;
    box._utReady = true;
    const { select, rows } = parts(box);
    if (window.MultiSelect) window.MultiSelect.enhance(select);
    let initial = [];
    try { initial = JSON.parse(box.dataset.initial || '[]'); } catch (e) { initial = []; }
    select.addEventListener('change', () => sync(box));
    rows.addEventListener('input', (e) => {
      // Con dos tipos, al escribir uno el otro se completa hasta 100 %.
      const inputs = [...rows.querySelectorAll('[data-ut-pct]')];
      const value = toNumber(e.target.value);
      if (inputs.length === 2 && e.target.matches('[data-ut-pct]') && value > 0 && value < 100) {
        inputs.find((i) => i !== e.target).value = Math.round((100 - value) * 100) / 100;
      }
      showTotal(box);
    });
    sync(box, initial);
    const form = box.closest('form');
    if (form && box.hasAttribute('data-named')) {
      form.addEventListener('submit', (e) => {
        if (select.disabled) return;
        const result = read(box);
        if (!result.error) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        showTotal(box);
        result.input?.focus();
        (window.appAlert || alert)(result.error);
      });
    }
  }

  window.UseTypePicker = { read, set, init, sync };
  document.querySelectorAll('[data-use-picker]').forEach(init);
})();
