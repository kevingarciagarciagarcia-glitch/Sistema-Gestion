// Planificar producción · operaciones en la base del Modelo de Despacho por Máquina.
// Todas reciben una transacción (`tx` de db.beginTransaction) y bloquean la máquina con
// SELECT … FOR UPDATE, para que dos usuarios no muevan la misma cola a la vez.
//
// Invariantes (sección 4.1 de .claude/Planificacion.md):
//   queue_position = 0  ⇔ status = 'en_proceso'   (dentro de la máquina)
//   queue_position ≥ 1  ⇔ status = 'planificado'  (cola 1..n sin huecos)
//   pendiente / terminada → sin fila en machine_assignments

import { machineCode, machineType } from './machineSpecs.js';
import { AREA_BY_MACHINE_TYPE, PROCESS_BY_MACHINE_TYPE, advance, canAdvance, machineAcceptsProcess, moveInQueue, validReorder } from './dispatch.js';

export class DispatchError extends Error {}

// Encabezado de una máquina para los tableros (Por máquina y Por turno).
export function machineHeader(m) {
  const type = machineType(m.type);
  return {
    id: m.id, type: m.type, number: m.number, code: machineCode(m.type, m.number), name: m.name || '',
    typeLabel: type?.label || m.type, color: type?.color || '#334155', soft: type?.soft || '#f1f5f9',
    process: PROCESS_BY_MACHINE_TYPE[m.type] || null, area: AREA_BY_MACHINE_TYPE[m.type] || '',
    operational_status: m.operational_status || 'en_marcha'
  };
}
const fail = (message) => { throw new DispatchError(message); };

// Datos de una OP para las tarjetas del tablero y la ventana «Programar».
export const ORDER_SUMMARY_SELECT = `
  SELECT po.id AS production_order_id, po.process, po.status,
    COALESCE(eo.extrusion_code, io.impresion_code, se.sellado_code) AS code,
    so.id AS sales_order_id, soi.item_number, COALESCE(se.is_manual, 0) AS is_manual,
    CASE WHEN se.is_manual = 1 THEN se.manual_client ELSE so.client END AS client,
    CASE WHEN se.is_manual = 1 THEN se.manual_product ELSE soi.product END AS product,
    soi.width, soi.length, soi.thickness,
    COALESCE(eo.kg_to_produce, CASE WHEN se.is_manual = 1 THEN se.manual_total_kg END, soi.total_kg) AS kg,
    CASE WHEN se.is_manual = 1 THEN se.manual_quantity ELSE soi.quantity END AS quantity,
    so.delivery_date
  FROM production_orders po
  LEFT JOIN sales_order_items soi ON soi.id = po.sales_order_item_id
  LEFT JOIN sales_orders so ON so.id = soi.order_id
  LEFT JOIN extrusion_orders eo ON eo.production_order_id = po.id
  LEFT JOIN impresion_orders io ON io.production_order_id = po.id
  LEFT JOIN sellado_orders se ON se.production_order_id = po.id
`;

export function orderCard(row) {
  const measure = row.width != null || row.length != null
    ? `${row.width ?? '—'}x${row.length ?? '—'}${row.thickness != null ? ` · ${row.thickness}` : ''}`
    : null;
  return {
    production_order_id: row.production_order_id,
    code: row.code || `OP ${row.production_order_id}`,
    process: row.process,
    status: row.status,
    order: row.is_manual ? 'Sellado manual' : row.sales_order_id ? `Pedido #${row.sales_order_id} · Ítem ${row.item_number}` : '—',
    client: row.client || '',
    product: row.product || '',
    measure,
    kg: row.kg != null ? Number(row.kg) : null,
    quantity: row.quantity != null ? Number(row.quantity) : null,
    delivery_date: row.delivery_date || null,
    position: row.queue_position ?? null,
    started_at: row.started_at || null
  };
}

export async function lockMachine(tx, machineId) {
  const machine = await tx.prepare('SELECT * FROM machines WHERE id = ? FOR UPDATE').get(machineId);
  if (!machine) fail('No se encontró la máquina');
  return machine;
}

