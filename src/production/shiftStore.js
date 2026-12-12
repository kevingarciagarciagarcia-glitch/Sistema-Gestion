// Planificar producción › Por turno: operaciones en la base.
// Todas reciben una transacción y bloquean la máquina (FOR UPDATE) igual que el tablero por máquina.
//
// Invariantes (.claude/PlanificacionT.md, 4.1):
//   - Una OP asignada a un turno abierto o en curso está en la cola de esa misma máquina.
//   - Σ cantidad planificada de una OP (lo producido en turnos cerrados) ≤ cantidad de la OP.
//   - Secuencias 1..n seguidas en cada turno; un turno cerrado no cambia.

import { machineCode } from './machineSpecs.js';
import { AREA_LABELS, worksInArea } from '../jobPositions.js';
import { PROCESS_BY_MACHINE_TYPE, canAdvance, machineAcceptsProcess } from './dispatch.js';
import {
  DispatchError, assertEnabled, compactSlots, completeActive, lockMachine, orderGates, promoteIfFree, removeOrder, reassignOrder,
  reorderQueue, scheduleOrders
} from './dispatchStore.js';
import {
  UNIT_BY_PROCESS, addDays, dayNumber, distribute, shiftDuration, estimateMinutes, isDate, mergeParams, plantNow, productionRate,
  queueOrderFromShifts, setupMinutes, shiftCapacity, shiftOccurrences, slotShortLabel, slotWindow, worksOn
} from './shiftPlan.js';

const fail = (message) => { throw new DispatchError(message); };
const round2 = (n) => Math.round(Number(n) * 100) / 100;
const EPS = 0.005;

export async function getParams(executor) {
  const row = await executor.prepare('SELECT shift_params FROM production_settings WHERE id = 1').get();
  return mergeParams(row?.shift_params || {});
}

export async function getShifts(executor, { activeOnly = false } = {}) {
  const rows = await executor.prepare(`
    SELECT * FROM production_shifts ${activeOnly ? 'WHERE active' : ''} ORDER BY sort_order, start_time, id
  `).all();
  return rows.map((s) => ({ ...s, weekdays: (s.weekdays || []).map(Number), capacity: shiftCapacity(s) }));
}

// Cantidad total, lo ya repartido y lo producido de cada OP, con los datos para estimar.
export async function orderQuantities(executor, ids) {
  if (!ids.length) return {};
  const rows = await executor.prepare(`
    SELECT po.id, po.process, po.status,
      COALESCE(eo.extrusion_code, io.impresion_code, se.sellado_code) AS code,
      CASE po.process
        WHEN 'extrusion' THEN eo.kg_to_produce
        WHEN 'impresion' THEN COALESCE(ieo.kg_to_produce, soi.total_kg)
        ELSE CASE WHEN se.is_manual = 1 THEN se.manual_quantity ELSE soi.quantity END
      END AS total,
      COALESCE(ieo.roll_width, eo.roll_width) AS width,
      COALESCE(ieo.fuelle_lateral, eo.fuelle_lateral, 0) AS lateral,
      COALESCE(ieo.thickness, eo.thickness, soi.thickness) AS thickness,
      COALESCE((SELECT SUM(CASE WHEN ss.status = 'cerrado' THEN COALESCE(sa.produced_qty, 0) ELSE sa.planned_qty END)
                FROM shift_allocations sa JOIN shift_slots ss ON ss.id = sa.shift_slot_id
                WHERE sa.production_order_id = po.id), 0) AS allocated,
      COALESCE((SELECT SUM(sa.produced_qty) FROM shift_allocations sa WHERE sa.production_order_id = po.id), 0) AS produced,
      (SELECT COUNT(*) FROM shift_allocations sa WHERE sa.production_order_id = po.id)::int AS n_alloc
    FROM production_orders po
    LEFT JOIN sales_order_items soi ON soi.id = po.sales_order_item_id
    LEFT JOIN extrusion_orders eo ON eo.production_order_id = po.id
    LEFT JOIN impresion_orders io ON io.production_order_id = po.id
    LEFT JOIN extrusion_orders ieo ON ieo.id = io.extrusion_order_id
    LEFT JOIN sellado_orders se ON se.production_order_id = po.id
    WHERE po.id = ANY(?)
  `).all(ids);
  return Object.fromEntries(rows.map((r) => {
    const total = r.total != null ? Number(r.total) : 0;
    const allocated = Number(r.allocated) || 0;
    return [r.id, {
      id: r.id, process: r.process, status: r.status, code: r.code || `OP ${r.id}`,
      unit: UNIT_BY_PROCESS[r.process] || 'kg',
      total, allocated, produced: Number(r.produced) || 0,
      remaining: Math.max(0, round2(total - allocated)),
      started: r.n_alloc > 0 || Number(r.produced) > 0 || r.status === 'en_proceso',
      width: r.width, lateral: r.lateral, thickness: r.thickness
    }];
  }));
}

