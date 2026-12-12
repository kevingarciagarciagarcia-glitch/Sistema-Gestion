// Producción › Planificar producción › Por turno: grilla de máquinas × turnos.
import express, { Router } from 'express';
import db from '../db/index.js';
import { hasPermission, requirePermission } from '../auth.js';
import { asyncHandler } from '../asyncHandler.js';
import { logActivity } from '../activityLog.js';
import { employeesWithAreas } from '../jobPositions.js';
import { MACHINE_TYPES, machineCode } from '../production/machineSpecs.js';
import { OPERATIONAL_STATUSES, cleanIds } from '../production/dispatch.js';
import { DispatchError, ORDER_SUMMARY_SELECT, autoStopMachines, machineHeader, orderCard, orderGates } from '../production/dispatchStore.js';
import {
  DOWNTIME_REASONS, SLOT_STATUSES, UNIT_LABELS, WEEKDAYS, addDays, capacityLevel, currentOccurrence, dayNumber, formatQty,
  isDate, plantNow, plantToday, productionRate, setupMinutes, shiftOccurrences, slotShortLabel, slotWindow
} from '../production/shiftPlan.js';
import {
  assignToSlot, autoStartSlots, closeSlot, dateText, distributeMachine, getParams, getShifts, moveAllocation, orderQuantities,
  removeAllocation, reopenSlot, reorderSlot, setCrew, startSlot
} from '../production/shiftStore.js';
import { recordedBySlots } from '../production/recordStore.js';

const router = Router();
router.use(express.json({ limit: '50kb' }));

const canView = requirePermission('planificar_turnos', 'consultar');
const canModify = requirePermission('planificar_turnos', 'modificar');
const label = (m) => machineCode(m.type, m.number);

async function allMachines(ids = []) {
  const rows = await db.prepare(`
    SELECT * FROM machines WHERE (?::int[] IS NULL OR id = ANY(?::int[])) ORDER BY type, number
  `).all(ids.length ? ids : null, ids.length ? ids : null);
  const typeOrder = Object.fromEntries(MACHINE_TYPES.map((t, i) => [t.key, i]));
  return rows.sort((a, b) => (typeOrder[a.type] ?? 99) - (typeOrder[b.type] ?? 99) || a.number - b.number);
}

// Empleados con las áreas de producción de sus cargos (para filtrar operadores por tipo de máquina).
async function employees() {
  return employeesWithAreas(db);
}

