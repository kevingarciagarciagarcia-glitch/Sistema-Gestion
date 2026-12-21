// Tablero del Modo operador: registros de los operadores, trabajo sin internet y autorizaciones del supervisor.
import { tz } from '../engine.js';
import { OPERATIONAL_STATUSES } from '../../production/dispatch.js';
import { VALID_RECORD, RECORD_DATE } from './shared.js';

// Registro hecho en el Modo operador: lo crea un usuario enlazado a un empleado (usuario operador o supervisor).
const BY_OPERATOR = 'EXISTS (SELECT 1 FROM users u WHERE u.id = pr.created_by AND u.person_id IS NOT NULL)';
const REQUEST_STATUSES = [
  { key: 'pendiente', label: 'Pendiente', color: '#d97706' },
  { key: 'autorizada', label: 'Autorizada', color: '#16a34a' },
  { key: 'rechazada', label: 'Rechazada', color: '#dc2626' },
  { key: 'anulada', label: 'Anulada', color: '#94a3b8' }
];
const EXTRA_STATUSES = { sin_ordenes: { label: 'Sin órdenes', color: '#94a3b8' }, planta_apagada: { label: 'Planta apagada', color: '#475569' } };

export default {
  key: 'operador',
  label: 'Modo operador',
  icon: '👷',
  color: '#b45309',
  windows: ['modo_operador', 'supervisor_operador'],
  metrics: [
    {
      key: 'registros_operador', type: 'kpi', label: 'Registros hechos por operadores', direction: 'up', star: true,
      note: 'Piezas registradas desde el Modo operador.',
      sql: { from: 'production_records pr', where: `${VALID_RECORD} AND ${BY_OPERATOR}`, date: RECORD_DATE, value: 'COUNT(*)' }
    },
    {
      key: 'registros_offline', type: 'kpi', label: 'Registros guardados sin internet', direction: 'down', star: true,
      note: 'Registros que se guardaron en el equipo y se subieron después.',
      sql: { from: 'operator_offline_ops o', date: tz('o.received_at'), value: 'COUNT(*)' }
    },
    {
      key: 'solicitudes_fin', type: 'kpi', label: 'Solicitudes de fin de producción', direction: 'none', star: true,
      sql: { from: 'production_finish_requests f', date: tz('f.requested_at'), value: 'COUNT(*)' }
    },
    {
      key: 'tiempo_respuesta', type: 'kpi', label: 'Tiempo de respuesta del supervisor', unit: 'min', decimals: 1, direction: 'down', avg: true, star: true, goal: true,
      sql: {
        from: 'production_finish_requests f', where: 'f.reviewed_at IS NOT NULL', date: tz('f.requested_at'),
        value: 'AVG(EXTRACT(EPOCH FROM (f.reviewed_at - f.requested_at)) / 60)'
      }
    },
    {
      key: 'peso_manual', type: 'kpi', label: 'Ingresos de peso manual', unit: '%', decimals: 1, direction: 'down',
      note: 'Registros con peso escrito a mano sobre el total.',
      sql: {
        from: 'production_records pr', where: VALID_RECORD, date: RECORD_DATE,
        value: "100.0 * SUM(CASE WHEN pr.source = 'manual' THEN 1 ELSE 0 END) / NULLIF(COUNT(*), 0)"
      }
    },
    {
      key: 'solicitudes_estado', type: 'donut', label: 'Solicitudes de fin por estado', star: true,
      query: async (db, range) => {
        const rows = await db.prepare(`
          SELECT f.status, COUNT(*) AS value FROM production_finish_requests f
          WHERE ${tz('f.requested_at')} BETWEEN ?::date AND ?::date GROUP BY 1
        `).all(range.from, range.to);
        return REQUEST_STATUSES.map((s) => ({ label: s.label, color: s.color, value: rows.find((r) => r.status === s.key)?.value || 0 }));
      }
    },
    {
      key: 'maquinas_estado', type: 'donut', label: 'Máquinas por estado ahora', snapshot: true, star: true, href: '/operador',
      query: async (db) => {
        const rows = await db.prepare("SELECT COALESCE(operational_status, 'sin_ordenes') AS status, COUNT(*) AS value FROM machines GROUP BY 1").all();
        return rows.map((r) => {
          const s = OPERATIONAL_STATUSES.find((x) => x.key === r.status) || EXTRA_STATUSES[r.status] || { label: r.status };
          return { label: s.label, color: s.color, value: r.value };
        });
      }
    },
    {
      key: 'maquinas_detenidas', type: 'alert', label: 'Máquinas detenidas y motivo', snapshot: true, href: '/operador',
      query: async (db) => (await db.prepare(`
        SELECT name, operational_status, stop_reason, status_changed_at
        FROM machines WHERE operational_status IN ('detenida', 'mantenimiento')
        ORDER BY status_changed_at NULLS LAST LIMIT 10
      `).all()).map((m) => ({
        text: m.name,
        sub: `${m.operational_status === 'mantenimiento' ? 'Mantenimiento' : 'Detenida'}${m.stop_reason ? ' · ' + m.stop_reason : ''}`,
        tone: m.operational_status === 'mantenimiento' ? 'warn' : 'bad'
      }))
    },
    {
      key: 'tabla_operadores', type: 'table', label: 'Operadores', star: true,
      columns: [
        { key: 'name', label: 'Operador' }, { key: 'registros', label: 'Registros' },
        { key: 'adicionales', label: 'Rollos adicionales' }, { key: 'kg', label: 'Kg netos', unit: 'kg', decimals: 1 }
      ],
      compare: { id: 'id', value: 'kg' },
      query: (db, range) => db.prepare(`
        SELECT pr.operator_id AS id, p.name, COUNT(*)::int AS registros,
               SUM(CASE WHEN pr.is_additional THEN 1 ELSE 0 END)::int AS adicionales, COALESCE(SUM(pr.net_kg), 0) AS kg
        FROM production_records pr JOIN people p ON p.id = pr.operator_id
        WHERE ${VALID_RECORD} AND ${RECORD_DATE} BETWEEN ?::date AND ?::date
        GROUP BY 1, 2 ORDER BY kg DESC LIMIT 10
      `).all(range.from, range.to)
    }
  ]
};
