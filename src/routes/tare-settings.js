// Producción › Configuración › Taras (pesos que se descuentan al registrar producción).
import { Router } from 'express';
import db from '../db/index.js';
import { requirePermission } from '../auth.js';
import { asyncHandler } from '../asyncHandler.js';
import { logActivity } from '../activityLog.js';
import { areaOf, parseTareForm } from '../production/records.js';

const router = Router();
const canModify = requirePermission('taras', 'modificar');
const BACK = '/produccion/configuracion';
const go = (res, key, text) => res.redirect(`${BACK}?${key}=${encodeURIComponent(text)}#taras`);

// Solo una tara por defecto por área; si el área se queda sin ninguna, la primera activa pasa a serlo.
async function fixDefaults(tx, area, preferId) {
  if (preferId) await tx.prepare('UPDATE production_tares SET is_default = (id = ?) WHERE area = ?').run(preferId, area);
  const has = await tx.prepare('SELECT 1 FROM production_tares WHERE area = ? AND is_default AND active').get(area);
  if (!has) {
    await tx.prepare('UPDATE production_tares SET is_default = false WHERE area = ?').run(area);
    await tx.prepare(`
      UPDATE production_tares SET is_default = true WHERE id = (SELECT id FROM production_tares WHERE area = ? AND active ORDER BY id LIMIT 1)
    `).run(area);
  }
}

async function save(req, res, currentId) {
  const { tare, error } = parseTareForm(req.body);
  if (error) return go(res, 'error', error);
  if (tare.is_default && !tare.active) return go(res, 'error', 'Una tara inactiva no puede ser la de por defecto.');
  const dup = await db.prepare('SELECT 1 FROM production_tares WHERE area = ? AND lower(name) = lower(?) AND id <> ?').get(tare.area, tare.name, currentId || 0);
  if (dup) return go(res, 'error', `Ya existe la tara «${tare.name}» en ${areaOf(tare.area).label}.`);
  const tx = await db.beginTransaction();
  try {
    let id = currentId;
    if (currentId) {
      await tx.prepare('UPDATE production_tares SET name = ?, kg = ?, active = ?, is_default = ? WHERE id = ?')
        .run(tare.name, tare.kg, tare.active, tare.is_default, currentId);
    } else {
      id = (await tx.prepare('INSERT INTO production_tares (area, name, kg, active, is_default) VALUES (?, ?, ?, ?, ?) RETURNING id')
        .get(tare.area, tare.name, tare.kg, tare.active, tare.is_default)).id;
    }
    await fixDefaults(tx, tare.area, tare.is_default ? id : null);
    await tx.commit();
  } catch (err) {
    await tx.rollback();
    throw err;
  }
  await logActivity(req, `${currentId ? 'Editó' : 'Creó'} la tara «${tare.name}» de ${areaOf(tare.area).label}: ${tare.kg} kg${tare.active ? '' : ' (inactiva)'}`);
  go(res, 'ok', `Tara «${tare.name}» guardada.`);
}

router.post('/', canModify, asyncHandler((req, res) => save(req, res, null)));

router.post('/:id', canModify, asyncHandler(async (req, res) => {
  const current = await db.prepare('SELECT * FROM production_tares WHERE id = ?').get(Number(req.params.id) || 0);
  if (!current) return go(res, 'error', 'No se encontró la tara.');
  // El área no cambia al editar.
  req.body.area = current.area;
  return save(req, res, current.id);
}));

router.post('/:id/delete', canModify, asyncHandler(async (req, res) => {
  const current = await db.prepare('SELECT * FROM production_tares WHERE id = ?').get(Number(req.params.id) || 0);
  if (!current) return go(res, 'error', 'No se encontró la tara.');
  const used = await db.prepare('SELECT 1 FROM production_records WHERE tare_id = ? LIMIT 1').get(current.id);
  if (used) return go(res, 'error', `La tara «${current.name}» ya se usó en piezas registradas; desactívala en lugar de eliminarla.`);
  const tx = await db.beginTransaction();
  try {
    await tx.prepare('DELETE FROM production_tares WHERE id = ?').run(current.id);
    await fixDefaults(tx, current.area, null);
    await tx.commit();
  } catch (err) {
    await tx.rollback();
    throw err;
  }
  await logActivity(req, `Eliminó la tara «${current.name}» de ${areaOf(current.area).label}`);
  go(res, 'ok', `Tara «${current.name}» eliminada.`);
}));

export default router;
