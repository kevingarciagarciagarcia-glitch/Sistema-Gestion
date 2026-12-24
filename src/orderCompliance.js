// Cumplimiento de entregas (Triage › Cumplimiento): la fecha de entrega vigente de cada pedido contra el día en que
// Logística terminó de despacharlo. Si se cambia la fecha del pedido, se mide con la nueva.
import { MONTH_NAMES } from './accounting/journalRules.js';
import { cityKey, dayNumber, provinceOf } from './orderTriage.js';

// order: { delivery_date, status, deliveredOn }; deliveredOn: día en que se completó. Devuelve 'a_tiempo', 'tarde'
// (completo después de su fecha), 'vencido' (pasó su fecha y sigue pendiente) o null si no se mide: sin fecha de
// entrega, o pendiente y todavía a tiempo.
export function complianceOf(order, today) {
  const due = dayNumber(order.delivery_date);
  if (due === null) return null;
  if (order.status !== 'completo') return due < dayNumber(today) ? 'vencido' : null;
  const done = dayNumber(order.deliveredOn);
  if (done === null) return null;
  return done <= due ? 'a_tiempo' : 'tarde';
}

// { onTime, late, overdue, total, pct }; pct: null si no hay pedidos por medir. 100 solo si todos fueron a tiempo.
export function summarizeCompliance(orders) {
  const count = (key) => orders.filter((o) => o.compliance === key).length;
  const [onTime, late, overdue] = ['a_tiempo', 'tarde', 'vencido'].map(count);
  const total = onTime + late + overdue;
  const pct = total === 0 ? null : (onTime === total ? 100 : Math.min(99, Math.round((onTime / total) * 100)));
  return { onTime, late, overdue, total, pct };
}

// Una entrada por grupo con su resumen, del cumplimiento más bajo al más alto.
function groupCompliance(orders, keyOf, labelOf) {
  const groups = new Map();
  orders.filter((o) => o.compliance).forEach((o) => {
    const key = keyOf(o);
    if (!groups.has(key)) groups.set(key, { label: labelOf(o), orders: [] });
    groups.get(key).orders.push(o);
  });
  return [...groups.values()]
    .map((g) => ({ label: g.label, ...summarizeCompliance(g.orders) }))
    .sort((a, b) => a.onTime / a.total - b.onTime / b.total || b.total - a.total || a.label.localeCompare(b.label, 'es'));
}

// La provincia sale de la ciudad del pedido o, si no alcanza, de la ficha del cliente (provinceOf).
export const complianceByProvince = (orders) => groupCompliance(orders, (o) => cityKey(provinceOf(o.city, o.client_province)), (o) => provinceOf(o.city, o.client_province) || 'Sin provincia');
export const complianceBySeller = (orders) => groupCompliance(orders, (o) => o.seller_id ?? null, (o) => o.seller_name || 'Sin vendedor');

// Pedidos cuya fecha de entrega cae en el mes («AAAA-MM»).
export const dueInMonth = (orders, month) => orders.filter((o) => (o.delivery_date || '').slice(0, 7) === month);

// Mes pedido en la dirección; si falta, no es válido o es futuro, el actual.
export function parseMonth(value, today) {
  const current = today.slice(0, 7);
  return typeof value === 'string' && /^20\d{2}-(0[1-9]|1[0-2])$/.test(value) && value <= current ? value : current;
}

export function shiftMonth(month, by) {
  const [year, number] = month.split('-').map(Number);
  return new Date(Date.UTC(year, number - 1 + by, 1)).toISOString().slice(0, 7);
}

// «Diciembre 2026»
export function monthLabel(month) {
  const [year, number] = month.split('-').map(Number);
  return `${MONTH_NAMES[number - 1]} ${year}`;
}