// Grilla: columnas = turnos del rango; filas = máquinas; celdas = turno de máquina.
async function gridData({ from, days, machineIds, nowMs = Date.now() }) {
  await autoStartSlots(db);
  await autoStopMachines(db, nowMs);
  const to = addDays(from, days - 1);
  const now = plantNow(nowMs);
  const shifts = await getShifts(db);
  const shiftById = Object.fromEntries(shifts.map((s) => [s.id, s]));
  const machines = await allMachines(machineIds);
  const ids = machines.map((m) => m.id);

  const slots = ids.length ? await db.prepare(`
    SELECT ss.*, op.name AS operator_name, hp.name AS helper_name
    FROM shift_slots ss LEFT JOIN people op ON op.id = ss.operator_id LEFT JOIN people hp ON hp.id = ss.helper_id
    WHERE ss.machine_id = ANY(?) AND ss.work_date BETWEEN ?::date AND ?::date
  `).all(ids, from, to) : [];
  slots.forEach((s) => { s.work_date = dateText(s.work_date); });
  const allocs = slots.length ? await db.prepare(`
    SELECT * FROM shift_allocations WHERE shift_slot_id = ANY(?) ORDER BY shift_slot_id, sequence
  `).all(slots.map((s) => s.id)) : [];
  const recorded = await recordedBySlots(db, slots.map((s) => s.id));
  const queueRows = ids.length ? await db.prepare(`
    SELECT machine_id, production_order_id, queue_position FROM machine_assignments WHERE machine_id = ANY(?) ORDER BY machine_id, queue_position
  `).all(ids) : [];

  const poIds = [...new Set([...allocs.map((a) => a.production_order_id), ...queueRows.map((r) => r.production_order_id)])];
  const cards = poIds.length ? Object.fromEntries((await db.prepare(`${ORDER_SUMMARY_SELECT} WHERE po.id = ANY(?)`).all(poIds))
    .map((r) => [r.production_order_id, orderCard(r)])) : {};
  const quantities = await orderQuantities(db, poIds);
  const gates = await orderGates(db, poIds);
  const params = await getParams(db);

  // ¿La OP sigue en otro turno antes o después? (marcas «cont.»)
  const spread = poIds.length ? await db.prepare(`
    SELECT sa.production_order_id, ss.work_date, ps.start_time, ps.end_time
    FROM shift_allocations sa JOIN shift_slots ss ON ss.id = sa.shift_slot_id JOIN production_shifts ps ON ps.id = ss.shift_id
    WHERE sa.production_order_id = ANY(?)
  `).all(poIds) : [];
  const startsByOrder = {};
  for (const r of spread) (startsByOrder[r.production_order_id] ||= []).push(slotWindow(r, dateText(r.work_date)).start);

  // Columnas: turnos activos que trabajan ese día, más los turnos de máquina ya creados en otros.
  const columns = shiftOccurrences(shifts.filter((s) => s.active), from, days);
  const known = new Set(columns.map((c) => `${c.shift_id}|${c.date}`));
  for (const s of slots) {
    const key = `${s.shift_id}|${s.work_date}`;
    if (!known.has(key) && shiftById[s.shift_id]) {
      known.add(key);
      const w = slotWindow(shiftById[s.shift_id], s.work_date);
      columns.push({ shift_id: s.shift_id, date: s.work_date, start: w.start, end: w.end, capacity: shiftById[s.shift_id].capacity, extra: true });
    }
  }
  columns.sort((a, b) => a.start - b.start || a.shift_id - b.shift_id);
  const current = currentOccurrence(shifts.filter((s) => s.active), nowMs);
  const columnInfo = columns.map((c) => {
    const s = shiftById[c.shift_id];
    return {
      key: `${c.shift_id}|${c.date}`, shift_id: c.shift_id, date: c.date, code: s.code, name: s.name, color: s.color,
      start_time: s.start_time, end_time: s.end_time, capacity: c.capacity, start: c.start, end: c.end,
      past: c.end <= now, current: Boolean(current && current.shift_id === c.shift_id && current.date === c.date), extra: Boolean(c.extra)
    };
  });

  let missingOperators = 0;
  const machineRows = machines.map((m) => {
    // Los turnos son independientes del estado: solo Mantenimiento deja la máquina sin capacidad.
    const stopped = m.operational_status === 'mantenimiento';
    const cells = {};
    for (const col of columnInfo) {
      const slot = slots.find((s) => s.machine_id === m.id && `${s.shift_id}|${s.work_date}` === col.key);
      const mine = slot ? allocs.filter((a) => a.shift_slot_id === slot.id) : [];
      const load = mine.reduce((sum, a) => sum + a.planned_minutes, 0);
      const capacity = stopped && !col.past ? 0 : col.capacity;
      const cell = {
        id: slot?.id || null, status: slot?.status || 'abierto',
        operator: slot?.operator_id ? { id: slot.operator_id, name: slot.operator_name } : null,
        helper: slot?.helper_id ? { id: slot.helper_id, name: slot.helper_name } : null,
        downtime: slot?.downtime_minutes || 0, downtime_reason: slot?.downtime_reason || null, notes: slot?.notes || '',
        load, capacity, level: capacityLevel(load, capacity),
        allocations: mine.map((a) => {
          const card = cards[a.production_order_id] || { code: `OP ${a.production_order_id}` };
          const starts = startsByOrder[a.production_order_id] || [];
          const start = slotWindow(shiftById[col.shift_id], col.date).start;
          return {
            id: a.id, production_order_id: a.production_order_id, sequence: a.sequence, code: card.code, product: card.product,
            client: card.client, order: card.order, qty: Number(a.planned_qty), unit: a.unit, minutes: a.planned_minutes,
            manual: a.minutes_manual, produced: a.produced_qty === null ? null : Number(a.produced_qty),
            recorded: recorded[`${a.shift_slot_id}|${a.production_order_id}`]?.qty ?? null,
            recorded_pieces: recorded[`${a.shift_slot_id}|${a.production_order_id}`]?.pieces ?? 0,
            status: quantities[a.production_order_id]?.status,
            cont_prev: starts.some((x) => x < start), cont_next: starts.some((x) => x > start)
          };
        })
      };
      if (!col.past && mine.length && !cell.operator && cell.status !== 'cerrado') missingOperators += 1;
      cells[col.key] = cell;
    }
    const mineQueue = queueRows.filter((r) => r.machine_id === m.id);
    const unscheduled = mineQueue.map((r) => {
      const q = quantities[r.production_order_id];
      const rate = productionRate(m, q, params);
      return {
        production_order_id: r.production_order_id, position: r.queue_position, code: cards[r.production_order_id]?.code,
        product: cards[r.production_order_id]?.product, remaining: q?.remaining || 0, total: q?.total || 0, unit: q?.unit, missing: rate.missing,
        locked: gates[r.production_order_id]?.enabled === false ? gates[r.production_order_id].reason : null
      };
    }).filter((u) => u.remaining > 0);
    return { ...machineHeader(m), stopped, cells, unscheduled };
  });

  return {
    from, to, days, today: plantToday(nowMs), now,
    current: current ? { key: `${current.shift_id}|${current.date}`, ...shiftById[current.shift_id], date: current.date } : null,
    columns: columnInfo, machines: machineRows, missingOperators
  };
}

