import { Router } from 'express';
import multer from 'multer';
import db from '../db/index.js';
import { requirePermission } from '../auth.js';
import { asyncHandler } from '../asyncHandler.js';
import { logActivity } from '../activityLog.js';
import { CITIES_BY_PROVINCE, PROVINCES } from '../ecuadorCities.js';
import {
  CLIENT_CATEGORIES,
  MAX_BRANCHES,
  MAX_EMAILS,
  MAX_PHONES,
  splitEmails,
  splitPhones,
  PERSON_TYPE_LABELS,
  WEEKDAYS,
  parsePersonForm
} from '../personFields.js';
import { buildClientTemplate, normalizeId, parseClientWorkbook } from '../peopleImport.js';
import { getCatalog, parsePositionIds, positionsByPerson } from '../jobPositions.js';
import { brandTheme } from '../brandTheme.js';
import { icon } from '../uiIcons.js';

const router = Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 }, defParamCharset: 'utf8' });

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

// Un usuario vendedor (enlazado a un vendedor y sin el perfil de administrador) solo
// crea clientes: no ve ni cambia los otros roles. Devuelve su vendedor o null.
async function rolesLockedSeller(user) {
  if (!user || user.profile?.is_fixed) return null;
  return db.prepare('SELECT id, name FROM sellers WHERE user_id = ?').get(user.id) || null;
}

async function getSellers() {
  return db.prepare('SELECT id, name FROM sellers ORDER BY name').all();
}

// Datos comunes que necesita el formulario (nuevo, edición o reintento tras un error).
async function renderForm(res, { person, roles, branches = [], positions = [], modal = false, formError = null, status = 200 }) {
  const lockedSeller = await rolesLockedSeller(res.req.user);
  // Al crear, el cliente del vendedor queda asignado a él (se puede cambiar).
  if (lockedSeller && !person?.id && !person?.seller_id) person = { ...(person || {}), seller_id: lockedSeller.id };
  res.status(status).render('people/form', {
    person,
    roles,
    rolesLocked: Boolean(lockedSeller),
    branches,
    positions,
    catalog: await getCatalog(db),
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
    MAX_EMAILS,
    MAX_PHONES,
    sellers: await getSellers(),
    theme: await brandTheme(db)
  });
}

