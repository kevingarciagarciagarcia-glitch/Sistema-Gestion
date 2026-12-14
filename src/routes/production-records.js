// Producción › Registro de producción: estación de pesaje por área, etiquetas y producción realizada.
import express, { Router } from 'express';
import db from '../db/index.js';
import { hasPermission, requirePermission } from '../auth.js';
import { asyncHandler } from '../asyncHandler.js';
import { logActivity } from '../activityLog.js';
import { employeesWithAreas } from '../jobPositions.js';
import { MACHINE_TYPES, machineCode } from '../production/machineSpecs.js';
import { STATUS_LABELS } from '../production/dispatch.js';
import { DispatchError, autoStopMachines, machineHeader, startProduction } from '../production/dispatchStore.js';
import { dateText, getShifts } from '../production/shiftStore.js';
import { addDays, isDate, plantToday } from '../production/shiftPlan.js';
import {
  AREAS, PIECE_LABELS, PIECE_PLURAL, SOURCE_LABELS, areaByMachineType, areaOf, cleanReason, code128Svg, isHeavy, netWeight,
  orderProgress, pieceSlots, progressLabel, round2, toCsv
} from '../production/records.js';
import {
  correctRecord, deleteRecord, finishOrder, getTares, labelData, mountRoll, mountedRoll, orderInfos, peekCurrentSlot, pendingSourceRolls,
  progressByOrders, recordView, recordsOf, registerAdditional, registerPiece, traceOf, voidRecord
} from '../production/recordStore.js';

const router = Router();
router.use(express.json({ limit: '50kb' }));

const canView = requirePermission('registrar_produccion', 'consultar');
const canAdd = requirePermission('registrar_produccion', 'agregar');
const canEdit = requirePermission('registrar_produccion', 'modificar');
const canVoid = requirePermission('registrar_produccion', 'eliminar');
const canAdditional = requirePermission('registrar_rollo_adicional', 'agregar');
const canDelete = requirePermission('eliminar_registro_produccion', 'eliminar');
const canSeeDone = requirePermission('produccion_realizada', 'consultar');
const label = (m) => machineCode(m.type, m.number);

function canSeeLabels(req, res, next) {
  const ok = ['registrar_produccion', 'produccion_realizada', 'ordenes_produccion'].some((w) => hasPermission(req.user, w, 'consultar'));
  if (!ok) return res.status(403).render('403', { windowKey: 'registrar_produccion', action: 'consultar' });
  next();
}

// Empleados con las áreas de producción de sus cargos (para filtrar operadores por tipo de máquina).
async function employees() {
  return employeesWithAreas(db);
}

async function machinesOfArea(areaKey) {
  const area = areaOf(areaKey);
  if (!area) return [];
  return db.prepare('SELECT * FROM machines WHERE type = ? ORDER BY number').all(area.machineType);
}

// ---------------------------------------------------------------- Estación «Registrar»

router.get('/', canView, asyncHandler(async (req, res) => {
  res.render('production/records', {
    areas: AREAS,
    employees: await employees(),
    tares: await getTares(db, { activeOnly: true }),
    pieceLabels: PIECE_LABELS,
    piecePlural: PIECE_PLURAL,
    statusLabels: STATUS_LABELS,
    can: {
      add: hasPermission(req.user, 'registrar_produccion', 'agregar'),
      edit: hasPermission(req.user, 'registrar_produccion', 'modificar'),
      void: hasPermission(req.user, 'registrar_produccion', 'eliminar'),
      manual: hasPermission(req.user, 'registrar_produccion_manual', 'agregar'),
      additional: hasPermission(req.user, 'registrar_rollo_adicional', 'agregar'),
      done: hasPermission(req.user, 'produccion_realizada', 'consultar'),
      open: hasPermission(req.user, 'ordenes_produccion', 'consultar')
    }
  });
}));

