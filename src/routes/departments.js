import { Router } from 'express';
import db from '../db/index.js';
import { requirePermission } from '../auth.js';
import { asyncHandler } from '../asyncHandler.js';
import { logActivity } from '../activityLog.js';
import { AREA_LABELS, PRODUCTION_AREAS, getCatalog, parseArea, validateName } from '../jobPositions.js';

// Personas › Departamentos y cargos (.claude/Operadores.md).
const router = Router();
const BASE = '/personas/departamentos';
const ID = '(\\d+)';

const wantsJson = (req) => (req.get('Accept') || '').includes('application/json');

// Responde en JSON a la edición en línea y con una redirección a los formularios normales.
function reply(req, res, { error = null, ok = null, data = {} } = {}) {
  if (wantsJson(req)) return res.status(error ? 400 : 200).json(error ? { error } : { ok, ...data });
  const params = new URLSearchParams(error ? { error } : (ok ? { ok } : {}));
  res.redirect(`${BASE}${params.toString() ? `?${params}` : ''}`);
}

const isUniqueViolation = (err) => err && err.code === '23505';

router.get('/', requirePermission('departamentos_cargos', 'consultar'), asyncHandler(async (req, res) => {
  res.render('people/departments', {
    departments: await getCatalog(db),
    areas: PRODUCTION_AREAS
  });
}));

// ---------------------------------------------------------------- Departamentos

router.post('/', requirePermission('departamentos_cargos', 'agregar'), asyncHandler(async (req, res) => {
  const { name, error } = validateName(req.body.name, 'departamento');
  if (error) return reply(req, res, { error });
  try {
    await db.prepare('INSERT INTO departments (name) VALUES (?)').run(name);
  } catch (err) {
    if (isUniqueViolation(err)) return reply(req, res, { error: `Ya existe el departamento «${name}».` });
    throw err;
  }
  await logActivity(req, `Creó el departamento "${name}"`);
  reply(req, res, { ok: `Se creó el departamento «${name}».` });
}));

router.post(`/:id${ID}`, requirePermission('departamentos_cargos', 'modificar'), asyncHandler(async (req, res) => {
  const department = await db.prepare('SELECT * FROM departments WHERE id = ?').get(req.params.id);
  if (!department) return reply(req, res, { error: 'No se encontró el departamento.' });
  const { name, error } = validateName(req.body.name, 'departamento');
  if (error) return reply(req, res, { error });
  if (name === department.name) return reply(req, res, { ok: 'Sin cambios.', data: { name } });
  try {
    await db.prepare('UPDATE departments SET name = ? WHERE id = ?').run(name, department.id);
  } catch (err) {
    if (isUniqueViolation(err)) return reply(req, res, { error: `Ya existe el departamento «${name}».` });
    throw err;
  }
  await logActivity(req, `Cambió el nombre del departamento "${department.name}" a "${name}"`);
  reply(req, res, { ok: `Departamento renombrado a «${name}».`, data: { name } });
}));

router.post(`/:id${ID}/delete`, requirePermission('departamentos_cargos', 'eliminar'), asyncHandler(async (req, res) => {
  const department = await db.prepare('SELECT * FROM departments WHERE id = ?').get(req.params.id);
  if (!department) return reply(req, res, { error: 'No se encontró el departamento.' });
  const { n } = await db.prepare('SELECT COUNT(*)::int AS n FROM job_positions WHERE department_id = ?').get(department.id);
  if (n > 0) {
    return reply(req, res, { error: `No se puede eliminar «${department.name}»: todavía tiene ${n} cargo(s). Elimínalos primero.` });
  }
  await db.prepare('DELETE FROM departments WHERE id = ?').run(department.id);
  await logActivity(req, `Eliminó el departamento "${department.name}"`);
  reply(req, res, { ok: `Se eliminó el departamento «${department.name}».` });
}));

// ---------------------------------------------------------------- Cargos

