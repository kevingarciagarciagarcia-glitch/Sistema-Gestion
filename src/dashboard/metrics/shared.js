// Indicadores que se repiten en varios tableros (Resumen general, Ventas, Producción, Logística...).
import { MODULES } from '../../permissions.js';
import { txt, tz, sellerSql } from '../engine.js';

export const windowsOf = (moduleKey) => (MODULES.find((m) => m.key === moduleKey)?.windows || []).map((w) => w.key);
export const urlOf = (windowKey) => {
  for (const m of MODULES) {
    const w = m.windows.find((x) => x.key === windowKey);
    if (w) return w.url;
  }
  return null;
};

export const SALES_WINDOWS = windowsOf('pedidos');
export const PRODUCTION_WINDOWS = windowsOf('produccion');
export const INVENTORY_WINDOWS = windowsOf('inventario');
export const LOGISTICS_WINDOWS = ['logistica', 'ordenes'];
export const ACCOUNTING_WINDOWS = windowsOf('contabilidad');
export const TICKET_WINDOWS = windowsOf('tickets');

// Producción válida: sin anular. Hora real de la pesada (captured_at) o, si no hay, la de registro.
export const VALID_RECORD = "pr.status = 'valido' AND pr.voided_at IS NULL";
export const RECORD_DATE = tz('COALESCE(pr.captured_at, pr.created_at)');
export const OPEN_TICKET_STATUSES = ['nuevo', 'revision', 'planificado', 'desarrollo'];

export const ventasFacturadas = {
  key: 'ventas_facturadas', type: 'kpi', label: 'Ventas facturadas', unit: '$', direction: 'up', goal: true,
  note: 'Facturas autorizadas, sin IVA.', permission: 'facturas', href: urlOf('facturas'),
  sql: {
    from: 'invoices i', where: "i.status = 'autorizada'", date: txt('i.issue_date'),
    value: 'COALESCE(SUM(i.subtotal_without_taxes), 0)', seller: 'i.seller_id'
  }
};

export const kgProducidos = {
  key: 'kg_producidos', type: 'kpi', label: 'Kg producidos (neto)', unit: 'kg', decimals: 1, direction: 'up', goal: true,
  permission: PRODUCTION_WINDOWS, href: urlOf('produccion_realizada'),
  sql: { from: 'production_records pr', where: VALID_RECORD, date: RECORD_DATE, value: 'COALESCE(SUM(pr.net_kg), 0)' }
};

export const pedidosDespachados = {
  key: 'pedidos_despachados', type: 'kpi', label: 'Pedidos despachados', direction: 'up', goal: true,
  permission: LOGISTICS_WINDOWS, href: urlOf('logistica'),
  sql: {
    from: 'order_dispatches d JOIN sales_orders o ON o.id = d.order_id', date: txt('d.dispatch_date'),
    value: 'COUNT(DISTINCT d.order_id)', seller: 'o.seller_id'
  }
};

export const entregasATiempo = {
  key: 'entregas_a_tiempo', type: 'kpi', label: 'Entregas a tiempo', unit: '%', decimals: 1, direction: 'up', goal: true,
  note: 'Despachos con fecha hasta la fecha de entrega del pedido.', permission: LOGISTICS_WINDOWS, href: urlOf('logistica'),
  sql: {
    from: 'order_dispatches d JOIN sales_orders o ON o.id = d.order_id',
    where: `${txt('o.delivery_date')} IS NOT NULL`, date: txt('d.dispatch_date'),
    value: `100.0 * SUM(CASE WHEN ${txt('d.dispatch_date')} <= ${txt('o.delivery_date')} THEN 1 ELSE 0 END) / NULLIF(COUNT(*), 0)`,
    seller: 'o.seller_id'
  }
};

const LOW_STOCK_FROM = `
  FROM products p
  JOIN categories c ON c.id = p.category_id
  JOIN categories top ON top.id = COALESCE(c.parent_id, c.id)
  LEFT JOIN units u ON u.id = p.unit_id
  WHERE p.quantity <= p.min_stock AND top.name = 'Producto Terminado'`;

export const productosBajoMinimo = {
  key: 'bajo_minimo', type: 'kpi', label: 'Productos bajo mínimo', direction: 'down', snapshot: true,
  permission: INVENTORY_WINDOWS, href: '/inventario',
  query: async (db) => (await db.prepare(`SELECT COUNT(*)::int AS v ${LOW_STOCK_FROM}`).get()).v
};

export const alertaBajoMinimo = {
  key: 'alerta_bajo_minimo', type: 'alert', label: 'Productos bajo el mínimo', snapshot: true,
  permission: INVENTORY_WINDOWS, href: '/inventario',
  query: async (db) => (await db.prepare(`
    SELECT p.id, p.sku, p.name, p.quantity, p.min_stock, u.name AS unit ${LOW_STOCK_FROM}
    ORDER BY (CASE WHEN p.min_stock > 0 THEN p.quantity / p.min_stock ELSE 0 END), p.quantity LIMIT 10
  `).all()).map((r) => ({
    text: `${r.sku ? r.sku + ' · ' : ''}${r.name}`,
    sub: `Stock ${Math.round(r.quantity * 100) / 100} de mínimo ${Math.round(r.min_stock * 100) / 100} ${r.unit || ''}`.trim(),
    tone: Number(r.quantity) <= 0 ? 'bad' : 'warn',
    href: `/inventario/productos/${r.id}/edit`
  }))
};

export const ticketsAbiertos = {
  key: 'tickets_abiertos', type: 'kpi', label: 'Tickets abiertos', direction: 'down', snapshot: true,
  permission: TICKET_WINDOWS, href: '/tickets',
  query: async (db) => (await db.prepare(`SELECT COUNT(*)::int AS v FROM tickets WHERE status = ANY(?::text[])`).get(OPEN_TICKET_STATUSES)).v
};

// Ventas de un rango agrupadas por una columna (vendedor, cliente...).
export async function invoicesGrouped(db, range, ctx, labelExpr, join = '') {
  return db.prepare(`
    SELECT ${labelExpr} AS label, COALESCE(SUM(i.subtotal_without_taxes), 0) AS value
    FROM invoices i ${join}
    WHERE i.status = 'autorizada' AND ${txt('i.issue_date')} BETWEEN ?::date AND ?::date ${sellerSql(ctx, 'i.seller_id')}
    GROUP BY 1
  `).all(range.from, range.to);
}
