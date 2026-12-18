import { Router } from 'express';
import ExcelJS from 'exceljs';
import db from '../db/index.js';
import { requirePermission, hasPermission } from '../auth.js';
import { asyncHandler } from '../asyncHandler.js';
import { logActivity } from '../activityLog.js';
import {
  NATURES, NATURE_LABELS, TYPES, TYPE_LABELS, NAME_MAX,
  canAddChild, canDelete, editableFields, nextChildCode, parseChildForm, parseEditForm
} from '../accounting/accountRules.js';
import {
  ACCOUNT_NOW, accountUsage, branchIds, childCodes, childCount, getAccount, listAccounts, usageByAccount
} from '../accounting/accountStore.js';

const router = Router();
const BASE = '/contabilidad/plan-cuentas';

// Vuelve al árbol con un aviso y la cuenta resaltada (y su rama abierta).
function back(res, { ok, error, focus } = {}) {
  const params = new URLSearchParams();
  if (ok) params.set('ok', ok);
  if (error) params.set('error', error);
  if (focus) params.set('cuenta', String(focus));
  const qs = params.toString();
  return res.redirect(qs ? `${BASE}?${qs}` : BASE);
}

const label = (a) => `${a.code} ${a.name}`;

router.get('/', requirePermission('plan_cuentas', 'consultar'), asyncHandler(async (req, res) => {
  const accounts = await listAccounts();
  const usage = await usageByAccount();
  const canAdd = hasPermission(req.user, 'plan_cuentas', 'agregar');
  const canModify = hasPermission(req.user, 'plan_cuentas', 'modificar');
  const canRemove = hasPermission(req.user, 'plan_cuentas', 'eliminar');

  const codesByParent = {};
  accounts.forEach((a) => { if (a.parent_id) (codesByParent[a.parent_id] = codesByParent[a.parent_id] || []).push(a.code); });

  // Para cada cuenta, qué acciones están disponibles y por qué no.
  const rows = accounts.map((a) => {
    const u = usage[a.id] || {};
    const add = canAddChild(a, u);
    const next = add.ok ? nextChildCode(a.code, codesByParent[a.id] || []) : {};
    const edit = editableFields(a, u);
    const del = canDelete(a, { childCount: a.child_count, usage: u });
    return {
      ...a,
      usage: u,
      addAllowed: add.ok && !next.error, addReason: add.reason || next.error || '', addCount: add.count || 0,
      nextCode: next.code || '',
      natureLocked: !edit.nature, editReason: edit.reason || '',
      deleteAllowed: del.ok, deleteReason: del.reason || ''
    };
  });
  const counts = {
    total: accounts.length,
    movement: accounts.filter((a) => a.is_movement).length,
    own: accounts.filter((a) => !a.is_system).length,
    inactive: accounts.filter((a) => !a.active).length
  };

  res.render('accounting/accounts', {
    rows, counts, canAdd, canModify, canRemove,
    NATURES, NATURE_LABELS, TYPES, TYPE_LABELS, NAME_MAX,
    focusId: Number(req.query.cuenta) || null
  });
}));

router.get('/exportar', requirePermission('plan_cuentas', 'consultar'), asyncHandler(async (req, res) => {
  const accounts = await listAccounts();
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Plan de cuentas', { views: [{ state: 'frozen', ySplit: 1 }] });
  sheet.columns = [
    { header: 'Código', key: 'code', width: 14 },
    { header: 'Nombre', key: 'name', width: 70 },
    { header: 'Nivel', key: 'level', width: 7 },
    { header: 'Naturaleza', key: 'nature', width: 12 },
    { header: 'Tipo', key: 'type', width: 12 },
    { header: 'Movimiento', key: 'movement', width: 12 },
    { header: 'Estado', key: 'status', width: 10 },
    { header: 'Origen', key: 'origin', width: 14 }
  ];
  sheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  sheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E3A8A' } };
  for (const a of accounts) {
    const row = sheet.addRow({
      code: a.code,
      name: a.name,
      level: a.level,
      nature: NATURE_LABELS[a.nature],
      type: TYPE_LABELS[a.type],
      movement: a.is_movement ? 'Sí' : 'No',
      status: a.active ? 'Activa' : 'Inactiva',
      origin: a.is_system ? 'Supercias' : 'Propia'
    });
    row.getCell('code').numFmt = '@';
    row.getCell('name').alignment = { indent: Math.min(a.level - 1, 15) };
    if (!a.is_movement) row.font = { bold: true };
    if (!a.active) row.font = { ...(row.font || {}), color: { argb: 'FF94A3B8' } };
  }
  sheet.autoFilter = { from: 'A1', to: 'H1' };
  await logActivity(req, `Exportó el plan de cuentas a Excel (${accounts.length} cuentas)`);
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', 'attachment; filename="plan-de-cuentas.xlsx"');
  await workbook.xlsx.write(res);
  res.end();
}));