async function assignments(tx, machineId) {
  return tx.prepare(`
    SELECT * FROM machine_assignments WHERE machine_id = ? ORDER BY queue_position
  `).all(machineId);
}

// Reescribe la máquina: activa (posición 0) y cola 1..n; actualiza los estados de las OP.
async function writeMachine(tx, machine, activeId, queueIds) {
  const rows = await assignments(tx, machine.id);
  const known = new Set(rows.map((r) => r.production_order_id));
  const wanted = [activeId, ...queueIds].filter(Boolean);
  // Las filas que ya no están se borran (las saca quien llama).
  for (const r of rows) if (!wanted.includes(r.production_order_id)) {
    await tx.prepare('DELETE FROM machine_assignments WHERE id = ?').run(r.id);
  }
  // La restricción única (máquina, posición) es diferida: se escriben las posiciones finales
  // y se comprueba al confirmar la transacción.
  if (activeId) {
    if (!known.has(activeId)) fail('La OP no está en esta máquina');
    await tx.prepare(`
      UPDATE machine_assignments SET queue_position = 0, started_at = COALESCE(started_at, now()) WHERE production_order_id = ?
    `).run(activeId);
    await tx.prepare(`UPDATE production_orders SET status = 'en_proceso' WHERE id = ?`).run(activeId);
  }
  for (const [index, id] of queueIds.entries()) {
    await tx.prepare('UPDATE machine_assignments SET queue_position = ?, started_at = NULL WHERE production_order_id = ?').run(index + 1, id);
    await tx.prepare(`UPDATE production_orders SET status = 'planificado' WHERE id = ?`).run(id);
  }
}

// Si la máquina está libre y puede avanzar, la primera de la cola entra. Devuelve el id que entró o null.
export async function promoteIfFree(tx, machine) {
  const rows = await assignments(tx, machine.id);
  const active = rows.find((r) => r.queue_position === 0);
  const queue = rows.filter((r) => r.queue_position > 0).map((r) => r.production_order_id);
  if (active) {
    await writeMachine(tx, machine, active.production_order_id, queue);
    return null;
  }
  const next = advance(queue, machine.operational_status);
  await writeMachine(tx, machine, next.active, next.queue);
  return next.active;
}

// Por turno: al salir una OP de la máquina (quitar, completar o reasignar) se borran sus
// asignaciones en turnos todavía «abierto»; lo de turnos en curso o cerrados se conserva.
export async function clearOpenAllocations(tx, productionOrderId) {
  const rows = await tx.prepare(`
    DELETE FROM shift_allocations sa USING shift_slots ss
    WHERE sa.shift_slot_id = ss.id AND ss.status = 'abierto' AND sa.production_order_id = ?
    RETURNING sa.shift_slot_id
  `).all(productionOrderId);
  await compactSlots(tx, [...new Set(rows.map((r) => r.shift_slot_id))]);
  return rows.length;
}

// Secuencias 1..n sin huecos dentro de cada turno de máquina.
export async function compactSlots(tx, slotIds) {
  if (!slotIds.length) return;
  await tx.prepare(`
    UPDATE shift_allocations sa SET sequence = r.rn
    FROM (SELECT id, row_number() OVER (PARTITION BY shift_slot_id ORDER BY sequence, id) AS rn
          FROM shift_allocations WHERE shift_slot_id = ANY(?)) r
    WHERE sa.id = r.id AND sa.sequence <> r.rn
  `).run(slotIds);
}

async function lockOrders(tx, ids) {
  if (ids.length === 0) return [];
  return tx.prepare(`
    SELECT po.id, po.process, po.status, ma.machine_id
    FROM production_orders po
    LEFT JOIN machine_assignments ma ON ma.production_order_id = po.id
    WHERE po.id = ANY(?) FOR UPDATE OF po
  `).all(ids);
}

