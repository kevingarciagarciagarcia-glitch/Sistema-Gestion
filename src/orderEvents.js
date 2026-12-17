import db from './db/index.js';
import { hasPermission } from './auth.js';
import { presentOrderEvent } from './orderStatus.js';

// La campana la ve quien puede consultar las órdenes de pedido (el aviso abre la orden).
export function canSeeOrderNotifications(user) {
  return hasPermission(user, 'ordenes', 'consultar');
}

// executor: la transacción en curso, cuando el pedido se crea dentro de una (desde una proforma).
export async function recordOrderCreated(req, orderId, executor = db) {
  await executor.prepare(`
    INSERT INTO order_events (order_id, kind, to_status, notify, user_id, username)
    VALUES (?, 'pedido', 'creado', true, ?, ?)
  `).run(orderId, req.user?.id || null, req.user?.username || null);
}

export async function listOrderEvents(orderId) {
  const rows = await db.prepare(`
    SELECT e.*, COALESCE(NULLIF(TRIM(u.full_name), ''), e.username) AS display_name
    FROM order_events e
    LEFT JOIN users u ON u.id = e.user_id
    WHERE e.order_id = ?
    ORDER BY e.id DESC
  `).all(orderId);
  return rows.map(presentOrderEvent);
}

// Primer uso de la campana: el usuario empieza sin avisos pendientes.
async function seenIdFor(user) {
  if (user.notifications_seen_id !== null && user.notifications_seen_id !== undefined) return user.notifications_seen_id;
  const row = await db.prepare(`
    UPDATE users SET notifications_seen_id = COALESCE((SELECT MAX(id) FROM order_events), 0)
    WHERE id = ? RETURNING notifications_seen_id
  `).get(user.id);
  user.notifications_seen_id = row?.notifications_seen_id ?? 0;
  return user.notifications_seen_id;
}

// Avisos recientes: cambios de etapa de los pedidos y pedidos nuevos.
// Los que hizo el propio usuario no cuentan como nuevos.
export async function getNotifications(user, { limit = 15, beforeId = null } = {}) {
  const seenId = await seenIdFor(user);
  const { n } = await db.prepare(`
    SELECT COUNT(*) AS n FROM order_events
    WHERE notify AND id > ? AND user_id IS DISTINCT FROM ?
  `).get(seenId, user.id);

  const rows = await db.prepare(`
    SELECT e.*, o.client, COALESCE(NULLIF(TRIM(u.full_name), ''), e.username) AS display_name
    FROM order_events e
    JOIN sales_orders o ON o.id = e.order_id
    LEFT JOIN users u ON u.id = e.user_id
    WHERE e.notify AND (?::INTEGER IS NULL OR e.id < ?::INTEGER)
    ORDER BY e.id DESC
    LIMIT ?
  `).all(beforeId, beforeId, limit);

  return {
    unread: Number(n),
    items: rows.map((row) => ({
      ...presentOrderEvent(row),
      unread: row.id > seenId && row.user_id !== user.id
    }))
  };
}

export async function markNotificationsSeen(user) {
  await db.prepare(`
    UPDATE users SET notifications_seen_id = GREATEST(COALESCE(notifications_seen_id, 0), COALESCE((SELECT MAX(id) FROM order_events WHERE notify), 0))
    WHERE id = ?
  `).run(user.id);
}
