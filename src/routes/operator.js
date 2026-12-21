// Modo operador ("/operador"): pantalla propia del operador de planta.
// Ve solo las máquinas donde trabaja en el turno en curso (operador o ayudante), la programación de ese turno
// y registra los rollos o bultos que produce. El Administrador entra también y puede ver la pantalla de cualquier operador.
import express, { Router } from 'express';
import db from '../db/index.js';
import { hasPermission } from '../auth.js';
import { asyncHandler } from '../asyncHandler.js';
import { logActivity } from '../activityLog.js';
import { employeesWithAreas } from '../jobPositions.js';
import {
  canAuthorizeFinish, canEnterOperatorMode, captureTime, cleanClientId, cleanNote, isAdmin, isOperatorOnly, isSupervisor, roleInSlot, allocationPct, OPERATOR_WINDOW
} from '../operatorMode.js';
import { STATUS_LABELS } from '../production/dispatch.js';
import { DispatchError, autoStopMachines, machineHeader, startProduction } from '../production/dispatchStore.js';
import { HeavyWarning, heavyCheck } from '../production/heavyCheck.js';
import { autoStartSlots, dateText, getShifts } from '../production/shiftStore.js';
import { addDays, currentOccurrence, plantNow, plantToday, slotShortLabel, slotWindow, UNIT_LABELS } from '../production/shiftPlan.js';
import { AREAS, PIECE_LABELS, PIECE_PLURAL, areaByMachineType, orderProgress, pieceSlots, progressLabel } from '../production/records.js';
import {
  finishOrder, getTares, mountRoll, mountedRoll, orderInfos, pendingSourceRolls, progressByOrders, recordedBySlots, recordsOf, registerPiece
} from '../production/recordStore.js';
import { machineCode } from '../production/machineSpecs.js';

const router = Router();
router.use(express.json({ limit: '50kb' }));

const PRODUCTION_TYPES = AREAS.map((a) => a.machineType);

function denied(res, action = 'consultar') {
  return res.status(403).render('403', { windowKey: OPERATOR_WINDOW, action });
}

// Entrada: Administrador, supervisor, o usuario con el permiso enlazado a un empleado.
router.use((req, res, next) => {
  if (!req.user) return res.redirect(`/login?redirect=${encodeURIComponent(req.originalUrl)}`);
  if (!isSupervisor(req.user) && !hasPermission(req.user, OPERATOR_WINDOW, 'consultar')) {
    return req.accepts('html') && req.method === 'GET' ? denied(res) : res.status(403).json({ error: 'No tienes acceso al Modo operador.' });
  }
  next();
});

const canAdd = (req, res, next) => {
  if (!hasPermission(req.user, OPERATOR_WINDOW, 'agregar')) return res.status(403).json({ error: 'Tu perfil no puede registrar producción.' });
  if (!canEnterOperatorMode(req.user)) return res.status(403).json({ error: 'Tu usuario no está enlazado a un empleado.' });
  next();
};

const canAuthorize = (req, res, next) => {
  if (!canAuthorizeFinish(req.user)) return res.status(403).json({ error: 'Solo el supervisor autoriza terminar una producción.' });
  next();
};

// Persona cuya pantalla se muestra: la del usuario; el supervisor puede elegir otra (0 = todas las máquinas).
function viewedPerson(req) {
  if (!isSupervisor(req.user)) return { personId: req.user.person_id || null, all: false };
  const raw = req.query.persona ?? req.body?.persona;
  if (raw === undefined || raw === '') return req.user.person_id ? { personId: req.user.person_id, all: false } : { personId: null, all: true };
  const id = Number(raw) || 0;
  return id ? { personId: id, all: false } : { personId: null, all: true };
}

// Turno en curso (fecha y turno) o null.
async function currentShift(executor, nowMs = Date.now()) {
  const shifts = (await getShifts(executor)).filter((s) => s.active);
  const occ = currentOccurrence(shifts, nowMs);
  if (!occ) return null;
  const shift = shifts.find((s) => s.id === occ.shift_id);
  return { ...occ, shift, label: slotShortLabel(occ.date, shift.code), name: shift.name, start_time: shift.start_time, end_time: shift.end_time };
}

const SLOT_SELECT = `
  SELECT ss.*, op.name AS operator_name, hp.name AS helper_name
  FROM shift_slots ss
  LEFT JOIN people op ON op.id = ss.operator_id
  LEFT JOIN people hp ON hp.id = ss.helper_id
`;