function parseRange(query) {
  const today = plantToday();
  const from = isDate(query.desde) ? query.desde : today;
  const days = [1, 7].includes(Number(query.dias)) ? Number(query.dias) : 1;
  return { from, days };
}

router.get('/', canView, asyncHandler(async (req, res) => {
  const machines = (await allMachines()).map(machineHeader);
  res.render('production/plan-shifts', {
    machines,
    machineTypes: MACHINE_TYPES,
    shifts: (await getShifts(db)).filter((s) => s.active),
    employees: await employees(),
    operationalStatuses: OPERATIONAL_STATUSES,
    downtimeReasons: DOWNTIME_REASONS,
    slotStatuses: SLOT_STATUSES,
    unitLabels: UNIT_LABELS,
    weekdays: WEEKDAYS,
    today: plantToday(),
    canModify: hasPermission(req.user, 'planificar_turnos', 'modificar'),
    canSeeMachineBoard: hasPermission(req.user, 'planificar_produccion', 'consultar'),
    canSeeMachines: hasPermission(req.user, 'maquinas', 'consultar'),
    canConfigure: hasPermission(req.user, 'config_produccion', 'consultar'),
    canOpenOrders: hasPermission(req.user, 'ordenes_produccion', 'consultar'),
    canRecord: hasPermission(req.user, 'registrar_produccion', 'consultar')
  });
}));

router.get('/datos', canView, asyncHandler(async (req, res) => {
  const { from, days } = parseRange(req.query);
  const ids = cleanIds(String(req.query.maquinas || '').split(',').filter(Boolean));
  if (!ids.length) return res.json({ ...(await gridData({ from, days, machineIds: [-1] })) });
  res.json(await gridData({ from, days, machineIds: ids }));
}));

