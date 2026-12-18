import db from './db/index.js';
import { actorOf, emitNotification } from './notifications.js';
import { presentOrderEvent } from './orderStatus.js';

// Orden de pedido registrada: queda en el historial y avisa al vendedor (y a quien la configure).
// executor: la transacción en curso, cuando el pedido se crea dentro de una (desde una proforma).
export async function recordOrderCreated(req, orderId, executor = db, { proformaCode = null } = {}) {
  await executor.prepare(`
    INSERT INTO order_events (order_id, kind, to_status, notify, user_id, username)
    VALUES (?, 'pedido', 'creado', true, ?, ?)
  `).run(orderId, req.user?.id || null, req.user?.username || null);
  const order = await executor.prepare('SELECT client, seller_id FROM sales_orders WHERE id = ?').get(orderId);
  if (!order) return;
  await emitNotification(executor, {
    type: 'pedido_creado',
    data: { order_id: orderId, client: order.client, proforma: proformaCode },
    link: `/pedidos/${orderId}`,
    sellerId: order.seller_id,
    orderId,
    actor: actorOf(req.user)
  });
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