// Turnos de máquina de la persona en el turno en curso.
async function personSlotsNow(executor, personId, occ) {
  if (!occ || !personId) return [];
  const rows = await executor.prepare(`${SLOT_SELECT}
    WHERE ss.shift_id = ? AND ss.work_date = ?::date AND (ss.operator_id = ? OR ss.helper_id = ?)
  `).all(occ.shift_id, occ.date, personId, personId);
  return rows.map((s) => ({ ...s, work_date: dateText(s.work_date) }));
}

// ¿Puede el usuario registrar en esa máquina ahora? Devuelve el papel y el operador que queda en la pieza.
// nowMs: hora de la pieza (la de un registro hecho sin internet), para validar el turno de ese momento.
async function authorizeMachine(tx, req, machineId, nowMs = Date.now()) {
  await autoStartSlots(tx);
  if (isSupervisor(req.user)) return { operatorId: undefined };
  const occ = await currentShift(tx, nowMs);
  if (!occ) throw new DispatchError(nowMs < Date.now() - 60000 ? 'A la hora en que se pesó la pieza no había un turno.' : 'No hay un turno en curso: no se puede registrar producción ahora.');
  const slot = (await personSlotsNow(tx, req.user.person_id, occ)).find((s) => s.machine_id === machineId);
  if (!slot) throw new DispatchError('Esta máquina no está asignada a ti en ese turno.');
  // Un registro hecho sin internet se acepta aunque el turno se haya cerrado mientras tanto.
  if (slot.status === 'cerrado' && nowMs >= Date.now() - 60000) throw new DispatchError('Tu turno en esta máquina ya está cerrado.');
  // El operador queda como autor de la pieza; el ayudante registra a nombre del operador del turno.
  return { operatorId: roleInSlot(slot, req.user.person_id) === 'operador' ? req.user.person_id : undefined };
}

// ---------------------------------------------------------------- Pantalla

router.get('/', asyncHandler(async (req, res) => {
  const admin = isSupervisor(req.user);
  if (!admin && !req.user.person_id) {
    return res.render('operator/index', { notLinked: true, admin, roleLabel: 'Operador', operatorOnly: isOperatorOnly(req.user), employees: [], tares: [], person: null, can: {} });
  }
  const person = req.user.person_id ? await db.prepare('SELECT id, name FROM people WHERE id = ?').get(req.user.person_id) : null;
  res.render('operator/index', {
    notLinked: false,
    admin,
    operatorOnly: isOperatorOnly(req.user),
    person,
    employees: admin ? (await employeesWithAreas(db)).map((e) => ({ id: e.id, name: e.name })) : [],
    tares: (await getTares(db, { activeOnly: true })).map((t) => ({ id: t.id, area: t.area, name: t.name, kg: t.kg, is_default: t.is_default })),
    pieceLabels: PIECE_LABELS,
    piecePlural: PIECE_PLURAL,
    roleLabel: isAdmin(req.user) ? 'Administrador' : admin ? 'Supervisor' : 'Operador',
    can: {
      add: hasPermission(req.user, OPERATOR_WINDOW, 'agregar') && (admin || Boolean(req.user.person_id)),
      authorize: canAuthorizeFinish(req.user)
    }
  });
}));

async function tareState(machineId) {
  const row = await db.prepare('SELECT apply, tare_id FROM machine_tare WHERE machine_id = ?').get(machineId);
  return row ? { apply: row.apply, tare_id: row.tare_id } : { apply: false, tare_id: null };
}