// Programar: agrega OP pendientes al final de la cola (en el orden recibido).
export async function scheduleOrders(tx, machineId, ids, userId) {
  const machine = await lockMachine(tx, machineId);
  if (!PROCESS_BY_MACHINE_TYPE[machine.type]) fail('Este tipo de máquina todavía no tiene órdenes de producción');
  if (ids.length === 0) fail('Selecciona al menos una orden');
  const orders = await lockOrders(tx, ids);
  for (const id of ids) {
    const o = orders.find((x) => x.id === id);
    if (!o) fail(`La orden ${id} ya no existe`);
    if (!machineAcceptsProcess(machine.type, o.process)) fail('Una de las órdenes no corresponde al proceso de esta máquina');
    if (o.machine_id || o.status !== 'pendiente') fail('Una de las órdenes ya fue programada o cambió de estado. Actualiza la lista.');
  }
  const rows = await assignments(tx, machine.id);
  let last = rows.reduce((max, r) => Math.max(max, r.queue_position), 0);
  for (const id of ids) {
    last += 1;
    await tx.prepare(`
      INSERT INTO machine_assignments (machine_id, production_order_id, queue_position, assigned_by) VALUES (?, ?, ?, ?)
    `).run(machine.id, id, last, userId);
  }
  const entered = await promoteIfFree(tx, machine);
  return { machine, entered };
}

// Completar la OP activa: pasa a «terminada», queda en el historial y la cola avanza.
export async function completeActive(tx, machineId, userId) {
  const machine = await lockMachine(tx, machineId);
  const rows = await assignments(tx, machine.id);
  const active = rows.find((r) => r.queue_position === 0);
  if (!active) fail('La máquina no tiene una orden en ejecución');
  await finishAssignment(tx, active, userId);
  const entered = await promoteIfFree(tx, machine);
  return { machine, finished: active.production_order_id, entered };
}

async function finishAssignment(tx, assignment, userId) {
  await tx.prepare(`
    INSERT INTO machine_order_history (machine_id, production_order_id, started_at, finished_by) VALUES (?, ?, ?, ?)
  `).run(assignment.machine_id, assignment.production_order_id, assignment.started_at, userId || null);
  await tx.prepare('DELETE FROM machine_assignments WHERE id = ?').run(assignment.id);
  await tx.prepare(`UPDATE production_orders SET status = 'terminada' WHERE id = ?`).run(assignment.production_order_id);
  await clearOpenAllocations(tx, assignment.production_order_id);
}

// Reordenar la cola completa, o mover una OP a una posición (priorizar = posición 1).
export async function reorderQueue(tx, machineId, { orden, productionOrderId, position }) {
  const machine = await lockMachine(tx, machineId);
  const rows = await assignments(tx, machine.id);
  const active = rows.find((r) => r.queue_position === 0)?.production_order_id || null;
  const queue = rows.filter((r) => r.queue_position > 0).map((r) => r.production_order_id);
  let next;
  if (orden) {
    if (!validReorder(queue, orden)) fail('La cola cambió mientras la ordenabas. Actualiza la vista.');
    next = orden;
  } else {
    if (!queue.includes(productionOrderId)) fail('La orden no está en la cola de esta máquina');
    next = moveInQueue(queue, productionOrderId, position);
  }
  await writeMachine(tx, machine, active, next);
  return { machine };
}

// Quitar de la máquina (cola o activa): la OP vuelve a «pendiente» (o al estado indicado).
export async function removeOrder(tx, productionOrderId, newStatus = 'pendiente', userId = null) {
  const assignment = await tx.prepare('SELECT * FROM machine_assignments WHERE production_order_id = ?').get(productionOrderId);
  if (!assignment) return null;
  const machine = await lockMachine(tx, assignment.machine_id);
  if (newStatus === 'terminada') {
    await finishAssignment(tx, assignment, userId);
  } else {
    await tx.prepare('DELETE FROM machine_assignments WHERE id = ?').run(assignment.id);
    await tx.prepare('UPDATE production_orders SET status = ? WHERE id = ?').run(newStatus, productionOrderId);
    await clearOpenAllocations(tx, productionOrderId);
  }
  const entered = await promoteIfFree(tx, machine);
  return { machine, entered };
}

