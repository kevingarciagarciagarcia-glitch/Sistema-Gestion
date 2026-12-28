// Registro de producción: operaciones en la base (.claude/Registros.md).
// Bloqueos en el mismo orden que el resto de Planificar producción: máquina → turno → orden.

import { machineCode } from './machineSpecs.js';
import { AREA_LABELS, worksInArea } from '../jobPositions.js';
import { DispatchError, completeActive, lockMachine, promoteFollowers } from './dispatchStore.js';
import { autoStartSlots, dateText, getShifts } from './shiftStore.js';
import { currentOccurrence, slotShortLabel } from './shiftPlan.js';
import { areaByMachineType, areaOf, netWeight, orderProgress, pieceCode, round2 } from './records.js';

const fail = (message) => { throw new DispatchError(message); };

// ---------------------------------------------------------------- Lectura

// Datos de las órdenes para el registro: meta, kg por parada, fundas por bulto, origen…
export async function orderInfos(executor, ids) {
  if (!ids.length) return {};
  const rows = await executor.prepare(`
    SELECT po.id, po.process, po.status, po.sales_order_item_id,
      COALESCE(eo.extrusion_code, io.impresion_code, se.sellado_code) AS code,
      COALESCE(eo.extrusion_number, io.impresion_number, se.sellado_number) AS number,
      eo.kg_to_produce, eo.kg_per_stop,
      COALESCE(eo.roll_width, ieo.roll_width, CASE WHEN se.is_manual = 1 THEN se.manual_roll_width END) AS roll_width,
      COALESCE(eo.thickness, ieo.thickness, CASE WHEN se.is_manual = 1 THEN se.manual_thickness END, soi.thickness) AS thickness,
      COALESCE(eo.color, ieo.color, soi.color) AS color,
      ieo.production_order_id AS imp_source_po, ieo.kg_to_produce AS imp_source_kg, ieo.kg_per_stop AS imp_source_kg_per_stop,
      COALESCE(se.is_manual, 0) AS is_manual,
      CASE WHEN se.is_manual = 1 THEN se.manual_quantity ELSE soi.quantity END AS quantity,
      CASE WHEN se.is_manual = 1 THEN se.manual_qty_per_bundle ELSE soi.qty_per_bundle END AS per_bundle,
      CASE WHEN se.is_manual = 1 THEN se.manual_client ELSE so.client END AS client,
      CASE WHEN se.is_manual = 1 THEN se.manual_product ELSE soi.product END AS product,
      soi.width, soi.length, so.id AS sales_order_id, so.code AS sales_order_code, soi.item_number,
      (SELECT p2.id FROM production_orders p2 WHERE po.process = 'sellado' AND p2.sales_order_item_id = po.sales_order_item_id AND p2.process = 'impresion' LIMIT 1) AS seal_print_po,
      (SELECT p3.id FROM production_orders p3 WHERE po.process = 'sellado' AND p3.sales_order_item_id = po.sales_order_item_id AND p3.process = 'extrusion' LIMIT 1) AS seal_ext_po
    FROM production_orders po
    LEFT JOIN sales_order_items soi ON soi.id = po.sales_order_item_id
    LEFT JOIN sales_orders so ON so.id = soi.order_id
    LEFT JOIN extrusion_orders eo ON eo.production_order_id = po.id
    LEFT JOIN impresion_orders io ON io.production_order_id = po.id
    LEFT JOIN extrusion_orders ieo ON ieo.id = io.extrusion_order_id
    LEFT JOIN sellado_orders se ON se.production_order_id = po.id
    WHERE po.id = ANY(?)
  `).all(ids);
  const sourcePos = [...new Set(rows.map((r) => r.imp_source_po).filter(Boolean))];
  const sourceStats = sourcePos.length ? Object.fromEntries((await executor.prepare(`
    SELECT po.id, po.status, COUNT(r.id) FILTER (WHERE r.status = 'valido')::int AS rolls
    FROM production_orders po LEFT JOIN production_records r ON r.production_order_id = po.id
    WHERE po.id = ANY(?) GROUP BY po.id
  `).all(sourcePos)).map((s) => [s.id, s])) : {};
  return Object.fromEntries(rows.map((r) => {
    const src = sourceStats[r.imp_source_po];
    const measure = r.width != null || r.length != null ? `${r.width ?? '—'}x${r.length ?? '—'}` : null;
    return [r.id, {
      id: r.id, process: r.process, status: r.status, code: r.code || `OP ${r.id}`, number: r.number,
      kgToProduce: r.kg_to_produce != null ? Number(r.kg_to_produce) : null,
      kgPerStop: r.kg_per_stop != null ? Number(r.kg_per_stop) : (r.imp_source_kg_per_stop != null ? Number(r.imp_source_kg_per_stop) : null),
      quantity: r.quantity != null ? Number(r.quantity) : null,
      perBundle: r.per_bundle != null ? Number(r.per_bundle) : null,
      isManual: Boolean(r.is_manual),
      sourcePo: r.imp_source_po || null,
      sourceRolls: src ? src.rolls : 0,
      sourceFinished: src ? src.status === 'terminada' : false,
      sourceKg: r.imp_source_kg != null ? Number(r.imp_source_kg) : null,
      sourceKgPerStop: r.imp_source_kg_per_stop != null ? Number(r.imp_source_kg_per_stop) : null,
      // Sellado: rollos de entrada → impresos si el ítem pasa por impresión; si no, de extrusión.
      sealSourcePo: r.process === 'sellado' && !r.is_manual ? (r.seal_print_po || r.seal_ext_po || null) : null,
      sealSourceProcess: r.process === 'sellado' && !r.is_manual ? (r.seal_print_po ? 'impresion' : r.seal_ext_po ? 'extrusion' : null) : null,
      client: r.client || '', product: r.product || '', measure, color: r.color || '',
      rollWidth: r.roll_width, thickness: r.thickness,
      order: r.is_manual ? 'Sellado manual' : r.sales_order_id ? `Pedido ${r.sales_order_code || `#${r.sales_order_id}`} · Ítem ${r.item_number}` : ''
    }];
  }));
}