// Orden en marcha con su avance y sus últimas piezas.
async function activeOrder(machineId) {
  const active = await db.prepare('SELECT production_order_id FROM machine_assignments WHERE machine_id = ? AND queue_position = 0').get(machineId);
  if (!active) return null;
  const info = (await orderInfos(db, [active.production_order_id]))[active.production_order_id];
  if (!info) return null;
  const records = await recordsOf(db, info.id);
  const progress = orderProgress(info, records);
  const slots = pieceSlots(records, progress.expected);
  const captured = await db.prepare('SELECT id, captured_at FROM production_records WHERE production_order_id = ? AND captured_at IS NOT NULL').all(info.id);
  const capturedById = Object.fromEntries(captured.map((c) => [c.id, c.captured_at instanceof Date ? c.captured_at.toISOString() : c.captured_at]));
  return {
    id: info.id, code: info.code, process: info.process, product: info.product, client: info.client, order: info.order,
    measure: info.measure, color: info.color, kgPerStop: info.kgPerStop, perBundle: info.perBundle, isManual: info.isManual,
    sealSourceProcess: info.sealSourceProcess, sourcePo: info.sourcePo, sourceRolls: info.sourceRolls,
    progress, progressLabel: progressLabel(info.process, progress),
    next: slots.find((s) => s.kind === 'esperando')?.sequence || null,
    records: records.slice(-8).reverse().map((r) => ({
      id: r.id, code: r.code, sequence: r.sequence, piece_type: r.piece_type, net_kg: r.net_kg, gross_kg: r.gross_kg, units: r.units,
      status: r.status, created_at: r.created_at, operator: r.operator, captured_at: capturedById[r.id] || null
    })),
    pendingRolls: (await pendingSourceRolls(db, info)).map((r) => ({ id: r.id, code: r.code, sequence: r.sequence, net_kg: Number(r.net_kg) }))
  };
}

// Programación del turno: las órdenes asignadas en secuencia, con lo planificado y lo registrado.
async function slotPlan(slotId, machineId) {
  if (!slotId) return [];
  const rows = await db.prepare('SELECT * FROM shift_allocations WHERE shift_slot_id = ? ORDER BY sequence').all(slotId);
  if (!rows.length) return [];
  const ids = rows.map((r) => r.production_order_id);
  const infos = await orderInfos(db, ids);
  const done = await recordedBySlots(db, [slotId]);
  const queue = await db.prepare('SELECT production_order_id, queue_position, machine_id FROM machine_assignments WHERE production_order_id = ANY(?)').all(ids);
  return rows.map((a) => {
    const info = infos[a.production_order_id] || {};
    const q = queue.find((x) => x.production_order_id === a.production_order_id);
    const d = done[`${slotId}|${a.production_order_id}`];
    const doneQty = a.produced_qty != null ? Number(a.produced_qty) : (d?.qty || 0);
    return {
      id: a.id, sequence: a.sequence, production_order_id: a.production_order_id, code: info.code || `OP ${a.production_order_id}`,
      product: info.product || '', client: info.client || '', measure: info.measure, color: info.color,
      status: info.status, status_label: STATUS_LABELS[info.status] || info.status,
      planned_qty: Number(a.planned_qty), unit: a.unit, unit_label: UNIT_LABELS[a.unit] || a.unit, planned_minutes: a.planned_minutes,
      done_qty: doneQty, pieces: d?.pieces || 0, pct: allocationPct(a.planned_qty, doneQty),
      active: Boolean(q && q.machine_id === machineId && q.queue_position === 0),
      queue_position: q && q.machine_id === machineId ? q.queue_position : null
    };
  });
}

async function machineCard(machine, slot, personId) {
  const area = areaByMachineType(machine.type);
  return {
    machine: { ...machineHeader(machine), area: area?.key || null, piece: area?.piece || null },
    slot: slot ? {
      id: slot.id, status: slot.status, role: personId ? roleInSlot(slot, personId) : null,
      operator: slot.operator_name || null, helper: slot.helper_name || null
    } : null,
    order: await activeOrder(machine.id),
    finishRequest: await pendingRequestOfMachine(machine.id),
    lastRejection: await lastRejectionOfMachine(machine.id),
    plan: await slotPlan(slot?.id, machine.id),
    mounted: machine.type === 'selladora' ? await (async () => {
      const m = await mountedRoll(db, machine.id);
      return m ? { code: m.code, production_order_id: m.production_order_id, net_kg: Number(m.net_kg) } : null;
    })() : null,
    tare: await tareState(machine.id)
  };
}

// ---------------------------------------------------------------- Autorización de fin de producción

const REQUEST_SELECT = `
  SELECT fr.*, u.full_name AS requested_name, u.username AS requested_username, m.type AS machine_type, m.number AS machine_number,
    COALESCE(eo.extrusion_code, io.impresion_code, se.sellado_code) AS order_code
  FROM production_finish_requests fr
  LEFT JOIN users u ON u.id = fr.requested_by
  LEFT JOIN machines m ON m.id = fr.machine_id
  LEFT JOIN extrusion_orders eo ON eo.production_order_id = fr.production_order_id
  LEFT JOIN impresion_orders io ON io.production_order_id = fr.production_order_id
  LEFT JOIN sellado_orders se ON se.production_order_id = fr.production_order_id
`;

