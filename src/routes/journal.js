import { Router } from 'express';
import ExcelJS from 'exceljs';
import db from '../db/index.js';
import { requirePermission, hasPermission } from '../auth.js';
import { asyncHandler } from '../asyncHandler.js';
import { logActivity } from '../activityLog.js';
import { todayInEcuador } from '../orderDetails.js';
import { branchIds } from '../accounting/accountStore.js';
import {
  DESCRIPTION_MAX, ENTRY_STATUSES, ENTRY_STATUS_LABELS, SOURCE_LABELS, SOURCE_TYPES,
  canDeleteEntry, canEditEntry, canPostEntry, formatMoney, isValidDate, parseEntryForm,
  periodOf, postingErrors, reverseCheck, toCents, totals
} from '../accounting/journalRules.js';
import {
  JournalError, createEntry, deleteDraft, getEntry, isPeriodClosed, postEntry, reverseEntry, sourceKey, sourceLinks, updateDraft
} from '../accounting/journalStore.js';

const router = Router();
const BASE = '/contabilidad/diario';
const MAX_LIST = 500;

const withMessage = (url, key, msg) => `${url}${url.includes('?') ? '&' : '?'}${key}=${encodeURIComponent(msg)}`;

// Cuentas que se pueden elegir en un asiento: activas y de movimiento.
async function selectableAccounts() {
  return db.prepare('SELECT id, code, name, nature FROM accounts WHERE active = 1 AND is_movement = 1 ORDER BY code').all();
}

async function peopleOptions() {
  return db.prepare('SELECT id, name, COALESCE(ruc, cedula, passport) AS doc FROM people ORDER BY name').all();
}

// Filtros del libro diario. Por defecto, el mes en curso.
function readFilters(query) {
  const today = todayInEcuador();
  const desde = isValidDate(query.desde) ? query.desde : `${today.slice(0, 7)}-01`;
  const hasta = isValidDate(query.hasta) ? query.hasta : today;
  return {
    desde,
    hasta,
    estado: ENTRY_STATUSES.includes(query.estado) ? query.estado : '',
    origen: SOURCE_TYPES.includes(query.origen) ? query.origen : '',
    cuenta: Number(query.cuenta) > 0 ? Number(query.cuenta) : ''
  };
}

// Asientos con sus líneas según los filtros. La cuenta incluye sus subcuentas.
async function findEntries(filters, limit = MAX_LIST) {
  const where = ['e.date BETWEEN ? AND ?'];
  const params = [filters.desde, filters.hasta];
  if (filters.estado) { where.push('e.status = ?'); params.push(filters.estado); }
  if (filters.origen) { where.push('e.source_type = ?'); params.push(filters.origen); }
  if (filters.cuenta) {
    const ids = await branchIds(filters.cuenta);
    where.push('EXISTS (SELECT 1 FROM journal_entry_lines fl WHERE fl.entry_id = e.id AND fl.account_id = ANY(?::int[]))');
    params.push(ids);
  }
  const entries = await db.prepare(`
    SELECT e.*, cu.full_name AS created_by_name, cu.username AS created_by_username,
           orig.number AS reversal_of_number,
           (SELECT r.number FROM journal_entries r WHERE r.reversal_of_id = e.id ORDER BY r.id LIMIT 1) AS reversed_by_number,
           (SELECT r.id FROM journal_entries r WHERE r.reversal_of_id = e.id ORDER BY r.id LIMIT 1) AS reversed_by_id
    FROM journal_entries e
    LEFT JOIN users cu ON cu.id = e.created_by
    LEFT JOIN journal_entries orig ON orig.id = e.reversal_of_id
    WHERE ${where.join(' AND ')}
    ORDER BY e.date, e.number NULLS LAST, e.id
    LIMIT ${limit + 1}
  `).all(...params);
  const truncated = entries.length > limit;
  const list = entries.slice(0, limit);
  const ids = list.map((e) => e.id);
  const lines = ids.length ? await db.prepare(`
    SELECT l.*, a.code AS account_code, a.name AS account_name, p.name AS person_name
    FROM journal_entry_lines l
    JOIN accounts a ON a.id = l.account_id
    LEFT JOIN people p ON p.id = l.person_id
    WHERE l.entry_id = ANY(?::int[])
    ORDER BY l.entry_id, l.line_no
  `).all(ids) : [];
  const byEntry = {};
  lines.forEach((l) => { (byEntry[l.entry_id] = byEntry[l.entry_id] || []).push({ ...l, debit: toCents(l.debit), credit: toCents(l.credit) }); });
  list.forEach((e) => { e.lines = byEntry[e.id] || []; e.totals = totals(e.lines); });
  return { entries: list, truncated };
}