const RECORD_SELECT = `
  SELECT r.*, p.name AS operator_name, src.code AS source_code, m.type AS machine_type, m.number AS machine_number,
    ps.code AS shift_code, ss.work_date, u.full_name AS created_by_name,
    (SELECT string_agg(rr.code, ', ' ORDER BY rr.sequence) FROM bundle_sources bs JOIN production_records rr ON rr.id = bs.roll_record_id
     WHERE bs.bundle_record_id = r.id) AS bundle_source_codes
  FROM production_records r
  LEFT JOIN people p ON p.id = r.operator_id
  LEFT JOIN production_records src ON src.id = r.source_record_id
  LEFT JOIN machines m ON m.id = r.machine_id
  LEFT JOIN shift_slots ss ON ss.id = r.shift_slot_id
  LEFT JOIN production_shifts ps ON ps.id = ss.shift_id
  LEFT JOIN users u ON u.id = r.created_by
`;

export function recordView(r) {
  const date = r.work_date ? dateText(r.work_date) : null;
  return {
    id: r.id, code: r.code, production_order_id: r.production_order_id, sequence: r.sequence, piece_type: r.piece_type,
    gross_kg: Number(r.gross_kg), tare_kg: Number(r.tare_kg), tare_applied: r.tare_applied, tare_id: r.tare_id, net_kg: Number(r.net_kg),
    units: r.units, status: r.status, is_additional: r.is_additional, additional_reason: r.additional_reason,
    void_reason: r.void_reason, edit_reason: r.edit_reason, source: r.source,
    source_code: r.source_code || null, bundle_sources: r.bundle_source_codes || null,
    machine: r.machine_type ? machineCode(r.machine_type, r.machine_number) : null, machine_id: r.machine_id,
    shift: date && r.shift_code ? slotShortLabel(date, r.shift_code) : null,
    operator: r.operator_name || null, created_by: r.created_by_name || null,
    created_at: r.created_at instanceof Date ? r.created_at.toISOString() : r.created_at,
    labels_printed: r.labels_printed
  };
}

export async function recordsOf(executor, productionOrderId) {
  const rows = await executor.prepare(`${RECORD_SELECT} WHERE r.production_order_id = ? ORDER BY r.sequence`).all(productionOrderId);
  return rows.map(recordView);
}

// Avance de varias órdenes (listas y tablero): { id: progress }.
export async function progressByOrders(executor, ids) {
  if (!ids.length) return {};
  const infos = await orderInfos(executor, ids);
  const rows = await executor.prepare(`
    SELECT production_order_id, status, net_kg, units FROM production_records WHERE production_order_id = ANY(?)
  `).all(ids);
  const out = {};
  for (const id of ids) {
    const info = infos[id];
    if (!info) continue;
    out[id] = orderProgress(info, rows.filter((r) => r.production_order_id === id));
  }
  return out;
}

// Lo registrado por turno de máquina y orden, en la unidad del turno (kg o millar).
export async function recordedBySlots(executor, slotIds) {
  if (!slotIds.length) return {};
  const rows = await executor.prepare(`
    SELECT r.shift_slot_id, r.production_order_id, po.process,
      SUM(r.net_kg) AS kg, SUM(COALESCE(r.units, 0)) AS units, COUNT(*)::int AS pieces
    FROM production_records r JOIN production_orders po ON po.id = r.production_order_id
    WHERE r.status = 'valido' AND r.shift_slot_id = ANY(?)
    GROUP BY r.shift_slot_id, r.production_order_id, po.process
  `).all(slotIds);
  return Object.fromEntries(rows.map((r) => [`${r.shift_slot_id}|${r.production_order_id}`, {
    qty: r.process === 'sellado' ? round2(Number(r.units) / 1000) : round2(Number(r.kg)),
    kg: round2(Number(r.kg)), pieces: r.pieces
  }]));
}

export async function getTares(executor, { activeOnly = false } = {}) {
  const rows = await executor.prepare(`
    SELECT t.*, (SELECT COUNT(*)::int FROM production_records r WHERE r.tare_id = t.id) AS used
    FROM production_tares t ${activeOnly ? 'WHERE t.active' : ''} ORDER BY t.area, t.is_default DESC, t.name
  `).all();
  return rows.map((t) => ({ ...t, kg: Number(t.kg) }));
}

// Turno en curso de la máquina (se crea si no existe). Cerrado → null.
export async function currentSlot(tx, machineId, nowMs = Date.now()) {
  await autoStartSlots(tx);
  const shifts = (await getShifts(tx)).filter((s) => s.active);
  const occ = currentOccurrence(shifts, nowMs);
  if (!occ) return null;
  await tx.prepare(`
    INSERT INTO shift_slots (machine_id, shift_id, work_date) VALUES (?, ?, ?::date)
    ON CONFLICT (machine_id, shift_id, work_date) DO NOTHING
  `).run(machineId, occ.shift_id, occ.date);
  const slot = await tx.prepare(`
    SELECT ss.*, p.name AS operator_name FROM shift_slots ss LEFT JOIN people p ON p.id = ss.operator_id
    WHERE ss.machine_id = ? AND ss.shift_id = ? AND ss.work_date = ?::date
  `).get(machineId, occ.shift_id, occ.date);
  if (!slot || slot.status === 'cerrado') return null;
  const shift = shifts.find((s) => s.id === occ.shift_id);
  return { ...slot, work_date: dateText(slot.work_date), label: slotShortLabel(occ.date, shift.code), shift_name: shift.name };
}