async function getShift(executor, shiftId) {
  const shift = await executor.prepare('SELECT * FROM production_shifts WHERE id = ?').get(shiftId);
  if (!shift) fail('No se encontró el turno');
  shift.weekdays = (shift.weekdays || []).map(Number);
  return shift;
}

// Siempre se bloquea primero la máquina y después el turno (mismo orden en todas las operaciones).
async function lockSlot(tx, slotId) {
  const peek = await tx.prepare('SELECT machine_id FROM shift_slots WHERE id = ?').get(slotId);
  if (!peek) fail('No se encontró el turno de la máquina');
  const machine = await lockMachine(tx, peek.machine_id);
  const slot = await tx.prepare('SELECT * FROM shift_slots WHERE id = ? FOR UPDATE').get(slotId);
  slot.work_date = dateText(slot.work_date);
  return { slot, machine };
}

// pg devuelve DATE como Date a medianoche local: se normaliza a 'YYYY-MM-DD'.
export function dateText(value) {
  if (!value) return null;
  if (typeof value === 'string') return value.slice(0, 10);
  const d = value;
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// Turno de máquina (máquina + turno + fecha); se crea si no existe.
async function ensureSlot(tx, machineId, shiftId, date) {
  if (!isDate(date)) fail('Fecha no válida');
  await tx.prepare(`
    INSERT INTO shift_slots (machine_id, shift_id, work_date) VALUES (?, ?, ?::date)
    ON CONFLICT (machine_id, shift_id, work_date) DO NOTHING
  `).run(machineId, shiftId, date);
  const slot = await tx.prepare('SELECT * FROM shift_slots WHERE machine_id = ? AND shift_id = ? AND work_date = ?::date FOR UPDATE').get(machineId, shiftId, date);
  slot.work_date = dateText(slot.work_date);
  return slot;
}

// Se puede planificar: no cerrado y el turno todavía no terminó.
function assertPlannable(slot, shift, nowMs) {
  if (slot.status === 'cerrado') fail('El turno está cerrado; reábrelo para cambiarlo.');
  if (slotWindow(shift, slot.work_date).end <= plantNow(nowMs)) fail('Ese turno ya terminó: solo se puede cerrar, no planificar.');
}

function assertShiftWorks(shift, date) {
  if (!shift.active) fail(`El turno «${shift.name}» está inactivo.`);
  if (!worksOn(shift, date)) fail(`El turno «${shift.name}» no trabaja ese día.`);
}

async function slotAllocations(tx, slotId) {
  return tx.prepare('SELECT * FROM shift_allocations WHERE shift_slot_id = ? ORDER BY sequence').all(slotId);
}

// Agrega (o suma a la existente) una parte de la OP al turno. atStart = la pone primera.
async function addAllocation(tx, slot, info, qty, minutes, manual, userId, { atStart = false } = {}) {
  const existing = await tx.prepare('SELECT * FROM shift_allocations WHERE shift_slot_id = ? AND production_order_id = ?').get(slot.id, info.id);
  if (existing) {
    await tx.prepare(`
      UPDATE shift_allocations SET planned_qty = planned_qty + ?, planned_minutes = planned_minutes + ?, minutes_manual = minutes_manual OR ? WHERE id = ?
    `).run(round2(qty), minutes, manual, existing.id);
    if (atStart) await placeAt(tx, slot.id, existing.id, 1);
    return existing.id;
  }
  const rows = await slotAllocations(tx, slot.id);
  const row = await tx.prepare(`
    INSERT INTO shift_allocations (shift_slot_id, production_order_id, sequence, planned_qty, unit, planned_minutes, minutes_manual, assigned_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id
  `).get(slot.id, info.id, rows.length + 1, round2(qty), info.unit, minutes, manual, userId || null);
  if (atStart) await placeAt(tx, slot.id, row.id, 1);
  return row.id;
}

async function placeAt(tx, slotId, allocationId, position) {
  const ids = (await slotAllocations(tx, slotId)).map((r) => r.id).filter((id) => id !== allocationId);
  const index = Math.min(Math.max(1, Math.floor(Number(position) || 1)), ids.length + 1) - 1;
  ids.splice(index, 0, allocationId);
  for (const [i, id] of ids.entries()) await tx.prepare('UPDATE shift_allocations SET sequence = ? WHERE id = ?').run(i + 1, id);
}

// La cola de la máquina sigue el orden de los turnos (las OP con turno más temprano suben).
export async function syncQueueWithShifts(tx, machine) {
  const rows = await tx.prepare('SELECT production_order_id, queue_position FROM machine_assignments WHERE machine_id = ? ORDER BY queue_position').all(machine.id);
  const queue = rows.filter((r) => r.queue_position > 0).map((r) => r.production_order_id);
  if (queue.length < 2) return;
  const allocs = await tx.prepare(`
    SELECT sa.production_order_id, sa.sequence, ss.work_date, ps.start_time, ps.end_time
    FROM shift_allocations sa JOIN shift_slots ss ON ss.id = sa.shift_slot_id JOIN production_shifts ps ON ps.id = ss.shift_id
    WHERE ss.machine_id = ? AND ss.status <> 'cerrado' AND sa.production_order_id = ANY(?)
  `).all(machine.id, queue);
  const first = {};
  for (const a of allocs) {
    const start = slotWindow(a, dateText(a.work_date)).start;
    const cur = first[a.production_order_id];
    if (!cur || start < cur[0] || (start === cur[0] && a.sequence < cur[1])) first[a.production_order_id] = [start, a.sequence];
  }
  const next = queueOrderFromShifts(queue, first);
  if (next.some((id, i) => id !== queue[i])) await reorderQueue(tx, machine.id, { orden: next });
}

async function machineQueueIds(tx, machineId) {
  const rows = await tx.prepare('SELECT production_order_id, queue_position FROM machine_assignments WHERE machine_id = ? ORDER BY queue_position').all(machineId);
  return rows;
}

// ---------------------------------------------------------------- Asignar

// items: [{ production_order_id, qty, minutes? }]. Las OP pendientes del proceso se programan
// antes en la cola de la máquina (pasan a «planificado»).
export async function assignToSlot(tx, { machineId, shiftId, date, items, userId, nowMs = Date.now() }) {
  const machine = await lockMachine(tx, machineId);
  if (!PROCESS_BY_MACHINE_TYPE[machine.type]) fail('Este tipo de máquina todavía no tiene órdenes de producción');
  if (!Array.isArray(items) || !items.length) fail('Selecciona al menos una orden');
  const shift = await getShift(tx, shiftId);
  assertShiftWorks(shift, date);
  const ids = [...new Set(items.map((i) => Number(i.production_order_id)).filter((n) => Number.isInteger(n) && n > 0))];
  if (ids.length !== items.length) fail('Hay órdenes repetidas o no válidas');
  await assertEnabled(tx, ids, 'asignar a un turno');

  const assigned = await machineQueueIds(tx, machine.id);
  const inMachine = new Set(assigned.map((r) => r.production_order_id));
  const toSchedule = ids.filter((id) => !inMachine.has(id));
  if (toSchedule.length) await scheduleOrders(tx, machine.id, toSchedule, userId);

  const slot = await ensureSlot(tx, machine.id, shift.id, date);
  assertPlannable(slot, shift, nowMs);
  const params = await getParams(tx);
  const setup = setupMinutes(machine.type, params);
  const infos = await orderQuantities(tx, ids);
  for (const item of items) {
    const info = infos[Number(item.production_order_id)];
    if (!info) fail('Una de las órdenes ya no existe');
    if (!machineAcceptsProcess(machine.type, info.process)) fail(`${info.code} no corresponde al proceso de esta máquina`);
    const qty = round2(item.qty);
    if (!(qty > 0)) fail(`Indica la cantidad de ${info.code}`);
    if (qty > info.remaining + EPS) fail(`${info.code}: solo quedan ${info.remaining} ${info.unit} sin turno`);
    const manual = item.minutes !== undefined && item.minutes !== null && item.minutes !== '';
    let minutes;
    if (manual) {
      minutes = Math.round(Number(item.minutes));
      if (!Number.isFinite(minutes) || minutes < 1) fail(`Los minutos de ${info.code} deben ser mayores que cero`);
    } else {
      minutes = estimateMinutes(qty, productionRate(machine, info, params), info.started ? 0 : setup);
      if (minutes === null) fail(`${info.code}: la máquina no tiene capacidad configurada o faltan datos; indica los minutos a mano.`);
    }
    await addAllocation(tx, slot, info, qty, minutes, manual, userId);
    info.started = true;
    info.remaining = round2(info.remaining - qty);
  }
  await syncQueueWithShifts(tx, machine);
  return { machine, shift, slot, scheduled: toSchedule.length };
}

// ---------------------------------------------------------------- Mover / ordenar / quitar

export async function moveAllocation(tx, { allocationId, machineId, shiftId, date, qty, position, userId, nowMs = Date.now() }) {
  const alloc = await tx.prepare('SELECT * FROM shift_allocations WHERE id = ?').get(allocationId);
  if (!alloc) fail('No se encontró la asignación');
  const peek = await tx.prepare('SELECT machine_id FROM shift_slots WHERE id = ?').get(alloc.shift_slot_id);
  const targetId = Number(machineId) || 0;
  // Dos máquinas: se bloquean en orden de id.
  for (const id of [...new Set([peek.machine_id, targetId])].sort((a, b) => a - b)) await lockMachine(tx, id);
  const { slot: source, machine: sourceMachine } = await lockSlot(tx, alloc.shift_slot_id);
  if (source.status === 'cerrado') fail('El turno de origen está cerrado');
  const targetMachine = targetId === sourceMachine.id ? sourceMachine : await lockMachine(tx, targetId);
  if (targetMachine.type !== sourceMachine.type) fail('Solo se puede mover entre máquinas del mismo tipo');
  const shift = await getShift(tx, shiftId);
  assertShiftWorks(shift, date);
  const moveQty = qty === undefined || qty === null || qty === '' ? Number(alloc.planned_qty) : round2(qty);
  if (!(moveQty > 0) || moveQty > Number(alloc.planned_qty) + EPS) fail('Cantidad a mover no válida');
  const params = await getParams(tx);
  const crossMachine = targetMachine.id !== sourceMachine.id;

  if (crossMachine) {
    // Reasignar la OP: sus asignaciones abiertas en la máquina de origen pasan a «Sin turno».
    await reassignOrder(tx, alloc.production_order_id, targetMachine.id, null, userId);
  } else {
    const whole = moveQty >= Number(alloc.planned_qty) - EPS;
    if (whole) {
      await tx.prepare('DELETE FROM shift_allocations WHERE id = ?').run(alloc.id);
    } else {
      const rest = round2(Number(alloc.planned_qty) - moveQty);
      const restMinutes = Math.max(1, Math.round(alloc.planned_minutes * (rest / Number(alloc.planned_qty))));
      await tx.prepare('UPDATE shift_allocations SET planned_qty = ?, planned_minutes = ? WHERE id = ?').run(rest, restMinutes, alloc.id);
    }
    await compactSlots(tx, [source.id]);
  }

  const target = await ensureSlot(tx, targetMachine.id, shift.id, date);
  assertPlannable(target, shift, nowMs);
  const info = (await orderQuantities(tx, [alloc.production_order_id]))[alloc.production_order_id];
  const amount = Math.min(moveQty, info.remaining);
  if (amount <= 0) fail('No queda cantidad por mover');
  let minutes;
  if (!crossMachine && alloc.minutes_manual) {
    minutes = Math.max(1, Math.round(alloc.planned_minutes * (amount / Number(alloc.planned_qty))));
  } else {
    minutes = estimateMinutes(amount, productionRate(targetMachine, info, params), 0)
      ?? Math.max(1, Math.round(alloc.planned_minutes * (amount / Number(alloc.planned_qty))));
  }
  const newId = await addAllocation(tx, target, info, amount, minutes, alloc.minutes_manual, userId);
  if (position) await placeAt(tx, target.id, newId, position);
  await syncQueueWithShifts(tx, targetMachine);
  return { machine: targetMachine, origin: sourceMachine, code: info.code, crossMachine };
}

export async function reorderSlot(tx, slotId, orden) {
  const { slot, machine } = await lockSlot(tx, slotId);
  if (slot.status === 'cerrado') fail('El turno está cerrado');
  const rows = await slotAllocations(tx, slot.id);
  const ids = rows.map((r) => r.id);
  if (orden.length !== ids.length || !orden.every((id) => ids.includes(id))) fail('El turno cambió mientras lo ordenabas. Actualiza la vista.');
  for (const [i, id] of orden.entries()) await tx.prepare('UPDATE shift_allocations SET sequence = ? WHERE id = ?').run(i + 1, id);
  await syncQueueWithShifts(tx, machine);
  return { machine, slot };
}

export async function removeAllocation(tx, allocationId) {
  const alloc = await tx.prepare('SELECT * FROM shift_allocations WHERE id = ?').get(allocationId);
  if (!alloc) fail('No se encontró la asignación');
  const { slot, machine } = await lockSlot(tx, alloc.shift_slot_id);
  if (slot.status === 'cerrado') fail('El turno está cerrado');
  await tx.prepare('DELETE FROM shift_allocations WHERE id = ?').run(alloc.id);
  await compactSlots(tx, [slot.id]);
  const info = (await orderQuantities(tx, [alloc.production_order_id]))[alloc.production_order_id];
  return { machine, code: info?.code || `OP ${alloc.production_order_id}` };
}

// ---------------------------------------------------------------- Distribuir

// Reparte la cola de la máquina (activa + 1..n) en los turnos abiertos del rango.
export async function distributeMachine(tx, { machineId, from, to, replace, userId, nowMs = Date.now() }) {
  const machine = await lockMachine(tx, machineId);
  if (machine.operational_status === 'mantenimiento') fail(`${machineCode(machine.type, machine.number)} está en mantenimiento: sus turnos no tienen capacidad.`);
  if (!isDate(from) || !isDate(to) || dayNumber(to) < dayNumber(from)) fail('Rango de fechas no válido');
  const days = dayNumber(to) - dayNumber(from) + 1;
  if (days > 31) fail('El rango máximo es de 31 días');
  const now = plantNow(nowMs);
  const shifts = await getShifts(tx, { activeOnly: true });
  const byId = Object.fromEntries(shifts.map((s) => [s.id, s]));
  const occurrences = shiftOccurrences(shifts, from, days).filter((o) => o.end > now);

  if (replace) {
    const removed = await tx.prepare(`
      DELETE FROM shift_allocations sa USING shift_slots ss
      WHERE sa.shift_slot_id = ss.id AND ss.machine_id = ? AND ss.status = 'abierto' AND ss.work_date BETWEEN ?::date AND ?::date
      RETURNING sa.shift_slot_id
    `).all(machine.id, from, to);
    await compactSlots(tx, [...new Set(removed.map((r) => r.shift_slot_id))]);
  }

  const existing = await tx.prepare(`
    SELECT ss.id, ss.shift_id, ss.work_date, ss.status, COALESCE(SUM(sa.planned_minutes), 0)::int AS load
    FROM shift_slots ss LEFT JOIN shift_allocations sa ON sa.shift_slot_id = ss.id
    WHERE ss.machine_id = ? AND ss.work_date BETWEEN ?::date AND ?::date
    GROUP BY ss.id
  `).all(machine.id, from, to);
  const bySlotKey = Object.fromEntries(existing.map((s) => [`${s.shift_id}|${dateText(s.work_date)}`, s]));
  const slots = occurrences.map((o) => {
    const key = `${o.shift_id}|${o.date}`;
    const s = bySlotKey[key];
    let free = s?.status === 'cerrado' ? 0 : o.capacity - (s?.load || 0);
    if (o.start < now) free = Math.min(free, o.end - now); // turno en curso: solo lo que queda
    return { key, free };
  });

  const rows = await machineQueueIds(tx, machine.id);
  // Las OP apagadas (su proceso anterior no avanzó lo suficiente) no se reparten en turnos.
  const queued = rows.map((r) => r.production_order_id);
  const gates = await orderGates(tx, queued);
  const ids = queued.filter((id) => gates[id]?.enabled !== false);
  const infos = await orderQuantities(tx, ids);
  const params = await getParams(tx);
  const setup = setupMinutes(machine.type, params);
  const orders = ids.map((id) => {
    const info = infos[id];
    const rate = productionRate(machine, info, params);
    return { id, remaining: info.remaining, perMinute: rate.perMinute, started: info.started };
  });
  const { allocations, leftovers } = distribute(orders, slots, setup);
  for (const a of allocations) {
    const [shiftId, date] = a.key.split('|');
    const slot = await ensureSlot(tx, machine.id, Number(shiftId), date);
    if (slot.status === 'cerrado') continue;
    await addAllocation(tx, slot, infos[a.id], a.qty, a.minutes, false, userId);
  }
  await syncQueueWithShifts(tx, machine);
  return {
    machine,
    count: allocations.length,
    leftovers: leftovers.map((l) => ({ ...l, code: infos[l.id]?.code, unit: infos[l.id]?.unit })),
    shiftsUsed: new Set(allocations.map((a) => a.key)).size,
    locked: queued.filter((id) => gates[id]?.enabled === false).map((id) => gates[id].code),
    byId
  };
}

// ---------------------------------------------------------------- Personal

export async function setCrew(tx, { machineId, shiftId, date, operatorId, helperId }) {
  const machine = await lockMachine(tx, machineId);
  const shift = await getShift(tx, shiftId);
  assertShiftWorks(shift, date);
  const op = Number(operatorId) || null;
  const helper = Number(helperId) || null;
  if (!op) fail('El operador es obligatorio');
  if (helper && helper === op) fail('El ayudante debe ser una persona distinta del operador');
  const people = await tx.prepare(`
    SELECT p.id, p.name FROM people p JOIN person_roles r ON r.person_id = p.id AND r.role = 'empleado' WHERE p.id = ANY(?)
  `).all([op, helper].filter(Boolean));
  if (!people.some((p) => p.id === op)) fail('El operador debe ser una persona con rol Empleado');
  if (helper && !people.some((p) => p.id === helper)) fail('El ayudante debe ser una persona con rol Empleado');
  const slot = await ensureSlot(tx, machine.id, shift.id, date);
  if (slot.status === 'cerrado') fail('El turno está cerrado');
  // Operador y ayudante deben tener un cargo del área de la máquina (si ya estaban asignados se respetan).
  if (op !== Number(slot.operator_id) && !(await worksInArea(tx, op, machine.type))) {
    fail(`El operador debe tener un cargo del área ${AREA_LABELS[machine.type] || machine.type}. Asígnaselo en Personas.`);
  }
  // El ayudante también debe ser del área (si ya estaba asignado se respeta).
  if (helper && helper !== Number(slot.helper_id) && !(await worksInArea(tx, helper, machine.type))) {
    fail(`El ayudante debe tener un cargo del área ${AREA_LABELS[machine.type] || machine.type}. Asígnaselo en Personas.`);
  }
  const busy = await tx.prepare(`
    SELECT ss.machine_id, m.type, m.number, p.name FROM shift_slots ss
    JOIN machines m ON m.id = ss.machine_id
    JOIN people p ON p.id = ANY(ARRAY[ss.operator_id, ss.helper_id])
    WHERE ss.shift_id = ? AND ss.work_date = ?::date AND ss.machine_id <> ? AND p.id = ANY(?)
    LIMIT 1
  `).get(shift.id, date, machine.id, [op, helper].filter(Boolean));
  if (busy) fail(`${busy.name} ya está en ${machineCode(busy.type, busy.number)} en ese turno.`);
  await tx.prepare('UPDATE shift_slots SET operator_id = ?, helper_id = ? WHERE id = ?').run(op, helper, slot.id);
  return { machine, shift, slot, operator: people.find((p) => p.id === op), helper: people.find((p) => p.id === helper) || null };
}

// ---------------------------------------------------------------- Iniciar / cerrar / reabrir

// Al llegar la hora de inicio, los turnos con operador pasan solos a «en curso».
export async function autoStartSlots(executor) {
  await executor.prepare(`
    UPDATE shift_slots ss SET status = 'en_curso', started_at = COALESCE(ss.started_at, now())
    FROM production_shifts ps
    WHERE ps.id = ss.shift_id AND ss.status = 'abierto' AND ss.operator_id IS NOT NULL
      AND (ss.work_date + ps.start_time::time) <= (now() AT TIME ZONE 'America/Guayaquil')
  `).run();
}

export async function startSlot(tx, slotId, userId, nowMs = Date.now()) {
  const { slot, machine } = await lockSlot(tx, slotId);
  if (slot.status !== 'abierto') fail('El turno ya está iniciado o cerrado');
  if (!slot.operator_id) fail('Asigna el operador antes de iniciar el turno');
  const shift = await getShift(tx, slot.shift_id);
  const w = slotWindow(shift, slot.work_date);
  const now = plantNow(nowMs);
  if (now < w.start - 120) fail('Solo se puede iniciar desde 2 horas antes de la hora de inicio.');
  if (now >= w.end) fail('Ese turno ya terminó; ciérralo directamente.');
  await tx.prepare(`UPDATE shift_slots SET status = 'en_curso', started_at = now() WHERE id = ?`).run(slot.id);
  // Si la máquina está libre, entra la primera OP del turno.
  let entered = null;
  const rows = await machineQueueIds(tx, machine.id);
  if (!rows.some((r) => r.queue_position === 0) && canAdvance(machine.operational_status)) {
    const allocs = (await slotAllocations(tx, slot.id)).filter((a) => rows.some((r) => r.production_order_id === a.production_order_id));
    const gates = await orderGates(tx, allocs.map((a) => a.production_order_id));
    const first = allocs.find((a) => gates[a.production_order_id]?.enabled !== false);
    if (first) await reorderQueue(tx, machine.id, { productionOrderId: first.production_order_id, position: 1 });
    entered = await promoteIfFree(tx, machine);
  }
  return { machine, shift, slot, entered };
}

// produced: { [allocationId]: qty }, finished: [poIds], carry: pasar el saldo al siguiente turno.
export async function closeSlot(tx, slotId, { produced = {}, finished = [], downtime = 0, reason = null, notes = null, carry = true }, userId, nowMs = Date.now()) {
  const { slot, machine } = await lockSlot(tx, slotId);
  if (slot.status === 'cerrado') fail('El turno ya está cerrado');
  if (!slot.operator_id) fail('Asigna el operador antes de cerrar el turno');
  const shift = await getShift(tx, slot.shift_id);
  if (plantNow(nowMs) < slotWindow(shift, slot.work_date).start) fail('El turno todavía no empieza.');
  const allocs = await slotAllocations(tx, slot.id);
  const down = Math.round(Number(downtime) || 0);
  if (down < 0 || down > shiftDuration(shift)) fail('Tiempo detenido no válido');

  for (const a of allocs) {
    const raw = produced[a.id] ?? produced[String(a.id)];
    const qty = raw === undefined || raw === null || raw === '' ? 0 : Number(raw);
    if (!Number.isFinite(qty) || qty < 0) fail('Las cantidades producidas deben ser números iguales o mayores que cero');
    await tx.prepare('UPDATE shift_allocations SET produced_qty = ? WHERE id = ?').run(round2(qty), a.id);
  }
  // Se cierra antes de completar: así la limpieza de turnos abiertos no toca este turno.
  await tx.prepare(`
    UPDATE shift_slots SET status = 'cerrado', downtime_minutes = ?, downtime_reason = ?, notes = ?,
      started_at = COALESCE(started_at, now()), closed_by = ?, closed_at = now()
    WHERE id = ?
  `).run(down, down > 0 ? reason || 'otro' : null, notes ? String(notes).slice(0, 1000) : null, userId || null, slot.id);

  const finishedIds = [...new Set(finished.map(Number))].filter((id) => allocs.some((a) => a.production_order_id === id));
  const completed = [];
  for (const id of finishedIds) {
    const assignment = await tx.prepare('SELECT machine_id, queue_position FROM machine_assignments WHERE production_order_id = ?').get(id);
    if (!assignment) continue;
    if (assignment.machine_id === machine.id && assignment.queue_position === 0) await completeActive(tx, machine.id, userId);
    else await removeOrder(tx, id, 'terminada', userId);
    await tx.prepare('UPDATE machine_order_history SET shift_slot_id = ? WHERE production_order_id = ? AND shift_slot_id IS NULL').run(slot.id, id);
    completed.push(id);
  }

  // Saldo no producido → primer turno abierto siguiente de la misma máquina, al inicio.
  const carried = [];
  if (carry) {
    const pending = allocs.filter((a) => !completed.includes(a.production_order_id));
    if (pending.length) {
      const infos = await orderQuantities(tx, pending.map((a) => a.production_order_id));
      const params = await getParams(tx);
      const next = await nextOpenSlot(tx, machine, shift, slot);
      for (const a of [...pending].reverse()) {
        const info = infos[a.production_order_id];
        const stillHere = await tx.prepare('SELECT 1 FROM machine_assignments WHERE production_order_id = ? AND machine_id = ?').get(a.production_order_id, machine.id);
        if (!info || !stillHere || !next) continue;
        const producedQty = Number(produced[a.id] ?? produced[String(a.id)] ?? 0) || 0;
        const balance = round2(Math.min(Number(a.planned_qty) - producedQty, info.remaining));
        if (balance <= 0) continue;
        const minutes = estimateMinutes(balance, productionRate(machine, info, params), 0)
          ?? Math.max(1, Math.round(a.planned_minutes * (balance / Number(a.planned_qty))));
        await addAllocation(tx, next, info, balance, minutes, a.minutes_manual, userId, { atStart: true });
        info.remaining = round2(info.remaining - balance);
        carried.push({ code: info.code, qty: balance, unit: info.unit });
      }
    }
  }
  await syncQueueWithShifts(tx, machine);
  return { machine, shift, slot, completed, carried };
}

async function nextOpenSlot(tx, machine, shift, slot) {
  const shifts = await getShifts(tx, { activeOnly: true });
  const end = slotWindow(shift, slot.work_date).end;
  const occurrences = shiftOccurrences(shifts, slot.work_date, 15).filter((o) => o.start >= end);
  for (const o of occurrences) {
    const s = await ensureSlot(tx, machine.id, o.shift_id, o.date);
    if (s.status !== 'cerrado') return s;
  }
  return null;
}

export async function reopenSlot(tx, slotId) {
  const { slot, machine } = await lockSlot(tx, slotId);
  if (slot.status !== 'cerrado') fail('El turno no está cerrado');
  await tx.prepare(`UPDATE shift_slots SET status = 'en_curso', closed_at = NULL, closed_by = NULL WHERE id = ?`).run(slot.id);
  const shift = await getShift(tx, slot.shift_id);
  return { machine, shift, slot };
}

// ---------------------------------------------------------------- Reflejo en otros módulos

// Próximo turno planificado de cada OP: { id: { label: '12/12 D', more: 2 } }.
export async function nextShiftsByOrder(executor, ids) {
  if (!ids.length) return {};
  const rows = await executor.prepare(`
    SELECT sa.production_order_id, ss.work_date, ps.code, ps.start_time
    FROM shift_allocations sa JOIN shift_slots ss ON ss.id = sa.shift_slot_id JOIN production_shifts ps ON ps.id = ss.shift_id
    WHERE ss.status <> 'cerrado' AND sa.production_order_id = ANY(?)
    ORDER BY ss.work_date, ps.start_time
  `).all(ids);
  const out = {};
  for (const r of rows) {
    const cur = out[r.production_order_id];
    if (cur) cur.more += 1;
    else out[r.production_order_id] = { label: slotShortLabel(dateText(r.work_date), r.code), more: 0 };
  }
  return out;
}

// Turnos de una OP (ficha de la OP).
export async function shiftsOfOrder(executor, productionOrderId) {
  const rows = await executor.prepare(`
    SELECT sa.id, sa.planned_qty, sa.produced_qty, sa.unit, sa.planned_minutes, ss.status, ss.work_date,
      ps.name AS shift_name, ps.code AS shift_code, ps.color, m.type, m.number
    FROM shift_allocations sa
    JOIN shift_slots ss ON ss.id = sa.shift_slot_id
    JOIN production_shifts ps ON ps.id = ss.shift_id
    JOIN machines m ON m.id = ss.machine_id
    WHERE sa.production_order_id = ?
    ORDER BY ss.work_date, ps.start_time
  `).all(productionOrderId);
  return rows.map((r) => ({
    ...r, work_date: dateText(r.work_date), machine: machineCode(r.type, r.number),
    planned_qty: Number(r.planned_qty), produced_qty: r.produced_qty === null ? null : Number(r.produced_qty)
  }));
}

export { addDays };
