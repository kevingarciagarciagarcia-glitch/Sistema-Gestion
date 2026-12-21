// Tablero de Personas: clientes nuevos, activos e inactivos; empleados por departamento.
import { txt, sellerSql } from '../engine.js';
import { formatDate } from '../dateRanges.js';

const CLIENT = "EXISTS (SELECT 1 FROM person_roles r WHERE r.person_id = p.id AND r.role = 'cliente')";
const EMPLOYEE = "EXISTS (SELECT 1 FROM person_roles r WHERE r.person_id = p.id AND r.role = 'empleado')";
// Clientes que compraron alguna vez y no tienen pedidos en los últimos 90 días.
const INACTIVE_SQL = (ctx) => `
  FROM people p
  JOIN (SELECT client_id, MAX(${txt('order_date')}) AS last_order FROM sales_orders WHERE client_id IS NOT NULL GROUP BY client_id) lo
    ON lo.client_id = p.id
  WHERE ${CLIENT} AND lo.last_order < CURRENT_DATE - 90 ${sellerSql(ctx, 'p.seller_id')}`;

export default {
  key: 'personas',
  label: 'Personas',
  icon: '👤',
  color: '#db2777',
  windows: ['personas', 'departamentos_cargos'],
  metrics: [
    {
      key: 'clientes_nuevos', type: 'kpi', label: 'Clientes nuevos', direction: 'up', goal: true, star: true, href: '/personas',
      sql: { from: 'people p', where: CLIENT, date: txt('p.created_at'), value: 'COUNT(*)', seller: 'p.seller_id' }
    },
    {
      key: 'clientes_activos', type: 'kpi', label: 'Clientes activos', direction: 'up', goal: true, star: true, href: '/pedidos',
      note: 'Clientes con al menos un pedido en el rango.',
      sql: { from: 'sales_orders o', where: 'o.client_id IS NOT NULL', date: txt('o.order_date'), value: 'COUNT(DISTINCT o.client_id)', seller: 'o.seller_id' }
    },
    {
      key: 'clientes_inactivos', type: 'kpi', label: 'Clientes sin compras en 90 días', direction: 'down', snapshot: true, star: true,
      query: async (db, range, ctx) => (await db.prepare(`SELECT COUNT(*)::int AS v ${INACTIVE_SQL(ctx)}`).get()).v
    },
    {
      key: 'empleados_sin_cargo', type: 'kpi', label: 'Empleados sin cargo', direction: 'down', snapshot: true, href: '/personas',
      query: async (db) => (await db.prepare(`
        SELECT COUNT(*)::int AS v FROM people p
        WHERE ${EMPLOYEE} AND NOT EXISTS (SELECT 1 FROM person_job_positions pj WHERE pj.person_id = p.id)
      `).get()).v
    },
    {
      key: 'empleados_departamento', type: 'donut', label: 'Empleados por departamento', snapshot: true, star: true, href: '/personas/departamentos',
      query: (db) => db.prepare(`
        SELECT COALESCE(d.name, 'Sin cargo') AS label, COUNT(DISTINCT p.id) AS value
        FROM people p
        LEFT JOIN person_job_positions pj ON pj.person_id = p.id
        LEFT JOIN job_positions jp ON jp.id = pj.job_position_id
        LEFT JOIN departments d ON d.id = jp.department_id
        WHERE ${EMPLOYEE}
        GROUP BY 1 ORDER BY value DESC
      `).all()
    },
    {
      key: 'clientes_ciudad', type: 'bar', label: 'Clientes por ciudad', snapshot: true, star: true,
      query: (db, range, ctx) => db.prepare(`
        SELECT COALESCE(NULLIF(p.city, ''), 'Sin ciudad') AS label, COUNT(*) AS value
        FROM people p WHERE ${CLIENT} ${sellerSql(ctx, 'p.seller_id')} GROUP BY 1
      `).all()
    },
    {
      key: 'lista_inactivos', type: 'alert', label: 'Clientes para seguimiento (sin compras en 90 días)', snapshot: true, star: true,
      query: async (db, range, ctx) => (await db.prepare(`
        SELECT p.id, p.name, p.phone, to_char(lo.last_order, 'YYYY-MM-DD') AS last_day, CURRENT_DATE - lo.last_order AS days ${INACTIVE_SQL(ctx)}
        ORDER BY lo.last_order DESC LIMIT 10
      `).all()).map((c) => ({
        text: c.name,
        sub: `Último pedido ${formatDate(c.last_day)} · hace ${c.days} días${c.phone ? ' · ' + c.phone : ''}`,
        tone: Number(c.days) > 180 ? 'bad' : 'warn',
        href: `/personas/${c.id}/edit`
      }))
    }
  ]
};