// Reasignar a otra máquina del mismo tipo (al final o en una posición). Entra como «planificado».
export async function reassignOrder(tx, productionOrderId, targetMachineId, position, userId) {
  const assignment = await tx.prepare('SELECT * FROM machine_assignments WHERE production_order_id = ?').get(productionOrderId);
  if (!assignment) fail('La orden no está programada en ninguna máquina');
  if (assignment.machine_id === targetMachineId) fail('La orden ya está en esa máquina');
  // Bloqueo en orden de id para evitar bloqueos cruzados.
  const [first, second] = [assignment.machine_id, targetMachineId].sort((a, b) => a - b);
  const a = await lockMachine(tx, first);
  const b = await lockMachine(tx, second);
  const origin = a.id === assignment.machine_id ? a : b;
  const target = a.id === targetMachineId ? a : b;
  if (origin.type !== target.type) fail('Solo se puede reasignar entre máquinas del mismo tipo');

  await tx.prepare('DELETE FROM machine_assignments WHERE id = ?').run(assignment.id);
  await tx.prepare(`UPDATE production_orders SET status = 'planificado' WHERE id = ?`).run(productionOrderId);
  await clearOpenAllocations(tx, productionOrderId);
  await promoteIfFree(tx, origin);

  const rows = await assignments(tx, target.id);
  const queue = rows.filter((r) => r.queue_position > 0).map((r) => r.production_order_id);
  const last = rows.reduce((max, r) => Math.max(max, r.queue_position), 0);
  await tx.prepare(`
    INSERT INTO machine_assignments (machine_id, production_order_id, queue_position, assigned_by) VALUES (?, ?, ?, ?)
  `).run(target.id, productionOrderId, last + 1, userId);
  const active = rows.find((r) => r.queue_position === 0)?.production_order_id || null;
  const next = position ? moveInQueue(queue, productionOrderId, position) : [...queue, productionOrderId];
  await writeMachine(tx, target, active, next);
  await promoteIfFree(tx, target);
  return { origin, target };
}

// Estado operativo: Detenida / Mantenimiento frenan la cola; al reanudar entra la posición 1.
export async function setOperationalStatus(tx, machineId, status) {
  const machine = await lockMachine(tx, machineId);
  await tx.prepare('UPDATE machines SET operational_status = ?, updated_at = now() WHERE id = ?').run(status, machine.id);
  machine.operational_status = status;
  const entered = canAdvance(status) ? await promoteIfFree(tx, machine) : null;
  return { machine, entered };
}

// Cambio de estado hecho a mano en la ficha de la OP (coherente con el tablero).
export async function applyManualStatus(tx, productionOrderId, status, userId) {
  const current = await tx.prepare('SELECT status FROM production_orders WHERE id = ? FOR UPDATE').get(productionOrderId);
  if (!current || current.status === status) return;
  const assignment = await tx.prepare('SELECT 1 FROM machine_assignments WHERE production_order_id = ?').get(productionOrderId);
  if (assignment && (status === 'terminada' || status === 'pendiente')) {
    await removeOrder(tx, productionOrderId, status, userId);
    return;
  }
  await tx.prepare('UPDATE production_orders SET status = ? WHERE id = ?').run(status, productionOrderId);
}

// RP: antes de borrar las OP de un ítem, se sacan de las colas (las máquinas se compactan).
export async function detachItemOrders(tx, salesOrderItemId) {
  const rows = await tx.prepare(`
    SELECT ma.production_order_id FROM machine_assignments ma
    JOIN production_orders po ON po.id = ma.production_order_id
    WHERE po.sales_order_item_id = ?
  `).all(salesOrderItemId);
  for (const r of rows) await removeOrder(tx, r.production_order_id, 'pendiente');
  return rows.length;
}

// Máquina y posición de cada OP (para las listas de Extrusión / Impresión / Sellado, etc.).
export async function slotsByOrder(executor, productionOrderIds) {
  if (!productionOrderIds.length) return {};
  const rows = await executor.prepare(`
    SELECT ma.production_order_id, ma.queue_position, m.type, m.number
    FROM machine_assignments ma JOIN machines m ON m.id = ma.machine_id
    WHERE ma.production_order_id = ANY(?)
  `).all(productionOrderIds);
  return Object.fromEntries(rows.map((r) => [r.production_order_id, { machine: machineCode(r.type, r.number), position: r.queue_position }]));
}