router.post(`/:id${ID}/cargos`, requirePermission('departamentos_cargos', 'agregar'), asyncHandler(async (req, res) => {
  const department = await db.prepare('SELECT * FROM departments WHERE id = ?').get(req.params.id);
  if (!department) return reply(req, res, { error: 'No se encontró el departamento.' });
  const { name, error } = validateName(req.body.name, 'cargo');
  if (error) return reply(req, res, { error });
  const { area, error: areaError } = parseArea(req.body.machine_type);
  if (areaError) return reply(req, res, { error: areaError });
  try {
    await db.prepare('INSERT INTO job_positions (department_id, name, machine_type) VALUES (?, ?, ?)').run(department.id, name, area);
  } catch (err) {
    if (isUniqueViolation(err)) return reply(req, res, { error: `«${department.name}» ya tiene el cargo «${name}».` });
    throw err;
  }
  await logActivity(req, `Creó el cargo "${name}" en el departamento "${department.name}"${area ? ` (área ${AREA_LABELS[area]})` : ''}`);
  reply(req, res, { ok: `Se creó el cargo «${name}».` });
}));

router.post(`/cargos/:id${ID}`, requirePermission('departamentos_cargos', 'modificar'), asyncHandler(async (req, res) => {
  const position = await db.prepare(`
    SELECT jp.*, d.name AS department FROM job_positions jp JOIN departments d ON d.id = jp.department_id WHERE jp.id = ?
  `).get(req.params.id);
  if (!position) return reply(req, res, { error: 'No se encontró el cargo.' });
  const { name, error } = validateName(req.body.name ?? position.name, 'cargo');
  if (error) return reply(req, res, { error });
  const { area, error: areaError } = req.body.machine_type === undefined ? { area: position.machine_type } : parseArea(req.body.machine_type);
  if (areaError) return reply(req, res, { error: areaError });
  if (name === position.name && area === position.machine_type) return reply(req, res, { ok: 'Sin cambios.', data: { name, machine_type: area } });
  try {
    await db.prepare('UPDATE job_positions SET name = ?, machine_type = ? WHERE id = ?').run(name, area, position.id);
  } catch (err) {
    if (isUniqueViolation(err)) return reply(req, res, { error: `«${position.department}» ya tiene el cargo «${name}».` });
    throw err;
  }
  const changes = [];
  if (name !== position.name) changes.push(`nombre "${position.name}" a "${name}"`);
  if (area !== position.machine_type) changes.push(`área ${AREA_LABELS[position.machine_type] || 'ninguna'} a ${AREA_LABELS[area] || 'ninguna'}`);
  await logActivity(req, `Editó el cargo "${name}" de "${position.department}": ${changes.join(', ')}`);
  reply(req, res, { ok: 'Cargo guardado.', data: { name, machine_type: area } });
}));

router.post(`/cargos/:id${ID}/delete`, requirePermission('departamentos_cargos', 'eliminar'), asyncHandler(async (req, res) => {
  const position = await db.prepare(`
    SELECT jp.*, d.name AS department FROM job_positions jp JOIN departments d ON d.id = jp.department_id WHERE jp.id = ?
  `).get(req.params.id);
  if (!position) return reply(req, res, { error: 'No se encontró el cargo.' });
  const { n } = await db.prepare('SELECT COUNT(*)::int AS n FROM person_job_positions WHERE job_position_id = ?').get(position.id);
  if (n > 0) {
    return reply(req, res, { error: `No se puede eliminar «${position.name}»: ${n} empleado(s) tienen este cargo. Quítaselo primero en Personas.` });
  }
  await db.prepare('DELETE FROM job_positions WHERE id = ?').run(position.id);
  await logActivity(req, `Eliminó el cargo "${position.name}" del departamento "${position.department}"`);
  reply(req, res, { ok: `Se eliminó el cargo «${position.name}».` });
}));

export default router;
