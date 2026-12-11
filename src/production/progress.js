// Avance de producción de los ítems de una orden de pedido (sin acceso a la base).

// Cuánto aporta cada estado de una orden de producción al avance del ítem.
export const STATUS_WEIGHT = { pendiente: 0, planificado: 0, en_proceso: 0.5, terminada: 1 };

export const INVENTORY_MESSAGE = 'Se despacha de stock';

// La línea se despacha de stock (no pasa por producción). Las líneas sin la marca usan su origen.
export const isInventoryItem = (item) => (item?.fulfillment ? item.fulfillment === 'stock' : item?.source_type === 'inventario');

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