// Ventana «Programar turno»: OP de la cola con saldo + pendientes del proceso.
router.get('/slot', canView, asyncHandler(async (req, res) => {
  const machine = await db.prepare('SELECT * FROM machines WHERE id = ?').get(Number(req.query.machine_id) || 0);
  if (!machine) return res.status(404).json({ error: 'No se encontró la máquina' });
  const shift = (await getShifts(db)).find((s) => s.id === Number(req.query.shift_id));
  const date = String(req.query.fecha || '');
  if (!shift || !isDate(date)) return res.status(400).json({ error: 'Turno o fecha no válidos' });
  const header = machineHeader(machine);
  const slot = await db.prepare('SELECT id, status FROM shift_slots WHERE machine_id = ? AND shift_id = ? AND work_date = ?::date').get(machine.id, shift.id, date);
  const load = slot ? (await db.prepare('SELECT COALESCE(SUM(planned_minutes), 0)::int AS n FROM shift_allocations WHERE shift_slot_id = ?').get(slot.id)).n : 0;
  const params = await getParams(db);
  const setup = setupMinutes(machine.type, params);
  const now = plantNow();
  const w = slotWindow(shift, date);
  let capacity = machine.operational_status === 'mantenimiento' ? 0 : shift.capacity;
  if (w.start < now) capacity = Math.min(capacity, Math.max(0, w.end - now));

  const queueRows = await db.prepare('SELECT production_order_id, queue_position FROM machine_assignments WHERE machine_id = ? ORDER BY queue_position').all(machine.id);
  const pendingRows = header.process ? await db.prepare(`
    SELECT po.id FROM production_orders po
    WHERE po.process = ? AND po.status = 'pendiente'
      AND NOT EXISTS (SELECT 1 FROM machine_assignments ma WHERE ma.production_order_id = po.id)
  `).all(header.process) : [];
  const ids = [...queueRows.map((r) => r.production_order_id), ...pendingRows.map((r) => r.id)];
  const cards = ids.length ? Object.fromEntries((await db.prepare(`${ORDER_SUMMARY_SELECT} WHERE po.id = ANY(?)`).all(ids)).map((r) => [r.production_order_id, orderCard(r)])) : {};
  const quantities = await orderQuantities(db, ids);
  const gates = await orderGates(db, ids);
  const describe = (id, position) => {
    const q = quantities[id];
    const rate = productionRate(machine, q, params);
    return {
      ...cards[id], position, remaining: q.remaining, total: q.total, unit: q.unit,
      locked: gates[id]?.enabled === false ? gates[id].reason : null,
      per_minute: rate.perMinute, missing: rate.missing, setup: q.started ? 0 : setup
    };
  };
  const queue = queueRows.map((r) => describe(r.production_order_id, r.queue_position)).filter((o) => o.remaining > 0);
  const pending = pendingRows.map((r) => describe(r.id, null)).filter((o) => o.remaining > 0)
    .sort((a, b) => String(a.delivery_date || '9999').localeCompare(String(b.delivery_date || '9999')));
  res.json({
    machine: header, shift: { id: shift.id, name: shift.name, code: shift.code, start_time: shift.start_time, end_time: shift.end_time, color: shift.color },
    date, status: slot?.status || 'abierto', capacity, load, free: Math.max(0, capacity - load), queue, pending
  });
}));

// Ejecuta una operación en una transacción y responde JSON.
function action(handler) {
  return asyncHandler(async (req, res) => {
    const tx = await db.beginTransaction();
    let result;
    try {
      result = await handler(tx, req);
      await tx.commit();
    } catch (error) {
      await tx.rollback();
      if (error instanceof DispatchError) return res.status(400).json({ error: error.message });
      if (error.code === '23505') return res.status(409).json({ error: 'Otra persona cambió este turno al mismo tiempo. Actualiza la vista e inténtalo de nuevo.' });
      throw error;
    }
    if (result?.log) await logActivity(req, result.log);
    const message = [result?.message, ...(tx.notices || [])].filter(Boolean).join(' ') || null;
    res.json({ ok: true, message, ...(result?.extra || {}) });
  });
}

const slotText = (machine, shift, date) => `${label(machine)} · ${slotShortLabel(date)} ${shift.name}`;

