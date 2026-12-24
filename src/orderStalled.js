// Aviso «Pedido sin moverse»: una revisión cada hora busca los pedidos por despachar que llevan
// STALLED_DAYS días o más sin movimiento y avisa una sola vez. Si el pedido se mueve y vuelve a
// detenerse, se avisa de nuevo.
import { emitNotification } from './notifications.js';
import { todayInEcuador } from './orderDetails.js';
import { inTransaction } from './einvoice/invoiceStore.js';
import { minusDays } from './proformaExpiry.js';
import { LAST_MOVE_SQL, STALLED_DAYS } from './orderTriage.js';

const CHECK_EVERY_MS = 60 * 60000;
const FIRST_CHECK_MS = 25000;
// Los que se detuvieron hace más de estos días (además del límite) no avisan: así la primera
// revisión no llena la campana con pedidos viejos. En la pantalla y en Logística sí salen marcados.
const CATCH_UP_DAYS = 7;

// Marca y avisa en la misma transacción: si dos procesos revisan a la vez, solo uno se queda con cada pedido.
export async function notifyStalledOrders(today = todayInEcuador()) {
  return inTransaction(async (tx) => {
    const rows = await tx.prepare(`
      UPDATE sales_orders s SET stalled_notified_move = m.last_move
      FROM (
        SELECT o.id, ${LAST_MOVE_SQL} AS last_move FROM sales_orders o WHERE o.dispatch_stage IS DISTINCT FROM 'completo'
      ) m
      WHERE s.id = m.id AND m.last_move <= ? AND m.last_move >= ?
        AND s.stalled_notified_move IS DISTINCT FROM m.last_move
      RETURNING s.id, s.client, s.city, s.seller_id, s.delivery_date, m.last_move
    `).all(minusDays(today, STALLED_DAYS), minusDays(today, STALLED_DAYS + CATCH_UP_DAYS));
    for (const o of rows) {
      await emitNotification(tx, {
        type: 'pedido_sin_movimiento',
        data: { order_id: o.id, client: o.client, city: o.city, last_move: o.last_move, delivery_date: o.delivery_date },
        link: `/pedidos/${o.id}#historial`,
        sellerId: o.seller_id,
        orderId: o.id,
        actor: null
      });
    }
    return rows.length;
  });
}

let timer = null;

async function tick() {
  try {
    const count = await notifyStalledOrders();
    if (count) console.log(`Avisos de pedido sin moverse: ${count}`);
  } catch (err) {
    console.error('Revisión de pedidos sin moverse:', err);
  }
  timer = setTimeout(tick, CHECK_EVERY_MS);
  timer.unref();
}

export function startStalledOrdersCheck() {
  if (timer) return;
  timer = setTimeout(tick, FIRST_CHECK_MS);
  timer.unref();
}
