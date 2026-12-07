import { Router } from 'express';
import db from '../db/index.js';
import { requirePermission } from '../auth.js';
import { asyncHandler } from '../asyncHandler.js';
import { logActivity } from '../activityLog.js';
import { CITIES_BY_PROVINCE, PROVINCES } from '../ecuadorCities.js';
import {
  CLIENT_CATEGORIES,
  MAX_BRANCHES,
  PERSON_TYPE_LABELS,
  WEEKDAYS,
  parsePersonForm
} from '../personFields.js';

const router = Router();

const ROLES = ['cliente', 'proveedor', 'empleado', 'accionista'];
const ROLE_LABELS = { cliente: 'Cliente', proveedor: 'Proveedor', empleado: 'Empleado', accionista: 'Accionista' };

function selectedRoles(body) {
  const raw = Array.isArray(body.roles) ? body.roles : (body.roles ? [body.roles] : []);
  return [...new Set(raw.filter((role) => ROLES.includes(role)))];
}

async function getRolesByPerson(personId) {
  const rows = await db.prepare('SELECT role FROM person_roles WHERE person_id = ?').all(personId);
  return rows.map((r) => r.role);
}

async function getSellers() {
  return db.prepare('SELECT id, name FROM sellers ORDER BY name').all();
}

// Datos comunes que necesita el formulario (nuevo, edición o reintento tras un error).
async function renderForm(res, { person, roles, branches = [], modal = false, formError = null, status = 200 }) {
  res.status(status).render('people/form', {
    person,
    roles,
    branches,
    modal,
    formError,
    ROLE_LABELS,
    ROLES,
    PROVINCES,
    CITIES_BY_PROVINCE,
    PERSON_TYPE_LABELS,
    CLIENT_CATEGORIES,
    WEEKDAYS,
    MAX_BRANCHES,
    sellers: await getSellers()
  });
}

// Vuelve a mostrar el formulario con lo que la persona escribió, para no perderlo.
function personFromBody(body, id = null) {
  const deliveryDays = Array.isArray(body.delivery_days) ? body.delivery_days : (body.delivery_days ? [body.delivery_days] : []);
  return {
    id,
    type: body.type, ruc: body.ruc, cedula: body.cedula, passport: body.passport,
    name: body.name, commercial_name: body.commercial_name, phone: body.phone, email: body.email,
    province: body.province, city: body.city, address: body.address,
    payment_days: body.payment_days, credit_amount: body.credit_amount,
    client_category: body.client_category, seller_id: Number(body.seller_id) || null,
    invoice_cutoff_day: body.invoice_cutoff_day,
    delivery_contact: body.delivery_contact, delivery_phone: body.delivery_phone,
    delivery_days: deliveryDays.join(','),
    delivery_time_from: body.delivery_time_from, delivery_time_to: body.delivery_time_to,
    delivery_address: body.delivery_address,
    has_branches: body.has_branches === '1' ? 1 : 0,
    branch_count: body.branch_count
  };
}

function branchesFromBody(body) {
  return body.branches ? Object.values(body.branches) : [];
}

async function saveRoles(executor, personId, roles) {
  await executor.prepare('DELETE FROM person_roles WHERE person_id = ?').run(personId);
  for (const role of roles) {
    await executor.prepare('INSERT INTO person_roles (person_id, role) VALUES (?, ?)').run(personId, role);
  }
}

async function saveClientData(executor, personId, client, branches) {
  await executor.prepare(`
    UPDATE people
    SET payment_days = ?, credit_amount = ?, client_category = ?, seller_id = ?, invoice_cutoff_day = ?,
        delivery_contact = ?, delivery_phone = ?, delivery_days = ?, delivery_time_from = ?, delivery_time_to = ?,
        delivery_address = ?, has_branches = ?
    WHERE id = ?
  `).run(
    client.payment_days, client.credit_amount, client.client_category, client.seller_id, client.invoice_cutoff_day,
    client.delivery_contact, client.delivery_phone, client.delivery_days, client.delivery_time_from, client.delivery_time_to,
    client.delivery_address, client.has_branches, personId
  );
  await executor.prepare('DELETE FROM person_branches WHERE person_id = ?').run(personId);
  for (let i = 0; i < branches.length; i += 1) {
    await executor.prepare(`
      INSERT INTO person_branches (person_id, position, address, manager_name, manager_phone) VALUES (?, ?, ?, ?, ?)
    `).run(personId, i + 1, branches[i].address, branches[i].manager_name, branches[i].manager_phone);
  }
}

async function parseRequest(body) {
  const roles = selectedRoles(body);
  const sellerIds = (await getSellers()).map((s) => s.id);
  const parsed = parsePersonForm(body, { isClient: roles.includes('cliente'), sellerIds });
  return { ...parsed, roles };
}