function requestView(r, progress) {
  return {
    id: r.id, production_order_id: r.production_order_id, machine_id: r.machine_id, kind: r.kind, reason: r.reason,
    code: r.order_code || `OP ${r.production_order_id}`, machine: r.machine_type ? machineCode(r.machine_type, r.machine_number) : '—',
    requested_by: r.requested_name || r.requested_username || '—',
    requested_at: r.requested_at instanceof Date ? r.requested_at.toISOString() : r.requested_at,
    progress: progress || null
  };
}

async function pendingRequestOfMachine(machineId) {
  const r = await db.prepare(`${REQUEST_SELECT}
    JOIN machine_assignments ma ON ma.production_order_id = fr.production_order_id AND ma.machine_id = fr.machine_id AND ma.queue_position = 0
    WHERE fr.machine_id = ? AND fr.status = 'pendiente'`).get(machineId);
  return r ? requestView(r) : null;
}

// Último rechazo de la orden en marcha (el operador ve por qué sigue en la máquina).
async function lastRejectionOfMachine(machineId) {
  const r = await db.prepare(`
    SELECT fr.review_note, fr.reviewed_at, u.full_name, u.username FROM production_finish_requests fr
    JOIN machine_assignments ma ON ma.production_order_id = fr.production_order_id AND ma.machine_id = ? AND ma.queue_position = 0
    LEFT JOIN users u ON u.id = fr.reviewed_by
    WHERE fr.status = 'rechazada' ORDER BY fr.reviewed_at DESC LIMIT 1
  `).get(machineId);
  return r ? { note: r.review_note, by: r.full_name || r.username, at: r.reviewed_at instanceof Date ? r.reviewed_at.toISOString() : r.reviewed_at } : null;
}

// Solicitudes pendientes de toda la planta (para el supervisor), con el avance de cada orden.
async function pendingRequests() {
  const rows = await db.prepare(`${REQUEST_SELECT} WHERE fr.status = 'pendiente' ORDER BY fr.requested_at`).all();
  const ids = rows.map((r) => r.production_order_id);
  const progress = await progressByOrders(db, ids);
  const infos = await orderInfos(db, ids);
  return rows.map((r) => {
    const p = progress[r.production_order_id];
    const info = infos[r.production_order_id];
    return { ...requestView(r, p ? { pct: p.pct, label: progressLabel(info.process, p), reached: p.reached } : null), product: info?.product || '', client: info?.client || '' };
  });
}

// Crea la solicitud pendiente de la orden (si ya hay una, no hace nada). Devuelve true si la creó.
async function requestFinish(tx, { productionOrderId, machineId, kind, reason, userId }) {
  const row = await tx.prepare(`
    INSERT INTO production_finish_requests (production_order_id, machine_id, kind, reason, requested_by)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (production_order_id) WHERE status = 'pendiente' DO NOTHING RETURNING id
  `).get(productionOrderId, machineId, kind, reason, userId);
  return Boolean(row);
}

// Próximos turnos de la persona (7 días), para que sepa cuándo y dónde le toca.
async function upcomingSlots(personId, occ, nowMs = Date.now()) {
  if (!personId) return [];
  const today = plantToday(nowMs);
  const rows = await db.prepare(`
    SELECT ss.id, ss.machine_id, ss.work_date, ss.status, ss.operator_id, ss.helper_id, ps.name AS shift_name, ps.code AS shift_code,
      ps.start_time, ps.end_time, ps.break_minutes, ps.weekdays, m.type, m.number,
      (SELECT COUNT(*)::int FROM shift_allocations sa WHERE sa.shift_slot_id = ss.id) AS orders,
      (SELECT string_agg(COALESCE(eo.extrusion_code, io.impresion_code, se.sellado_code), ', ' ORDER BY sa.sequence)
         FROM shift_allocations sa
         LEFT JOIN extrusion_orders eo ON eo.production_order_id = sa.production_order_id
         LEFT JOIN impresion_orders io ON io.production_order_id = sa.production_order_id
         LEFT JOIN sellado_orders se ON se.production_order_id = sa.production_order_id
        WHERE sa.shift_slot_id = ss.id) AS codes
    FROM shift_slots ss
    JOIN production_shifts ps ON ps.id = ss.shift_id
    JOIN machines m ON m.id = ss.machine_id
    WHERE (ss.operator_id = ? OR ss.helper_id = ?) AND ss.work_date BETWEEN ?::date AND ?::date AND ss.status <> 'cerrado'
    ORDER BY ss.work_date, ps.start_time, m.type, m.number
  `).all(personId, personId, addDays(today, -1), addDays(today, 7));
  const now = plantNow(nowMs);
  return rows
    .map((r) => ({ ...r, work_date: dateText(r.work_date) }))
    .filter((r) => slotWindow(r, r.work_date).start > now && !(occ && r.work_date === occ.date && r.shift_code === occ.shift.code))
    .slice(0, 10)
    .map((r) => ({
      date: r.work_date, label: slotShortLabel(r.work_date, r.shift_code), shift_name: r.shift_name, start_time: r.start_time, end_time: r.end_time,
      machine: machineCode(r.type, r.number), role: roleInSlot(r, personId), orders: r.orders, codes: r.codes || ''
    }));
}