// Máquinas del área con su orden en marcha y el avance.
router.get('/datos', canView, asyncHandler(async (req, res) => {
  const area = areaOf(String(req.query.area || '')) || AREAS[0];
  await autoStopMachines(db);
  const machines = await machinesOfArea(area.key);
  const ids = machines.map((m) => m.id);
  const active = ids.length ? await db.prepare(`
    SELECT ma.machine_id, ma.production_order_id FROM machine_assignments ma WHERE ma.machine_id = ANY(?) AND ma.queue_position = 0
  `).all(ids) : [];
  const poIds = active.map((a) => a.production_order_id);
  const infos = await orderInfos(db, poIds);
  const progress = await progressByOrders(db, poIds);
  const slots = await peekCurrentSlot(db, ids);
  res.json({
    area: area.key,
    machines: machines.map((m) => {
      const a = active.find((x) => x.machine_id === m.id);
      const info = a ? infos[a.production_order_id] : null;
      const p = a ? progress[a.production_order_id] : null;
      return {
        ...machineHeader(m), shift: slots[m.id] || null,
        order: info ? { id: info.id, code: info.code, product: info.product, client: info.client, pieces: p.pieces, expected: p.expected, pct: p.pct, label: progressLabel(info.process, p) } : null
      };
    })
  });
}));

async function orderDetail(info) {
  const records = await recordsOf(db, info.id);
  const progress = orderProgress(info, records);
  return {
    id: info.id, code: info.code, process: info.process, status: info.status, product: info.product, client: info.client,
    order: info.order, measure: info.measure, color: info.color, kgToProduce: info.kgToProduce, kgPerStop: info.kgPerStop,
    quantity: info.quantity, perBundle: info.perBundle, isManual: info.isManual,
    sourcePo: info.sourcePo, sourceFinished: info.sourceFinished, sourceRolls: info.sourceRolls,
    sealSourceProcess: info.sealSourceProcess,
    progress, progressLabel: progressLabel(info.process, progress),
    records, slots: pieceSlots(records, progress.expected).map((s) => ({ kind: s.kind, sequence: s.sequence, id: s.record?.id || null })),
    pendingRolls: (await pendingSourceRolls(db, info)).map((r) => ({ id: r.id, code: r.code, sequence: r.sequence, net_kg: Number(r.net_kg) }))
  };
}

async function tareState(machineId) {
  const row = await db.prepare('SELECT apply, tare_id FROM machine_tare WHERE machine_id = ?').get(machineId);
  return row ? { apply: row.apply, tare_id: row.tare_id } : { apply: false, tare_id: null };
}

// Detalle de una máquina: orden en marcha, piezas, rollo montado, última terminada.
router.get('/maquina/:id', canView, asyncHandler(async (req, res) => {
  await autoStopMachines(db);
  const machine = await db.prepare('SELECT * FROM machines WHERE id = ?').get(Number(req.params.id) || 0);
  if (!machine) return res.status(404).json({ error: 'No se encontró la máquina' });
  const area = areaByMachineType(machine.type);
  if (!area) return res.status(400).json({ error: 'Este tipo de máquina no registra producción.' });
  const active = await db.prepare('SELECT production_order_id, started_at FROM machine_assignments WHERE machine_id = ? AND queue_position = 0').get(machine.id);
  const info = active ? (await orderInfos(db, [active.production_order_id]))[active.production_order_id] : null;
  const last = await db.prepare(`
    SELECT h.production_order_id, h.finished_at FROM machine_order_history h
    JOIN production_orders po ON po.id = h.production_order_id AND po.status = 'terminada'
    WHERE h.machine_id = ? ORDER BY h.finished_at DESC, h.id DESC LIMIT 1
  `).get(machine.id);
  const lastInfo = last ? (await orderInfos(db, [last.production_order_id]))[last.production_order_id] : null;
  const lastProgress = lastInfo ? (await progressByOrders(db, [lastInfo.id]))[lastInfo.id] : null;
  const mounted = machine.type === 'selladora' ? await mountedRoll(db, machine.id) : null;
  res.json({
    machine: { ...machineHeader(machine), area: area.key, piece: area.piece },
    shift: (await peekCurrentSlot(db, [machine.id]))[machine.id] || null,
    tare: await tareState(machine.id),
    order: info ? await orderDetail(info) : null,
    started_at: active?.started_at || null,
    mounted: mounted ? { code: mounted.code, production_order_id: mounted.production_order_id, net_kg: Number(mounted.net_kg) } : null,
    last: lastInfo ? { id: lastInfo.id, code: lastInfo.code, product: lastInfo.product, label: progressLabel(lastInfo.process, lastProgress), pct: lastProgress.pct } : null
  });
}));

