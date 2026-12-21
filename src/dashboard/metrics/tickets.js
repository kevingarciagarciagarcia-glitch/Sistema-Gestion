// Tablero de Tickets: nuevos, resueltos, tiempo de resolución y valoración.
import { tz } from '../engine.js';
import { KINDS, STATUSES } from '../../tickets.js';
import { MODULES } from '../../permissions.js';
import { ticketsAbiertos, TICKET_WINDOWS, OPEN_TICKET_STATUSES } from './shared.js';

const KIND_COLORS = { requerimiento: '#2563eb', observacion: '#d97706', error: '#dc2626' };
const moduleLabel = (key) => MODULES.find((m) => m.key === key)?.label || key || 'Sin módulo';

export default {
  key: 'tickets',
  label: 'Tickets',
  icon: '🎫',
  color: '#0891b2',
  windows: TICKET_WINDOWS,
  metrics: [
    {
      key: 'tickets_nuevos', type: 'kpi', label: 'Tickets nuevos', direction: 'none', star: true, href: '/tickets',
      sql: { from: 'tickets t', date: tz('t.created_at'), value: 'COUNT(*)' }
    },
    {
      key: 'tickets_resueltos', type: 'kpi', label: 'Tickets resueltos', direction: 'up', goal: true, star: true, href: '/tickets',
      sql: { from: 'tickets t', where: 't.resolved_at IS NOT NULL', date: tz('t.resolved_at'), value: 'COUNT(*)' }
    },
    {
      key: 'tiempo_resolucion', type: 'kpi', label: 'Tiempo promedio de resolución', unit: 'días', decimals: 1, direction: 'down', avg: true, goal: true, star: true,
      sql: {
        from: 'tickets t', where: 't.resolved_at IS NOT NULL', date: tz('t.resolved_at'),
        value: 'AVG(EXTRACT(EPOCH FROM (t.resolved_at - t.created_at)) / 86400)'
      }
    },
    {
      key: 'valoracion_tickets', type: 'kpi', label: 'Valoración de tickets', unit: '/ 5', decimals: 1, direction: 'up', avg: true, star: true,
      note: 'Promedio de la nota que dejan al cerrar sus tickets.',
      sql: { from: 'tickets t', where: 't.rating_score IS NOT NULL', date: tz('COALESCE(t.rated_at, t.updated_at)'), value: 'AVG(t.rating_score)' }
    },
    {
      key: 'valoracion_modulos', type: 'kpi', label: 'Valoración de los módulos', unit: '/ 5', decimals: 1, direction: 'up', avg: true,
      permission: ['valoracion_reporte', 'valoracion'], href: '/tickets/valoracion',
      sql: { from: 'module_ratings mr', date: tz('mr.created_at'), value: 'AVG(mr.score)' }
    },
    { ...ticketsAbiertos },
    {
      key: 'tickets_modulo', type: 'bar', label: 'Tickets nuevos por módulo', star: true,
      query: async (db, range) => (await db.prepare(`
        SELECT t.module_key, COUNT(*) AS value FROM tickets t
        WHERE ${tz('t.created_at')} BETWEEN ?::date AND ?::date GROUP BY 1
      `).all(range.from, range.to)).map((r) => ({ label: moduleLabel(r.module_key), value: r.value }))
    },
    {
      key: 'tickets_tipo', type: 'donut', label: 'Tickets nuevos por tipo', star: true,
      query: async (db, range) => {
        const rows = await db.prepare(`
          SELECT t.kind, COUNT(*) AS value FROM tickets t
          WHERE ${tz('t.created_at')} BETWEEN ?::date AND ?::date GROUP BY 1
        `).all(range.from, range.to);
        return KINDS.map((k) => ({ label: k.label, color: KIND_COLORS[k.key], value: rows.find((r) => r.kind === k.key)?.value || 0 }));
      }
    },
    {
      key: 'mas_votados', type: 'table', label: 'Más votados abiertos', snapshot: true, star: true,
      columns: [{ key: 'code', label: 'Código', link: 'href' }, { key: 'title', label: 'Título' }, { key: 'estado', label: 'Estado', color: 'color' }, { key: 'vote_count', label: 'Votos' }],
      query: async (db) => (await db.prepare(`
        SELECT code, title, status, vote_count FROM tickets WHERE status = ANY(?::text[])
        ORDER BY vote_count DESC, created_at LIMIT 10
      `).all(OPEN_TICKET_STATUSES)).map((t) => {
        const s = STATUSES.find((x) => x.key === t.status) || {};
        return { ...t, estado: s.label || t.status, color: s.color, href: `/tickets/${t.code}` };
      })
    }
  ]
};