router.get('/', requirePermission('libro_diario', 'consultar'), asyncHandler(async (req, res) => {
  const filters = readFilters(req.query);
  const { entries, truncated } = await findEntries(filters);
  const links = await sourceLinks(db, entries);
  // Totales del libro: solo lo contabilizado (los borradores no son parte del libro).
  const booked = entries.filter((e) => e.status !== 'borrador');
  const bookTotals = totals(booked.flatMap((e) => e.lines));
  const accounts = await db.prepare('SELECT id, code, name FROM accounts ORDER BY code').all();
  res.render('accounting/journal-list', {
    entries, truncated, MAX_LIST, links, filters, bookTotals, accounts,
    draftCount: entries.length - booked.length,
    ENTRY_STATUSES, ENTRY_STATUS_LABELS, SOURCE_TYPES, SOURCE_LABELS, formatMoney, sourceKey,
    canAdd: hasPermission(req.user, 'libro_diario', 'agregar')
  });
}));

router.get('/exportar', requirePermission('libro_diario', 'consultar'), asyncHandler(async (req, res) => {
  const filters = readFilters(req.query);
  const { entries } = await findEntries(filters, 20000);
  const links = await sourceLinks(db, entries);
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Libro diario', { views: [{ state: 'frozen', ySplit: 1 }] });
  sheet.columns = [
    { header: 'Fecha', key: 'date', width: 12 },
    { header: 'N° asiento', key: 'number', width: 11 },
    { header: 'Estado', key: 'status', width: 14 },
    { header: 'Glosa', key: 'description', width: 45 },
    { header: 'Origen', key: 'source', width: 30 },
    { header: 'Código', key: 'code', width: 13 },
    { header: 'Cuenta', key: 'account', width: 45 },
    { header: 'Detalle', key: 'detail', width: 30 },
    { header: 'Tercero', key: 'person', width: 26 },
    { header: 'Debe', key: 'debit', width: 14 },
    { header: 'Haber', key: 'credit', width: 14 }
  ];
  sheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  sheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E3A8A' } };
  for (const e of entries) {
    const source = e.source_type === 'manual' ? 'Manual' : (links[sourceKey(e)]?.label || SOURCE_LABELS[e.source_type]);
    for (const l of e.lines) {
      const row = sheet.addRow({
        date: e.date, number: e.number || 'Borrador', status: ENTRY_STATUS_LABELS[e.status], description: e.description, source,
        code: l.account_code, account: l.account_name, detail: l.description || '', person: l.person_name || '',
        debit: l.debit ? l.debit / 100 : null, credit: l.credit ? l.credit / 100 : null
      });
      row.getCell('code').numFmt = '@';
      row.getCell('debit').numFmt = '#,##0.00';
      row.getCell('credit').numFmt = '#,##0.00';
    }
  }
  const booked = totals(entries.filter((e) => e.status !== 'borrador').flatMap((e) => e.lines));
  const total = sheet.addRow({ account: 'TOTAL CONTABILIZADO', debit: booked.debit / 100, credit: booked.credit / 100 });
  total.font = { bold: true };
  total.getCell('debit').numFmt = '#,##0.00';
  total.getCell('credit').numFmt = '#,##0.00';
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="libro-diario-${filters.desde}-a-${filters.hasta}.xlsx"`);
  await workbook.xlsx.write(res);
  res.end();
}));

async function renderForm(res, { entry = null, lines = [], error = null, status = 200 } = {}) {
  res.status(status).render('accounting/journal-form', {
    entry, lines, error,
    accounts: await selectableAccounts(),
    people: await peopleOptions(),
    today: todayInEcuador(),
    DESCRIPTION_MAX,
    canPost: hasPermission(res.req.user, 'libro_diario', 'modificar')
  });
}

// Líneas que vienen del formulario, en el formato que pinta la vista tras un error.
function formLines(body) {
  const raw = Array.isArray(body?.lines) ? body.lines : Object.values(body?.lines || {});
  return raw.map((l) => ({
    account_id: Number(l?.account_id) || '', debit: toCents(l?.debit) || 0, credit: toCents(l?.credit) || 0,
    description: l?.description || '', person_id: Number(l?.person_id) || ''
  }));
}

router.get('/nuevo', requirePermission('libro_diario', 'agregar'), asyncHandler(async (req, res) => {
  await renderForm(res);
}));

// Guarda el borrador y, si se pidió, lo contabiliza. Si no se puede contabilizar, el borrador
// queda guardado y se vuelve a su edición con los motivos.
async function saveAndMaybePost(req, res, entryId) {
  if (req.body.action !== 'contabilizar') {
    return res.redirect(withMessage(`${BASE}/${entryId}`, 'ok', 'Borrador guardado.'));
  }
  if (!hasPermission(req.user, 'libro_diario', 'modificar')) {
    return res.redirect(withMessage(`${BASE}/${entryId}`, 'error', 'Se guardó como borrador: tu perfil no puede contabilizar.'));
  }
  const tx = await db.beginTransaction();
  try {
    const number = await postEntry(tx, entryId, req.user.id);
    await tx.commit();
    await logActivity(req, `Contabilizó el asiento N° ${number}`);
    return res.redirect(withMessage(`${BASE}/${entryId}`, 'ok', `Asiento N° ${number} contabilizado.`));
  } catch (err) {
    await tx.rollback();
    if (!(err instanceof JournalError)) throw err;
    return res.redirect(withMessage(`${BASE}/${entryId}/editar`, 'error', `Se guardó como borrador, pero no se pudo contabilizar: ${err.message}`));
  }
}

router.post('/', requirePermission('libro_diario', 'agregar'), asyncHandler(async (req, res) => {
  const parsed = parseEntryForm(req.body);
  if (parsed.error) {
    return renderForm(res, { entry: { date: req.body.date, description: req.body.description }, lines: formLines(req.body), error: parsed.error, status: 400 });
  }
  let id;
  try {
    id = await createEntry(db, { ...parsed.entry, lines: parsed.lines, userId: req.user.id });
  } catch (err) {
    if (!(err instanceof JournalError)) throw err;
    return renderForm(res, { entry: { date: req.body.date, description: req.body.description }, lines: formLines(req.body), error: err.message, status: 400 });
  }
  await logActivity(req, `Creó el borrador de asiento #${id} "${parsed.entry.description}"`);
  await saveAndMaybePost(req, res, id);
}));

