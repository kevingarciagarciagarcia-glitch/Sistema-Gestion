// Campo de texto con lista (<datalist>) que guarda el id elegido en un campo oculto.
//   <input data-pick-list="ac-accounts" data-pick-target="campo-oculto">  (o el oculto como hermano .pick-id)
//   <datalist id="ac-accounts"><option value="1010301 · INVENTARIOS…" data-id="7" data-code="1010301"></datalist>
// Se puede escribir el texto completo o solo el código: «1010301» elige esa cuenta.
// Si el texto no coincide con ninguna opción, el id queda vacío y el campo se marca.
(function () {
  const fold = (v) => String(v || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();

  function hiddenOf(input) {
    if (input.dataset.pickTarget) return document.getElementById(input.dataset.pickTarget);
    return input.parentElement.querySelector('.pick-id');
  }

  function resolve(input, { finalize = false } = {}) {
    const list = document.getElementById(input.dataset.pickList);
    const hidden = hiddenOf(input);
    if (!list || !hidden) return;
    const value = input.value.trim();
    const options = [...list.options];
    let match = options.find((o) => o.value === value);
    if (!match && value) match = options.find((o) => o.dataset.code && o.dataset.code === value);
    if (!match && finalize && value) {
      const q = fold(value);
      const found = options.filter((o) => fold(o.value).includes(q));
      if (found.length === 1) match = found[0];
    }
    const before = hidden.value;
    hidden.value = match ? match.dataset.id : '';
    if (match && finalize) input.value = match.value;
    input.classList.toggle('pick-invalid', Boolean(value) && !match && finalize);
    if (before !== hidden.value) hidden.dispatchEvent(new Event('change', { bubbles: true }));
  }

  document.addEventListener('input', (e) => { if (e.target.matches('[data-pick-list]')) resolve(e.target); });
  document.addEventListener('change', (e) => { if (e.target.matches('[data-pick-list]')) resolve(e.target, { finalize: true }); });
  document.addEventListener('focusout', (e) => { if (e.target.matches?.('[data-pick-list]')) resolve(e.target, { finalize: true }); });

  window.ListPicker = { resolve };
})();