router.get('/datos', asyncHandler(async (req, res) => {
  const admin = isSupervisor(req.user);
  if (!admin && !req.user.person_id) return res.status(403).json({ error: 'Tu usuario no está enlazado a un empleado.' });
  await autoStartSlots(db);
  await autoStopMachines(db);
  const { personId, all } = viewedPerson(req);
  const occ = await currentShift(db);
  const person = personId ? await db.prepare('SELECT id, name FROM people WHERE id = ?').get(personId) : null;

  let cards = [];
  if (all) {
    const machines = await db.prepare('SELECT * FROM machines WHERE type = ANY(?) ORDER BY type, number').all(PRODUCTION_TYPES);
    const slots = occ ? await db.prepare(`${SLOT_SELECT} WHERE ss.shift_id = ? AND ss.work_date = ?::date`).all(occ.shift_id, occ.date) : [];
    for (const m of machines) cards.push(await machineCard(m, slots.find((s) => s.machine_id === m.id) || null, null));
  } else {
    const slots = await personSlotsNow(db, personId, occ);
    const machines = slots.length ? await db.prepare('SELECT * FROM machines WHERE id = ANY(?) ORDER BY type, number').all(slots.map((s) => s.machine_id)) : [];
    for (const m of machines) cards.push(await machineCard(m, slots.find((s) => s.machine_id === m.id), personId));
  }
  const typeOrder = Object.fromEntries(PRODUCTION_TYPES.map((t, i) => [t, i]));
  cards = cards.sort((a, b) => (typeOrder[a.machine.type] ?? 9) - (typeOrder[b.machine.type] ?? 9) || a.machine.number - b.machine.number);

  res.set('Cache-Control', 'no-store');
  res.json({
    user_id: req.user.id,
    requests: canAuthorizeFinish(req.user) ? await pendingRequests() : [],
    shift: occ ? { label: occ.label, name: occ.name, date: occ.date, start_time: occ.start_time, end_time: occ.end_time, color: occ.shift.color } : null,
    person, all,
    machines: cards,
    upcoming: all ? [] : await upcomingSlots(personId, occ)
  });
}));

// ---------------------------------------------------------------- Acciones

function action(handler) {
  return asyncHandler(async (req, res) => {
    const tx = await db.beginTransaction();
    let result;
    try {
      result = await handler(tx, req);
      await tx.commit();
    } catch (error) {
      await tx.rollback();
      if (error instanceof HeavyWarning) return res.status(422).json({ error: error.message, heavy: { net: error.net, perStop: error.perStop } });
      if (error instanceof DispatchError) return res.status(400).json({ error: error.message });
      if (error.code === '23505') return res.status(409).json({ error: 'Otra persona registró al mismo tiempo. Actualiza e inténtalo de nuevo.' });
      throw error;
    }
    for (const line of [].concat(result?.log || [])) await logActivity(req, line);
    const message = [result?.message, ...(tx.notices || [])].filter(Boolean).join(' ') || null;
    res.json({ ok: true, ...(result?.data || {}), message });
  });
}

const codeOf = async (tx, id) => (await orderInfos(tx, [id]))[id]?.code || `OP ${id}`;

router.post('/maquina/:id/iniciar', canAdd, action(async (tx, req) => {
  const machineId = Number(req.params.id) || 0;
  await authorizeMachine(tx, req, machineId);
  const { machine } = await startProduction(tx, machineId);
  const m = machineCode(machine.type, machine.number);
  return { log: `Inició producción en ${m} (Modo operador)`, message: `${m} en marcha: ya puedes registrar.` };
}));

