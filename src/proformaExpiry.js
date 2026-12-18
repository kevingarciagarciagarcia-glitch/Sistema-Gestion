// Aviso «Proforma vencida»: una revisión cada hora busca las proformas sin cerrar (borrador,
// enviada o aceptada sin aprobar) cuya validez ya pasó y avisa una sola vez por fecha de validez.
// Si se amplía la validez y vuelve a vencer, se avisa de nuevo.
import { emitNotification } from './notifications.js';
import { todayInEcuador } from './orderDetails.js';
import { inTransaction } from './einvoice/invoiceStore.js';

const CHECK_EVERY_MS = 60 * 60000;
const FIRST_CHECK_MS = 15000;
// Si el sistema estuvo apagado, se recuperan las que vencieron en estos días; las más viejas no.
export const CATCH_UP_DAYS = 7;
export const EXPIRING_STATUSES = ['borrador', 'enviada', 'aceptada'];

// YYYY-MM-DD menos n días.
export function minusDays(date, days) {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
}

// Marca y avisa en la misma transacción: si dos procesos revisan a la vez, solo uno se queda con cada proforma.
export async function notifyExpiredProformas(today = todayInEcuador()) {
  return inTransaction(async (tx) => {
    const rows = await tx.prepare(`
      UPDATE proformas SET expiry_notified_until = valid_until
      WHERE status IN (${EXPIRING_STATUSES.map(() => '?').join(', ')})
        AND valid_until < ? AND valid_until >= ?
        AND expiry_notified_until IS DISTINCT FROM valid_until
      RETURNING id, code, client, status, valid_until, seller_id, created_by
    `).all(...EXPIRING_STATUSES, today, minusDays(today, CATCH_UP_DAYS));
    for (const p of rows) {
      await emitNotification(tx, {
        type: 'pf_vencida',
        data: { proforma_id: p.id, code: p.code, client: p.client, valid_until: p.valid_until, accepted: p.status === 'aceptada' },
        link: `/pedidos/proformas/${p.id}`,
        sellerId: p.seller_id,
        ownerUserId: p.created_by,
        actor: null
      });
    }
    return rows.length;
  });
}

let timer = null;

async function tick() {
  try {
    const count = await notifyExpiredProformas();
    if (count) console.log(`Avisos de proforma vencida: ${count}`);
  } catch (err) {
    console.error('Revisión de proformas vencidas:', err);
  }
  timer = setTimeout(tick, CHECK_EVERY_MS);
  timer.unref();
}

export function startProformaExpiryCheck() {
  if (timer) return;
  timer = setTimeout(tick, FIRST_CHECK_MS);
  timer.unref();
}