router.get('/', requirePermission('personas', 'consultar'), asyncHandler(async (req, res) => {
  const search = req.query.q?.trim() || '';
  const people = await db.prepare(`
    SELECT * FROM people
    WHERE name ILIKE ? OR commercial_name ILIKE ? OR ruc ILIKE ? OR cedula ILIKE ? OR passport ILIKE ?
    ORDER BY name
  `).all(`%${search}%`, `%${search}%`, `%${search}%`, `%${search}%`, `%${search}%`);

  const roleRows = await db.prepare('SELECT person_id, role FROM person_roles').all();
  const rolesByPerson = {};
  roleRows.forEach((r) => {
    if (!rolesByPerson[r.person_id]) rolesByPerson[r.person_id] = [];
    rolesByPerson[r.person_id].push(ROLE_LABELS[r.role]);
  });

  res.render('people/list', { people, search, rolesByPerson, PERSON_TYPE_LABELS });
}));

router.get('/new', requirePermission('personas', 'agregar'), asyncHandler(async (req, res) => {
  const modal = req.query.modal === '1';
  await renderForm(res, {
    person: null,
    roles: modal ? ['cliente'] : [],
    modal,
    formError: req.query.error || null
  });
}));

router.post('/', requirePermission('personas', 'agregar'), asyncHandler(async (req, res) => {
  const modal = req.body.modal === '1';
  const { general, client, branches, roles, error } = await parseRequest(req.body);
  if (error) {
    return renderForm(res, {
      person: personFromBody(req.body), roles: selectedRoles(req.body), branches: branchesFromBody(req.body),
      modal, formError: error, status: 400
    });
  }

  const tx = await db.beginTransaction();
  let personId;
  try {
    const info = await tx.prepare(`
      INSERT INTO people (type, ruc, cedula, passport, name, commercial_name, phone, email, province, city, address)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      RETURNING id
    `).run(
      general.type, general.ruc, general.cedula, general.passport, general.name, general.commercial_name,
      general.phone, general.email, general.province, general.city, general.address
    );
    personId = info.lastInsertRowid;
    if (client) await saveClientData(tx, personId, client, branches);
    await saveRoles(tx, personId, roles);
    await tx.commit();
  } catch (err) {
    await tx.rollback();
    throw err;
  }

  await logActivity(req, `Creó la persona "${general.name}"`);

  if (modal) {
    return res.render('people/created', { id: personId, name: general.name });
  }
  res.redirect('/personas');
}));

router.get('/:id/edit', requirePermission('personas', 'modificar'), asyncHandler(async (req, res) => {
  const person = await db.prepare('SELECT * FROM people WHERE id = ?').get(req.params.id);
  if (!person) return res.redirect('/personas');

  const branches = await db.prepare('SELECT * FROM person_branches WHERE person_id = ? ORDER BY position').all(person.id);
  person.branch_count = branches.length || '';
  await renderForm(res, {
    person,
    roles: await getRolesByPerson(person.id),
    branches,
    formError: req.query.error || null
  });
}));

router.post('/:id', requirePermission('personas', 'modificar'), asyncHandler(async (req, res) => {
  const existing = await db.prepare('SELECT id FROM people WHERE id = ?').get(req.params.id);
  if (!existing) return res.redirect('/personas');

  const { general, client, branches, roles, error } = await parseRequest(req.body);
  if (error) {
    return renderForm(res, {
      person: personFromBody(req.body, existing.id), roles: selectedRoles(req.body), branches: branchesFromBody(req.body),
      formError: error, status: 400
    });
  }

  const tx = await db.beginTransaction();
  try {
    await tx.prepare(`
      UPDATE people
      SET type = ?, ruc = ?, cedula = ?, passport = ?, name = ?, commercial_name = ?, phone = ?, email = ?,
          province = ?, city = ?, address = ?
      WHERE id = ?
    `).run(
      general.type, general.ruc, general.cedula, general.passport, general.name, general.commercial_name,
      general.phone, general.email, general.province, general.city, general.address, existing.id
    );
    // Si deja de ser cliente, sus datos comerciales y de entrega se conservan por si vuelve a serlo.
    if (client) await saveClientData(tx, existing.id, client, branches);
    await saveRoles(tx, existing.id, roles);
    await tx.commit();
  } catch (err) {
    await tx.rollback();
    throw err;
  }

  await logActivity(req, `Editó la persona "${general.name}"`);
  res.redirect('/personas');
}));

router.post('/:id/delete', requirePermission('personas', 'eliminar'), asyncHandler(async (req, res) => {
  const person = await db.prepare('SELECT * FROM people WHERE id = ?').get(req.params.id);
  await db.prepare('DELETE FROM people WHERE id = ?').run(req.params.id);
  await logActivity(req, `Eliminó la persona "${person?.name || req.params.id}"`);
  res.redirect('/personas');
}));

export default router;