router.post('/maquina/:id/montar', canAdd, action(async (tx, req) => {
  const machineId = Number(req.params.id) || 0;
  await authorizeMachine(tx, req, machineId);
  const r = await mountRoll(tx, machineId, req.body.code, req.user.id, { allowConsumed: false });
  const m = machineCode(r.machine.type, r.machine.number);
  return {
    log: `Montó el rollo ${r.roll.code} en ${m} para ${r.info.code} (Modo operador)${r.previous ? ` (consumido ${r.previous})` : ''}`,
    message: `Rollo ${r.roll.code} montado en ${m}.${r.previous ? ` ${r.previous} quedó como consumido.` : ''}`
  };
}));

router.post('/maquina/:id/registrar', canAdd, action(async (tx, req) => {
  const machineId = Number(req.params.id) || 0;
  const b = req.body || {};
  // Registro hecho sin internet: trae su identificador (para no duplicarlo) y la hora en que se pesó.
  const clientId = cleanClientId(b.client_id);
  if (clientId) {
    const done = await tx.prepare('SELECT record_id, message FROM operator_offline_ops WHERE client_id = ?').get(clientId);
    if (done) return { data: { record_id: done.record_id, duplicate: true }, message: done.message || 'Ya estaba registrado.' };
  }
  const when = captureTime(clientId ? b.captured_at : null);
  if (when.error) throw new DispatchError(when.error);
  const { operatorId } = await authorizeMachine(tx, req, machineId, when.ms);
  // El operador registra con la balanza o el teclado; el peso «manual» queda para el Registro de producción.
  const input = {
    gross: b.gross, tare_apply: Boolean(b.tare_apply), tare_id: b.tare_id, units: b.units, source: 'teclado',
    source_code: b.source_code, source_record_id: b.source_record_id, with_previous: Boolean(b.with_previous),
    operator_id: operatorId
  };
  const active = await tx.prepare('SELECT production_order_id FROM machine_assignments WHERE machine_id = ? AND queue_position = 0').get(machineId);
  if (active) await heavyCheck(tx, b, active.production_order_id);
  // La orden no termina sola: al cumplir la meta queda esperando la autorización del supervisor.
  const r = await registerPiece(tx, machineId, input, req.user.id, when.ms, { autoFinish: false });
  if (when.offline) await tx.prepare('UPDATE production_records SET captured_at = ? WHERE id = ?').run(new Date(when.ms).toISOString(), r.record.id);
  const m = machineCode(r.machine.type, r.machine.number);
  const piece = `${PIECE_LABELS[r.record.piece_type]} ${r.record.sequence}`;
  const offlineNote = when.offline && when.ms < Date.now() - 60000 ? `, pesado sin internet a las ${new Date(when.ms).toLocaleTimeString('es-EC', { timeZone: 'America/Guayaquil', hour: '2-digit', minute: '2-digit' })}` : '';
  const logs = [`Registró ${piece} (${r.record.code}) de ${r.info.code} en ${m}: ${Number(r.record.net_kg).toFixed(2)} kg neto${r.record.units ? `, ${r.record.units} fundas` : ''} (Modo operador${offlineNote})`];
  let extra = '';
  if (r.progress?.reached) {
    const created = await requestFinish(tx, { productionOrderId: r.info.id, machineId, kind: 'meta', reason: 'Meta cumplida', userId: req.user.id });
    if (created) logs.push(`Pidió autorización para terminar ${r.info.code} en ${m}: meta cumplida`);
    extra = ` ✔ Meta cumplida: ${r.info.code} espera la autorización del supervisor para terminar.`;
  }
  const message = `${piece} de ${r.info.code} registrado: ${Number(r.record.net_kg).toFixed(2)} kg.${extra}`;
  if (clientId) {
    await tx.prepare('INSERT INTO operator_offline_ops (client_id, user_id, record_id, message) VALUES (?, ?, ?, ?)').run(clientId, req.user.id, r.record.id, message);
  }
  return {
    log: logs,
    data: { record_id: r.record.id, code: r.record.code, reached: Boolean(r.progress?.reached) },
    message
  };
}));

