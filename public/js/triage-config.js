// Triage › Configuración: al escribir los días de rojo de una provincia, cómo quedan los demás colores.
(function () {
  const form = document.getElementById('triageConfig');
  const rows = Array.from(document.querySelectorAll('tr[data-province]'));
  const span = (from, to) => (from === to ? `${to}` : `${from} a ${to}`);

  function preview() {
    const [red, orange, blue] = ['red', 'orange', 'blue'].map((name) => Number(form.elements[name].value));
    rows.forEach((row) => {
      const input = row.querySelector('input');
      const own = input.value.trim() !== '';
      const days = own ? Number(input.value) : red;
      const toOrange = days + orange - red;
      const toBlue = days + blue - red;
      input.placeholder = red;
      row.classList.toggle('own-days', own);
      row.querySelector('[data-rest]').textContent = `Naranja ${span(days + 1, toOrange)} · Azul ${span(toOrange + 1, toBlue)} · Verde más de ${toBlue}`;
    });
  }

  form.addEventListener('input', preview);
  preview();
})();
