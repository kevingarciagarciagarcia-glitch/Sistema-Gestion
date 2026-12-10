// Producción › Configuración › Turnos de trabajo y parámetros de planificación por turno.
import { Router } from 'express';
import db from '../db/index.js';
import { requirePermission } from '../auth.js';
import { asyncHandler } from '../asyncHandler.js';
import { logActivity } from '../activityLog.js';
import { parseParamsForm, parseShiftForm, shiftOverlaps } from '../production/shiftPlan.js';
import { getShifts } from '../production/shiftStore.js';

const router = Router();
const canModify = requirePermission('config_produccion', 'modificar');
const BACK = '/produccion/configuracion';

const go = (res, key, text) => res.redirect(`${BACK}?${key}=${encodeURIComponent(text)}#turnos`);

async function overlapNote() {
  const warnings = shiftOverlaps(await getShifts(db));
  return warnings.length ? ` Aviso: ${warnings.join(' ')}` : '';
}

async function duplicate(shift, exceptId = 0) {
  return db.prepare('SELECT name, code FROM production_shifts WHERE (lower(name) = lower(?) OR code = ?) AND id <> ?').get(shift.name, shift.code, exceptId);
}

router.post('/', canModify, asyncHandler(async (req, res) => {
  const { shift, error } = parseShiftForm(req.body);
  if (error) return go(res, 'error', error);
  const dup = await duplicate(shift);
  if (dup) return go(res, 'error', `Ya existe un turno con ese nombre o código (${dup.name} · ${dup.code}).`);
  await db.prepare(`
    INSERT INTO production_shifts (name, code, start_time, end_time, break_minutes, weekdays, color, active, sort_order)
    VALUES (?, ?, ?, ?, ?, ?::int[], ?, ?, (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM production_shifts))
  `).run(shift.name, shift.code, shift.start_time, shift.end_time, shift.break_minutes, shift.weekdays, shift.color, shift.active);
  await logActivity(req, `Creó el turno «${shift.name}» (${shift.start_time}–${shift.end_time})`);
  go(res, 'ok', `Turno «${shift.name}» creado.${await overlapNote()}`);
}));

router.post('/parametros', canModify, asyncHandler(async (req, res) => {
  const { params, error } = parseParamsForm(req.body);
  if (error) return go(res, 'error', error);
  await db.prepare('UPDATE production_settings SET shift_params = ?::jsonb WHERE id = 1').run(JSON.stringify(params));
  await logActivity(req, 'Actualizó los parámetros de planificación por turno');
  go(res, 'ok', 'Parámetros de planificación por turno guardados.');
}));

router.post('/:id', canModify, asyncHandler(async (req, res) => {
  const current = await db.prepare('SELECT * FROM production_shifts WHERE id = ?').get(Number(req.params.id) || 0);
  if (!current) return go(res, 'error', 'No se encontró el turno.');
  const { shift, error } = parseShiftForm(req.body);
  if (error) return go(res, 'error', error);
  const dup = await duplicate(shift, current.id);
  if (dup) return go(res, 'error', `Ya existe un turno con ese nombre o código (${dup.name} · ${dup.code}).`);
  if (!shift.active) {
    const { n } = await db.prepare('SELECT COUNT(*)::int AS n FROM production_shifts WHERE active AND id <> ?').get(current.id);
    if (n === 0) return go(res, 'error', 'Debe quedar al menos un turno activo.');
  }
  await db.prepare(`
    UPDATE production_shifts SET name = ?, code = ?, start_time = ?, end_time = ?, break_minutes = ?, weekdays = ?::int[], color = ?, active = ? WHERE id = ?
  `).run(shift.name, shift.code, shift.start_time, shift.end_time, shift.break_minutes, shift.weekdays, shift.color, shift.active, current.id);
  await logActivity(req, `Editó el turno «${shift.name}» (${shift.start_time}–${shift.end_time}${shift.active ? '' : ', inactivo'})`);
  go(res, 'ok', `Turno «${shift.name}» guardado.${await overlapNote()}`);
}));

router.post('/:id/delete', canModify, asyncHandler(async (req, res) => {
  const current = await db.prepare('SELECT * FROM production_shifts WHERE id = ?').get(Number(req.params.id) || 0);
  if (!current) return go(res, 'error', 'No se encontró el turno.');
  const { used } = await db.prepare('SELECT COUNT(*)::int AS used FROM shift_slots WHERE shift_id = ?').get(current.id);
  if (used > 0) return go(res, 'error', `El turno «${current.name}» ya tiene planificación o historial; desactívalo en lugar de eliminarlo.`);
  const { n } = await db.prepare('SELECT COUNT(*)::int AS n FROM production_shifts WHERE active AND id <> ?').get(current.id);
  if (current.active && n === 0) return go(res, 'error', 'Debe quedar al menos un turno activo.');
  await db.prepare('DELETE FROM production_shifts WHERE id = ?').run(current.id);
  await logActivity(req, `Eliminó el turno «${current.name}»`);
  go(res, 'ok', `Turno «${current.name}» eliminado.`);
}));

export default router;