// El operador pide terminar la orden en marcha antes de la meta (motivo obligatorio).
router.post('/maquina/:id/solicitar-fin', canAdd, action(async (tx, req) => {
  const machineId = Number(req.params.id) || 0;
  await authorizeMachine(tx, req, machineId);
  const { text, error } = cleanNote(req.body.reason, 'el motivo para terminar');
  if (error) throw new DispatchError(error);
  const active = await tx.prepare('SELECT production_order_id FROM machine_assignments WHERE machine_id = ? AND queue_position = 0').get(machineId);
  if (!active) throw new DispatchError('La máquina no tiene una orden en marcha.');
  const code = await codeOf(tx, active.production_order_id);
  const created = await requestFinish(tx, { productionOrderId: active.production_order_id, machineId, kind: 'anticipado', reason: text, userId: req.user.id });
  if (!created) throw new DispatchError(`${code} ya espera la autorización del supervisor.`);
  const mrow = await tx.prepare('SELECT type, number FROM machines WHERE id = ?').get(machineId);
  const m = machineCode(mrow.type, mrow.number);
  return { log: `Pidió autorización para terminar ${code} en ${m} antes de la meta. Motivo: ${text}`, message: `Se pidió al supervisor terminar ${code}.` };
}));

async function lockRequest(tx, id) {
  const r = await tx.prepare('SELECT * FROM production_finish_requests WHERE id = ? FOR UPDATE').get(id);
  if (!r) throw new DispatchError('No se encontró la solicitud.');
  if (r.status !== 'pendiente') throw new DispatchError('Esta solicitud ya fue revisada.');
  return r;
}

// El supervisor verificó la producción y autoriza terminar: la orden termina y entra la siguiente de la cola.
router.post('/solicitud/:id/autorizar', canAuthorize, action(async (tx, req) => {
  const r = await lockRequest(tx, Number(req.params.id) || 0);
  const code = await codeOf(tx, r.production_order_id);
  const active = r.machine_id ? await tx.prepare('SELECT production_order_id FROM machine_assignments WHERE machine_id = ? AND queue_position = 0').get(r.machine_id) : null;
  if (!active || active.production_order_id !== r.production_order_id) {
    await tx.prepare(`UPDATE production_finish_requests SET status = 'anulada', reviewed_by = ?, reviewed_at = now(), review_note = ? WHERE id = ?`)
      .run(req.user.id, 'La orden ya no estaba en la máquina', r.id);
    return { log: `Anuló la solicitud de fin de ${code}: la orden ya no estaba en la máquina`, message: `${code} ya no está en la máquina: la solicitud quedó anulada.` };
  }
  const f = await finishOrder(tx, r.machine_id, req.user.id);
  await tx.prepare(`UPDATE production_finish_requests SET status = 'autorizada', reviewed_by = ?, reviewed_at = now(), review_note = ? WHERE id = ?`)
    .run(req.user.id, String(req.body.note || '').trim().slice(0, 300) || null, r.id);
  const m = machineCode(f.machine.type, f.machine.number);
  const enteredCode = f.entered ? await codeOf(tx, f.entered) : null;
  const logs = [`Autorizó terminar ${code} en ${m} (${r.kind === 'meta' ? 'meta cumplida' : `antes de la meta: ${r.reason}`})`];
  let extra = '';
  for (const x of f.followers || []) {
    const c = await codeOf(tx, x.id);
    logs.push(`${c} terminada automáticamente: se imprimieron todos los rollos de ${code}`);
    extra += ` ${c} (impresión) también terminó.`;
  }
  return { log: logs, message: `${code} terminada en ${m}.${enteredCode ? ` Entró ${enteredCode}.` : ' La máquina quedó libre.'}${extra}` };
}));

// El supervisor rechaza: la orden sigue en la máquina y el operador ve el motivo.
router.post('/solicitud/:id/rechazar', canAuthorize, action(async (tx, req) => {
  const r = await lockRequest(tx, Number(req.params.id) || 0);
  const { text, error } = cleanNote(req.body.note, 'el motivo del rechazo');
  if (error) throw new DispatchError(error);
  await tx.prepare(`UPDATE production_finish_requests SET status = 'rechazada', reviewed_by = ?, reviewed_at = now(), review_note = ? WHERE id = ?`)
    .run(req.user.id, text, r.id);
  const code = await codeOf(tx, r.production_order_id);
  return { log: `Rechazó terminar ${code}. Motivo: ${text}`, message: `Rechazaste terminar ${code}: sigue en la máquina.` };
}));

export default router;