// Nueva subcuenta: el código se asigna solo y la madre deja de recibir asientos.
router.post('/:id/subcuentas', requirePermission('plan_cuentas', 'agregar'), asyncHandler(async (req, res) => {
  const tx = await db.beginTransaction();
  let created;
  let parent;
  try {
    // Se bloquea la madre para que dos personas no tomen el mismo código a la vez.
    parent = await tx.prepare('SELECT * FROM accounts WHERE id = ? FOR UPDATE').get(Number(req.params.id) || 0);
    const allowed = canAddChild(parent, await accountUsage(parent?.id, tx));
    if (!allowed.ok) {
      await tx.rollback();
      return back(res, { error: allowed.reason, focus: parent?.id });
    }
    const parsed = parseChildForm(req.body, parent);
    if (parsed.error) {
      await tx.rollback();
      return back(res, { error: parsed.error, focus: parent.id });
    }
    const next = nextChildCode(parent.code, await childCodes(parent.id, tx));
    if (next.error) {
      await tx.rollback();
      return back(res, { error: next.error, focus: parent.id });
    }
    const info = await tx.prepare(`
      INSERT INTO accounts (code, name, parent_id, level, nature, type, is_movement, is_system, active)
      VALUES (?, ?, ?, ?, ?, ?, 1, 0, 1) RETURNING id
    `).run(next.code, parsed.account.name, parent.id, parent.level + 1, parsed.account.nature, parsed.account.type);
    await tx.prepare(`UPDATE accounts SET is_movement = 0, updated_at = ${ACCOUNT_NOW} WHERE id = ? AND is_movement = 1`).run(parent.id);
    await tx.commit();
    created = { id: info.lastInsertRowid, code: next.code, name: parsed.account.name };
  } catch (err) {
    await tx.rollback();
    throw err;
  }
  await logActivity(req, `Creó la subcuenta contable ${created.code} "${created.name}" bajo ${label(parent)}`);
  back(res, { ok: `Se creó la subcuenta ${created.code} ${created.name}.`, focus: created.id });
}));

router.post('/:id/desactivar', requirePermission('plan_cuentas', 'modificar'), asyncHandler(async (req, res) => {
  const account = await getAccount(req.params.id);
  if (!account) return back(res, { error: 'La cuenta no existe.' });
  // Se desactiva la rama completa: una subcuenta no queda activa bajo una madre inactiva.
  const ids = await branchIds(account.id);
  await db.prepare(`UPDATE accounts SET active = 0, updated_at = ${ACCOUNT_NOW} WHERE id = ANY(?::int[]) AND active = 1`).run(ids);
  const extra = ids.length > 1 ? ` y sus ${ids.length - 1} subcuentas` : '';
  await logActivity(req, `Desactivó la cuenta contable ${label(account)}${extra}`);
  back(res, { ok: `Se desactivó ${label(account)}${extra}. No aparecerá al elegir cuenta en un asiento.`, focus: account.id });
}));

router.post('/:id/activar', requirePermission('plan_cuentas', 'modificar'), asyncHandler(async (req, res) => {
  const account = await getAccount(req.params.id);
  if (!account) return back(res, { error: 'La cuenta no existe.' });
  const parent = account.parent_id ? await getAccount(account.parent_id) : null;
  if (parent && !parent.active) {
    return back(res, { error: `Activa primero la cuenta madre ${label(parent)}.`, focus: account.id });
  }
  await db.prepare(`UPDATE accounts SET active = 1, updated_at = ${ACCOUNT_NOW} WHERE id = ?`).run(account.id);
  await logActivity(req, `Activó la cuenta contable ${label(account)}`);
  back(res, { ok: `Se activó ${label(account)}.`, focus: account.id });
}));

router.post('/:id/eliminar', requirePermission('plan_cuentas', 'eliminar'), asyncHandler(async (req, res) => {
  const tx = await db.beginTransaction();
  let account;
  try {
    account = await tx.prepare('SELECT * FROM accounts WHERE id = ? FOR UPDATE').get(Number(req.params.id) || 0);
    const allowed = canDelete(account, {
      childCount: account ? await childCount(account.id, tx) : 0,
      usage: await accountUsage(account?.id, tx)
    });
    if (!allowed.ok) {
      await tx.rollback();
      return back(res, { error: allowed.reason, focus: account?.id });
    }
    await tx.prepare('DELETE FROM accounts WHERE id = ?').run(account.id);
    // Si la madre se quedó sin hijas, vuelve a recibir asientos como antes.
    if (account.parent_id && (await childCount(account.parent_id, tx)) === 0) {
      await tx.prepare(`UPDATE accounts SET is_movement = 1, updated_at = ${ACCOUNT_NOW} WHERE id = ?`).run(account.parent_id);
    }
    await tx.commit();
  } catch (err) {
    await tx.rollback();
    throw err;
  }
  await logActivity(req, `Eliminó la cuenta contable ${label(account)}`);
  back(res, { ok: `Se eliminó ${label(account)}.`, focus: account.parent_id });
}));

// Editar: el nombre siempre; naturaleza y tipo solo sin movimientos. El código nunca.
router.post('/:id', requirePermission('plan_cuentas', 'modificar'), asyncHandler(async (req, res) => {
  const account = await getAccount(req.params.id);
  if (!account) return back(res, { error: 'La cuenta no existe.' });
  const parsed = parseEditForm(req.body, account, await accountUsage(account.id));
  if (parsed.error) return back(res, { error: parsed.error, focus: account.id });
  const { name, nature = account.nature, type = account.type } = parsed.changes;
  await db.prepare(`UPDATE accounts SET name = ?, nature = ?, type = ?, updated_at = ${ACCOUNT_NOW} WHERE id = ?`)
    .run(name, nature, type, account.id);
  const changes = [];
  if (name !== account.name) changes.push(`nombre "${account.name}" a "${name}"`);
  if (nature !== account.nature) changes.push(`naturaleza ${NATURE_LABELS[account.nature]} a ${NATURE_LABELS[nature]}`);
  if (type !== account.type) changes.push(`tipo ${TYPE_LABELS[account.type]} a ${TYPE_LABELS[type]}`);
  if (changes.length) await logActivity(req, `Editó la cuenta contable ${account.code}: ${changes.join(', ')}`);
  back(res, { ok: changes.length ? `Se guardó ${account.code} ${name}.` : 'No hubo cambios.', focus: account.id });
}));

export default router;