// Turno en curso sin crear nada (solo lectura, para la pantalla).
export async function peekCurrentSlot(executor, machineIds, nowMs = Date.now()) {
  if (!machineIds.length) return {};
  const shifts = (await getShifts(executor)).filter((s) => s.active);
  const occ = currentOccurrence(shifts, nowMs);
  if (!occ) return {};
  const shift = shifts.find((s) => s.id === occ.shift_id);
  const rows = await executor.prepare(`
    SELECT ss.id, ss.machine_id, ss.status, ss.operator_id, p.name AS operator_name
    FROM shift_slots ss LEFT JOIN people p ON p.id = ss.operator_id
    WHERE ss.machine_id = ANY(?) AND ss.shift_id = ? AND ss.work_date = ?::date
  `).all(machineIds, occ.shift_id, occ.date);
  const out = {};
  for (const id of machineIds) {
    const s = rows.find((r) => r.machine_id === id);
    out[id] = {
      label: slotShortLabel(occ.date, shift.code), shift_name: shift.name, status: s?.status || 'abierto',
      operator: s?.operator_id ? { id: s.operator_id, name: s.operator_name } : null
    };
  }
  return out;
}

// Rollo montado en una selladora.
export async function mountedRoll(executor, machineId) {
  return executor.prepare(`
    SELECT si.*, r.code, r.production_order_id AS roll_po, r.net_kg
    FROM sealing_roll_inputs si JOIN production_records r ON r.id = si.roll_record_id
    WHERE si.machine_id = ? AND si.consumed_at IS NULL
  `).get(machineId);
}

// Impresión: rollos de la extrusión vinculada que todavía no se imprimieron.
export async function pendingSourceRolls(executor, info) {
  if (info.process !== 'impresion' || !info.sourcePo) return [];
  return executor.prepare(`
    SELECT r.id, r.code, r.sequence, r.net_kg FROM production_records r
    WHERE r.production_order_id = ? AND r.status = 'valido'
      AND NOT EXISTS (SELECT 1 FROM production_records p WHERE p.source_record_id = r.id AND p.status = 'valido')
    ORDER BY r.sequence
  `).all(info.sourcePo);
}

// ---------------------------------------------------------------- Escritura

async function lockOrder(tx, productionOrderId) {
  const row = await tx.prepare('SELECT id, status, process FROM production_orders WHERE id = ? FOR UPDATE').get(productionOrderId);
  if (!row) fail('No se encontró la orden de producción');
  return row;
}

async function resolveTare(tx, process, input) {
  if (!input.tare_apply) return { apply: false, tare: null };
  const id = Number(input.tare_id) || null;
  const tare = id
    ? await tx.prepare('SELECT * FROM production_tares WHERE id = ? AND area = ? AND active').get(id, process)
    : await tx.prepare('SELECT * FROM production_tares WHERE area = ? AND active ORDER BY is_default DESC, id LIMIT 1').get(process);
  if (!tare) fail(`No hay una tara activa para ${areaOf(process).label}. Configúrala en Producción › Configuración › Taras.`);
  return { apply: true, tare: { ...tare, kg: Number(tare.kg) } };
}

// El operador elegido debe ser empleado con un cargo del área de la máquina (el del turno se respeta tal cual).
async function resolveOperator(tx, operatorId, slot, machineType) {
  const id = Number(operatorId) || null;
  if (id) {
    if (id === Number(slot?.operator_id)) return id;
    const ok = await tx.prepare(`SELECT 1 FROM person_roles WHERE person_id = ? AND role = 'empleado'`).get(id);
    if (!ok) fail('El operador elegido no tiene el rol «Empleado».');
    if (machineType && !(await worksInArea(tx, id, machineType))) {
      fail(`El operador elegido no tiene un cargo del área ${AREA_LABELS[machineType] || machineType}. Asígnaselo en Personas.`);
    }
    return id;
  }
  return slot?.operator_id || null;
}

async function findRollByCode(tx, code) {
  const clean = String(code || '').trim().toUpperCase();
  if (!clean) fail('Escanea o escribe el código del rollo.');
  const roll = await tx.prepare(`SELECT * FROM production_records WHERE upper(code) = ?`).get(clean);
  if (!roll) fail(`No existe un rollo con el código ${clean}.`);
  if (roll.piece_type !== 'rollo') fail(`${roll.code} es un bulto, no un rollo.`);
  if (roll.status !== 'valido') fail(`El rollo ${roll.code} está anulado.`);
  return roll;
}