router.get('/:id', requirePermission('libro_diario', 'consultar'), asyncHandler(async (req, res) => {
  const entry = await getEntry(db, req.params.id);
  if (!entry) return res.redirect(withMessage(BASE, 'error', 'El asiento no existe.'));
  const links = await sourceLinks(db, [entry]);
  // Si es borrador, qué le falta para contabilizarse.
  let pending = [];
  if (entry.status === 'borrador') {
    const ids = [...new Set(entry.lines.map((l) => l.account_id))];
    const rows = ids.length ? await db.prepare('SELECT id, code, name, active, is_movement FROM accounts WHERE id = ANY(?::int[])').all(ids) : [];
    const period = periodOf(entry.date);
    pending = postingErrors({
      entry, lines: entry.lines, accountsById: Object.fromEntries(rows.map((a) => [a.id, a])),
      periodClosed: period ? await isPeriodClosed(db, period.year, period.month) : false
    });
  }
  res.render('accounting/journal-view', {
    entry, pending, source: links[sourceKey(entry)] || null,
    totals: totals(entry.lines), formatMoney,
    ENTRY_STATUS_LABELS, SOURCE_LABELS,
    can: {
      edit: canEditEntry(entry) && hasPermission(req.user, 'libro_diario', 'modificar'),
      post: canPostEntry(entry) && hasPermission(req.user, 'libro_diario', 'modificar'),
      remove: canDeleteEntry(entry) && hasPermission(req.user, 'libro_diario', 'eliminar'),
      reverse: reverseCheck(entry).ok && hasPermission(req.user, 'reversar_asientos', 'eliminar')
    }
  });
}));

