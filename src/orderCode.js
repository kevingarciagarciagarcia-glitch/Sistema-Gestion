// Código visible de la orden de pedido (OP-2742). Lo asigna la base al crearla (trigger
// sales_orders_assign_code) con el prefijo de «Datos de la empresa»; el id interno sigue en los enlaces.

// Prefijo y número, sin ceros a la izquierda (como format_order_code en la base).
export function formatOrderCode(prefix, number) {
  return `${prefix ?? 'OP-'}${number}`;
}

// Lo que se muestra de una orden: su código o, si no lo tiene, «#id».
export function orderLabel(order) {
  if (!order) return '';
  return order.code || (order.id != null ? `#${order.id}` : '');
}

// Código de la orden por su id (para mensajes y registros de actividad).
export async function orderCodeById(executor, id) {
  if (!id) return '';
  const row = await executor.prepare('SELECT code FROM sales_orders WHERE id = ?').get(id);
  return row?.code || `#${id}`;
}

const normalize = (value) => String(value ?? '').trim().toLowerCase().replace(/^#\s*/, '');

// ¿El texto buscado es el número de esta orden? Acepta «OP-00018», «00018», «18» o «#18».
export function orderNumberMatches(order, term, { partial = false } = {}) {
  const t = normalize(term);
  if (!t) return false;
  const code = String(order.code || '').toLowerCase();
  const numbers = [order.number, order.id].filter((n) => n != null).map(String);
  if (/^\d+$/.test(t)) {
    const asNumber = String(Number(t));
    if (numbers.includes(asNumber)) return true;
    return partial && numbers.some((n) => n.includes(t));
  }
  return partial ? code.includes(t) : code === t;
}
