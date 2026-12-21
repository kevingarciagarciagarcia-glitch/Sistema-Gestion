// Tablero de Logística: despachos, kg despachados, entregas a tiempo y pedidos atrasados.
import { txt, sellerSql } from '../engine.js';
import { pedidosDespachados, entregasATiempo, LOGISTICS_WINDOWS } from './shared.js';
import { formatDate } from '../dateRanges.js';

const DISPATCH_JOIN = 'order_dispatches d JOIN sales_orders o ON o.id = d.order_id';

const groupDispatches = (labelExpr) => (db, range, ctx) => db.prepare(`
  SELECT ${labelExpr} AS label, COUNT(*) AS value
  FROM ${DISPATCH_JOIN}
  WHERE ${txt('d.dispatch_date')} BETWEEN ?::date AND ?::date ${sellerSql(ctx, 'o.seller_id')}
  GROUP BY 1
`).all(range.from, range.to);

export default {
  key: 'logistica',
  label: 'Logística',
  icon: '🚚',
  color: '#0d9488',
  windows: LOGISTICS_WINDOWS,
  metrics: [
    {
      key: 'despachos', type: 'kpi', label: 'Despachos', direction: 'up', goal: true, star: true, href: '/logistica',
      sql: { from: DISPATCH_JOIN, date: txt('d.dispatch_date'), value: 'COUNT(*)', seller: 'o.seller_id' }
    },
    {
      key: 'kg_despachados', type: 'kpi', label: 'Kg despachados', unit: 'kg', decimals: 1, direction: 'up', goal: true, star: true, href: '/logistica',
      note: 'Parte despachada de cada línea × sus kg totales.',
      sql: {
        from: `${DISPATCH_JOIN} JOIN order_dispatch_items di ON di.dispatch_id = d.id JOIN sales_order_items oi ON oi.id = di.order_item_id`,
        date: txt('d.dispatch_date'), seller: 'o.seller_id',
        value: 'COALESCE(SUM(CASE WHEN oi.quantity > 0 THEN di.quantity / oi.quantity * COALESCE(oi.total_kg, 0) ELSE 0 END), 0)'
      }
    },
    { ...entregasATiempo, star: true },
    {
      key: 'listos_sin_despachar', type: 'kpi', label: 'Pedidos listos sin despachar', direction: 'down', snapshot: true, star: true, href: '/logistica',
      query: async (db, range, ctx) => (await db.prepare(`
        SELECT COUNT(*)::int AS v FROM sales_orders o
        WHERE o.production_stage = 'terminada' AND o.dispatch_stage <> 'completo' ${sellerSql(ctx, 'o.seller_id')}
      `).get()).v
    },
    { ...pedidosDespachados },
    {
      key: 'dias_pedido_despacho', type: 'kpi', label: 'Días de pedido a despacho', unit: 'días', decimals: 1, direction: 'down', avg: true, goal: true,
      sql: { from: DISPATCH_JOIN, date: txt('d.dispatch_date'), value: `AVG(${txt('d.dispatch_date')} - ${txt('o.order_date')})`, seller: 'o.seller_id' }
    },
    { key: 'grafico_despachos', type: 'line', label: 'Despachos por día', series: ['despachos'], wide: true, star: true },
    {
      key: 'despachos_transporte', type: 'bar', label: 'Despachos por transporte', star: true,
      query: groupDispatches("COALESCE(NULLIF(o.transport_name, ''), NULLIF(o.delivery_method, ''), 'Sin transporte')")
    },
    {
      key: 'despachos_ciudad', type: 'bar', label: 'Despachos por ciudad',
      query: groupDispatches("COALESCE(NULLIF(o.city, ''), 'Sin ciudad')")
    },
    {
      key: 'pedidos_atrasados', type: 'alert', label: 'Pedidos atrasados', snapshot: true, star: true, href: '/logistica',
      note: 'Fecha de entrega vencida y sin despachar por completo.',
      query: async (db, range, ctx) => (await db.prepare(`
        SELECT o.id, o.client, o.delivery_date, o.dispatch_stage, CURRENT_DATE - ${txt('o.delivery_date')} AS late
        FROM sales_orders o
        WHERE ${txt('o.delivery_date')} < CURRENT_DATE AND o.dispatch_stage <> 'completo' ${sellerSql(ctx, 'o.seller_id')}
        ORDER BY ${txt('o.delivery_date')} LIMIT 10
      `).all()).map((o) => ({
        text: `Pedido N° ${o.id} · ${o.client || 'Sin cliente'}`,
        sub: `Entrega ${formatDate(String(o.delivery_date).slice(0, 10))} · ${o.late} día(s) de atraso${o.dispatch_stage === 'parcial' ? ' · despacho parcial' : ''}`,
        tone: Number(o.late) > 7 ? 'bad' : 'warn',
        href: `/pedidos/${o.id}`
      }))
    }
  ]
};