// Crea la pieza. opts.additional = rollo adicional en una orden terminada.
async function createRecord(tx, { info, machine, input, userId, additional = false, reason = null, nowMs }) {
  const area = areaOf(info.process);
  const tare = await resolveTare(tx, info.process, input);
  const weight = netWeight({ gross: input.gross, applyTare: tare.apply, tareKg: tare.tare?.kg });
  if (weight.error) fail(weight.error);

  let units = null;
  let sourceRecordId = null;
  let bundleSources = [];
  if (info.process === 'impresion') {
    if (!info.sourcePo) fail('La orden de impresión no tiene una extrusión vinculada.');
    if (!info.sourceRolls) fail(`Registra primero los rollos de la extrusión vinculada.`);
    const roll = input.source_record_id
      ? await tx.prepare('SELECT * FROM production_records WHERE id = ?').get(Number(input.source_record_id) || 0)
      : await findRollByCode(tx, input.source_code);
    if (!roll || roll.status !== 'valido' || roll.piece_type !== 'rollo') fail('Elige un rollo de extrusión válido.');
    if (roll.production_order_id !== info.sourcePo) fail(`El rollo ${roll.code} no es de la extrusión vinculada a esta orden.`);
    const printed = await tx.prepare(`SELECT code FROM production_records WHERE source_record_id = ? AND status = 'valido'`).get(roll.id);
    if (printed) fail(`El rollo ${roll.code} ya se imprimió (${printed.code}).`);
    sourceRecordId = roll.id;
  } else if (info.process === 'sellado') {
    if (!(info.perBundle > 0)) fail('La orden no tiene «fundas por bulto». Complétalo en el pedido o en la ficha de la orden.');
    units = input.units === undefined || input.units === null || input.units === '' ? info.perBundle : Number(input.units);
    if (!Number.isInteger(units) || units <= 0) fail('Las fundas del bulto deben ser un número entero mayor que cero.');
    if (info.sealSourcePo) {
      const mounted = await mountedRoll(tx, machine.id);
      const mine = mounted && mounted.production_order_id === info.id ? mounted : null;
      if (!mine && !additional) fail('Escanea el rollo que entra a la selladora antes de pesar el bulto.');
      if (mine) bundleSources.push(mine.roll_record_id);
      if (input.with_previous) {
        const prev = await tx.prepare(`
          SELECT roll_record_id FROM sealing_roll_inputs
          WHERE machine_id = ? AND production_order_id = ? AND consumed_at IS NOT NULL ORDER BY consumed_at DESC, id DESC LIMIT 1
        `).get(machine.id, info.id);
        if (!prev) fail('No hay un rollo anterior de esta orden en la selladora.');
        bundleSources.unshift(prev.roll_record_id);
      }
      bundleSources = [...new Set(bundleSources)];
    }
  }

  const slot = await currentSlot(tx, machine.id, nowMs);
  const operatorId = await resolveOperator(tx, input.operator_id, slot, machine.type);
  // También cuenta los números de piezas eliminadas, para no repetir un código ya impreso.
  const { next } = await tx.prepare(`
    SELECT GREATEST(COALESCE(MAX(r.sequence), 0), MAX(po.last_record_sequence)) + 1 AS next
    FROM production_orders po LEFT JOIN production_records r ON r.production_order_id = po.id
    WHERE po.id = ?
  `).get(info.id);
  const sequence = Number(next);
  const code = pieceCode(info.process, info.number, sequence);
  const source = ['balanza', 'teclado', 'manual'].includes(input.source) ? input.source : 'teclado';
  const record = await tx.prepare(`
    INSERT INTO production_records (code, production_order_id, machine_id, shift_slot_id, piece_type, sequence, gross_kg, tare_applied,
      tare_id, tare_kg, net_kg, units, source_record_id, is_additional, additional_reason, source, operator_id, created_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *
  `).get(code, info.id, machine.id, slot?.id || null, area.piece, sequence, weight.gross, tare.apply, tare.tare?.id || null, weight.tare,
    weight.net, units, sourceRecordId, additional, reason, source, operatorId, userId || null);
  for (const rollId of bundleSources) {
    await tx.prepare('INSERT INTO bundle_sources (bundle_record_id, roll_record_id) VALUES (?, ?)').run(record.id, rollId);
  }
  await tx.prepare(`
    INSERT INTO machine_tare (machine_id, apply, tare_id) VALUES (?, ?, ?)
    ON CONFLICT (machine_id) DO UPDATE SET apply = EXCLUDED.apply, tare_id = COALESCE(EXCLUDED.tare_id, machine_tare.tare_id)
  `).run(machine.id, tare.apply, tare.tare?.id || null);
  return { record, slot };
}

async function activeOrderOf(tx, machineId) {
  return tx.prepare('SELECT * FROM machine_assignments WHERE machine_id = ? AND queue_position = 0').get(machineId);
}

// Si la orden activa cumplió la meta: termina y entra la siguiente.
async function finishIfReached(tx, machine, productionOrderId, slot, userId) {
  const info = (await orderInfos(tx, [productionOrderId]))[productionOrderId];
  const records = await tx.prepare('SELECT status, net_kg, units FROM production_records WHERE production_order_id = ?').all(productionOrderId);
  const progress = orderProgress(info, records);
  if (!progress.reached) return { progress, finished: false, entered: null };
  const active = await activeOrderOf(tx, machine.id);
  if (!active || active.production_order_id !== productionOrderId) return { progress, finished: false, entered: null };
  const { entered } = await completeActive(tx, machine.id, userId);
  if (slot?.id) {
    await tx.prepare('UPDATE machine_order_history SET shift_slot_id = ? WHERE production_order_id = ? AND shift_slot_id IS NULL').run(slot.id, productionOrderId);
  }
  return { progress, finished: true, entered };
}

