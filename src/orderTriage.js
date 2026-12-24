// Triage de pedidos (inspirado en el triage de Manchester): color de urgencia según los días que
// faltan para la fecha de entrega. Solo clasifica pedidos con saldo por despachar.
import { CITIES_BY_PROVINCE, PROVINCES } from './ecuadorCities.js';

// Niveles, del más urgente al menos.
export const TRIAGE_LEVELS = [
  { key: 'rojo', label: 'Rojo' },
  { key: 'naranja', label: 'Naranja' },
  { key: 'azul', label: 'Azul' },
  { key: 'verde', label: 'Verde' },
  { key: 'sin_fecha', label: 'Sin clasificar' }
];

// Plazos iniciales: último día antes de la entrega (inclusive) de rojo, naranja y azul; después es verde.
// El general se cambia en Triage › Configuración (triageStore.js).
export const DEFAULT_LIMITS = { red: 1, orange: 3, blue: 7 };

// Plazos de una provincia con sus propios días para rojo: naranja y azul duran lo mismo que en el plazo general.
export function limitsForRedDays(red, general = DEFAULT_LIMITS) {
  return { red, orange: red + general.orange - general.red, blue: red + general.blue - general.red };
}

// Niveles con el texto de su plazo, para los cuadros y los filtros.
export function levelsFor(limits) {
  const span = (from, to) => (from === to ? `${to} día${to === 1 ? '' : 's'}` : `${from} a ${to} días`);
  const ranges = {
    rojo: limits.red === 0 ? 'Vencido o vence hoy' : `Vencido o hasta ${limits.red} día${limits.red === 1 ? '' : 's'}`,
    naranja: span(limits.red + 1, limits.orange),
    azul: span(limits.orange + 1, limits.blue),
    verde: `Más de ${limits.blue} días`,
    sin_fecha: 'Sin fecha de entrega'
  };
  return TRIAGE_LEVELS.map((l) => ({ ...l, range: ranges[l.key] }));
}

// Entero de 0 a 365, o null.
const parseWhole = (value) => {
  const text = String(value ?? '').trim();
  return /^\d{1,3}$/.test(text) && Number(text) <= 365 ? Number(text) : null;
};

// Valida el plazo general del formulario. Devuelve { limits } o { error }.
export function parseLimits(body = {}) {
  const [red, orange, blue] = [body.red, body.orange, body.blue].map(parseWhole);
  if ([red, orange, blue].includes(null)) return { error: 'Escribe los días de cada color como un número entero entre 0 y 365.' };
  if (red >= orange || orange >= blue) return { error: 'Los días del plazo general deben ir de menor a mayor: rojo, naranja y azul.' };
  return { limits: { red, orange, blue } };
}

// Segundos por página de la pantalla: menos de 5 no da tiempo de leer.
export const PAGE_SECONDS = { min: 5, max: 300 };

// Devuelve { pageSeconds } o { error }.
export function parsePageSeconds(value) {
  const seconds = parseWhole(value);
  if (seconds === null || seconds < PAGE_SECONDS.min || seconds > PAGE_SECONDS.max) {
    return { error: `Los segundos por página deben ser un número entero entre ${PAGE_SECONDS.min} y ${PAGE_SECONDS.max}.` };
  }
  return { pageSeconds: seconds };
}

// Provincias cuyos días cambiaron. provinces: [{ key, province, days }] actuales; body['d:<clave>']: lo escrito (vacío = general).
// Devuelve { changes: [{ key, province, days }] } o { error }.
export function parseProvinceDays(body, provinces) {
  const changes = [];
  for (const p of provinces) {
    const raw = body[`d:${p.key}`];
    if (raw === undefined) continue; // no vino en el formulario: no se toca
    const days = String(raw).trim() === '' ? null : parseWhole(raw);
    if (days === null && String(raw).trim() !== '') return { error: `Los días de ${p.province} deben ser un número entero entre 0 y 365.` };
    if (days !== p.days) changes.push({ key: p.key, province: p.province, days });
  }
  return { changes };
}

// Fecha «AAAA-MM-DD» como número de día, o null si no es una fecha real.
export function dayNumber(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value || '');
  if (!match) return null;
  const [year, month, day] = match.slice(1).map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return date.getTime() / 86400000;
}

