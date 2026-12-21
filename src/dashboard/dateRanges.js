// Rangos de fechas, comparación, agrupación y variación de los tableros (Dashboard).
// Sin acceso a la base: todas las fechas son textos 'AAAA-MM-DD' en hora de Ecuador.

export const PRESETS = [
  { key: 'hoy', label: 'Hoy' },
  { key: 'ayer', label: 'Ayer' },
  { key: '7d', label: '7 días' },
  { key: 'mes', label: 'Este mes' },
  { key: 'mes_anterior', label: 'Mes anterior' },
  { key: 'trimestre', label: 'Trimestre' },
  { key: 'anio', label: 'Año' },
  { key: 'personalizado', label: 'Personalizado' }
];
export const DEFAULT_PRESET = 'mes';

export const COMPARE_MODES = [
  { key: 'anterior', label: 'Período anterior' },
  { key: 'anio_anterior', label: 'Mismo período del año pasado' },
  { key: 'personalizado', label: 'Rango personalizado' },
  { key: 'ninguna', label: 'Sin comparación' }
];
export const DEFAULT_COMPARE = 'anterior';

export const BUCKETS = ['dia', 'semana', 'mes'];
export const MAX_RANGE_DAYS = 3 * 366;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function parse(text) {
  const [y, m, d] = text.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}
function fmt(date) {
  return date.toISOString().slice(0, 10);
}
export function isValidDate(text) {
  if (typeof text !== 'string' || !DATE_RE.test(text)) return false;
  return fmt(parse(text)) === text;
}
export function addDays(text, days) {
  const d = parse(text);
  d.setUTCDate(d.getUTCDate() + days);
  return fmt(d);
}
export function daysBetween(from, to) {
  return Math.round((parse(to) - parse(from)) / 86400000) + 1;
}
export function daysInMonth(year, month) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}
function ymd(text) {
  const [y, m, d] = text.split('-').map(Number);
  return { y, m, d };
}
function make(y, m, d) {
  // Normaliza mes fuera de rango (0 = diciembre del año anterior) y recorta el día al fin de mes.
  const date = new Date(Date.UTC(y, m - 1, 1));
  const yy = date.getUTCFullYear();
  const mm = date.getUTCMonth() + 1;
  return fmt(new Date(Date.UTC(yy, mm - 1, Math.min(d, daysInMonth(yy, mm)))));
}
function isLastDayOfMonth(text) {
  const { y, m, d } = ymd(text);
  return d === daysInMonth(y, m);
}
// Mueve una fecha n meses; si el día no existe (31 en un mes de 30, 29 de febrero) usa el último del mes.
export function shiftMonths(text, months) {
  const { y, m, d } = ymd(text);
  return make(y, m + months, d);
}

export function rangeFromPreset(preset, today, custom = {}) {
  const { y, m } = ymd(today);
  switch (preset) {
    case 'hoy': return { from: today, to: today, preset };
    case 'ayer': { const d = addDays(today, -1); return { from: d, to: d, preset }; }
    case '7d': return { from: addDays(today, -6), to: today, preset };
    case 'mes_anterior': {
      const from = make(y, m - 1, 1);
      const { y: py, m: pm } = ymd(from);
      return { from, to: make(py, pm, daysInMonth(py, pm)), preset };
    }
    case 'trimestre': return { from: make(y, Math.floor((m - 1) / 3) * 3 + 1, 1), to: today, preset };
    case 'anio': return { from: make(y, 1, 1), to: today, preset };
    case 'personalizado': {
      const from = custom.from;
      const to = custom.to;
      if (isValidDate(from) && isValidDate(to)) {
        const [a, b] = from <= to ? [from, to] : [to, from];
        // Rango máximo de 3 años (restricción 4 del documento).
        return { from: daysBetween(a, b) > MAX_RANGE_DAYS ? addDays(b, -(MAX_RANGE_DAYS - 1)) : a, to: b, preset };
      }
      return rangeFromPreset(DEFAULT_PRESET, today);
    }
    case 'mes':
    default:
      return { from: make(y, m, 1), to: today, preset: 'mes' };
  }
}