async function reachedOnly(tx, productionOrderId) {
  const info = (await orderInfos(tx, [productionOrderId]))[productionOrderId];
  const records = await tx.prepare('SELECT status, net_kg, units FROM production_records WHERE production_order_id = ?').all(productionOrderId);
  return { progress: orderProgress(info, records), finished: false, entered: null };
}

// Registrar una pieza en la orden en marcha de la máquina.
// autoFinish = false (Modo operador): al cumplir la meta la orden no termina sola; la autoriza el supervisor.
export async function registerPiece(tx, machineId, input, userId, nowMs = Date.now(), { autoFinish = true } = {}) {
  const machine = await lockMachine(tx, machineId);
  const area = areaByMachineType(machine.type);
  if (!area) fail('Este tipo de máquina no registra producción.');
  assertRunning(machine);
  const active = await activeOrderOf(tx, machine.id);
  if (!active) fail(`${machineCode(machine.type, machine.number)} no tiene una orden en marcha.`);
  await lockOrder(tx, active.production_order_id);
  const info = (await orderInfos(tx, [active.production_order_id]))[active.production_order_id];
  if (info.process !== area.key) fail('La orden en marcha no corresponde al proceso de esta máquina.');
  const { record, slot } = await createRecord(tx, { info, machine, input, userId, nowMs });
  const result = autoFinish ? await finishIfReached(tx, machine, info.id, slot, userId) : await reachedOnly(tx, info.id);
  const followers = result.finished ? await finishPrintFollowers(tx, info.id, userId, nowMs) : [];
  // La extrusión que llega al % configurado habilita su OP siguiente (si espera en una máquina libre, entra).
  if (!result.finished && info.process === 'extrusion') await promoteFollowers(tx, info.id);
  return { machine, info, record, ...result, followers };
}

// Solo se registra con la máquina «En marcha» (Reconfiguracion.md, pendiente 2).
function assertRunning(machine) {
  const label = machineCode(machine.type, machine.number);
  if (machine.operational_status === 'en_preparacion') fail(`${label} está en preparación: inicia la producción primero (Planificar producción › «Iniciar producción»).`);
  if (machine.operational_status === 'detenida') fail(`${label} está detenida: no se puede registrar producción.`);
  if (machine.operational_status === 'mantenimiento') fail(`${label} está en mantenimiento: no se puede registrar producción.`);
}

// Al terminar una extrusión, la impresión del mismo ítem que ya imprimió todos sus rollos también termina.
async function finishPrintFollowers(tx, extrusionPoId, userId, nowMs) {
  const rows = await tx.prepare(`
    SELECT ma.machine_id, p2.id FROM production_orders p1
    JOIN production_orders p2 ON p2.sales_order_item_id = p1.sales_order_item_id AND p2.process = 'impresion'
    JOIN machine_assignments ma ON ma.production_order_id = p2.id AND ma.queue_position = 0
    WHERE p1.id = ? AND p1.process = 'extrusion'
  `).all(extrusionPoId);
  const done = [];
  for (const r of rows) {
    const machine = await lockMachine(tx, r.machine_id);
    const slot = await currentSlot(tx, machine.id, nowMs);
    const result = await finishIfReached(tx, machine, r.id, slot, userId);
    if (result.finished) done.push({ id: r.id, machine, entered: result.entered });
  }
  return done;
}

// Rollo (o bulto) adicional en una orden ya terminada (permiso aparte).
export async function registerAdditional(tx, productionOrderId, input, reason, userId, nowMs = Date.now()) {
  const last = await tx.prepare(`
    SELECT machine_id FROM machine_order_history WHERE production_order_id = ? AND machine_id IS NOT NULL ORDER BY finished_at DESC, id DESC LIMIT 1
  `).get(productionOrderId);
  const fallback = await tx.prepare(`
    SELECT machine_id FROM production_records WHERE production_order_id = ? AND machine_id IS NOT NULL ORDER BY id DESC LIMIT 1
  `).get(productionOrderId);
  const machineId = Number(input.machine_id) || last?.machine_id || fallback?.machine_id;
  if (!machineId) fail('No se sabe en qué máquina se produjo esta orden; elige la máquina.');
  const machine = await lockMachine(tx, machineId);
  const order = await lockOrder(tx, productionOrderId);
  if (order.status !== 'terminada') fail('El rollo adicional solo se registra en órdenes terminadas.');
  const area = areaByMachineType(machine.type);
  if (!area || area.key !== order.process) fail('La máquina no corresponde al proceso de la orden.');
  const info = (await orderInfos(tx, [productionOrderId]))[productionOrderId];
  const { record } = await createRecord(tx, { info, machine, input, userId, additional: true, reason, nowMs });
  return { machine, info, record };
}