// Datos para el «Rollo adicional» de una orden terminada.
router.get('/orden/:id', canView, asyncHandler(async (req, res) => {
  const id = Number(req.params.id) || 0;
  const info = (await orderInfos(db, [id]))[id];
  if (!info) return res.status(404).json({ error: 'No se encontró la orden' });
  const last = await db.prepare(`
    SELECT m.* FROM machine_order_history h JOIN machines m ON m.id = h.machine_id
    WHERE h.production_order_id = ? ORDER BY h.finished_at DESC, h.id DESC LIMIT 1
  `).get(id);
  res.json({
    order: await orderDetail(info),
    machine: last ? { ...machineHeader(last), piece: areaOf(info.process).piece } : null,
    machines: (await machinesOfArea(info.process)).map(machineHeader),
    tare: last ? await tareState(last.id) : { apply: false, tare_id: null }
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

function weightInput(req) {
  const b = req.body || {};
  const source = b.source === 'manual' ? 'manual' : 'teclado';
  if (source === 'manual' && !hasPermission(req.user, 'registrar_produccion_manual', 'agregar')) {
    throw new DispatchError('No tienes permiso para ingresar el peso manualmente.');
  }
  return {
    gross: b.gross, tare_apply: Boolean(b.tare_apply), tare_id: b.tare_id, units: b.units, source,
    source_code: b.source_code, source_record_id: b.source_record_id, with_previous: Boolean(b.with_previous),
    operator_id: b.operator_id, machine_id: b.machine_id
  };
}

// Aviso «¿Seguro?» si el neto pasa de 2 × kg por parada (se reenvía con confirm_heavy).
async function heavyCheck(tx, req, productionOrderId) {
  if (req.body.confirm_heavy) return;
  const info = (await orderInfos(tx, [productionOrderId]))[productionOrderId];
  if (!info || info.process === 'sellado') return;
  const tare = req.body.tare_apply ? await tx.prepare(req.body.tare_id
    ? 'SELECT kg FROM production_tares WHERE id = ?' : `SELECT kg FROM production_tares WHERE area = ? AND active ORDER BY is_default DESC, id LIMIT 1`)
    .get(req.body.tare_id ? Number(req.body.tare_id) : info.process) : null;
  const w = netWeight({ gross: req.body.gross, applyTare: Boolean(tare), tareKg: tare?.kg });
  if (!w.error && isHeavy(w.net, info.kgPerStop)) throw new HeavyWarning(w.net, info.kgPerStop);
}

class HeavyWarning extends DispatchError {
  constructor(net, perStop) {
    super(`El peso neto (${net} kg) es más del doble de los kg por parada (${perStop} kg). ¿Es correcto?`);
    this.net = net;
    this.perStop = perStop;
  }
}

function finishMessage(code, mlabel, result, enteredCode) {
  return result.finished ? ` ✔ Meta cumplida: ${code} finalizada en ${mlabel}.${enteredCode ? ` Entró ${enteredCode}.` : ' La máquina quedó libre.'}` : '';
}

// El operador inicia la producción de la orden que entró (En preparación → En marcha).
router.post('/maquina/:id/iniciar', canAdd, action(async (tx, req) => {
  const { machine } = await startProduction(tx, Number(req.params.id) || 0);
  const m = label(machine);
  return { log: `Inició producción en ${m}`, message: `${m} en marcha: ya puedes registrar.` };
}));

router.post('/maquina/:id/registrar', canAdd, action(async (tx, req) => {
  const machineId = Number(req.params.id) || 0;
  const input = weightInput(req);
  const active = await tx.prepare('SELECT production_order_id FROM machine_assignments WHERE machine_id = ? AND queue_position = 0').get(machineId);
  if (active) await heavyCheck(tx, req, active.production_order_id);
  const r = await registerPiece(tx, machineId, input, req.user.id);
  const m = label(r.machine);
  const piece = `${PIECE_LABELS[r.record.piece_type]} ${r.record.sequence}`;
  const enteredCode = r.entered ? await codeOf(tx, r.entered) : null;
  const logs = [`Registró ${piece} (${r.record.code}) de ${r.info.code} en ${m}: ${Number(r.record.net_kg).toFixed(2)} kg neto${r.record.units ? `, ${r.record.units} fundas` : ''}${input.source === 'manual' ? ' (peso manual)' : ''}`];
  if (r.finished) logs.push(`${r.info.code} terminada automáticamente al cumplir la meta en ${m}`);
  let extra = '';
  for (const f of r.followers || []) {
    const code = await codeOf(tx, f.id);
    logs.push(`${code} terminada automáticamente: se imprimieron todos los rollos de ${r.info.code}`);
    extra += ` ${code} (impresión) también terminó.`;
  }
  return {
    log: logs,
    data: { record_id: r.record.id, code: r.record.code, finished: r.finished, entered: r.entered },
    message: `${piece} registrado: ${Number(r.record.net_kg).toFixed(2)} kg.${finishMessage(r.info.code, m, r, enteredCode)}${extra}`
  };
}));

router.post('/maquina/:id/montar', canAdd, action(async (tx, req) => {
  const r = await mountRoll(tx, Number(req.params.id) || 0, req.body.code, req.user.id, {
    allowConsumed: Boolean(req.body.allow_consumed) && hasPermission(req.user, 'registrar_produccion', 'modificar')
  });
  return {
    log: `Montó el rollo ${r.roll.code} en ${label(r.machine)} para ${r.info.code}${r.previous ? ` (consumido ${r.previous})` : ''}`,
    message: `Rollo ${r.roll.code} montado en ${label(r.machine)}.${r.previous ? ` ${r.previous} quedó como consumido.` : ''}`
  };
}));

router.post('/maquina/:id/finalizar', canEdit, action(async (tx, req) => {
  const { reason, error } = cleanReason(req.body.reason, 'el motivo para finalizar la orden');
  if (error) throw new DispatchError(error);
  const r = await finishOrder(tx, Number(req.params.id) || 0, req.user.id);
  const code = await codeOf(tx, r.finished);
  const enteredCode = r.entered ? await codeOf(tx, r.entered) : null;
  return {
    log: `Finalizó ${code} en ${label(r.machine)} antes de la meta. Motivo: ${reason}`,
    message: `${code} finalizada en ${label(r.machine)}.${enteredCode ? ` Entró ${enteredCode}.` : ' La máquina quedó libre.'}`
  };
}));

router.post('/orden/:id/adicional', canAdditional, action(async (tx, req) => {
  const { reason, error } = cleanReason(req.body.reason, 'el motivo del rollo adicional');
  if (error) throw new DispatchError(error);
  const input = weightInput(req);
  await heavyCheck(tx, req, Number(req.params.id) || 0);
  const r = await registerAdditional(tx, Number(req.params.id) || 0, input, reason, req.user.id);
  const piece = `${PIECE_LABELS[r.record.piece_type]} ${r.record.sequence}`;
  return {
    log: `Registró ${piece} ADICIONAL (${r.record.code}) en ${r.info.code} (${label(r.machine)}): ${Number(r.record.net_kg).toFixed(2)} kg. Motivo: ${reason}`,
    data: { record_id: r.record.id, code: r.record.code },
    message: `${piece} adicional registrado en ${r.info.code}: ${Number(r.record.net_kg).toFixed(2)} kg.`
  };
}));

router.post('/pieza/:id/corregir', canEdit, action(async (tx, req) => {
  const { reason, error } = cleanReason(req.body.reason, 'el motivo de la corrección');
  if (error) throw new DispatchError(error);
  const r = await correctRecord(tx, Number(req.params.id) || 0, weightInput(req), reason, req.user.id);
  const code = await codeOf(tx, r.record.production_order_id);
  return {
    log: `Corrigió ${r.record.code} de ${code}: ${r.before.toFixed(2)} a ${Number(r.record.net_kg).toFixed(2)} kg neto. Motivo: ${reason}`,
    message: `${r.record.code} corregido.${r.finished ? ` ✔ Meta cumplida: ${code} finalizada.` : ''}`
  };
}));

router.post('/pieza/:id/anular', canVoid, action(async (tx, req) => {
  const { reason, error } = cleanReason(req.body.reason, 'el motivo de la anulación');
  if (error) throw new DispatchError(error);
  const r = await voidRecord(tx, Number(req.params.id) || 0, reason, req.user.id);
  const code = await codeOf(tx, r.record.production_order_id);
  const logs = [`Anuló ${r.record.code} de ${code}. Motivo: ${reason}`];
  if (r.reopened) logs.push(`${code} volvió a «En proceso» al anular ${r.record.code}`);
  return {
    log: logs,
    message: `${r.record.code} anulado.${r.reopened ? ` ${code} volvió a la máquina («En proceso»).` : ''}${r.blocked ? ` ${code} sigue terminada: ${r.blocked}` : ''}`
  };
}));

// Eliminar una pieza desde la ficha de la orden: motivo obligatorio y doble confirmación (ELIMINAR).
router.post('/pieza/:id/eliminar', canDelete, action(async (tx, req) => {
  const { reason, error } = cleanReason(req.body.reason, 'el motivo de la eliminación');
  if (error) throw new DispatchError(error);
  if (String(req.body.confirm || '').trim().toUpperCase() !== 'ELIMINAR') throw new DispatchError('Escribe ELIMINAR para confirmar.');
  const r = await deleteRecord(tx, Number(req.params.id) || 0, req.user.id);
  const metaText = (p) => `${p.unit === 'kg' ? round2(p.done).toFixed(2) : p.done} / ${p.unit === 'kg' ? round2(p.goal).toFixed(2) : p.goal} ${p.unit}`;
  const logs = [`Eliminó ${r.record.code} de ${r.info.code} (${Number(r.record.net_kg).toFixed(2)} kg neto${r.record.status === 'anulado' ? ', estaba anulado' : ''}). Meta: ${metaText(r.before)} → ${metaText(r.after)}. Motivo: ${reason}`];
  if (r.reopened) logs.push(`${r.info.code} volvió a «En proceso» al eliminar ${r.record.code}`);
  return {
    log: logs,
    message: `${r.record.code} eliminado. Meta de ${r.info.code}: ${metaText(r.after)}.${r.reopened ? ` ${r.info.code} volvió a la máquina («En proceso»).` : ''}${r.blocked ? ` ${r.info.code} sigue terminada: ${r.blocked}` : ''}`
  };
}));

// ---------------------------------------------------------------- Etiqueta

router.get('/etiqueta/:id', canSeeLabels, asyncHandler(async (req, res) => {
  const data = await labelData(db, Number(req.params.id) || 0);
  if (!data) return res.status(404).send('No se encontró la pieza.');
  res.render('production/record-label', {
    ...data, barcode: code128Svg(data.record.code, { height: 50 }), pieceLabels: PIECE_LABELS,
    auto: req.query.auto === '1'
  });
}));

router.post('/etiqueta/:id/impresa', canSeeLabels, asyncHandler(async (req, res) => {
  const row = await db.prepare(`
    UPDATE production_records SET labels_printed = labels_printed + 1 WHERE id = ? RETURNING code, labels_printed
  `).get(Number(req.params.id) || 0);
  if (!row) return res.status(404).json({ error: 'No se encontró la pieza' });
  if (row.labels_printed > 1) await logActivity(req, `Reimprimió la etiqueta de ${row.code}`);
  res.json({ ok: true });
}));

// ---------------------------------------------------------------- Producción realizada

function parseFilters(q) {
  const today = plantToday();
  const to = isDate(q.hasta) ? q.hasta : today;
  const from = isDate(q.desde) ? q.desde : addDays(to, -6);
  return {
    from: from <= to ? from : to, to,
    shift: Number(q.turno) || null,
    area: areaOf(String(q.area || ''))?.key || null,
    machine: Number(q.maquina) || null,
    operator: Number(q.operador) || null,
    order: String(q.orden || '').trim().slice(0, 40),
    client: String(q.cliente || '').trim().slice(0, 80),
    piece: String(q.pieza || '').trim().slice(0, 40),
    voided: q.anuladas === '1'
  };
}

const DAY_SQL = `COALESCE(ss.work_date, (r.created_at AT TIME ZONE 'America/Guayaquil')::date)`;

async function donePieces(f) {
  const rows = await db.prepare(`
    SELECT r.*, p.name AS operator_name, src.code AS source_code, m.type AS machine_type, m.number AS machine_number,
      ps.code AS shift_code, ps.name AS shift_name, ps.id AS shift_id, ss.work_date, u.full_name AS created_by_name,
      ${DAY_SQL} AS day, po.process,
      COALESCE(eo.extrusion_code, io.impresion_code, se.sellado_code) AS order_code,
      CASE WHEN se.is_manual = 1 THEN se.manual_client ELSE so.client END AS client,
      CASE WHEN se.is_manual = 1 THEN se.manual_product ELSE soi.product END AS product,
      (SELECT string_agg(rr.code, ', ' ORDER BY rr.sequence) FROM bundle_sources bs JOIN production_records rr ON rr.id = bs.roll_record_id
       WHERE bs.bundle_record_id = r.id) AS bundle_source_codes
    FROM production_records r
    JOIN production_orders po ON po.id = r.production_order_id
    LEFT JOIN sales_order_items soi ON soi.id = po.sales_order_item_id
    LEFT JOIN sales_orders so ON so.id = soi.order_id
    LEFT JOIN extrusion_orders eo ON eo.production_order_id = po.id
    LEFT JOIN impresion_orders io ON io.production_order_id = po.id
    LEFT JOIN sellado_orders se ON se.production_order_id = po.id
    LEFT JOIN people p ON p.id = r.operator_id
    LEFT JOIN production_records src ON src.id = r.source_record_id
    LEFT JOIN machines m ON m.id = r.machine_id
    LEFT JOIN shift_slots ss ON ss.id = r.shift_slot_id
    LEFT JOIN production_shifts ps ON ps.id = ss.shift_id
    LEFT JOIN users u ON u.id = r.created_by
    WHERE (${DAY_SQL} BETWEEN ?::date AND ?::date OR ?::text <> '')
      AND (?::int IS NULL OR ss.shift_id = ?::int)
      AND (?::text IS NULL OR po.process = ?::text)
      AND (?::int IS NULL OR r.machine_id = ?::int)
      AND (?::int IS NULL OR r.operator_id = ?::int)
      AND (?::text = '' OR COALESCE(eo.extrusion_code, io.impresion_code, se.sellado_code) ILIKE '%' || ?::text || '%' OR CAST(so.id AS TEXT) = ?::text)
      AND (?::text = '' OR COALESCE(CASE WHEN se.is_manual = 1 THEN se.manual_client ELSE so.client END, '') ILIKE '%' || ?::text || '%')
      AND (?::text = '' OR r.code ILIKE ?::text)
      AND (?::boolean OR r.status = 'valido')
    ORDER BY r.created_at DESC, r.id DESC
    LIMIT 5000
  `).all(f.from, f.to, f.piece, f.shift, f.shift, f.area, f.area, f.machine, f.machine, f.operator, f.operator,
    f.order, f.order, f.order, f.client, f.client, f.piece, f.piece, f.voided);
  return rows.map((r) => ({
    ...recordView({ ...r }), process: r.process, order_code: r.order_code, client: r.client || '', product: r.product || '',
    day: dateText(r.day), shift_code: r.shift_code || null, shift_name: r.shift_name || null, shift_id: r.shift_id || null,
    machine_type: r.machine_type
  }));
}

// Lo planificado en los turnos del rango (para el cumplimiento).
async function plannedInRange(f) {
  const rows = await db.prepare(`
    SELECT sa.unit, SUM(sa.planned_qty) AS qty
    FROM shift_allocations sa JOIN shift_slots ss ON ss.id = sa.shift_slot_id JOIN production_orders po ON po.id = sa.production_order_id
    WHERE ss.work_date BETWEEN ?::date AND ?::date
      AND (?::int IS NULL OR ss.shift_id = ?::int) AND (?::text IS NULL OR po.process = ?::text)
      AND (?::int IS NULL OR ss.machine_id = ?::int) AND (?::int IS NULL OR ss.operator_id = ?::int)
    GROUP BY sa.unit
  `).all(f.from, f.to, f.shift, f.shift, f.area, f.area, f.machine, f.machine, f.operator, f.operator);
  return Object.fromEntries(rows.map((r) => [r.unit, round2(Number(r.qty))]));
}

function aggregate(pieces, planned, progress) {
  const valid = pieces.filter((p) => p.status === 'valido');
  const sum = (list, k) => round2(list.reduce((s, p) => s + (Number(p[k]) || 0), 0));
  const byArea = Object.fromEntries(AREAS.map((a) => {
    const list = valid.filter((p) => p.process === a.key);
    return [a.key, { pieces: list.length, kg: sum(list, 'net_kg'), units: list.reduce((s, p) => s + (p.units || 0), 0) }];
  }));
  const kgRolls = round2(byArea.extrusion.kg + byArea.impresion.kg);
  const millar = round2(byArea.sellado.units / 1000);
  const summary = {
    kg: sum(valid, 'net_kg'), rolls: byArea.extrusion.pieces + byArea.impresion.pieces, bundles: byArea.sellado.pieces, millar,
    byArea, additional: valid.filter((p) => p.is_additional).length, voided: pieces.filter((p) => p.status === 'anulado').length,
    plannedKg: planned.kg || 0, plannedMillar: planned.millar || 0,
    pctKg: planned.kg ? round2((kgRolls / planned.kg) * 100) : null,
    pctMillar: planned.millar ? round2((millar / planned.millar) * 100) : null
  };

  const dayShift = {};
  for (const p of valid) {
    const key = `${p.day}|${p.shift_code || '—'}`;
    const row = dayShift[key] ||= { day: p.day, shift: p.shift_code || '—', shift_name: p.shift_name || 'Sin turno', extrusion: { kg: 0, pieces: 0 }, impresion: { kg: 0, pieces: 0 }, sellado: { kg: 0, pieces: 0, units: 0 } };
    const a = row[p.process];
    a.kg = round2(a.kg + p.net_kg);
    a.pieces += 1;
    if (p.units) a.units = (a.units || 0) + p.units;
  }

  const machines = {};
  for (const p of valid) {
    const key = p.machine || '—';
    const row = machines[key] ||= { machine: key, process: p.process, kg: 0, pieces: 0, units: 0, slots: new Set() };
    row.kg = round2(row.kg + p.net_kg);
    row.pieces += 1;
    row.units += p.units || 0;
    row.slots.add(`${p.day}|${p.shift_code || ''}`);
  }

  const orders = {};
  for (const p of valid) {
    const row = orders[p.production_order_id] ||= {
      id: p.production_order_id, code: p.order_code, process: p.process, client: p.client, product: p.product,
      kg: 0, pieces: 0, units: 0, first: p.created_at, last: p.created_at
    };
    row.kg = round2(row.kg + p.net_kg);
    row.pieces += 1;
    row.units += p.units || 0;
    if (p.created_at < row.first) row.first = p.created_at;
    if (p.created_at > row.last) row.last = p.created_at;
  }
  for (const o of Object.values(orders)) {
    const g = progress[o.id];
    if (g) Object.assign(o, { goal: g.goal, unit: g.unit, done: g.done, pct: g.pct, expected: g.expected, total_pieces: g.pieces, total_kg: g.kg, label: progressLabel(o.process, g) });
  }

  return {
    summary,
    dayShift: Object.values(dayShift).sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : a.shift.localeCompare(b.shift))),
    machines: Object.values(machines).map((m) => ({ ...m, shifts: m.slots.size, perShift: m.slots.size ? round2(m.kg / m.slots.size) : 0, slots: undefined }))
      .sort((a, b) => a.machine.localeCompare(b.machine)),
    orders: Object.values(orders).sort((a, b) => (a.last < b.last ? 1 : -1))
  };
}

router.get('/realizada', canSeeDone, asyncHandler(async (req, res) => {
  const machines = (await db.prepare(`SELECT * FROM machines WHERE type = ANY(?) ORDER BY type, number`).all(AREAS.map((a) => a.machineType)))
    .map(machineHeader);
  const typeOrder = Object.fromEntries(MACHINE_TYPES.map((t, i) => [t.key, i]));
  machines.sort((a, b) => (typeOrder[a.type] ?? 99) - (typeOrder[b.type] ?? 99) || a.number - b.number);
  res.render('production/records-done', {
    areas: AREAS.map((a) => ({ ...a, color: MACHINE_TYPES.find((t) => t.key === a.machineType)?.color || '#334155' })),
    machines,
    shifts: await getShifts(db),
    employees: await employees(),
    filters: parseFilters(req.query),
    pieceLabels: PIECE_LABELS,
    sourceLabels: SOURCE_LABELS,
    can: { open: hasPermission(req.user, 'ordenes_produccion', 'consultar'), register: hasPermission(req.user, 'registrar_produccion', 'consultar') }
  });
}));

router.get('/realizada/datos', canSeeDone, asyncHandler(async (req, res) => {
  const f = parseFilters(req.query);
  const pieces = await donePieces(f);
  const progress = await progressByOrders(db, [...new Set(pieces.map((p) => p.production_order_id))]);
  const data = aggregate(pieces, await plannedInRange(f), progress);
  res.json({ filters: f, ...data, pieces: pieces.slice(0, 1000), total: pieces.length });
}));

router.get('/realizada/exportar', canSeeDone, asyncHandler(async (req, res) => {
  const f = parseFilters(req.query);
  const pieces = await donePieces(f);
  const fmtDate = (iso) => new Date(iso).toLocaleString('es-EC', { timeZone: 'America/Guayaquil' });
  const n = (v) => (v === null || v === undefined ? '' : String(v).replace('.', ','));
  const csv = toCsv(
    ['Código', 'Pieza', 'N°', 'Proceso', 'Orden', 'Cliente', 'Producto', 'Fecha', 'Día de turno', 'Turno', 'Máquina', 'Operador',
      'Bruto (kg)', 'Tara (kg)', 'Neto (kg)', 'Fundas', 'Origen', 'Ingreso', 'Adicional', 'Estado', 'Motivo'],
    pieces.map((p) => [
      p.code, PIECE_LABELS[p.piece_type], p.sequence, areaOf(p.process)?.label, p.order_code, p.client, p.product, fmtDate(p.created_at),
      p.day, p.shift_code || '', p.machine || '', p.operator || '', n(p.gross_kg), n(p.tare_applied ? p.tare_kg : 0), n(p.net_kg),
      p.units ?? '', p.source_code || p.bundle_sources || '', SOURCE_LABELS[p.source] || p.source, p.is_additional ? 'Sí' : '',
      p.status === 'anulado' ? 'Anulado' : 'Válido', p.void_reason || p.additional_reason || p.edit_reason || ''
    ])
  );
  await logActivity(req, `Exportó la producción realizada (${f.from} a ${f.to}, ${pieces.length} piezas)`);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="produccion-realizada-${f.from}-a-${f.to}.csv"`);
  res.send(csv);
}));

// Trazabilidad de una pieza (por id o por código).
router.get('/traza', canSeeDone, asyncHandler(async (req, res) => {
  let id = Number(req.query.id) || 0;
  if (!id && req.query.codigo) {
    const row = await db.prepare('SELECT id FROM production_records WHERE upper(code) = upper(?)').get(String(req.query.codigo).trim());
    id = row?.id || 0;
  }
  const chain = id ? await traceOf(db, id) : null;
  if (!chain) return res.status(404).json({ error: 'No se encontró la pieza' });
  res.json({ chain });
}));

export default router;
