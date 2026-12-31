// Tablero de Ventas: proformas, órdenes de pedido, facturación y vendedores.
import { txt, sellerSql } from '../engine.js';
import { PROFORMA_STATUSES, EXPIRED_STATUS } from '../../proformas.js';
import { PRODUCTION_STAGE_LABELS, DISPATCH_STAGE_LABELS, STAGE_COLORS } from '../../orderStatus.js';
import { ventasFacturadas, invoicesGrouped, urlOf } from './shared.js';

const PENDING_PROFORMA = "p.status IN ('borrador', 'enviada')";

export const ordenesPedido = {
  key: 'ordenes_pedido', type: 'kpi', label: 'Órdenes de pedido', direction: 'up', goal: true, star: true,
  permission: 'ordenes', href: urlOf('ordenes'),
  sql: { from: 'sales_orders o', date: txt('o.order_date'), value: 'COUNT(*)', seller: 'o.seller_id' }
};

export default {
  key: 'ventas',
  label: 'Ventas',
  icon: '🛒',
  color: '#2563eb',
  windows: ['proformas', 'ordenes', 'facturas', 'vendedores'],
  metrics: [
    { ...ventasFacturadas, star: true },
    ordenesPedido,
    {
      key: 'tasa_aprobacion', type: 'kpi', label: 'Tasa de aprobación de proformas', unit: '%', decimals: 1, direction: 'up',
      goal: true, star: true, permission: 'proformas', href: urlOf('proformas'),
      note: 'Proformas aprobadas o convertidas en pedido, sobre las creadas en el rango.',
      sql: {
        from: 'proformas p', date: txt('p.created_at'), seller: 'p.seller_id',
        value: "100.0 * SUM(CASE WHEN p.status IN ('aprobada', 'convertida') OR p.sales_order_id IS NOT NULL THEN 1 ELSE 0 END) / NULLIF(COUNT(*), 0)"
      }
    },
    {
      key: 'ticket_promedio', type: 'kpi', label: 'Ticket promedio', unit: '$', direction: 'up', avg: true, star: true,
      permission: 'facturas', href: urlOf('facturas'), note: 'Ventas facturadas ÷ número de facturas (sin IVA).',
      sql: { from: 'invoices i', where: "i.status = 'autorizada'", date: txt('i.issue_date'), value: 'AVG(i.subtotal_without_taxes)', seller: 'i.seller_id' }
    },
    {
      key: 'monto_proformado', type: 'kpi', label: 'Monto proformado', unit: '$', direction: 'up', goal: true,
      permission: 'proformas', href: urlOf('proformas'), note: 'Proformas creadas, sin IVA.',
      sql: { from: 'proformas p', date: txt('p.created_at'), value: 'COALESCE(SUM(p.total - p.iva), 0)', seller: 'p.seller_id' }
    },
    {
      key: 'proformas_vencidas', type: 'kpi', label: 'Proformas vencidas', direction: 'down',
      permission: 'proformas', href: urlOf('proformas'), note: 'Vencieron en el rango sin aprobarse.',
      sql: {
        from: 'proformas p', where: `${PENDING_PROFORMA} AND ${txt('p.valid_until')} < CURRENT_DATE`,
        date: txt('p.valid_until'), value: 'COUNT(*)', seller: 'p.seller_id'
      }
    },
    {
      key: 'dias_proforma_pedido', type: 'kpi', label: 'Días de proforma a aprobación', unit: 'días', decimals: 1, direction: 'down', avg: true,
      permission: 'proformas', href: urlOf('proformas'),
      sql: {
        from: 'proformas p', where: 'p.approved_at IS NOT NULL', date: txt('p.approved_at'), seller: 'p.seller_id',
        value: `AVG(${txt('p.approved_at')} - ${txt('p.created_at')})`
      }
    },
    {
      key: 'kg_pedidos', type: 'kpi', label: 'Kg pedidos', unit: 'kg', decimals: 1, direction: 'up', goal: true,
      permission: 'ordenes', href: urlOf('ordenes'),
      sql: {
        from: 'sales_order_items oi JOIN sales_orders o ON o.id = oi.order_id', date: txt('o.order_date'),
        value: 'COALESCE(SUM(oi.total_kg), 0)', seller: 'o.seller_id'
      }
    },
    {
      key: 'facturas_anuladas', type: 'kpi', label: 'Facturas anuladas', direction: 'down',
      permission: 'facturas', href: urlOf('facturas'),
      sql: { from: 'invoices i', where: 'i.voided_at IS NOT NULL', date: txt('COALESCE(i.void_date, i.voided_at)'), value: 'COUNT(*)', seller: 'i.seller_id' }
    },
    {
      key: 'grafico_ventas', type: 'line', label: 'Ventas facturadas por día', series: ['ventas_facturadas'], star: true, wide: true,
      permission: 'facturas', href: urlOf('facturas')
    },
    {
      key: 'estado_proformas', type: 'donut', label: 'Estado de las proformas', star: true, permission: 'proformas', href: urlOf('proformas'),
      note: 'Proformas creadas en el rango.',
      query: async (db, range, ctx) => {
        const rows = await db.prepare(`
          SELECT CASE WHEN ${PENDING_PROFORMA} AND ${txt('p.valid_until')} < CURRENT_DATE THEN 'vencida' ELSE p.status END AS status, COUNT(*) AS value
          FROM proformas p
          WHERE ${txt('p.created_at')} BETWEEN ?::date AND ?::date ${sellerSql(ctx, 'p.seller_id')}
          GROUP BY 1
        `).all(range.from, range.to);
        return [...PROFORMA_STATUSES, EXPIRED_STATUS].map((s) => ({
          label: s.label, color: s.color, value: rows.find((r) => r.status === s.value)?.value || 0
        }));
      }
    },
    {
      key: 'ventas_vendedor', type: 'bar', label: 'Ventas por vendedor', unit: '$', star: true, permission: 'facturas', href: urlOf('facturas'),
      query: (db, range, ctx) => invoicesGrouped(db, range, ctx, "COALESCE(s.name, 'Sin vendedor')", 'LEFT JOIN sellers s ON s.id = i.seller_id')
    },
    {
      key: 'top_clientes', type: 'table', label: 'Top 5 clientes', star: true, permission: 'facturas', limit: 5, href: urlOf('facturas'),
      columns: [{ key: 'name', label: 'Cliente' }, { key: 'facturas', label: 'Facturas' }, { key: 'total', label: 'Facturado', unit: '$' }],
      compare: { id: 'name', value: 'total' },
      query: (db, range, ctx) => db.prepare(`
        SELECT COALESCE(NULLIF(i.buyer_name, ''), 'Sin nombre') AS name, COUNT(*)::int AS facturas, COALESCE(SUM(i.subtotal_without_taxes), 0) AS total
        FROM invoices i
        WHERE i.status = 'autorizada' AND ${txt('i.issue_date')} BETWEEN ?::date AND ?::date ${sellerSql(ctx, 'i.seller_id')}
        GROUP BY 1 ORDER BY total DESC LIMIT 5
      `).all(range.from, range.to)
    },
    {
      key: 'top_productos', type: 'table', label: 'Top 10 productos pedidos', permission: 'ordenes', href: urlOf('ordenes'),
      columns: [{ key: 'name', label: 'Producto' }, { key: 'kg', label: 'Kg', unit: 'kg', decimals: 1 }, { key: 'total', label: 'Monto', unit: '$' }],
      compare: { id: 'name', value: 'kg' },
      query: (db, range, ctx) => db.prepare(`
        SELECT COALESCE(NULLIF(oi.product, ''), oi.product_code, 'Sin nombre') AS name,
               COALESCE(SUM(oi.total_kg), 0) AS kg, COALESCE(SUM(oi.line_total), 0) AS total
        FROM sales_order_items oi JOIN sales_orders o ON o.id = oi.order_id
        WHERE oi.type <> 'servicio' AND ${txt('o.order_date')} BETWEEN ?::date AND ?::date ${sellerSql(ctx, 'o.seller_id')}
        GROUP BY 1 ORDER BY kg DESC LIMIT 10
      `).all(range.from, range.to)
    },
    {
      // Servicios (Inventario › Servicios): pedidos en órdenes de pedido y facturados en facturas autorizadas.
      key: 'top_servicios', type: 'table', label: 'Servicios pedidos y facturados', permission: 'ordenes', href: '/inventario/servicios',
      note: 'Facturados: solo facturas autorizadas por el SRI; las anuladas no suman.',
      columns: [{ key: 'name', label: 'Servicio' }, { key: 'pedidos', label: 'Pedidos', decimals: 2 }, { key: 'facturados', label: 'Facturados', decimals: 2 }, { key: 'total', label: 'Monto pedido', unit: '$' }],
      compare: { id: 'name', value: 'pedidos' },
      limit: 10,
      query: (db, range, ctx) => db.prepare(`
        SELECT sv.sku || ' — ' || sv.name AS name,
          COALESCE((SELECT SUM(oi.quantity) FROM sales_order_items oi JOIN sales_orders o ON o.id = oi.order_id
            WHERE oi.service_id = sv.id AND ${txt('o.order_date')} BETWEEN ?::date AND ?::date ${sellerSql(ctx, 'o.seller_id')}), 0)::float8 AS pedidos,
          COALESCE((SELECT SUM(ii.quantity) FROM invoice_items ii JOIN invoices i ON i.id = ii.invoice_id
            WHERE ii.service_id = sv.id AND i.status = 'autorizada' AND ${txt('i.issue_date')} BETWEEN ?::date AND ?::date ${sellerSql(ctx, 'i.seller_id')}), 0)::float8 AS facturados,
          COALESCE((SELECT SUM(oi.line_total) FROM sales_order_items oi JOIN sales_orders o ON o.id = oi.order_id
            WHERE oi.service_id = sv.id AND ${txt('o.order_date')} BETWEEN ?::date AND ?::date ${sellerSql(ctx, 'o.seller_id')}), 0)::float8 AS total
        FROM services sv
        ORDER BY pedidos DESC, facturados DESC, name LIMIT 10
      `).all(range.from, range.to, range.from, range.to, range.from, range.to)
        .then((rows) => rows.filter((r) => r.pedidos > 0 || r.facturados > 0))
    },
    {
      key: 'pedidos_etapa', type: 'table', label: 'Pedidos por etapa', star: true, permission: 'ordenes', href: urlOf('ordenes'),
      note: 'Pedidos del rango según su etapa actual.',
      columns: [{ key: 'tipo', label: 'Etapa de' }, { key: 'etapa', label: 'Etapa', color: 'color' }, { key: 'pedidos', label: 'Pedidos' }, { key: 'kg', label: 'Kg', unit: 'kg', decimals: 1 }],
      limit: 20,
      query: async (db, range, ctx) => {
        const rows = await db.prepare(`
          SELECT o.production_stage, o.dispatch_stage, COUNT(DISTINCT o.id)::int AS pedidos, COALESCE(SUM(oi.total_kg), 0) AS kg
          FROM sales_orders o LEFT JOIN sales_order_items oi ON oi.order_id = o.id
          WHERE ${txt('o.order_date')} BETWEEN ?::date AND ?::date ${sellerSql(ctx, 'o.seller_id')}
          GROUP BY 1, 2
        `).all(range.from, range.to);
        const sum = (field, value) => rows.filter((r) => r[field] === value)
          .reduce((a, r) => ({ pedidos: a.pedidos + r.pedidos, kg: a.kg + Number(r.kg) }), { pedidos: 0, kg: 0 });
        const out = [];
        for (const [k, label] of Object.entries(PRODUCTION_STAGE_LABELS)) {
          const s = sum('production_stage', k);
          if (s.pedidos) out.push({ tipo: 'Producción', etapa: label, color: STAGE_COLORS[k], ...s });
        }
        for (const [k, label] of Object.entries(DISPATCH_STAGE_LABELS)) {
          const s = sum('dispatch_stage', k);
          if (s.pedidos) out.push({ tipo: 'Despacho', etapa: label, color: STAGE_COLORS[k], ...s });
        }
        return out;
      }
    }
  ]
};