// Sellado: montar (escanear) el rollo que entra a la selladora.
export async function mountRoll(tx, machineId, code, userId, { allowConsumed = false } = {}) {
  const machine = await lockMachine(tx, machineId);
  if (machine.type !== 'selladora') fail('Solo las selladoras montan rollos.');
  const active = await activeOrderOf(tx, machine.id);
  if (!active) fail('La selladora no tiene una orden en marcha.');
  const info = (await orderInfos(tx, [active.production_order_id]))[active.production_order_id];
  if (!info.sealSourcePo) fail('Esta orden de sellado no tiene rollos registrados de origen (sellado manual).');
  const roll = await findRollByCode(tx, code);
  if (roll.production_order_id !== info.sealSourcePo) {
    fail(`El rollo ${roll.code} no corresponde: esta orden usa rollos de ${info.sealSourceProcess === 'impresion' ? 'la impresión' : 'la extrusión'} del mismo ítem.`);
  }
  const elsewhere = await tx.prepare(`SELECT machine_id FROM sealing_roll_inputs WHERE roll_record_id = ? AND consumed_at IS NULL`).get(roll.id);
  if (elsewhere && elsewhere.machine_id !== machine.id) fail(`El rollo ${roll.code} está montado en otra selladora.`);
  const current = await mountedRoll(tx, machine.id);
  if (current && current.roll_record_id === roll.id) fail(`El rollo ${roll.code} ya está montado.`);
  const used = await tx.prepare(`SELECT 1 FROM sealing_roll_inputs WHERE roll_record_id = ? AND consumed_at IS NOT NULL`).get(roll.id);
  if (used && !allowConsumed) fail(`El rollo ${roll.code} ya se consumió. Solo un supervisor puede volver a montarlo.`);
  if (current) await tx.prepare('UPDATE sealing_roll_inputs SET consumed_at = now() WHERE id = ?').run(current.id);
  await tx.prepare(`
    INSERT INTO sealing_roll_inputs (machine_id, production_order_id, roll_record_id, mounted_by) VALUES (?, ?, ?, ?)
  `).run(machine.id, info.id, roll.id, userId || null);
  return { machine, info, roll, previous: current?.code || null };
}

// Finalizar a mano la orden en marcha (no llegó a la meta).
export async function finishOrder(tx, machineId, userId, nowMs = Date.now()) {
  const machine = await lockMachine(tx, machineId);
  const active = await activeOrderOf(tx, machine.id);
  if (!active) fail('La máquina no tiene una orden en marcha.');
  const slot = await currentSlot(tx, machine.id, nowMs);
  const { finished, entered } = await completeActive(tx, machine.id, userId);
  if (slot?.id) await tx.prepare('UPDATE machine_order_history SET shift_slot_id = ? WHERE production_order_id = ? AND shift_slot_id IS NULL').run(slot.id, finished);
  const followers = await finishPrintFollowers(tx, finished, userId, nowMs);
  return { machine, finished, entered, followers };
}

async function lockRecord(tx, recordId) {
  const peek = await tx.prepare('SELECT machine_id, production_order_id FROM production_records WHERE id = ?').get(recordId);
  if (!peek) fail('No se encontró el registro');
  const machine = peek.machine_id ? await lockMachine(tx, peek.machine_id) : null;
  await lockOrder(tx, peek.production_order_id);
  const record = await tx.prepare('SELECT * FROM production_records WHERE id = ? FOR UPDATE').get(recordId);
  return { record, machine };
}

// Corregir peso, tara o fundas de una pieza (motivo obligatorio).
export async function correctRecord(tx, recordId, input, reason, userId) {
  const { record, machine } = await lockRecord(tx, recordId);
  if (record.status !== 'valido') fail('No se puede corregir una pieza anulada.');
  const process = (await tx.prepare('SELECT process FROM production_orders WHERE id = ?').get(record.production_order_id)).process;
  const tare = await resolveTare(tx, process, input);
  const weight = netWeight({ gross: input.gross, applyTare: tare.apply, tareKg: tare.tare?.kg });
  if (weight.error) fail(weight.error);
  let units = record.units;
  if (record.piece_type === 'bulto' && input.units !== undefined && input.units !== '') {
    units = Number(input.units);
    if (!Number.isInteger(units) || units <= 0) fail('Las fundas del bulto deben ser un número entero mayor que cero.');
  }
  await tx.prepare(`
    UPDATE production_records SET gross_kg = ?, tare_applied = ?, tare_id = ?, tare_kg = ?, net_kg = ?, units = ?,
      edit_reason = ?, edited_by = ?, edited_at = now() WHERE id = ?
  `).run(weight.gross, tare.apply, tare.tare?.id || null, weight.tare, weight.net, units, reason, userId || null, record.id);
  let result = { finished: false, entered: null };
  if (machine) {
    const slot = record.shift_slot_id ? { id: record.shift_slot_id } : null;
    result = await finishIfReached(tx, machine, record.production_order_id, slot, userId);
  }
  return { record: { ...record, net_kg: weight.net }, before: Number(record.net_kg), ...result };
}

// Anular una pieza. Si la orden ya terminó y deja de cumplir la meta, vuelve a la máquina
// solo si la orden que entró después todavía no tiene piezas.
export async function voidRecord(tx, recordId, reason, userId) {
  const { record, machine } = await lockRecord(tx, recordId);
  if (record.status !== 'valido') fail('La pieza ya está anulada.');
  const printed = await tx.prepare(`SELECT code FROM production_records WHERE source_record_id = ? AND status = 'valido'`).get(record.id);
  if (printed) fail(`No se puede anular: el rollo ya se imprimió (${printed.code}). Anula primero el rollo impreso.`);
  const bundled = await tx.prepare(`
    SELECT b.code FROM bundle_sources bs JOIN production_records b ON b.id = bs.bundle_record_id
    WHERE bs.roll_record_id = ? AND b.status = 'valido' LIMIT 1
  `).get(record.id);
  if (bundled) fail(`No se puede anular: el rollo ya se usó en el bulto ${bundled.code}.`);
  const mounted = await tx.prepare('SELECT 1 FROM sealing_roll_inputs WHERE roll_record_id = ? AND consumed_at IS NULL').get(record.id);
  if (mounted) fail('No se puede anular: el rollo está montado en una selladora.');
  await tx.prepare(`
    UPDATE production_records SET status = 'anulado', void_reason = ?, voided_by = ?, voided_at = now() WHERE id = ?
  `).run(reason, userId || null, record.id);
  await tx.prepare('DELETE FROM bundle_sources WHERE bundle_record_id = ?').run(record.id);

  let reopened = false;
  let blocked = null;
  const order = await tx.prepare('SELECT status FROM production_orders WHERE id = ?').get(record.production_order_id);
  if (order.status === 'terminada' && machine && !record.is_additional) {
    const info = (await orderInfos(tx, [record.production_order_id]))[record.production_order_id];
    const records = await tx.prepare('SELECT status, net_kg, units FROM production_records WHERE production_order_id = ?').all(record.production_order_id);
    if (!orderProgress(info, records).reached) {
      const r = await reopenOrder(tx, machine, record.production_order_id);
      reopened = r.reopened;
      blocked = r.blocked;
    }
  }
  return { record, reopened, blocked };
}

