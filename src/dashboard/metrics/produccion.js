// Tablero de Producción: extrusión, impresión y sellado; planificación y registro.
import { tz, startOf, endOf } from '../engine.js';
import { PROCESS_LABELS, PROCESS_STATUS_LABELS } from '../../orderStatus.js';
import { kgProducidos, VALID_RECORD, RECORD_DATE, PRODUCTION_WINDOWS, urlOf } from './shared.js';

const IN_RANGE = `${RECORD_DATE} BETWEEN ?::date AND ?::date`;
const PROCESS_COLORS = { extrusion: '#0284c7', impresion: '#7c3aed', sellado: '#ea580c' };
const STATUS_COLORS = { pendiente: '#64748b', planificado: '#0891b2', en_proceso: '#2563eb', terminada: '#16a34a' };

export default {
  key: 'produccion',
  label: 'Producción',
  icon: '🏭',
  color: '#ea580c',
  windows: PRODUCTION_WINDOWS,
  metrics: [
    { ...kgProducidos, star: true },
    {
      key: 'cumplimiento_plan', type: 'kpi', label: 'Cumplimiento del plan', unit: '%', decimals: 1, direction: 'up', goal: true, star: true,
      note: 'Cantidad producida ÷ planificada en los turnos del rango.', href: urlOf('planificar_turnos'),
      sql: {
        from: 'shift_allocations sa JOIN shift_slots ss ON ss.id = sa.shift_slot_id', date: 'ss.work_date',
        value: '100.0 * SUM(COALESCE(sa.produced_qty, 0)) / NULLIF(SUM(sa.planned_qty), 0)'
      }
    },
    {
      key: 'kg_hora_maquina', type: 'kpi', label: 'Kg por hora de máquina', unit: 'kg/h', decimals: 1, direction: 'up', goal: true, avg: true, star: true,
      note: 'Kg netos ÷ horas con orden en máquina (historial de inicio y fin).', href: urlOf('maquinas'),
      query: async (db, range) => {
        const { kg } = await db.prepare(`SELECT COALESCE(SUM(pr.net_kg), 0) AS kg FROM production_records pr WHERE ${VALID_RECORD} AND ${IN_RANGE}`)
          .get(range.from, range.to);
        const { hours } = await db.prepare(`
          SELECT COALESCE(SUM(EXTRACT(EPOCH FROM (LEAST(COALESCE(h.finished_at, now()), ${endOf('?')}) - GREATEST(h.started_at, ${startOf('?')}))) / 3600), 0) AS hours
          FROM machine_order_history h
          WHERE h.started_at < ${endOf('?')} AND COALESCE(h.finished_at, now()) > ${startOf('?')}
        `).get(range.to, range.from, range.to, range.from);
        return Number(hours) > 0 ? Number(kg) / Number(hours) : null;
      }
    },
    {
      key: 'merma_sellado', type: 'kpi', label: 'Merma de sellado (estimada)', unit: '%', decimals: 1, direction: 'down', goal: true,
      note: 'Estimada: (kg de rollos consumidos − kg de bultos de sellado) ÷ kg de rollos consumidos. Fórmula por validar con planta.',
      href: urlOf('produccion_realizada'),
      query: async (db, range) => {
        const { rolls } = await db.prepare(`
          SELECT COALESCE(SUM(r.net_kg), 0) AS rolls
          FROM sealing_roll_inputs s JOIN production_records r ON r.id = s.roll_record_id
          WHERE s.consumed_at IS NOT NULL AND ${tz('s.consumed_at')} BETWEEN ?::date AND ?::date
        `).get(range.from, range.to);
        const { bundles } = await db.prepare(`
          SELECT COALESCE(SUM(pr.net_kg), 0) AS bundles
          FROM production_records pr JOIN production_orders po ON po.id = pr.production_order_id
          WHERE ${VALID_RECORD} AND po.process = 'sellado' AND pr.piece_type = 'bulto' AND ${IN_RANGE}
        `).get(range.from, range.to);
        return Number(rolls) > 0 ? Math.max(0, ((Number(rolls) - Number(bundles)) / Number(rolls)) * 100) : null;
      }
    },
    {
      key: 'rollos', type: 'kpi', label: 'Rollos registrados', direction: 'up', href: urlOf('produccion_realizada'),
      sql: { from: 'production_records pr', where: `${VALID_RECORD} AND pr.piece_type = 'rollo'`, date: RECORD_DATE, value: 'COUNT(*)' }
    },
    {
      key: 'bultos', type: 'kpi', label: 'Bultos registrados', direction: 'up', href: urlOf('produccion_realizada'),
      sql: { from: 'production_records pr', where: `${VALID_RECORD} AND pr.piece_type = 'bulto'`, date: RECORD_DATE, value: 'COUNT(*)' }
    },
    {
      key: 'registros_anulados', type: 'kpi', label: 'Registros anulados', direction: 'down', href: urlOf('produccion_realizada'),
      sql: { from: 'production_records pr', where: 'pr.voided_at IS NOT NULL', date: tz('pr.voided_at'), value: 'COUNT(*)' }
    },
    {
      key: 'horas_detenida', type: 'kpi', label: 'Horas de máquina detenida', unit: 'h', decimals: 1, direction: 'down',
      note: 'Minutos de parada anotados al cerrar cada turno.', href: urlOf('planificar_turnos'),
      sql: { from: 'shift_slots ss', date: 'ss.work_date', value: 'COALESCE(SUM(ss.downtime_minutes), 0) / 60.0' }
    },
    {
      key: 'grafico_kg', type: 'line', label: 'Kg producidos por día', series: ['kg_producidos'], star: true, wide: true
    },
    {
      key: 'kg_area', type: 'bar', label: 'Kg por área', unit: 'kg', decimals: 1, star: true, keepOrder: true,
      query: async (db, range) => {
        const rows = await db.prepare(`
          SELECT po.process, COALESCE(SUM(pr.net_kg), 0) AS value
          FROM production_records pr JOIN production_orders po ON po.id = pr.production_order_id
          WHERE ${VALID_RECORD} AND ${IN_RANGE} GROUP BY 1
        `).all(range.from, range.to);
        return Object.entries(PROCESS_LABELS).map(([k, label]) => ({ label, color: PROCESS_COLORS[k], value: rows.find((r) => r.process === k)?.value || 0 }));
      }
    },
    {
      key: 'kg_maquina', type: 'bar', label: 'Kg por máquina (Top 10)', unit: 'kg', decimals: 1, star: true,
      query: (db, range) => db.prepare(`
        SELECT COALESCE(m.name, 'Sin máquina') AS label, COALESCE(SUM(pr.net_kg), 0) AS value
        FROM production_records pr LEFT JOIN machines m ON m.id = pr.machine_id
        WHERE ${VALID_RECORD} AND ${IN_RANGE} GROUP BY 1
      `).all(range.from, range.to)
    },
    {
      key: 'produccion_turno', type: 'donut', label: 'Producción por turno (kg)', star: true, unit: 'kg',
      query: (db, range) => db.prepare(`
        SELECT COALESCE(sh.name, 'Sin turno') AS label, MAX(sh.color) AS color, COALESCE(SUM(pr.net_kg), 0) AS value
        FROM production_records pr
        LEFT JOIN shift_slots ss ON ss.id = pr.shift_slot_id
        LEFT JOIN production_shifts sh ON sh.id = ss.shift_id
        WHERE ${VALID_RECORD} AND ${IN_RANGE} GROUP BY 1 ORDER BY value DESC
      `).all(range.from, range.to)
    },
    {
      key: 'ordenes_estado', type: 'donut', label: 'Órdenes de producción por estado', snapshot: true, href: urlOf('ordenes_produccion'),
      query: async (db) => {
        const rows = await db.prepare('SELECT status, COUNT(*) AS value FROM production_orders GROUP BY 1').all();
        return Object.entries(PROCESS_STATUS_LABELS).map(([k, label]) => ({ label, color: STATUS_COLORS[k], value: rows.find((r) => r.status === k)?.value || 0 }));
      }
    },
    {
      key: 'top_operadores', type: 'table', label: 'Top operadores', star: true,
      columns: [{ key: 'name', label: 'Operador' }, { key: 'registros', label: 'Registros' }, { key: 'kg', label: 'Kg netos', unit: 'kg', decimals: 1 }],
      compare: { id: 'id', value: 'kg' },
      query: (db, range) => db.prepare(`
        SELECT pr.operator_id AS id, COALESCE(p.name, 'Sin operador') AS name, COUNT(*)::int AS registros, COALESCE(SUM(pr.net_kg), 0) AS kg
        FROM production_records pr LEFT JOIN people p ON p.id = pr.operator_id
        WHERE ${VALID_RECORD} AND ${IN_RANGE}
        GROUP BY 1, 2 ORDER BY kg DESC LIMIT 10
      `).all(range.from, range.to)
    }
  ]
};