function sameYearBack(text) {
  const { y, m, d } = ymd(text);
  return make(y - 1, m, d);   // 29 de febrero -> 28 de febrero
}

export function comparisonRange(range, mode, custom = {}) {
  if (mode === 'ninguna') return null;
  if (mode === 'anio_anterior') return { from: sameYearBack(range.from), to: sameYearBack(range.to) };
  if (mode === 'personalizado') {
    if (isValidDate(custom.from) && isValidDate(custom.to)) {
      return custom.from <= custom.to ? { from: custom.from, to: custom.to } : { from: custom.to, to: custom.from };
    }
    // Sin fechas válidas se compara con el período anterior.
  }
  const { from, to } = range;
  const f = ymd(from);
  const t = ymd(to);
  // «Año» hasta hoy: los mismos días del año anterior.
  if (range.preset === 'anio' && f.m === 1 && f.d === 1) return { from: sameYearBack(from), to: sameYearBack(to) };
  // Trimestre hasta hoy: los mismos días del trimestre anterior.
  if (range.preset === 'trimestre' && f.d === 1 && (f.m - 1) % 3 === 0) {
    return { from: shiftMonths(from, -3), to: shiftMonths(to, -3) };
  }
  // Rango que empieza el día 1 y termina en el mismo mes: los mismos días del mes anterior
  // (o el mes completo si el rango llega al último día).
  if (f.d === 1 && f.y === t.y && f.m === t.m && !['hoy', 'ayer', '7d'].includes(range.preset)) {
    const pFrom = shiftMonths(from, -1);
    const { y: py, m: pm } = ymd(pFrom);
    const pTo = isLastDayOfMonth(to) ? make(py, pm, daysInMonth(py, pm)) : make(py, pm, t.d);
    return { from: pFrom, to: pTo };
  }
  // Cualquier otro rango: la misma cantidad de días, justo antes.
  const len = daysBetween(from, to);
  return { from: addDays(from, -len), to: addDays(from, -1) };
}

export function bucketFor(range) {
  const days = daysBetween(range.from, range.to);
  if (days <= 62) return 'dia';
  if (days <= 366) return 'semana';
  return 'mes';
}

// Lunes de la semana de una fecha (como date_trunc('week') de PostgreSQL).
function weekStart(text) {
  const d = parse(text);
  const dow = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - dow);
  return fmt(d);
}
export function bucketStart(text, bucket) {
  if (bucket === 'semana') return weekStart(text);
  if (bucket === 'mes') return text.slice(0, 8) + '01';
  return text;
}
// Claves de cada punto del gráfico, en orden, para alinear las series aunque falten días sin datos.
export function bucketKeys(range, bucket) {
  const keys = [];
  let key = bucketStart(range.from, bucket);
  while (key <= range.to && keys.length < 2000) {
    keys.push(key);
    key = bucket === 'semana' ? addDays(key, 7) : bucket === 'mes' ? shiftMonths(key, 1) : addDays(key, 1);
  }
  return keys;
}

const MONTHS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
export function formatDate(text) {
  if (!text) return '';
  const { y, m, d } = ymd(text);
  return `${String(d).padStart(2, '0')}/${String(m).padStart(2, '0')}/${y}`;
}
export function bucketLabel(key, bucket) {
  const { y, m, d } = ymd(key);
  if (bucket === 'mes') return `${MONTHS[m - 1]} ${y}`;
  if (bucket === 'semana') return `Sem. ${d} ${MONTHS[m - 1]}`;
  return `${d} ${MONTHS[m - 1]}`;
}
export function rangeLabel(range) {
  if (!range) return '';
  return range.from === range.to ? formatDate(range.from) : `${formatDate(range.from)} – ${formatDate(range.to)}`;
}

