// Producción › Conf. de Máquinas: etiquetas de las máquinas y su configuración por tipo.
import express, { Router } from 'express';
import db from '../db/index.js';
import { hasPermission, requirePermission } from '../auth.js';
import { asyncHandler } from '../asyncHandler.js';
import { logActivity } from '../activityLog.js';
import {
  MACHINE_TYPES,
  capacitySummary,
  machineCode,
  machineType,
  parseMachineForm,
  specSections
} from '../production/machineSpecs.js';

const router = Router();
router.use(express.json({ limit: '100kb' }));

function decorate(machine) {
  const type = machineType(machine.type);
  return {
    id: machine.id,
    type: machine.type,
    typeLabel: type?.label || machine.type,
    number: machine.number,
    code: machineCode(machine.type, machine.number),
    name: machine.name || '',
    specs: machine.specs || {},
    capacity: capacitySummary(machine.type, machine.specs),
    sections: specSections(machine.type, machine.specs)
  };
}

router.get('/', requirePermission('maquinas', 'consultar'), asyncHandler(async (req, res) => {
  const rows = await db.prepare('SELECT * FROM machines ORDER BY type, number').all();
  const order = Object.fromEntries(MACHINE_TYPES.map((t, i) => [t.key, i]));
  const machines = rows.map(decorate).sort((a, b) => (order[a.type] ?? 99) - (order[b.type] ?? 99) || a.number - b.number);
  const counts = Object.fromEntries(MACHINE_TYPES.map((t) => [t.key, machines.filter((m) => m.type === t.key).length]));
  const filter = MACHINE_TYPES.some((t) => t.key === req.query.tipo) ? req.query.tipo : '';
  res.render('production/machines', {
    machines,
    counts,
    filter,
    machineTypes: MACHINE_TYPES,
    canAdd: hasPermission(req.user, 'maquinas', 'agregar'),
    canEdit: hasPermission(req.user, 'maquinas', 'modificar'),
    canDelete: hasPermission(req.user, 'maquinas', 'eliminar')
  });
}));

router.post('/', requirePermission('maquinas', 'agregar'), asyncHandler(async (req, res) => {
  const { machine, error } = parseMachineForm(req.body);
  if (error) return res.status(400).json({ error });

  // Número correlativo por tipo (EXT-01, EXT-02…), sin choques entre dos registros simultáneos.
  const tx = await db.beginTransaction();
  let saved;
  try {
    await tx.prepare('LOCK TABLE machines IN SHARE ROW EXCLUSIVE MODE').run();
    const { next } = await tx.prepare('SELECT COALESCE(MAX(number), 0) + 1 AS next FROM machines WHERE type = ?').get(machine.type);
    saved = await tx.prepare(`
      INSERT INTO machines (type, number, name, specs, created_by) VALUES (?, ?, ?, ?::jsonb, ?) RETURNING *
    `).get(machine.type, Number(next), machine.name || null, JSON.stringify(machine.specs), req.user.id);
    await tx.commit();
  } catch (err) {
    await tx.rollback();
    throw err;
  }
  const result = decorate(saved);
  await logActivity(req, `Creó la máquina ${result.code}${result.name ? ` (${result.name})` : ''}`);
  res.json({ ok: true, machine: result });
}));

router.post('/:id', requirePermission('maquinas', 'modificar'), asyncHandler(async (req, res) => {
  const current = await db.prepare('SELECT * FROM machines WHERE id = ?').get(Number(req.params.id) || 0);
  if (!current) return res.status(404).json({ error: 'No se encontró la máquina' });
  // El tipo no cambia al editar (define la numeración y los campos).
  const { machine, error } = parseMachineForm({ ...req.body, type: current.type });
  if (error) return res.status(400).json({ error });
  const saved = await db.prepare(`
    UPDATE machines SET name = ?, specs = ?::jsonb, updated_at = now() WHERE id = ? RETURNING *
  `).get(machine.name || null, JSON.stringify(machine.specs), current.id);
  const result = decorate(saved);
  await logActivity(req, `Editó la máquina ${result.code}${result.name ? ` (${result.name})` : ''}`);
  res.json({ ok: true, machine: result });
}));

router.post('/:id/delete', requirePermission('maquinas', 'eliminar'), asyncHandler(async (req, res) => {
  const current = await db.prepare('SELECT * FROM machines WHERE id = ?').get(Number(req.params.id) || 0);
  if (!current) return res.status(404).json({ error: 'No se encontró la máquina' });
  const assigned = await db.prepare('SELECT COUNT(*)::int AS n FROM machine_assignments WHERE machine_id = ?').get(current.id);
  if (assigned.n > 0) {
    return res.status(400).json({ error: `La máquina tiene ${assigned.n} ${assigned.n === 1 ? 'orden programada' : 'órdenes programadas'} en Planificar producción. Quítalas o reasígnalas antes de eliminarla.` });
  }
  const shifts = await db.prepare(`
    SELECT COUNT(*)::int AS n FROM shift_slots ss
    WHERE ss.machine_id = ? AND (ss.status <> 'abierto' OR EXISTS (SELECT 1 FROM shift_allocations sa WHERE sa.shift_slot_id = ss.id))
  `).get(current.id);
  if (shifts.n > 0) {
    return res.status(400).json({ error: 'La máquina tiene turnos planificados o con historial en Planificar producción › Por turno. No se puede eliminar.' });
  }
  const records = await db.prepare('SELECT 1 FROM production_records WHERE machine_id = ? LIMIT 1').get(current.id);
  if (records) {
    return res.status(400).json({ error: 'La máquina tiene rollos o bultos registrados en Registro de producción. No se puede eliminar.' });
  }
  await db.prepare('DELETE FROM machines WHERE id = ?').run(current.id);
  await logActivity(req, `Eliminó la máquina ${machineCode(current.type, current.number)}`);
  res.json({ ok: true });
}));

export default router;
