// Tablero de Mensajería: solo cantidades, nunca el contenido de los mensajes.
import { tz } from '../engine.js';

export default {
  key: 'mensajeria',
  label: 'Mensajería',
  icon: '💬',
  color: '#7c3aed',
  windows: ['mensajes'],
  metrics: [
    {
      key: 'mensajes', type: 'kpi', label: 'Mensajes enviados', direction: 'none', star: true, href: '/mensajes',
      sql: { from: 'messages m', date: tz('m.created_at'), value: 'COUNT(*)' }
    },
    {
      key: 'conversaciones_activas', type: 'kpi', label: 'Conversaciones activas', direction: 'none', star: true,
      note: 'Con al menos un mensaje en el rango.',
      sql: { from: 'messages m', date: tz('m.created_at'), value: 'COUNT(DISTINCT m.conversation_id)' }
    },
    {
      key: 'usuarios_mensajeria', type: 'kpi', label: 'Usuarios que usan la mensajería', direction: 'up', star: true,
      sql: { from: 'messages m', date: tz('m.created_at'), value: 'COUNT(DISTINCT m.sender_id)' }
    },
    { key: 'grafico_mensajes', type: 'line', label: 'Mensajes por día', series: ['mensajes'], wide: true, star: true }
  ]
};
