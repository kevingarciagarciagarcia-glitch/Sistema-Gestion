import { Router } from 'express';
import db from '../db/index.js';
import { requirePermission } from '../auth.js';
import { hashPassword } from '../password.js';
import { asyncHandler } from '../asyncHandler.js';
import { logActivity } from '../activityLog.js';

const router = Router();

function getProfiles() {
  return db.prepare('SELECT * FROM profiles ORDER BY name').all();
}

// Empleados para enlazar al usuario (Modo operador). Cada empleado se enlaza a un solo usuario.
function getEmployees(userId = null) {
  return db.prepare(`
    SELECT p.id, p.name, u.username AS linked_username
    FROM people p
    JOIN person_roles r ON r.person_id = p.id AND r.role = 'empleado'
    LEFT JOIN users u ON u.person_id = p.id AND u.id <> COALESCE(?::int, 0)
    ORDER BY p.name
  `).all(userId);
}

// Empleado elegido en el formulario: vacío, o un empleado que no esté enlazado a otro usuario.
async function parsePerson(raw, userId = null) {
  const id = Number(raw) || null;
  if (!id) return { personId: null };
  const row = (await getEmployees(userId)).find((e) => e.id === id);
  if (!row) return { error: 'El empleado elegido no existe o no tiene el rol Empleado' };
  if (row.linked_username) return { error: `El empleado ${row.name} ya está enlazado al usuario "${row.linked_username}"` };
  return { personId: id };
}

router.get('/', requirePermission('usuarios', 'consultar'), asyncHandler(async (req, res) => {
  const users = await db.prepare(`
    SELECT u.*, p.name AS profile_name, pe.name AS person_name
    FROM users u
    LEFT JOIN profiles p ON p.id = u.profile_id
    LEFT JOIN people pe ON pe.id = u.person_id
    ORDER BY u.username
  `).all();

  res.render('admin/users-list', { users });
}));

router.get('/new', requirePermission('usuarios', 'agregar'), asyncHandler(async (req, res) => {
  res.render('admin/user-form', { user: null, profiles: await getProfiles(), employees: await getEmployees() });
}));

router.post('/', requirePermission('usuarios', 'agregar'), asyncHandler(async (req, res) => {
  const { username, full_name, password, profile_id, is_active } = req.body;

  if (!username?.trim() || !password) {
    return res.redirect('/administracion/usuarios/new?error=Usuario y contraseña son obligatorios');
  }
  const person = await parsePerson(req.body.person_id);
  if (person.error) return res.redirect(`/administracion/usuarios/new?error=${encodeURIComponent(person.error)}`);

  try {
    await db.prepare(`
      INSERT INTO users (username, password_hash, full_name, profile_id, is_active, person_id)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(
      username.trim(),
      hashPassword(password),
      full_name?.trim() || null,
      profile_id || null,
      is_active ? 1 : 0,
      person.personId
    );
  } catch (err) {
    return res.redirect('/administracion/usuarios/new?error=Ya existe un usuario con ese nombre');
  }

  await logActivity(req, `Creó el usuario "${username.trim()}"`);
  res.redirect('/administracion/usuarios');
}));

router.get('/:id/edit', requirePermission('usuarios', 'modificar'), asyncHandler(async (req, res) => {
  const user = await db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id);
  if (!user) return res.redirect('/administracion/usuarios');

  res.render('admin/user-form', { user, profiles: await getProfiles(), employees: await getEmployees(user.id) });
}));

router.post('/:id', requirePermission('usuarios', 'modificar'), asyncHandler(async (req, res) => {
  const { username, full_name, password, profile_id, is_active } = req.body;

  if (!username?.trim()) {
    return res.redirect(`/administracion/usuarios/${req.params.id}/edit?error=El usuario es obligatorio`);
  }
  const person = await parsePerson(req.body.person_id, Number(req.params.id) || 0);
  if (person.error) return res.redirect(`/administracion/usuarios/${req.params.id}/edit?error=${encodeURIComponent(person.error)}`);

  try {
    if (password) {
      await db.prepare(`
        UPDATE users SET username = ?, password_hash = ?, full_name = ?, profile_id = ?, is_active = ?, person_id = ?
        WHERE id = ?
      `).run(username.trim(), hashPassword(password), full_name?.trim() || null, profile_id || null, is_active ? 1 : 0, person.personId, req.params.id);
    } else {
      await db.prepare(`
        UPDATE users SET username = ?, full_name = ?, profile_id = ?, is_active = ?, person_id = ?
        WHERE id = ?
      `).run(username.trim(), full_name?.trim() || null, profile_id || null, is_active ? 1 : 0, person.personId, req.params.id);
    }
  } catch (err) {
    return res.redirect(`/administracion/usuarios/${req.params.id}/edit?error=Ya existe un usuario con ese nombre`);
  }

  await logActivity(req, `Editó el usuario "${username.trim()}"${password ? ' (incluye cambio de contraseña)' : ''}`);
  res.redirect('/administracion/usuarios');
}));

router.post('/:id/delete', requirePermission('usuarios', 'eliminar'), asyncHandler(async (req, res) => {
  if (Number(req.params.id) === req.user.id) {
    return res.redirect('/administracion/usuarios?error=No puedes eliminar tu propio usuario');
  }

  const user = await db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id);
  await db.prepare('DELETE FROM users WHERE id = ?').run(req.params.id);
  await logActivity(req, `Eliminó el usuario "${user?.username || req.params.id}"`);
  res.redirect('/administracion/usuarios');
}));

export default router;
