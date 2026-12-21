// Modo operador ("/operador"): pantalla propia del operador de planta.
// Ve solo las máquinas donde trabaja en el turno en curso (operador o ayudante), la programación de ese turno
// y registra los rollos o bultos que produce. El Administrador entra también y puede ver la pantalla de cualquier operador.
import express, { Router } from 'express';
import db from '../db/index.js';
import { hasPermission } from '../auth.js';
import { asyncHandler } from '../asyncHandler.js';
import { logActivity } from '../activityLog.js';
import { employeesWithAreas } from '../jobPositions.js';
import { canEnterOperatorMode, isAdmin, isOperatorOnly, roleInSlot, allocationPct, OPERATOR_WINDOW } from '../operatorMode.js';
import { STATUS_LABELS } from '../production/dispatch.js';
import { DispatchError, autoStopMachines, machineHeader, startProduction } from '../production/dispatchStore.js';
import { HeavyWarning, heavyCheck } from '../production/heavyCheck.js';
import { autoStartSlots, dateText, getShifts } from '../production/shiftStore.js';
import { addDays, currentOccurrence, plantNow, plantToday, slotShortLabel, slotWindow, UNIT_LABELS } from '../production/shiftPlan.js';
import { AREAS, PIECE_LABELS, PIECE_PLURAL, areaByMachineType, orderProgress, pieceSlots, progressLabel } from '../production/records.js';
import { getTares, mountRoll, mountedRoll, orderInfos, pendingSourceRolls, recordedBySlots, recordsOf, registerPiece } from '../production/recordStore.js';
import { machineCode } from '../production/machineSpecs.js';

const router = Router();
router.use(express.json({ limit: '50kb' }));

const PRODUCTION_TYPES = AREAS.map((a) => a.machineType);

function denied(res, action = 'consultar') {
  return res.status(403).render('403', { windowKey: OPERATOR_WINDOW, action });
}

// Entrada: Administrador, o usuario con el permiso enlazado a un empleado.
router.use((req, res, next) => {
  if (!req.user) return res.redirect(`/login?redirect=${encodeURIComponent(req.originalUrl)}`);
  if (!isAdmin(req.user) && !hasPermission(req.user, OPERATOR_WINDOW, 'consultar')) {
    return req.accepts('html') && req.method === 'GET' ? denied(res) : res.status(403).json({ error: 'No tienes acceso al Modo operador.' });
  }
  next();
});

const canAdd = (req, res, next) => {
  if (!hasPermission(req.user, OPERATOR_WINDOW, 'agregar')) return res.status(403).json({ error: 'Tu perfil no puede registrar producción.' });
  if (!canEnterOperatorMode(req.user)) return res.status(403).json({ error: 'Tu usuario no está enlazado a un empleado.' });
  next();
};

// Persona cuya pantalla se muestra: la del usuario; el Administrador puede elegir otra (0 = todas las máquinas).
function viewedPerson(req) {
  if (!isAdmin(req.user)) return { personId: req.user.person_id || null, all: false };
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
async function authorizeMachine(tx, req, machineId) {
  await autoStartSlots(tx);
  if (isAdmin(req.user)) return { operatorId: undefined };
  const occ = await currentShift(tx);
  if (!occ) throw new DispatchError('No hay un turno en curso: no se puede registrar producción ahora.');
  const slot = (await personSlotsNow(tx, req.user.person_id, occ)).find((s) => s.machine_id === machineId);
  if (!slot) throw new DispatchError('Esta máquina no está asignada a ti en el turno en curso.');
  if (slot.status === 'cerrado') throw new DispatchError('Tu turno en esta máquina ya está cerrado.');
  // El operador queda como autor de la pieza; el ayudante registra a nombre del operador del turno.
  return { operatorId: roleInSlot(slot, req.user.person_id) === 'operador' ? req.user.person_id : undefined };
}

// ---------------------------------------------------------------- Pantalla

router.get('/', asyncHandler(async (req, res) => {
  const admin = isAdmin(req.user);
  if (!admin && !req.user.person_id) {
    return res.render('operator/index', { notLinked: true, admin, operatorOnly: isOperatorOnly(req.user), employees: [], tares: [], person: null, can: {} });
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
    can: { add: hasPermission(req.user, OPERATOR_WINDOW, 'agregar') && (admin || Boolean(req.user.person_id)) }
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
  return {
    id: info.id, code: info.code, process: info.process, product: info.product, client: info.client, order: info.order,
    measure: info.measure, color: info.color, kgPerStop: info.kgPerStop, perBundle: info.perBundle, isManual: info.isManual,
    sealSourceProcess: info.sealSourceProcess, sourcePo: info.sourcePo, sourceRolls: info.sourceRolls,
    progress, progressLabel: progressLabel(info.process, progress),
    next: slots.find((s) => s.kind === 'esperando')?.sequence || null,
    records: records.slice(-8).reverse().map((r) => ({
      id: r.id, code: r.code, sequence: r.sequence, piece_type: r.piece_type, net_kg: r.net_kg, gross_kg: r.gross_kg, units: r.units,
      status: r.status, created_at: r.created_at, operator: r.operator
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
    plan: await slotPlan(slot?.id, machine.id),
    mounted: machine.type === 'selladora' ? await (async () => {
      const m = await mountedRoll(db, machine.id);
      return m ? { code: m.code, production_order_id: m.production_order_id, net_kg: Number(m.net_kg) } : null;
    })() : null,
    tare: await tareState(machine.id)
  };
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
  const admin = isAdmin(req.user);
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
  const { operatorId } = await authorizeMachine(tx, req, machineId);
  const b = req.body || {};
  // El operador registra con la balanza o el teclado; el peso «manual» queda para el Registro de producción.
  const input = {
    gross: b.gross, tare_apply: Boolean(b.tare_apply), tare_id: b.tare_id, units: b.units, source: 'teclado',
    source_code: b.source_code, source_record_id: b.source_record_id, with_previous: Boolean(b.with_previous),
    operator_id: operatorId
  };
  const active = await tx.prepare('SELECT production_order_id FROM machine_assignments WHERE machine_id = ? AND queue_position = 0').get(machineId);
  if (active) await heavyCheck(tx, b, active.production_order_id);
  const r = await registerPiece(tx, machineId, input, req.user.id);
  const m = machineCode(r.machine.type, r.machine.number);
  const piece = `${PIECE_LABELS[r.record.piece_type]} ${r.record.sequence}`;
  const enteredCode = r.entered ? await codeOf(tx, r.entered) : null;
  const logs = [`Registró ${piece} (${r.record.code}) de ${r.info.code} en ${m}: ${Number(r.record.net_kg).toFixed(2)} kg neto${r.record.units ? `, ${r.record.units} fundas` : ''} (Modo operador)`];
  if (r.finished) logs.push(`${r.info.code} terminada automáticamente al cumplir la meta en ${m}`);
  let extra = '';
  for (const f of r.followers || []) {
    const code = await codeOf(tx, f.id);
    logs.push(`${code} terminada automáticamente: se imprimieron todos los rollos de ${r.info.code}`);
    extra += ` ${code} (impresión) también terminó.`;
  }
  const finished = r.finished ? ` ✔ Meta cumplida: ${r.info.code} terminada.${enteredCode ? ` Entró ${enteredCode}.` : ' La máquina quedó libre.'}` : '';
  return {
    log: logs,
    data: { record_id: r.record.id, code: r.record.code, finished: r.finished },
    message: `${piece} registrado: ${Number(r.record.net_kg).toFixed(2)} kg.${finished}${extra}`
  };
}));

export default router;