router.post('/asignar', canModify, action(async (tx, req) => {
  const items = Array.isArray(req.body.items) ? req.body.items : [];
  const { machine, shift, scheduled } = await assignToSlot(tx, {
    machineId: Number(req.body.machine_id) || 0, shiftId: Number(req.body.shift_id) || 0, date: String(req.body.fecha || ''), items, userId: req.user.id
  });
  const where = slotText(machine, shift, req.body.fecha);
  return {
    log: `Asignó ${items.length} ${items.length === 1 ? 'orden' : 'órdenes'} al turno ${where}`,
    message: `${items.length === 1 ? 'Se asignó 1 orden' : `Se asignaron ${items.length} órdenes`} a ${where}.${scheduled ? ` ${scheduled} ${scheduled === 1 ? 'entró' : 'entraron'} también a la cola de ${label(machine)}.` : ''}`
  };
}));

router.post('/mover', canModify, action(async (tx, req) => {
  const { machine, code, crossMachine, origin } = await moveAllocation(tx, {
    allocationId: Number(req.body.allocation_id) || 0, machineId: Number(req.body.machine_id) || 0, shiftId: Number(req.body.shift_id) || 0,
    date: String(req.body.fecha || ''), qty: req.body.qty, position: Number(req.body.position) || null, userId: req.user.id
  });
  return {
    log: `Movió ${code} al turno ${label(machine)} · ${req.body.fecha}${crossMachine ? ` (reasignada desde ${label(origin)})` : ''}`,
    message: `${code} se movió${crossMachine ? ` a ${label(machine)}` : ''}.${crossMachine ? ` Sus otros turnos en ${label(origin)} pasaron a «Sin turno».` : ''}`
  };
}));

router.post('/slot/:id/orden', canModify, action(async (tx, req) => {
  const { machine } = await reorderSlot(tx, Number(req.params.id), cleanIds(req.body.orden));
  return { log: `Reordenó un turno de ${label(machine)}` };
}));

router.post('/asignacion/:id/quitar', canModify, action(async (tx, req) => {
  const { machine, code } = await removeAllocation(tx, Number(req.params.id));
  return { log: `Quitó ${code} de un turno de ${label(machine)}`, message: `${code} salió del turno; sigue en la cola de ${label(machine)} como «Sin turno».` };
}));

router.post('/distribuir', canModify, action(async (tx, req) => {
  const ids = cleanIds(req.body.machine_ids);
  const from = String(req.body.desde || ''), to = String(req.body.hasta || '');
  if (!ids.length) throw new DispatchError('Selecciona al menos una máquina');
  if (!isDate(from) || !isDate(to) || dayNumber(to) < dayNumber(from)) throw new DispatchError('Rango de fechas no válido');
  const parts = [];
  const leftovers = [];
  for (const id of ids) {
    const r = await distributeMachine(tx, { machineId: id, from, to, replace: Boolean(req.body.reemplazar), userId: req.user.id });
    parts.push(`${label(r.machine)}: ${r.count} ${r.count === 1 ? 'asignación' : 'asignaciones'} en ${r.shiftsUsed} ${r.shiftsUsed === 1 ? 'turno' : 'turnos'}`);
    r.leftovers.forEach((l) => leftovers.push(`${l.code} (${formatQty(l.qty, l.unit)}, ${l.reason})`));
    r.locked.forEach((code) => leftovers.push(`${code} (🔒 apagada: su proceso anterior no avanza lo suficiente)`));
  }
  return {
    log: `Distribuyó en turnos del ${from} al ${to}: ${parts.join('; ')}`,
    message: `${parts.join(' · ')}.${leftovers.length ? ` Sin turno: ${leftovers.join(', ')}.` : ''}`
  };
}));

router.post('/personal', canModify, action(async (tx, req) => {
  const { machine, shift, operator, helper } = await setCrew(tx, {
    machineId: Number(req.body.machine_id) || 0, shiftId: Number(req.body.shift_id) || 0, date: String(req.body.fecha || ''),
    operatorId: req.body.operator_id, helperId: req.body.helper_id
  });
  const where = slotText(machine, shift, req.body.fecha);
  return {
    log: `Asignó a ${operator.name}${helper ? ` y ${helper.name}` : ''} al turno ${where}`,
    message: `${where}: operador ${operator.name}${helper ? `, ayudante ${helper.name}` : ''}.`
  };
}));