router.get('/:id/editar', requirePermission('libro_diario', 'modificar'), asyncHandler(async (req, res) => {
  const entry = await getEntry(db, req.params.id);
  if (!entry) return res.redirect(withMessage(BASE, 'error', 'El asiento no existe.'));
  if (!canEditEntry(entry)) return res.redirect(withMessage(`${BASE}/${entry.id}`, 'error', 'Un asiento contabilizado no se edita: se reversa.'));
  await renderForm(res, { entry, lines: entry.lines, error: req.query.error || null });
}));

router.post('/:id/contabilizar', requirePermission('libro_diario', 'modificar'), asyncHandler(async (req, res) => {
  const tx = await db.beginTransaction();
  try {
    const number = await postEntry(tx, Number(req.params.id) || 0, req.user.id);
    await tx.commit();
    await logActivity(req, `Contabilizó el asiento N° ${number}`);
    res.redirect(withMessage(`${BASE}/${req.params.id}`, 'ok', `Asiento N° ${number} contabilizado.`));
  } catch (err) {
    await tx.rollback();
    if (!(err instanceof JournalError)) throw err;
    res.redirect(withMessage(`${BASE}/${req.params.id}`, 'error', err.message));
  }
}));

router.post('/:id/eliminar', requirePermission('libro_diario', 'eliminar'), asyncHandler(async (req, res) => {
  const tx = await db.beginTransaction();
  try {
    const entry = await deleteDraft(tx, Number(req.params.id) || 0);
    await tx.commit();
    await logActivity(req, `Eliminó el borrador de asiento #${entry.id} "${entry.description}"`);
    res.redirect(withMessage(BASE, 'ok', 'Borrador eliminado.'));
  } catch (err) {
    await tx.rollback();
    if (!(err instanceof JournalError)) throw err;
    res.redirect(withMessage(`${BASE}/${req.params.id}`, 'error', err.message));
  }
}));

router.post('/:id/reversar', requirePermission('reversar_asientos', 'eliminar'), asyncHandler(async (req, res) => {
  const tx = await db.beginTransaction();
  try {
    const original = await getEntry(tx, req.params.id);
    const reversal = await reverseEntry(tx, Number(req.params.id) || 0, req.user.id, String(req.body.reason || '').slice(0, 150));
    await tx.commit();
    await logActivity(req, `Reversó el asiento N° ${original.number} con el asiento N° ${reversal.number} (${reversal.date})`);
    res.redirect(withMessage(`${BASE}/${reversal.id}`, 'ok', `Se reversó el asiento N° ${original.number} con el N° ${reversal.number}, fechado ${reversal.date}.`));
  } catch (err) {
    await tx.rollback();
    if (!(err instanceof JournalError)) throw err;
    res.redirect(withMessage(`${BASE}/${req.params.id}`, 'error', err.message));
  }
}));

router.post('/:id', requirePermission('libro_diario', 'modificar'), asyncHandler(async (req, res) => {
  const entry = await getEntry(db, req.params.id);
  if (!entry) return res.redirect(withMessage(BASE, 'error', 'El asiento no existe.'));
  if (!canEditEntry(entry)) return res.redirect(withMessage(`${BASE}/${entry.id}`, 'error', 'Un asiento contabilizado no se edita: se reversa.'));
  const parsed = parseEntryForm(req.body);
  if (parsed.error) {
    return renderForm(res, { entry: { ...entry, date: req.body.date, description: req.body.description }, lines: formLines(req.body), error: parsed.error, status: 400 });
  }
  const tx = await db.beginTransaction();
  try {
    await updateDraft(tx, entry.id, { ...parsed.entry, lines: parsed.lines });
    await tx.commit();
  } catch (err) {
    await tx.rollback();
    if (!(err instanceof JournalError)) throw err;
    return renderForm(res, { entry: { ...entry, date: req.body.date, description: req.body.description }, lines: formLines(req.body), error: err.message, status: 400 });
  }
  await logActivity(req, `Editó el borrador de asiento #${entry.id} "${parsed.entry.description}"`);
  await saveAndMaybePost(req, res, entry.id);
}));

export default router;
