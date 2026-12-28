// Retroceso total de un ítem de pedido (permiso especial «Eliminar historial de producción»).
// A diferencia de RP (reversar planificación), funciona aunque el ítem ya tenga producción:
// borra los rollos y bultos registrados, lo producido en turnos, el historial de máquinas,
// las órdenes de producción y la planificación. El ítem queda «por planificar», como nuevo.
// Los códigos de las órdenes borradas no se reutilizan. No toca el inventario: el Registro
// de producción no genera movimientos de stock.

import { detachItemOrders } from './dispatchStore.js';

export class RollbackError extends Error {}

const fail = (message) => { throw new RollbackError(message); };

// Recibe una transacción. Devuelve { item, processes, records, allocations } para el log.
export async function rollbackItem(tx, orderId, itemId) {
  const item = await tx.prepare(`
    SELECT soi.id, soi.item_number, soi.product, so.client, so.code AS order_code
    FROM sales_order_items soi
    JOIN sales_orders so ON so.id = soi.order_id
    WHERE soi.id = ? AND soi.order_id = ?
    FOR UPDATE OF soi
  `).get(itemId, orderId);
  if (!item) fail('El ítem no pertenece a esta orden de pedido.');
  const label = `Pedido ${item.order_code || `#${orderId}`}, ítem ${item.item_number}`;

  const plan = await tx.prepare('SELECT id FROM production_item_plans WHERE sales_order_item_id = ?').get(itemId);
  if (!plan) fail(`${label}: no tiene planificación ni producción que eliminar.`);

  const dispatched = await tx.prepare('SELECT 1 FROM order_dispatch_items WHERE order_item_id = ? LIMIT 1').get(itemId);
  if (dispatched) fail(`${label}: ya tiene despachos en Logística. Elimina primero el despacho.`);

  const processes = await tx.prepare(`
    SELECT id, process, status FROM production_orders WHERE sales_order_item_id = ? ORDER BY sequence FOR UPDATE
  `).all(itemId);
  const ids = processes.map((p) => p.id);

  let records = 0;
  let allocations = 0;
  if (ids.length) {
    // Rollos de este ítem que otra orden ya usó (por ejemplo, un sellado manual): borrarlos
    // dejaría a esa orden sin su origen.
    const usedElsewhere = await tx.prepare(`
      SELECT 1 FROM production_records other
      JOIN production_records mine ON mine.id = other.source_record_id
      WHERE mine.production_order_id = ANY(?) AND NOT (other.production_order_id = ANY(?))
      UNION ALL
      SELECT 1 FROM bundle_sources bs
      JOIN production_records roll ON roll.id = bs.roll_record_id
      JOIN production_records bundle ON bundle.id = bs.bundle_record_id
      WHERE roll.production_order_id = ANY(?) AND NOT (bundle.production_order_id = ANY(?))
      LIMIT 1
    `).get(ids, ids, ids, ids);
    if (usedElsewhere) fail(`${label}: sus rollos ya se usaron en otra orden de producción. Elimina primero esa producción.`);

    records = Number((await tx.prepare('SELECT COUNT(*) AS n FROM production_records WHERE production_order_id = ANY(?)').get(ids)).n);
    allocations = Number((await tx.prepare('SELECT COUNT(*) AS n FROM shift_allocations WHERE production_order_id = ANY(?)').get(ids)).n);

    // Primero se sacan de las máquinas (las colas se compactan y entra la siguiente orden).
    await detachItemOrders(tx, itemId);
    await tx.prepare('DELETE FROM machine_order_history WHERE production_order_id = ANY(?)').run(ids);
    // Impresión y sellado apuntan a rollos de extrusión del mismo ítem: se sueltan antes de borrar.
    await tx.prepare('UPDATE production_records SET source_record_id = NULL WHERE production_order_id = ANY(?)').run(ids);
    await tx.prepare('DELETE FROM production_records WHERE production_order_id = ANY(?)').run(ids);
    // Borra en cascada las órdenes de extrusión/impresión/sellado y sus asignaciones en turnos.
    await tx.prepare('DELETE FROM production_orders WHERE id = ANY(?)').run(ids);
  }
  await tx.prepare('DELETE FROM production_item_plans WHERE id = ?').run(plan.id);

  return { item, processes, records, allocations };
}
