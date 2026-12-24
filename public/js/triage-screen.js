// Pantalla del triage: reloj, pantalla completa, datos nuevos cada minuto y cambio de página
// automático cuando no caben todos los pedidos (en un televisor nadie se desplaza). «Entregados» no cambia de página:
// se recorre con el mouse, para revisarla con calma, con lo más reciente arriba.
(function () {
  const REFRESH_MS = 60 * 1000;
  const board = document.getElementById('tsBoard');
  const status = document.getElementById('tsStatus');
  const clock = document.getElementById('tsClock');
  const pageLabel = document.getElementById('tsPage');
  const fullscreen = document.getElementById('tsFullscreen');
  const small = window.matchMedia('(max-width: 800px)');
  let page = 0;

  const timeText = () => new Date().toLocaleTimeString('es-EC', { timeZone: 'America/Guayaquil', hour: '2-digit', minute: '2-digit', hour12: false });
  let updatedAt = timeText();

  function showPage() {
    const list = board.querySelector('.ts-rows');
    pageLabel.textContent = '';
    if (!list) return;
    const rows = Array.from(list.children);
    rows.forEach((row) => { row.hidden = false; });
    const paged = !small.matches && !list.classList.contains('ts-scroll');
    list.classList.toggle('ts-paged', paged);
    if (!paged) return;
    const style = getComputedStyle(rows[0]);
    const gap = parseFloat(style.marginBottom);
    const perPage = Math.max(1, Math.floor((list.clientHeight + gap) / (rows[0].offsetHeight + gap)));
    const pages = Math.ceil(rows.length / perPage);
    page %= pages;
    rows.forEach((row, i) => { row.hidden = Math.floor(i / perPage) !== page; });
    if (pages > 1) pageLabel.textContent = `Página ${page + 1} de ${pages} · ${rows.length} pedidos`;
  }

  // Trae la pantalla de esa dirección y reemplaza su contenido. Sin recargar: así no se sale de la pantalla completa.
  let lastLoad = 0;
  async function load(url, keepScroll) {
    lastLoad += 1;
    const current = lastLoad;
    try {
      const response = await fetch(url, { cache: 'no-store' });
      const next = new DOMParser().parseFromString(await response.text(), 'text/html');
      // Se eligió otro filtro mientras llegaba la respuesta: esta ya no sirve.
      if (current !== lastLoad) return;
      // Sin el tablero en la respuesta, la sesión se cerró o se quitó el permiso.
      if (!response.ok || !next.getElementById('tsBoard')) {
        status.textContent = `Sin actualizar desde las ${updatedAt}. Vuelve a iniciar sesión.`;
        return;
      }
      const scrolls = keepScroll ? Array.from(board.querySelectorAll('.ts-scroll'), (el) => el.scrollTop) : [];
      ['tsHead', 'tsBoard', 'tsNote'].forEach((id) => {
        document.getElementById(id).replaceChildren(...next.getElementById(id).childNodes);
      });
      updatedAt = timeText();
      status.textContent = '';
      showPage();
      board.querySelectorAll('.ts-scroll').forEach((el, i) => { el.scrollTop = scrolls[i] || 0; });
    } catch {
      if (current === lastLoad) status.textContent = `Sin conexión. Datos de las ${updatedAt}.`;
    }
  }

  const loadCurrent = (keepScroll = false) => load(window.location.href, keepScroll);
  // Filtros (color, provincia y vista): cambian la dirección, para poder guardarla o volver atrás.
  document.addEventListener('click', (event) => {
    const link = event.target.closest('a[data-ts-nav]');
    if (!link || event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    window.history.pushState(null, '', link.href);
    page = 0;
    loadCurrent();
  });
  window.addEventListener('popstate', () => { page = 0; loadCurrent(); });

  const tick = () => { clock.textContent = timeText(); };
  tick();
  setInterval(tick, 1000);
  showPage();
  window.addEventListener('resize', showPage);
  // Los segundos por página se cambian en Triage › Configuración y llegan con los datos de cada actualización.
  const nextPage = () => {
    const seconds = Number(board.querySelector('[data-page-seconds]').dataset.pageSeconds);
    setTimeout(() => { page += 1; showPage(); nextPage(); }, seconds * 1000);
  };
  nextPage();
  setInterval(() => loadCurrent(true), REFRESH_MS);

  if (!document.fullscreenEnabled) fullscreen.hidden = true;
  fullscreen.addEventListener('click', () => {
    if (document.fullscreenElement) document.exitFullscreen(); else document.documentElement.requestFullscreen();
  });
  document.addEventListener('fullscreenchange', () => {
    fullscreen.textContent = document.fullscreenElement ? 'Salir de pantalla completa' : 'Pantalla completa';
  });
})();
