// Avance de producción de los ítems de una orden de pedido (sin acceso a la base).
import { orderNumberMatches } from '../orderCode.js';

// Cuánto aporta cada estado de una orden de producción al avance del ítem.
export const STATUS_WEIGHT = { pendiente: 0, planificado: 0, en_proceso: 0.5, terminada: 1 };

export const INVENTORY_MESSAGE = 'Se despacha de stock';

// Servicio (Inventario › Servicios): nunca pasa por producción ni por despacho.
export const isServiceItem = (item) => item?.type === 'servicio';
export const SERVICE_MESSAGE = 'Es un servicio';

// La línea se despacha de stock (no pasa por producción). Las líneas sin la marca usan su origen.
// Un servicio tampoco pasa por producción.
export const isInventoryItem = (item) => isServiceItem(item) || (item?.fulfillment ? item.fulfillment === 'stock' : item?.source_type === 'inventario');

// processes: órdenes de producción del ítem ({ process, status }).
// Devuelve { state, percent, label }:
//   inventario  → se despacha de stock, no lleva avance de producción
//   sin_planificar → 0 %
//   en_produccion / terminado → promedio ponderado de sus procesos
export function itemProgress(item, processes = []) {
  if (isInventoryItem(item)) return { state: 'inventario', percent: null, label: 'Stock' };
  if (processes.length === 0) return { state: 'sin_planificar', percent: 0, label: 'Sin planificar' };

  const total = processes.reduce((sum, p) => sum + (STATUS_WEIGHT[p.status] ?? 0), 0);
  const percent = Math.round((total / processes.length) * 100);
  if (percent === 100) return { state: 'terminado', percent, label: 'Terminado' };
  const done = processes.filter((p) => p.status === 'terminada').length;
  return { state: 'en_produccion', percent, label: `${done} de ${processes.length} procesos terminados` };
}

// Avance de la orden de pedido: promedio de sus ítems personalizados.
export function orderProgress(itemProgresses) {
  const production = itemProgresses.filter((p) => p.state !== 'inventario');
  if (production.length === 0) return null;
  return Math.round(production.reduce((sum, p) => sum + p.percent, 0) / production.length);
}

// Filtros de «Seleccionar orden de pedido». Un pedido puede estar en varias etapas a la vez
// (por ejemplo, un ítem por planificar y otro ya en producción).
export const ORDER_STAGES = [
  { key: 'por_planificar', label: 'Por planificar' },
  { key: 'planificado', label: 'Planificado sin iniciar' },
  { key: 'en_produccion', label: 'En producción' },
  { key: 'terminado', label: 'Terminado' }
];

// order: { available_items, planned_items, progress, items: [{ has_started }] }
export function orderStages(order) {
  const stages = [];
  const started = (order.items || []).some((item) => item.has_started);
  if (order.available_items > 0) stages.push('por_planificar');
  if (order.planned_items > 0 && !started) stages.push('planificado');
  if (started && order.progress !== 100) stages.push('en_produccion');
  if (order.progress === 100) stages.push('terminado');
  return stages;
}

const plain = (value) => String(value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
const isDate = (value) => /^\d{4}-\d{2}-\d{2}$/.test(value);

// Lee los filtros de la URL y descarta los valores que no sirven.
export function parseOrderFilters(query = {}) {
  const pick = (value) => String(Array.isArray(value) ? value[0] : value ?? '').trim();
  const estado = pick(query.estado);
  const fecha = pick(query.fecha);
  const desde = pick(query.desde);
  const hasta = pick(query.hasta);
  return {
    q: pick(query.q),
    estado: ORDER_STAGES.some((s) => s.key === estado) ? estado : '',
    fecha: fecha === 'entrega' ? 'entrega' : 'pedido',
    desde: isDate(desde) ? desde : '',
    hasta: isDate(hasta) ? hasta : ''
  };
}

// Aplica búsqueda (N° OP —código, número o «#id»—, cliente o proforma) y rango de fechas. Devuelve los pedidos
// que cumplen todo y cuántos hay en cada etapa (sin contar el filtro de etapa).
export function filterPlanOrders(orders, filters) {
  // «#18» busca solo el N° OP; sin «#», también cliente y proforma.
  const onlyId = plain(filters.q).startsWith('#');
  const term = plain(filters.q).replace(/^#\s*/, '');
  const dateKey = filters.fecha === 'entrega' ? 'delivery_date' : 'order_date';
  const matches = orders.filter((order) => {
    const found = orderNumberMatches(order, term)
      || (!onlyId && (plain(order.client).includes(term) || plain(order.proforma_number).includes(term)));
    if (term && !found) return false;
    const date = String(order[dateKey] || '').slice(0, 10);
    if (filters.desde && (!date || date < filters.desde)) return false;
    if (filters.hasta && (!date || date > filters.hasta)) return false;
    return true;
  });
  const counts = Object.fromEntries(ORDER_STAGES.map((s) => [s.key, 0]));
  matches.forEach((order) => {
    order.stages = orderStages(order);
    order.stages.forEach((stage) => { counts[stage] += 1; });
  });
  return {
    orders: filters.estado ? matches.filter((order) => order.stages.includes(filters.estado)) : matches,
    counts,
    total: matches.length
  };
}
