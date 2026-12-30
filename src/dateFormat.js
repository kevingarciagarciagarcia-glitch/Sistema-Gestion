// Fechas en pantalla como día/mes/año (28/12/2026), igual que proformas y facturas.
// Acepta 'AAAA-MM-DD', 'AAAA-MM-DD HH:MM[:SS]' (o con 'T') y objetos Date; lo demás se devuelve tal cual.
export function formatDmy(value, empty = '—') {
  if (value === null || value === undefined || value === '') return empty;
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return empty;
    const pad = (n) => String(n).padStart(2, '0');
    return `${pad(value.getDate())}/${pad(value.getMonth() + 1)}/${value.getFullYear()}`;
  }
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}:\d{2}))?/.exec(String(value));
  if (!match) return String(value);
  const [, y, m, d, time] = match;
  return time ? `${d}/${m}/${y} ${time}` : `${d}/${m}/${y}`;
}
