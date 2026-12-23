// Botón del tema de pantalla: Claro → Oscuro → Automático (según el equipo). Se guarda en el usuario.
(function () {
  var ORDER = ['claro', 'oscuro', 'sistema'];
  var INFO = {
    claro: { icon: '☀️', text: 'Claro', next: 'Cambiar a modo oscuro' },
    oscuro: { icon: '🌙', text: 'Oscuro', next: 'Cambiar a automático (según el equipo)' },
    sistema: { icon: '🖥️', text: 'Automático', next: 'Cambiar a modo claro' }
  };
  function paint() {
    var pref = window.screenTheme ? window.screenTheme.get() : 'claro';
    var info = INFO[pref] || INFO.claro;
    document.querySelectorAll('[data-theme-toggle]').forEach(function (btn) {
      var icon = btn.querySelector('.theme-toggle-icon');
      var text = btn.querySelector('.theme-toggle-text');
      if (icon) icon.textContent = info.icon;
      if (text) text.textContent = info.text;
      btn.title = 'Tema: ' + info.text + '. ' + info.next + '.';
      btn.setAttribute('aria-label', btn.title);
    });
  }
  function save(pref) {
    fetch('/preferencias/tema', {
      method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ theme: pref })
    }).catch(function () {});
  }
  document.addEventListener('click', function (e) {
    var btn = e.target.closest && e.target.closest('[data-theme-toggle]');
    if (!btn || !window.screenTheme) return;
    var current = window.screenTheme.get();
    var next = ORDER[(ORDER.indexOf(current) + 1) % ORDER.length];
    window.screenTheme.set(next);
    save(next);
    paint();
  });
  document.addEventListener('themechange', paint);
  paint();
})();