// Número con formato de Ecuador: punto de miles y coma decimal.
export function formatNumber(value, decimals = 0) {
  const n = Number(value) || 0;
  const [int, dec] = Math.abs(n).toFixed(decimals).split('.');
  const withDots = int.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return `${n < 0 && Number(n.toFixed(decimals)) !== 0 ? '−' : ''}${withDots}${dec ? ',' + dec : ''}`;
}

// Variación entre el período actual y el de comparación.
// unit '%': la diferencia va en puntos. direction 'up' | 'down' | 'none' decide el color.
export function variation(current, previous, { unit = '', direction = 'up' } = {}) {
  if (previous === null || previous === undefined || current === null || current === undefined) return null;
  const c = Number(current) || 0;
  const p = Number(previous) || 0;
  const tone = (delta) => {
    if (direction === 'none' || Math.abs(delta) < 1e-9) return 'neutral';
    return (delta > 0) === (direction !== 'down') ? 'good' : 'bad';
  };
  const arrow = (delta) => (Math.abs(delta) < 1e-9 ? '=' : delta > 0 ? '▲' : '▼');
  const sign = (delta) => (delta > 0 ? '+' : delta < 0 ? '−' : '');
  if (unit === '%') {
    const delta = Math.round((c - p) * 10) / 10;
    return { delta, pct: null, arrow: arrow(delta), tone: tone(delta), text: `${sign(delta)}${formatNumber(Math.abs(delta), 1)} pts` };
  }
  if (p === 0) {
    if (c === 0) return { delta: 0, pct: 0, arrow: '=', tone: 'neutral', text: '0 %' };
    return { delta: c, pct: null, arrow: c > 0 ? '▲' : '▼', tone: tone(c), text: 'Nuevo' };
  }
  const pct = Math.round(((c - p) / Math.abs(p)) * 1000) / 10;
  return { delta: c - p, pct, arrow: arrow(pct), tone: tone(pct), text: `${sign(pct)}${formatNumber(Math.abs(pct), 1)} %` };
}

// Meta prorrateada al rango: cada día suma target ÷ días de su período (día, semana, mes o año).
export function goalForRange(target, period, range) {
  const t = Number(target) || 0;
  let total = 0;
  for (let day = range.from; day <= range.to; day = addDays(day, 1)) {
    const { y, m } = ymd(day);
    if (period === 'dia') total += t;
    else if (period === 'semana') total += t / 7;
    else if (period === 'anio') total += t / (daysInMonth(y, 2) === 29 ? 366 : 365);
    else total += t / daysInMonth(y, m);
  }
  return Math.round(total * 100) / 100;
}

// Avance frente a la meta y semáforo: verde >= 100 %, ámbar 90-99 %, rojo debajo. Invertido si menos es mejor.
export function goalStatus(value, goal, direction = 'up') {
  const g = Number(goal);
  const v = Number(value) || 0;
  if (!g) return null;
  const pct = direction === 'down' ? (v === 0 ? 100 : (g / v) * 100) : (v / g) * 100;
  const tone = pct >= 100 ? 'good' : pct >= 90 ? 'warn' : 'bad';
  return { goal: g, pct: Math.round(pct * 10) / 10, tone };
}

// Lee rango y comparación de la dirección (?desde&hasta&comparar&c_desde&c_hasta&periodo&agrupar).
export function parseRangeQuery(query, today, defaults = {}) {
  const preset = PRESETS.some((p) => p.key === query.periodo) ? query.periodo
    : (isValidDate(query.desde) && isValidDate(query.hasta) ? 'personalizado' : (defaults.preset || DEFAULT_PRESET));
  const range = rangeFromPreset(preset, today, { from: query.desde, to: query.hasta });
  const compareMode = COMPARE_MODES.some((c) => c.key === query.comparar) ? query.comparar : (defaults.compare || DEFAULT_COMPARE);
  const compare = comparisonRange(range, compareMode, { from: query.c_desde, to: query.c_hasta });
  const bucket = BUCKETS.includes(query.agrupar) ? query.agrupar : bucketFor(range);
  return { range, compareMode, compare, bucket };
}