function daysText(days) {
  if (days === null) return 'Sin fecha de entrega';
  if (days === 0) return 'Vence hoy';
  if (days === 1) return 'Vence mañana';
  if (days === -1) return 'Venció ayer';
  return days < 0 ? `Vencido hace ${-days} días` : `Faltan ${days} días`;
}

// order: { delivery_date, status }; today: «AAAA-MM-DD»; limits: plazos de su ciudad.
// Devuelve { key, label, days, text }, o null si el pedido ya se despachó por completo.
export function triageOf(order, today, limits = DEFAULT_LIMITS) {
  if (order.status === 'completo') return null;
  const due = dayNumber(order.delivery_date);
  const days = due === null ? null : due - dayNumber(today);
  let key = 'verde';
  if (days === null) key = 'sin_fecha';
  else if (days <= limits.red) key = 'rojo'; // vencido: días negativos
  else if (days <= limits.orange) key = 'naranja';
  else if (days <= limits.blue) key = 'azul';
  const level = TRIAGE_LEVELS.find((l) => l.key === key);
  return { key: level.key, label: level.label, days, text: daysText(days) };
}

// Más urgente primero: por color (cada ciudad puede tener otro plazo) y luego por días; los que no tienen fecha
// van después y los despachados al final. Entre iguales, el más reciente.
export function compareByTriage(a, b) {
  const rank = (o) => (o.triage ? TRIAGE_LEVELS.findIndex((l) => l.key === o.triage.key) : TRIAGE_LEVELS.length);
  return rank(a) - rank(b) || (a.triage?.days ?? 0) - (b.triage?.days ?? 0) || b.id - a.id;
}

// Cuántos pedidos hay de cada color: { rojo: 2, naranja: 0, … }.
export function countByTriage(orders) {
  return Object.fromEntries(TRIAGE_LEVELS.map((l) => [l.key, orders.filter((o) => o.triage?.key === l.key).length]));
}

// Resumen de la pantalla. orders: todos los pedidos; dispatchedToday: Set con los id que tienen un despacho con
// fecha de hoy. Un pedido con entrega parcial sigue «por entregar» y no cuenta como completo.
export function summarize(orders, dispatchedToday) {
  const today = orders.filter((o) => dispatchedToday.has(o.id));
  return {
    pending: orders.filter((o) => o.status !== 'completo').length,
    pendingPartial: orders.filter((o) => o.status === 'parcial').length,
    completeToday: today.filter((o) => o.status === 'completo').length,
    partialToday: today.filter((o) => o.status === 'parcial').length
  };
}

// Días que un pedido entregado completo sigue en la vista «Entregados». Después solo deja de salir ahí: no se borra nada.
export const DELIVERED_DAYS = 7;

// Pedidos completos de los últimos días, del más reciente al más antiguo. order.deliveredOn: día en que se completó.
export function recentlyDelivered(orders, today) {
  const since = dayNumber(today) - DELIVERED_DAYS;
  return orders
    .filter((o) => o.status === 'completo' && dayNumber(o.deliveredOn) !== null && dayNumber(o.deliveredOn) >= since)
    .sort((a, b) => dayNumber(b.deliveredOn) - dayNumber(a.deliveredOn) || b.id - a.id);
}

// Hace cuánto pasó algo, en texto. minutes: minutos transcurridos, o null si nunca pasó.
export function agoText(minutes) {
  if (minutes === null) return 'Sin movimientos todavía';
  const text = (n, one, many) => `hace ${n} ${n === 1 ? one : many}`;
  if (minutes < 1) return 'hace un momento';
  if (minutes < 60) return text(Math.floor(minutes), 'minuto', 'minutos');
  if (minutes < 1440) return text(Math.floor(minutes / 60), 'hora', 'horas');
  return text(Math.floor(minutes / 1440), 'día', 'días');
}

// ---------------------------------------------------------------- Pedidos sin moverse

// Días seguidos sin movimiento a partir de los que un pedido se marca y se avisa (orderStalled.js).
export const STALLED_DAYS = 3;