router.post('/slot/:id/iniciar', canModify, action(async (tx, req) => {
  const { machine, shift, slot, entered } = await startSlot(tx, Number(req.params.id), req.user.id);
  const where = slotText(machine, shift, slot.work_date);
  const code = entered ? (await tx.prepare(`${ORDER_SUMMARY_SELECT} WHERE po.id = ?`).get(entered))?.code : null;
  return { log: `Inició el turno ${where}`, message: `Turno ${where} en curso.${code ? ` ${code} entró a la máquina.` : ''}` };
}));

router.post('/slot/:id/cerrar', canModify, action(async (tx, req) => {
  const body = req.body || {};
  const { machine, shift, slot, completed, carried } = await closeSlot(tx, Number(req.params.id), {
    produced: body.produced && typeof body.produced === 'object' ? body.produced : {},
    finished: cleanIds(body.finished),
    downtime: body.downtime, reason: DOWNTIME_REASONS.some((r) => r.key === body.reason) ? body.reason : null,
    notes: body.notes, carry: body.carry !== false
  }, req.user.id);
  const where = slotText(machine, shift, slot.work_date);
  return {
    log: `Cerró el turno ${where}${completed.length ? ` (${completed.length} OP terminadas)` : ''}`,
    message: `Turno ${where} cerrado.${completed.length ? ` ${completed.length} ${completed.length === 1 ? 'orden terminada' : 'órdenes terminadas'}.` : ''}${carried.length ? ` Saldo pasado al siguiente turno: ${carried.map((c) => `${c.code} ${formatQty(c.qty, c.unit)}`).join(', ')}.` : ''}`
  };
}));

router.post('/slot/:id/reabrir', canModify, action(async (tx, req) => {
  const { machine, shift, slot } = await reopenSlot(tx, Number(req.params.id));
  const where = slotText(machine, shift, slot.work_date);
  return { log: `Reabrió el turno ${where}`, message: `Turno ${where} reabierto.` };
}));

// Hoja de turno imprimible para el operador.
router.get('/slot/:id/hoja', canView, asyncHandler(async (req, res) => {
  const slot = await db.prepare(`
    SELECT ss.*, op.name AS operator_name, hp.name AS helper_name FROM shift_slots ss
    LEFT JOIN people op ON op.id = ss.operator_id LEFT JOIN people hp ON hp.id = ss.helper_id WHERE ss.id = ?
  `).get(Number(req.params.id) || 0);
  if (!slot) return res.status(404).send('No se encontró el turno');
  slot.work_date = dateText(slot.work_date);
  const machine = await db.prepare('SELECT * FROM machines WHERE id = ?').get(slot.machine_id);
  const shift = (await getShifts(db)).find((s) => s.id === slot.shift_id);
  const allocs = await db.prepare('SELECT * FROM shift_allocations WHERE shift_slot_id = ? ORDER BY sequence').all(slot.id);
  const ids = allocs.map((a) => a.production_order_id);
  const cards = ids.length ? Object.fromEntries((await db.prepare(`${ORDER_SUMMARY_SELECT} WHERE po.id = ANY(?)`).all(ids)).map((r) => [r.production_order_id, orderCard(r)])) : {};
  const company = await db.prepare('SELECT * FROM company_settings WHERE id = 1').get().catch(() => null);
  res.render('production/shift-sheet', {
    slot, machine: machineHeader(machine), shift, company,
    rows: allocs.map((a) => ({ ...a, card: cards[a.production_order_id] || {}, planned_qty: Number(a.planned_qty), produced_qty: a.produced_qty === null ? null : Number(a.produced_qty) })),
    formatQty, slotStatuses: SLOT_STATUSES, weekdays: WEEKDAYS, isoDate: slot.work_date
  });
}));

export default router;
