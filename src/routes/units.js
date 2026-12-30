import { Router } from 'express';
import db from '../db/index.js';
import { requirePermission } from '../auth.js';
import { asyncHandler } from '../asyncHandler.js';
import { logActivity } from '../activityLog.js';
import { ABBREVIATION_MAX, parseAbbreviation, suggestAbbreviation } from '../unitAbbreviations.js';

const router = Router();

router.get('/', requirePermission('unidades', 'consultar'), asyncHandler(async (req, res) => {
  const units = await db.prepare(`
    SELECT u.*,
      COUNT(DISTINCT p.id)::int AS product_count,
      COUNT(DISTINCT c.id)::int AS conversion_count
    FROM units u
    LEFT JOIN products p ON p.unit_id = u.id
    LEFT JOIN product_unit_conversions c ON c.target_unit_id = u.id
    GROUP BY u.id
    ORDER BY u.name
  `).all();

  res.render('units/list', { units, ABBREVIATION_MAX });
}));

const back = (msg) => `/inventario/unidades?error=${encodeURIComponent(msg)}`;
const abbreviationTaken = async (abbreviation, exceptId = 0) =>
  Boolean(await db.prepare('SELECT 1 FROM units WHERE lower(abbreviation) = lower(?) AND id <> ?').get(abbreviation, exceptId));

// Crear: nombre y siglas son obligatorios; las siglas no se repiten (sin distinguir mayúsculas).
router.post('/', requirePermission('unidades', 'agregar'), asyncHandler(async (req, res) => {
  const name = String(req.body.name ?? '').trim();
  if (!name) return res.redirect(back('El nombre es obligatorio'));
  const { value: abbreviation, error } = parseAbbreviation(req.body.abbreviation);
  if (error) return res.redirect(back(error));
  if (await db.prepare('SELECT 1 FROM units WHERE lower(name) = lower(?)').get(name)) return res.redirect(back('Ya existe una unidad con ese nombre'));
  if (await abbreviationTaken(abbreviation)) return res.redirect(back(`Las siglas «${abbreviation}» ya las usa otra unidad`));

  try {
    await db.prepare('INSERT INTO units (name, abbreviation) VALUES (?, ?)').run(name, abbreviation);
  } catch (err) {
    return res.redirect(back('Ya existe una unidad con ese nombre o esas siglas'));
  }

  await logActivity(req, `Creó la unidad "${name}" (${abbreviation})`);
  res.redirect('/inventario/unidades');
}));

// Corregir las siglas de una unidad existente.
router.post('/:id/siglas', requirePermission('unidades', 'modificar'), asyncHandler(async (req, res) => {
  const unit = await db.prepare('SELECT * FROM units WHERE id = ?').get(req.params.id);
  if (!unit) return res.redirect('/inventario/unidades');
  const { value: abbreviation, error } = parseAbbreviation(req.body.abbreviation);
  if (error) return res.redirect(back(error));
  if (abbreviation === unit.abbreviation) return res.redirect('/inventario/unidades');
  if (await abbreviationTaken(abbreviation, unit.id)) return res.redirect(back(`Las siglas «${abbreviation}» ya las usa otra unidad`));
  await db.prepare('UPDATE units SET abbreviation = ? WHERE id = ?').run(abbreviation, unit.id);
  await logActivity(req, `Cambió las siglas de la unidad "${unit.name}": ${unit.abbreviation || '—'} → ${abbreviation}`);
  res.redirect(`/inventario/unidades?ok=${encodeURIComponent(`Siglas de ${unit.name} guardadas`)}`);
}));

// Siglas sugeridas mientras se escribe el nombre de una unidad nueva.
router.get('/sugerir-siglas', requirePermission('unidades', 'agregar'), (req, res) => {
  res.json({ abbreviation: suggestAbbreviation(String(req.query.nombre ?? '').slice(0, 100)) });
});

router.post('/:id/delete', requirePermission('unidades', 'eliminar'), asyncHandler(async (req, res) => {
  const { n: productsUsingUnit } = await db.prepare('SELECT COUNT(*)::int AS n FROM products WHERE unit_id = ?').get(req.params.id);
  const { n: conversionsUsingUnit } = await db.prepare('SELECT COUNT(*)::int AS n FROM product_unit_conversions WHERE target_unit_id = ?').get(req.params.id);

  if (productsUsingUnit > 0 || conversionsUsingUnit > 0) {
    return res.redirect('/inventario/unidades?error=No se puede eliminar: hay productos o conversiones usando esta unidad');
  }

  const unit = await db.prepare('SELECT * FROM units WHERE id = ?').get(req.params.id);
  await db.prepare('DELETE FROM units WHERE id = ?').run(req.params.id);
  await logActivity(req, `Eliminó la unidad "${unit?.name || req.params.id}"`);
  res.redirect('/inventario/unidades');
}));

export default router;