// Fecha «AAAA-MM-DD» (Ecuador) del último movimiento del pedido o: su registro, lo último de su historial
// (procesos de producción y despachos) o el último peso de producción registrado.
export const LAST_MOVE_SQL = `GREATEST(
  LEFT(o.created_at, 10),
  (SELECT to_char(MAX(e.created_at) AT TIME ZONE 'America/Guayaquil', 'YYYY-MM-DD') FROM order_events e WHERE e.order_id = o.id),
  (SELECT to_char(MAX(r.created_at) AT TIME ZONE 'America/Guayaquil', 'YYYY-MM-DD')
   FROM production_records r
   JOIN production_orders po ON po.id = r.production_order_id
   JOIN sales_order_items si ON si.id = po.sales_order_item_id
   WHERE si.order_id = o.id)
)`;

// Días sin moverse si ya llegan al límite; null si el pedido se movió hace poco o ya se despachó.
export function stalledDaysOf(order, today) {
  const last = dayNumber(order.last_move);
  if (order.status === 'completo' || last === null) return null;
  const days = dayNumber(today) - last;
  return days >= STALLED_DAYS ? days : null;
}

// ---------------------------------------------------------------- Ciudades

// La ciudad del pedido es texto libre: «Quito», «QUITO » y «quíto» son la misma. '' = sin ciudad.
export const cityKey = (city) => (city || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().replace(/\s+/g, ' ').toLowerCase();

// ---------------------------------------------------------------- Provincias

// Los días de entrega se configuran por provincia, pero el pedido solo guarda la ciudad: la provincia sale del
// catálogo de ciudades del Ecuador. «Nueva Loja (Lago Agrio)» vale por cualquiera de sus dos nombres.
const PROVINCES_BY_CITY = (() => {
  const map = new Map();
  const add = (name, province) => {
    const key = cityKey(name);
    if (!map.has(key)) map.set(key, []);
    if (!map.get(key).includes(province)) map.get(key).push(province);
  };
  Object.entries(CITIES_BY_PROVINCE).forEach(([province, names]) => names.forEach((name) => {
    add(name, province);
    const both = /^(.+?)\s*\((.+)\)$/.exec(name);
    if (both) { add(both[1], province); add(both[2], province); }
  }));
  return map;
})();
const PROVINCE_BY_KEY = new Map(PROVINCES.map((p) => [cityKey(p), p]));

// Provincia del pedido (nombre del catálogo) o null si no se puede saber. Manda la ciudad del pedido; la provincia
// de la ficha del cliente solo decide si la ciudad no está en el catálogo o está en dos provincias (Bolívar, Olmedo).
export function provinceOf(city, clientProvince) {
  const candidates = PROVINCES_BY_CITY.get(cityKey(city)) || [];
  const client = PROVINCE_BY_KEY.get(cityKey(clientProvince));
  if (client && (candidates.length === 0 || candidates.includes(client))) return client;
  return candidates.length === 1 ? candidates[0] : null;
}

// Agrupa los pedidos ya clasificados (order.triage), del grupo más urgente al menos. labelOf: nombre del grupo del pedido,
// o vacío si no tiene; esos van juntos en el grupo empty ({ key, label }).
function groupOrders(orders, labelOf, empty) {
  const groups = new Map();
  for (const o of [...orders].sort(compareByTriage)) {
    const label = (labelOf(o) || '').trim();
    const key = cityKey(label) || empty.key;
    if (!groups.has(key)) groups.set(key, { key, label: label || empty.label, orders: [] });
    groups.get(key).orders.push(o);
  }
  // Los pedidos van ordenados: el primero de cada grupo es el más urgente y da el color y la fecha.
  return [...groups.values()].map((g) => ({
    ...g, triage: g.orders[0].triage, delivery_date: g.orders[0].delivery_date, counts: countByTriage(g.orders),
    stalled: g.orders.filter((o) => o.stalledDays).length
  }));
}

// Una entrada por ciudad: «Quito», «QUITO » y «quíto» van juntas (filtro de ciudad de Logística).
export const groupByCity = (orders) => groupOrders(orders, (o) => o.city, { key: 'sin_ciudad', label: 'Sin ciudad' });

// Una entrada por provincia (vista «Por provincia» de la pantalla). La provincia sale de provinceOf.
export const groupByProvince = (orders) => groupOrders(orders, (o) => provinceOf(o.city, o.client_province), { key: 'sin_provincia', label: 'Sin provincia' });
