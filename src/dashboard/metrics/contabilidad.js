// Tablero de Contabilidad: asientos, ingresos, gastos y resultado del período.
import { txt } from '../engine.js';
import { ACCOUNTING_WINDOWS } from './shared.js';

const POSTED_LINES = `journal_entry_lines l
  JOIN journal_entries e ON e.id = l.entry_id AND e.status = 'contabilizado'
  JOIN accounts a ON a.id = l.account_id`;
const INCOME = "COALESCE(SUM(CASE WHEN a.type = 'ingreso' THEN l.credit - l.debit ELSE 0 END), 0)";
const EXPENSE = "COALESCE(SUM(CASE WHEN a.type IN ('gasto', 'costo') THEN l.debit - l.credit ELSE 0 END), 0)";
const PERIOD_STATUS = { abierto: { label: 'Abiertos', color: '#16a34a' }, cerrado: { label: 'Cerrados', color: '#64748b' } };

export default {
  key: 'contabilidad',
  label: 'Contabilidad',
  icon: '📒',
  color: '#4f46e5',
  windows: ACCOUNTING_WINDOWS,
  metrics: [
    {
      key: 'asientos_contabilizados', type: 'kpi', label: 'Asientos contabilizados', direction: 'none', star: true, href: '/contabilidad/diario',
      sql: { from: 'journal_entries e', where: "e.status = 'contabilizado'", date: txt('e.date'), value: 'COUNT(*)' }
    },
    {
      key: 'asientos_borrador', type: 'kpi', label: 'Asientos en borrador', direction: 'down', snapshot: true, star: true, href: '/contabilidad/diario',
      query: async (db) => (await db.prepare("SELECT COUNT(*)::int AS v FROM journal_entries WHERE status = 'borrador'").get()).v
    },
    {
      key: 'ingresos', type: 'kpi', label: 'Ingresos', unit: '$', direction: 'up', goal: true, star: true, href: '/contabilidad/mayor',
      sql: { from: POSTED_LINES, date: txt('e.date'), value: INCOME }
    },
    {
      key: 'gastos', type: 'kpi', label: 'Costos y gastos', unit: '$', direction: 'down', star: true, href: '/contabilidad/mayor',
      sql: { from: POSTED_LINES, date: txt('e.date'), value: EXPENSE }
    },
    {
      key: 'resultado', type: 'kpi', label: 'Resultado del período', unit: '$', direction: 'up', goal: true, star: true, href: '/contabilidad/balance',
      note: 'Ingresos − costos y gastos de los asientos contabilizados.',
      sql: { from: POSTED_LINES, date: txt('e.date'), value: `${INCOME} - ${EXPENSE}` }
    },
    {
      key: 'asientos_reversados', type: 'kpi', label: 'Asientos de reverso', direction: 'down', href: '/contabilidad/diario',
      sql: { from: 'journal_entries e', where: 'e.reversal_of_id IS NOT NULL', date: txt('e.date'), value: 'COUNT(*)' }
    },
    {
      key: 'facturas_error', type: 'kpi', label: 'Facturas con error de contabilización', direction: 'down', snapshot: true, href: '/pedidos/facturas',
      query: async (db) => (await db.prepare("SELECT COUNT(*)::int AS v FROM invoices WHERE COALESCE(accounting_error, '') <> ''").get()).v
    },
    {
      key: 'ingresos_gastos', type: 'line', style: 'bar', label: 'Ingresos frente a costos y gastos', series: ['ingresos', 'gastos'],
      compare: false, wide: true, star: true
    },
    {
      key: 'periodos', type: 'donut', label: 'Períodos contables', snapshot: true, href: '/contabilidad/periodos',
      query: async (db) => (await db.prepare('SELECT status, COUNT(*) AS value FROM accounting_periods GROUP BY 1').all())
        .map((r) => ({ label: PERIOD_STATUS[r.status]?.label || r.status, color: PERIOD_STATUS[r.status]?.color, value: r.value }))
    }
  ]
};