// Vuelve a mostrar el formulario con lo que la persona escribió, para no perderlo.
function personFromBody(body, id = null) {
  const deliveryDays = Array.isArray(body.delivery_days) ? body.delivery_days : (body.delivery_days ? [body.delivery_days] : []);
  return {
    id,
    type: body.type, ruc: body.ruc, cedula: body.cedula, passport: body.passport,
    name: body.name, commercial_name: body.commercial_name, phone: splitPhones(body.phones ?? body.phone).join(', '), email: splitEmails(body.emails ?? body.email).join(', '),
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

// Cargos del empleado (puede tener varios). Si deja de ser empleado, se le quitan.
async function savePositions(executor, personId, positionIds) {
  await executor.prepare('DELETE FROM person_job_positions WHERE person_id = ?').run(personId);
  for (const id of positionIds) {
    await executor.prepare('INSERT INTO person_job_positions (person_id, job_position_id) VALUES (?, ?)').run(personId, id);
  }
}

async function parseEmployee(body, roles) {
  if (!roles.includes('empleado')) return { positionIds: [] };
  const positionIds = parsePositionIds(body.job_positions);
  if (positionIds.length === 0) return { error: 'Datos de empleado: elige el departamento y al menos un cargo.' };
  const found = await db.prepare('SELECT id FROM job_positions WHERE id = ANY(?::int[])').all(positionIds);
  if (found.length !== positionIds.length) return { error: 'Datos de empleado: uno de los cargos elegidos ya no existe. Vuelve a elegirlo.' };
  return { positionIds };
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

async function insertPerson(executor, general) {
  const info = await executor.prepare(`
    INSERT INTO people (type, ruc, cedula, passport, name, commercial_name, phone, email, province, city, address)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    RETURNING id
  `).run(
    general.type, general.ruc, general.cedula, general.passport, general.name, general.commercial_name,
    general.phone, general.email, general.province, general.city, general.address
  );
  return info.lastInsertRowid;
}

async function parseRequest(body, forcedRoles = null) {
  const roles = forcedRoles || selectedRoles(body);
  // Cada persona tiene un solo rol (se elige en un desplegable).
  if (!forcedRoles && roles.length === 0) return { error: 'Selecciona el rol de la persona.', roles, positionIds: [] };
  if (!forcedRoles && roles.length > 1) return { error: 'Elige un solo rol para la persona.', roles, positionIds: [] };
  const sellerIds = (await getSellers()).map((s) => s.id);
  const parsed = parsePersonForm(body, { isClient: roles.includes('cliente'), sellerIds });
  if (parsed.error) return { ...parsed, roles, positionIds: [] };
  const employee = await parseEmployee(body, roles);
  return { ...parsed, roles, positionIds: employee.positionIds || [], error: employee.error || null };
}

// Lista: se envían todas las personas y la búsqueda por referencia (parte del texto, sin
// distinguir tildes ni mayúsculas) se hace en la pantalla mientras se escribe. Los parámetros
// q / rol / tipo / provincia / sin_cargo de la dirección rellenan los buscadores al abrirla.
router.get('/', requirePermission('personas', 'consultar'), asyncHandler(async (req, res) => {
  const people = await db.prepare(`
    SELECT id, type, ruc, cedula, passport, name, commercial_name, phone, email, province, city
    FROM people ORDER BY name
  `).all();
  const positions = await positionsByPerson(db);

  const roleRows = await db.prepare('SELECT person_id, role FROM person_roles').all();
  const rolesByPerson = {};
  roleRows.forEach((r) => {
    if (!rolesByPerson[r.person_id]) rolesByPerson[r.person_id] = [];
    rolesByPerson[r.person_id].push(r.role);
  });
  const roleCounts = Object.fromEntries(Object.keys(ROLE_LABELS).map((k) => [k, roleRows.filter((r) => r.role === k).length]));
  const employeesWithoutPosition = people.filter((p) => (rolesByPerson[p.id] || []).includes('empleado') && !(positions[p.id] || []).length).length;
  const provinceOptions = [...new Set(people.map((p) => p.province).filter(Boolean))].sort((x, y) => x.localeCompare(y, 'es'));

  const text = (v) => String(v ?? '').trim().slice(0, 100);
  res.render('people/list', {
    people, rolesByPerson, positions, employeesWithoutPosition, roleCounts, provinceOptions,
    ROLE_LABELS, PERSON_TYPE_LABELS, splitPhones, splitEmails, icon,
    filters: { q: text(req.query.q), rol: text(req.query.rol), tipo: text(req.query.tipo), provincia: text(req.query.provincia), sinCargo: req.query.sin_cargo === '1' }
  });
}));

// --- Carga masiva de clientes -------------------------------------------------

router.get('/carga-masiva', requirePermission('personas', 'agregar'), (req, res) => {
  res.render('people/import', { errors: null, saved: null, fileName: null });
});

router.get('/carga-masiva/plantilla', requirePermission('personas', 'agregar'), asyncHandler(async (req, res) => {
  const workbook = buildClientTemplate(await getSellers());
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', 'attachment; filename="plantilla-clientes.xlsx"');
  await workbook.xlsx.write(res);
  res.end();
}));

router.post('/carga-masiva', requirePermission('personas', 'agregar'), (req, res, next) => {
  upload.single('file')(req, res, (err) => {
    if (err) {
      const message = err.code === 'LIMIT_FILE_SIZE' ? 'El archivo supera el máximo de 5 MB.' : 'No se pudo recibir el archivo.';
      return res.status(400).render('people/import', { errors: [{ sheet: '', row: '', column: '', cell: '', message }], saved: null, fileName: null });
    }
    next();
  });
}, asyncHandler(async (req, res) => {
  const fileName = req.file?.originalname || null;
  const fail = (errors) => res.status(400).render('people/import', { errors, saved: null, fileName });
  if (!req.file) return fail([{ sheet: '', row: '', column: '', cell: '', message: 'Selecciona el archivo Excel (.xlsx) para cargar.' }]);

  const existing = await db.prepare(`
    SELECT name, cedula, ruc, passport FROM people
    WHERE cedula IS NOT NULL OR ruc IS NOT NULL OR passport IS NOT NULL
  `).all();
  const existingIds = new Map();
  existing.forEach((p) => [p.cedula, p.ruc, p.passport].forEach((id) => {
    if (id && String(id).trim()) existingIds.set(normalizeId(id), p.name);
  }));

  let result;
  try {
    result = await parseClientWorkbook(req.file.buffer, { sellers: await getSellers(), existingIds });
  } catch (err) {
    return fail([{ sheet: '', row: '', column: '', cell: '', message: 'No se pudo leer el archivo. Verifica que sea un Excel (.xlsx) con el formato de la plantilla descargada.' }]);
  }
  if (result.errors.length) return fail(result.errors);

  // Todo o nada: si falla una fila al guardar, no queda ningún cliente a medias.
  const tx = await db.beginTransaction();
  let branchCount = 0;
  try {
    for (const { general, client, branches } of result.people) {
      const personId = await insertPerson(tx, general);
      await saveClientData(tx, personId, client, branches);
      await saveRoles(tx, personId, ['cliente']);
      branchCount += branches.length;
    }
    await tx.commit();
  } catch (err) {
    await tx.rollback();
    throw err;
  }

  const clients = result.people.length;
  await logActivity(req, `Cargó ${clients} cliente(s) y ${branchCount} sucursal(es) desde el archivo "${fileName}"`);
  res.render('people/import', { errors: null, saved: { clients, branches: branchCount }, fileName });
}));

router.get('/new', requirePermission('personas', 'agregar'), asyncHandler(async (req, res) => {
  const modal = req.query.modal === '1';
  const locked = await rolesLockedSeller(req.user);
  await renderForm(res, {
    person: null,
    roles: modal || locked ? ['cliente'] : [],
    modal,
    formError: req.query.error || null
  });
}));

router.post('/', requirePermission('personas', 'agregar'), asyncHandler(async (req, res) => {
  const modal = req.body.modal === '1';
  // El usuario vendedor solo puede crear clientes, aunque envíe otros roles.
  const forcedRoles = (await rolesLockedSeller(req.user)) ? ['cliente'] : null;
  const { general, client, branches, roles, positionIds, error } = await parseRequest(req.body, forcedRoles);
  if (error) {
    return renderForm(res, {
      person: personFromBody(req.body), roles: forcedRoles || selectedRoles(req.body), branches: branchesFromBody(req.body),
      positions: parsePositionIds(req.body.job_positions), modal, formError: error, status: 400
    });
  }

  const tx = await db.beginTransaction();
  let personId;
  try {
    personId = await insertPerson(tx, general);
    if (client) await saveClientData(tx, personId, client, branches);
    await saveRoles(tx, personId, roles);
    await savePositions(tx, personId, positionIds);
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
  const current = (await positionsByPerson(db, [person.id]))[person.id] || [];
  await renderForm(res, {
    person,
    roles: await getRolesByPerson(person.id),
    branches,
    positions: current.map((p) => p.id),
    formError: req.query.error || null
  });
}));

router.post('/:id', requirePermission('personas', 'modificar'), asyncHandler(async (req, res) => {
  const existing = await db.prepare('SELECT id FROM people WHERE id = ?').get(req.params.id);
  if (!existing) return res.redirect('/personas');

  // El usuario vendedor no cambia los roles: se conservan los que ya tenía la persona.
  const forcedRoles = (await rolesLockedSeller(req.user)) ? await getRolesByPerson(existing.id) : null;
  const { general, client, branches, roles, positionIds, error } = await parseRequest(req.body, forcedRoles);
  if (error) {
    return renderForm(res, {
      person: personFromBody(req.body, existing.id), roles: forcedRoles || selectedRoles(req.body), branches: branchesFromBody(req.body),
      positions: parsePositionIds(req.body.job_positions), formError: error, status: 400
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
    await savePositions(tx, existing.id, positionIds);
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