async function reopenOrder(tx, machine, productionOrderId) {
  const last = await tx.prepare(`
    SELECT id, machine_id FROM machine_order_history WHERE production_order_id = ? ORDER BY finished_at DESC, id DESC LIMIT 1
  `).get(productionOrderId);
  if (!last || last.machine_id !== machine.id) return { reopened: false, blocked: 'La orden terminó en otra máquina; cámbiala desde la ficha.' };
  const active = await activeOrderOf(tx, machine.id);
  if (active) {
    const n = (await tx.prepare(`SELECT COUNT(*)::int AS n FROM production_records WHERE production_order_id = ? AND status = 'valido'`).get(active.production_order_id)).n;
    if (n > 0) return { reopened: false, blocked: 'La orden siguiente ya tiene piezas registradas; el supervisor decide desde la ficha.' };
  }
  // La cola baja una posición y la orden vuelve a la posición 0.
  await tx.prepare('UPDATE machine_assignments SET queue_position = queue_position + 1 WHERE machine_id = ?').run(machine.id);
  if (active) {
    await tx.prepare('UPDATE machine_assignments SET started_at = NULL WHERE id = ?').run(active.id);
    await tx.prepare(`UPDATE production_orders SET status = 'planificado' WHERE id = ?`).run(active.production_order_id);
  }
  await tx.prepare(`
    INSERT INTO machine_assignments (machine_id, production_order_id, queue_position, started_at) VALUES (?, ?, 0, now())
  `).run(machine.id, productionOrderId);
  await tx.prepare(`UPDATE production_orders SET status = 'en_proceso' WHERE id = ?`).run(productionOrderId);
  await tx.prepare('DELETE FROM machine_order_history WHERE id = ?').run(last.id);
  // Si la máquina se detuvo sola al quedar sin órdenes, vuelve a «En marcha» con la orden reabierta.
  if (machine.operational_status === 'detenida' && machine.stop_reason === 'sin_ordenes') {
    await tx.prepare(`
      UPDATE machines SET operational_status = 'en_marcha', stop_reason = NULL, status_changed_at = now(), updated_at = now() WHERE id = ?
    `).run(machine.id);
  }
  return { reopened: true, blocked: null };
}

// ---------------------------------------------------------------- Etiqueta y trazabilidad

export async function labelData(executor, recordId) {
  const row = await executor.prepare(`${RECORD_SELECT} WHERE r.id = ?`).get(recordId);
  if (!row) return null;
  const record = recordView(row);
  const info = (await orderInfos(executor, [row.production_order_id]))[row.production_order_id];
  const records = await executor.prepare('SELECT status, net_kg, units FROM production_records WHERE production_order_id = ?').all(row.production_order_id);
  const progress = orderProgress(info, records);
  const company = await executor.prepare('SELECT trade_name, business_name FROM company_settings WHERE id = 1').get();
  return { record, info, progress, company: company?.trade_name || company?.business_name || '' };
}

// Cadena completa: rollo de extrusión → rollo impreso → bultos (en ambos sentidos).
export async function traceOf(executor, recordId) {
  const base = await executor.prepare('SELECT id, piece_type, source_record_id FROM production_records WHERE id = ?').get(recordId);
  if (!base) return null;
  const ids = new Set([base.id]);
  // Hacia atrás.
  let rollIds = [];
  if (base.piece_type === 'bulto') {
    rollIds = (await executor.prepare('SELECT roll_record_id FROM bundle_sources WHERE bundle_record_id = ?').all(base.id)).map((r) => r.roll_record_id);
  } else rollIds = [base.id];
  for (const id of rollIds) {
    ids.add(id);
    const r = await executor.prepare('SELECT source_record_id FROM production_records WHERE id = ?').get(id);
    if (r?.source_record_id) ids.add(r.source_record_id);
  }
  // Hacia adelante (desde los rollos).
  const forward = [...ids];
  const printed = forward.length ? await executor.prepare('SELECT id FROM production_records WHERE source_record_id = ANY(?)').all(forward) : [];
  printed.forEach((p) => ids.add(p.id));
  const rollsAll = [...ids];
  const bundles = await executor.prepare('SELECT bundle_record_id AS id FROM bundle_sources WHERE roll_record_id = ANY(?)').all(rollsAll);
  if (base.piece_type === 'rollo') bundles.forEach((b) => ids.add(b.id));
  const rows = await executor.prepare(`${RECORD_SELECT} WHERE r.id = ANY(?)`).all([...ids]);
  const order = await executor.prepare(`
    SELECT r.id, po.process, COALESCE(eo.extrusion_code, io.impresion_code, se.sellado_code) AS order_code
    FROM production_records r JOIN production_orders po ON po.id = r.production_order_id
    LEFT JOIN extrusion_orders eo ON eo.production_order_id = po.id
    LEFT JOIN impresion_orders io ON io.production_order_id = po.id
    LEFT JOIN sellado_orders se ON se.production_order_id = po.id
    WHERE r.id = ANY(?)
  `).all([...ids]);
  const rank = { extrusion: 1, impresion: 2, sellado: 3 };
  return rows.map((r) => {
    const o = order.find((x) => x.id === r.id);
    return { ...recordView(r), process: o?.process, order_code: o?.order_code, base: r.id === base.id };
  }).sort((a, b) => (rank[a.process] || 9) - (rank[b.process] || 9) || a.sequence - b.sequence);
}

