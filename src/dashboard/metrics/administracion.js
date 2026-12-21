// Tablero de Administración: uso del sistema según el Log de actividades.
import { txt } from '../engine.js';
import { formatDate } from '../dateRanges.js';

export default {
  key: 'administracion',
  label: 'Administración',
  icon: '🛡️',
  color: '#475569',
  windows: ['actividad', 'usuarios', 'perfiles'],
  metrics: [
    {
      key: 'usuarios_activos', type: 'kpi', label: 'Usuarios activos', direction: 'up', star: true, href: '/administracion/actividad',
      note: 'Usuarios distintos con alguna acción registrada.',
      sql: { from: 'activity_log al', where: 'al.user_id IS NOT NULL', date: txt('al.created_at'), value: 'COUNT(DISTINCT al.user_id)' }
    },
    {
      key: 'acciones', type: 'kpi', label: 'Acciones registradas', direction: 'none', star: true, href: '/administracion/actividad',
      sql: { from: 'activity_log al', date: txt('al.created_at'), value: 'COUNT(*)' }
    },
    {
      key: 'usuarios_sin_actividad', type: 'kpi', label: 'Usuarios sin actividad en 30 días', direction: 'down', snapshot: true, star: true,
      href: '/administracion/usuarios',
      query: async (db) => (await db.prepare(`
        SELECT COUNT(*)::int AS v FROM users u
        WHERE u.is_active = 1 AND NOT EXISTS (
          SELECT 1 FROM activity_log al WHERE al.user_id = u.id AND ${txt('al.created_at')} >= CURRENT_DATE - 30)
      `).get()).v
    },
    { key: 'grafico_actividad', type: 'line', label: 'Acciones por día', series: ['acciones', 'usuarios_activos'], wide: true, star: true },
    {
      key: 'usuarios_mas_activos', type: 'table', label: 'Usuarios más activos', star: true,
      columns: [{ key: 'name', label: 'Usuario' }, { key: 'last', label: 'Última acción' }, { key: 'acciones', label: 'Acciones' }],
      compare: { id: 'username', value: 'acciones' },
      query: async (db, range) => (await db.prepare(`
        SELECT al.username, COALESCE(MAX(u.full_name), al.username) AS name, COUNT(*)::int AS acciones, MAX(substr(al.created_at, 1, 10)) AS last
        FROM activity_log al LEFT JOIN users u ON u.id = al.user_id
        WHERE ${txt('al.created_at')} BETWEEN ?::date AND ?::date
        GROUP BY al.username ORDER BY acciones DESC LIMIT 10
      `).all(range.from, range.to)).map((r) => ({ ...r, last: formatDate(r.last) }))
    },
    {
      key: 'lista_sin_actividad', type: 'alert', label: 'Usuarios sin actividad en 30 días', snapshot: true,
      query: async (db) => (await db.prepare(`
        SELECT u.id, u.username, u.full_name,
               (SELECT MAX(substr(al.created_at, 1, 10)) FROM activity_log al WHERE al.user_id = u.id) AS last
        FROM users u
        WHERE u.is_active = 1 AND NOT EXISTS (
          SELECT 1 FROM activity_log al WHERE al.user_id = u.id AND ${txt('al.created_at')} >= CURRENT_DATE - 30)
        ORDER BY last NULLS FIRST LIMIT 10
      `).all()).map((u) => ({
        text: u.full_name || u.username,
        sub: u.last ? `Última acción el ${formatDate(u.last)}` : 'Sin acciones registradas',
        tone: 'warn',
        href: `/administracion/usuarios/${u.id}/edit`
      }))
    }
  ]
};