// ---------------------------------------------------------------- Eliminar registro

const ORDER_CODE_SQL = `COALESCE(eo.extrusion_code, io.impresion_code, se.sellado_code)`;
const ORDER_CODE_JOINS = `
  LEFT JOIN extrusion_orders eo ON eo.production_order_id = po.id
  LEFT JOIN impresion_orders io ON io.production_order_id = po.id
  LEFT JOIN sellado_orders se ON se.production_order_id = po.id
`;

// Uso de cada pieza en un proceso siguiente (solo piezas válidas): { recordId: [{ kind, code, order }] }.
// Una pieza con uso no se puede eliminar: rompería la trazabilidad.
export async function recordUsage(executor, recordIds) {
  const out = {};
  if (!recordIds.length) return out;
  const rows = await executor.prepare(`
    SELECT r.source_record_id AS id, 'impreso' AS kind, r.code, ${ORDER_CODE_SQL} AS order_code
    FROM production_records r JOIN production_orders po ON po.id = r.production_order_id ${ORDER_CODE_JOINS}
    WHERE r.source_record_id = ANY(?) AND r.status = 'valido'
    UNION ALL
    SELECT bs.roll_record_id, 'bulto', b.code, ${ORDER_CODE_SQL}
    FROM bundle_sources bs JOIN production_records b ON b.id = bs.bundle_record_id
    JOIN production_orders po ON po.id = b.production_order_id ${ORDER_CODE_JOINS}
    WHERE bs.roll_record_id = ANY(?) AND b.status = 'valido'
    UNION ALL
    SELECT sri.roll_record_id, 'montado', NULL, ${ORDER_CODE_SQL}
    FROM sealing_roll_inputs sri JOIN production_orders po ON po.id = sri.production_order_id ${ORDER_CODE_JOINS}
    WHERE sri.roll_record_id = ANY(?) AND sri.consumed_at IS NULL
  `).all(recordIds, recordIds, recordIds);
  for (const r of rows) (out[r.id] ||= []).push({ kind: r.kind, code: r.code, order: r.order_code });
  return out;
}

export const USAGE_LABELS = { impreso: 'Impreso en', bulto: 'Usado en el bulto', montado: 'Montado en la selladora de' };
export const usageText = (u) => (u.kind === 'montado' ? `${USAGE_LABELS.montado} ${u.order}` : `${USAGE_LABELS[u.kind]} ${u.code} (${u.order})`);

// Cómo queda la meta de la orden sin cada pieza válida: { recordId: { done, pct, reached } }.
export function progressWithout(info, records) {
  const out = {};
  for (const r of records) {
    if (r.status !== 'valido') continue;
    const p = orderProgress(info, records.filter((x) => x.id !== r.id));
    out[r.id] = { done: p.done, pct: p.pct, reached: p.reached };
  }
  return out;
}

// Elimina una pieza por completo (motivo obligatorio). No se puede si un proceso siguiente ya la
// usó. Si la orden estaba terminada y deja de cumplir la meta, vuelve a la máquina (como al anular).
export async function deleteRecord(tx, recordId, userId) {
  const { record, machine } = await lockRecord(tx, recordId);
  const usage = (await recordUsage(tx, [record.id]))[record.id];
  if (usage?.length) fail(`No se puede eliminar ${record.code}: ${usage.map(usageText).join('; ')}. Elimina primero ese registro.`);

  const info = (await orderInfos(tx, [record.production_order_id]))[record.production_order_id];
  const before = orderProgress(info, await tx.prepare('SELECT id, status, net_kg, units FROM production_records WHERE production_order_id = ?').all(record.production_order_id));

  // Piezas anuladas que apuntaban a esta (impresiones anuladas) pierden el enlace; las montadas
  // ya consumidas y los enlaces de bultos se borran en cascada.
  await tx.prepare(`UPDATE production_records SET source_record_id = NULL WHERE source_record_id = ? AND status = 'anulado'`).run(record.id);
  await tx.prepare('UPDATE production_orders SET last_record_sequence = GREATEST(last_record_sequence, ?) WHERE id = ?').run(record.sequence, record.production_order_id);
  await tx.prepare('DELETE FROM production_records WHERE id = ?').run(record.id);

  const records = await tx.prepare('SELECT id, status, net_kg, units FROM production_records WHERE production_order_id = ?').all(record.production_order_id);
  const after = orderProgress(info, records);
  let reopened = false;
  let blocked = null;
  const order = await tx.prepare('SELECT status FROM production_orders WHERE id = ?').get(record.production_order_id);
  if (record.status === 'valido' && order.status === 'terminada' && machine && !record.is_additional && !after.reached) {
    const r = await reopenOrder(tx, machine, record.production_order_id);
    reopened = r.reopened;
    blocked = r.blocked;
  }
  return { record, info, before, after, reopened, blocked };
}
