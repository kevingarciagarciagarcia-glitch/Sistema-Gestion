import { Router } from 'express';
import ExcelJS from 'exceljs';
import db from '../db/index.js';
import { requirePermission, hasPermission } from '../auth.js';
import { asyncHandler } from '../asyncHandler.js';
import { logActivity } from '../activityLog.js';
import { todayInEcuador } from '../orderDetails.js';
import { branchIds, listAccounts } from '../accounting/accountStore.js';
import {
  MONTH_NAMES, closingColumns, formatMoney, isValidDate, ledgerRows, monthEnd, monthStart, periodLabel, rollUp, toCents
} from '../accounting/journalRules.js';
import { sourceKey, sourceLinks } from '../accounting/journalStore.js';

// Reportes de Contabilidad que salen del libro diario: Mayor, Balance de comprobación y
// Períodos. Solo cuentan los asientos contabilizados (un asiento reversado y su reverso
// cuentan los dos: se compensan).

const router = Router();
const POSTED = "e.status IN ('contabilizado', 'reversado')";
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const withMessage = (url, key, msg) => `${url}${url.includes('?') ? '&' : '?'}${key}=${encodeURIComponent(msg)}`;

function styleHeader(sheet) {
  sheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  sheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E3A8A' } };
}
const money = (cents) => (cents ? cents / 100 : null);

// ---------------------------------------------------------------- Mayor

function readLedgerFilters(query) {
  const today = todayInEcuador();
  return {
    cuenta: Number(query.cuenta) > 0 ? Number(query.cuenta) : '',
    desde: isValidDate(query.desde) ? query.desde : `${today.slice(0, 4)}-01-01`,
    hasta: isValidDate(query.hasta) ? query.hasta : today
  };
}

// Mayor de una cuenta (si es de grupo, con todas sus subcuentas).
async function buildLedger(filters) {
  if (!filters.cuenta) return null;
  const account = await db.prepare('SELECT * FROM accounts WHERE id = ?').get(filters.cuenta);
  if (!account) return null;
  const ids = await branchIds(account.id);
  const opening = await db.prepare(`
    SELECT COALESCE(SUM(l.debit), 0) AS debit, COALESCE(SUM(l.credit), 0) AS credit
    FROM journal_entry_lines l JOIN journal_entries e ON e.id = l.entry_id
    WHERE ${POSTED} AND l.account_id = ANY(?::int[]) AND e.date < ?
  `).get(ids, filters.desde);
  const lines = await db.prepare(`
    SELECT l.id, l.debit, l.credit, l.description AS line_description, l.account_id,
           a.code AS account_code, a.name AS account_name, p.name AS person_name,
           e.id AS entry_id, e.number, e.date, e.description, e.status, e.source_type, e.source_id, e.reversal_of_id
    FROM journal_entry_lines l
    JOIN journal_entries e ON e.id = l.entry_id
    JOIN accounts a ON a.id = l.account_id
    LEFT JOIN people p ON p.id = l.person_id
    WHERE ${POSTED} AND l.account_id = ANY(?::int[]) AND e.date BETWEEN ? AND ?
    ORDER BY e.date, e.number, l.line_no
  `).all(ids, filters.desde, filters.hasta);
  const ledger = ledgerRows(
    account.nature,
    { debit: toCents(opening.debit), credit: toCents(opening.credit) },
    lines.map((l) => ({ ...l, debit: toCents(l.debit), credit: toCents(l.credit) }))
  );
  const links = await sourceLinks(db, lines.map((l) => ({ source_type: l.source_type, source_id: l.source_id })));
  return { account, isGroup: ids.length > 1, ledger, links };
}

router.get('/mayor', requirePermission('mayor', 'consultar'), asyncHandler(async (req, res) => {
  const filters = readLedgerFilters(req.query);
  const result = await buildLedger(filters);
  const accounts = await db.prepare('SELECT id, code, name FROM accounts ORDER BY code').all();
  res.render('accounting/ledger', { filters, result, accounts, formatMoney, sourceKey });
}));

router.get('/mayor/exportar', requirePermission('mayor', 'consultar'), asyncHandler(async (req, res) => {
  const filters = readLedgerFilters(req.query);
  const result = await buildLedger(filters);
  if (!result) return res.redirect(withMessage('/contabilidad/mayor', 'error', 'Elige una cuenta para exportar su mayor.'));
  const { account, ledger, links } = result;
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Mayor', { views: [{ state: 'frozen', ySplit: 1 }] });
  sheet.columns = [
    { header: 'Fecha', key: 'date', width: 12 },
    { header: 'N° asiento', key: 'number', width: 11 },
    { header: 'Código', key: 'code', width: 13 },
    { header: 'Glosa', key: 'description', width: 45 },
    { header: 'Detalle', key: 'detail', width: 30 },
    { header: 'Tercero', key: 'person', width: 26 },
    { header: 'Origen', key: 'source', width: 30 },
    { header: 'Debe', key: 'debit', width: 14 },
    { header: 'Haber', key: 'credit', width: 14 },
    { header: 'Saldo', key: 'balance', width: 15 }
  ];
  styleHeader(sheet);
  const num = (row) => ['debit', 'credit', 'balance'].forEach((k) => { row.getCell(k).numFmt = '#,##0.00'; });
  num(sheet.addRow({ date: filters.desde, description: `SALDO INICIAL - ${account.code} ${account.name}`, balance: ledger.openingBalance / 100 }));
  for (const r of ledger.rows) {
    const row = sheet.addRow({
      date: r.date, number: r.number, code: r.account_code, description: r.description, detail: r.line_description || '',
      person: r.person_name || '', source: r.source_type === 'manual' ? 'Manual' : (links[sourceKey(r)]?.label || ''),
      debit: money(r.debit), credit: money(r.credit), balance: r.balance / 100
    });
    row.getCell('code').numFmt = '@';
    num(row);
  }
  const total = sheet.addRow({ description: 'TOTALES Y SALDO FINAL', debit: ledger.debit / 100, credit: ledger.credit / 100, balance: ledger.closingBalance / 100 });
  total.font = { bold: true };
  num(total);
  await logActivity(req, `Exportó el mayor de la cuenta ${account.code} (${filters.desde} a ${filters.hasta})`);
  res.setHeader('Content-Type', XLSX);
  res.setHeader('Content-Disposition', `attachment; filename="mayor-${account.code}-${filters.desde}-a-${filters.hasta}.xlsx"`);
  await workbook.xlsx.write(res);
  res.end();
}));

// ---------------------------------------------------------------- Balance de comprobación

function readBalanceFilters(query) {
  const today = todayInEcuador();
  const year = Number(query.anio);
  const month = Number(query.mes);
  const level = Number(query.nivel);
  return {
    anio: Number.isInteger(year) && year >= 2000 && year <= 2999 ? year : Number(today.slice(0, 4)),
    mes: Number.isInteger(month) && month >= 1 && month <= 12 ? month : (query.mes === undefined ? Number(today.slice(5, 7)) : ''),
    nivel: Number.isInteger(level) && level >= 1 && level <= 9 ? level : ''
  };
}

async function buildBalance(filters) {
  const from = monthStart(filters.anio, filters.mes || 1);
  const to = monthEnd(filters.anio, filters.mes || 12);
  const rows = await db.prepare(`
    SELECT l.account_id,
           COALESCE(SUM(CASE WHEN e.date < ? THEN l.debit END), 0) AS open_debit,
           COALESCE(SUM(CASE WHEN e.date < ? THEN l.credit END), 0) AS open_credit,
           COALESCE(SUM(CASE WHEN e.date >= ? THEN l.debit END), 0) AS debit,
           COALESCE(SUM(CASE WHEN e.date >= ? THEN l.credit END), 0) AS credit
    FROM journal_entry_lines l JOIN journal_entries e ON e.id = l.entry_id
    WHERE ${POSTED} AND e.date <= ?
    GROUP BY l.account_id
  `).all(from, from, from, from, to);
  const sums = Object.fromEntries(rows.map((r) => [r.account_id, {
    openDebit: toCents(r.open_debit), openCredit: toCents(r.open_credit), debit: toCents(r.debit), credit: toCents(r.credit)
  }]));
  const accounts = await listAccounts();
  const rolled = rollUp(accounts, sums);
  const maxLevel = accounts.reduce((m, a) => Math.max(m, a.level), 1);
  const lines = accounts
    .filter((a) => rolled[a.id] && (!filters.nivel || a.level <= filters.nivel))
    .map((a) => {
      const r = rolled[a.id];
      const open = closingColumns({ openDebit: r.openDebit, openCredit: r.openCredit, debit: 0, credit: 0 });
      return { ...a, ...r, open, close: closingColumns(r) };
    })
    .filter((a) => a.openDebit || a.openCredit || a.debit || a.credit);
  // Totales: suma de las cuentas raíz (nivel 1), que ya incluyen a todas sus hijas.
  const total = { openDebtor: 0, openCreditor: 0, debit: 0, credit: 0, debtor: 0, creditor: 0 };
  for (const a of accounts.filter((x) => !x.parent_id && rolled[x.id])) {
    const r = rolled[a.id];
    const open = closingColumns({ openDebit: r.openDebit, openCredit: r.openCredit, debit: 0, credit: 0 });
    const close = closingColumns(r);
    total.openDebtor += open.debtor; total.openCreditor += open.creditor;
    total.debit += r.debit; total.credit += r.credit;
    total.debtor += close.debtor; total.creditor += close.creditor;
  }
  const balanced = total.debit === total.credit && total.debtor === total.creditor && total.openDebtor === total.openCreditor;
  return { from, to, lines, total, balanced, maxLevel };
}

const balanceTitle = (f) => (f.mes ? periodLabel({ year: f.anio, month: f.mes }) : `Año ${f.anio}`);

router.get('/balance', requirePermission('balance_comprobacion', 'consultar'), asyncHandler(async (req, res) => {
  const filters = readBalanceFilters(req.query);
  const result = await buildBalance(filters);
  res.render('accounting/trial-balance', { filters, result, title: balanceTitle(filters), MONTH_NAMES, formatMoney });
}));

router.get('/balance/exportar', requirePermission('balance_comprobacion', 'consultar'), asyncHandler(async (req, res) => {
  const filters = readBalanceFilters(req.query);
  const { lines, total, balanced } = await buildBalance(filters);
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Balance de comprobación', { views: [{ state: 'frozen', ySplit: 1 }] });
  sheet.columns = [
    { header: 'Código', key: 'code', width: 14 },
    { header: 'Cuenta', key: 'name', width: 50 },
    { header: 'Nivel', key: 'level', width: 7 },
    { header: 'Saldo inicial deudor', key: 'openDebtor', width: 16 },
    { header: 'Saldo inicial acreedor', key: 'openCreditor', width: 16 },
    { header: 'Debe', key: 'debit', width: 15 },
    { header: 'Haber', key: 'credit', width: 15 },
    { header: 'Saldo deudor', key: 'debtor', width: 15 },
    { header: 'Saldo acreedor', key: 'creditor', width: 15 }
  ];
  styleHeader(sheet);
  const numKeys = ['openDebtor', 'openCreditor', 'debit', 'credit', 'debtor', 'creditor'];
  for (const a of lines) {
    const row = sheet.addRow({
      code: a.code, name: `${'   '.repeat(a.level - 1)}${a.name}`, level: a.level,
      openDebtor: money(a.open.debtor), openCreditor: money(a.open.creditor), debit: money(a.debit), credit: money(a.credit),
      debtor: money(a.close.debtor), creditor: money(a.close.creditor)
    });
    row.getCell('code').numFmt = '@';
    if (!a.is_movement) row.font = { bold: true };
    numKeys.forEach((k) => { row.getCell(k).numFmt = '#,##0.00'; });
  }
  const t = sheet.addRow({
    name: balanced ? 'TOTALES (cuadra)' : 'TOTALES (NO CUADRA)',
    openDebtor: total.openDebtor / 100, openCreditor: total.openCreditor / 100, debit: total.debit / 100,
    credit: total.credit / 100, debtor: total.debtor / 100, creditor: total.creditor / 100
  });
  t.font = { bold: true };
  numKeys.forEach((k) => { t.getCell(k).numFmt = '#,##0.00'; });
  await logActivity(req, `Exportó el balance de comprobación de ${balanceTitle(filters)}`);
  res.setHeader('Content-Type', XLSX);
  res.setHeader('Content-Disposition', `attachment; filename="balance-comprobacion-${filters.anio}${filters.mes ? `-${String(filters.mes).padStart(2, '0')}` : ''}.xlsx"`);
  await workbook.xlsx.write(res);
  res.end();
}));

// ---------------------------------------------------------------- Períodos

const PERIODS = '/contabilidad/periodos';

function readYear(value) {
  const year = Number(value);
  return Number.isInteger(year) && year >= 2000 && year <= 2999 ? year : Number(todayInEcuador().slice(0, 4));
}

router.get('/periodos', requirePermission('periodos_contables', 'consultar'), asyncHandler(async (req, res) => {
  const year = readYear(req.query.anio);
  const stored = await db.prepare(`
    SELECT p.*, u.full_name AS closed_by_name, u.username AS closed_by_username
    FROM accounting_periods p LEFT JOIN users u ON u.id = p.closed_by
    WHERE p.year = ?
  `).all(year);
  const counts = await db.prepare(`
    SELECT substring(date, 6, 2)::int AS month, status, COUNT(*)::int AS n
    FROM journal_entries WHERE date LIKE ? GROUP BY 1, 2
  `).all(`${year}-%`);
  const byMonth = Object.fromEntries(stored.map((p) => [p.month, p]));
  const months = MONTH_NAMES.map((name, i) => {
    const month = i + 1;
    const c = Object.fromEntries(counts.filter((r) => r.month === month).map((r) => [r.status, r.n]));
    const p = byMonth[month];
    return {
      month, name, from: monthStart(year, month), to: monthEnd(year, month), status: p?.status || 'abierto',
      closedBy: p?.status === 'cerrado' ? (p.closed_by_name || p.closed_by_username || '') : '',
      closedAt: p?.status === 'cerrado' ? p.closed_at : '',
      posted: (c.contabilizado || 0) + (c.reversado || 0), drafts: c.borrador || 0
    };
  });
  const today = todayInEcuador();
  res.render('accounting/periods', {
    year, months, today,
    canManage: hasPermission(req.user, 'periodos_contables', 'modificar')
  });
}));

async function setPeriodStatus(req, res, status) {
  const year = readYear(req.body.year);
  const month = Number(req.body.month);
  const back = `${PERIODS}?anio=${year}`;
  if (!Number.isInteger(month) || month < 1 || month > 12) return res.redirect(withMessage(back, 'error', 'Mes inválido.'));
  const label = periodLabel({ year, month });
  const tx = await db.beginTransaction();
  try {
    if (status === 'cerrado') {
      const { n } = await tx.prepare("SELECT COUNT(*)::int AS n FROM journal_entries WHERE status = 'borrador' AND date BETWEEN ? AND ?")
        .get(monthStart(year, month), monthEnd(year, month));
      if (n) {
        await tx.rollback();
        return res.redirect(withMessage(back, 'error', `${label} tiene ${n} borrador${n === 1 ? '' : 'es'}: contabilízalo${n === 1 ? '' : 's'} o elimína${n === 1 ? 'lo' : 'los'} antes de cerrar el período.`));
      }
    }
    await tx.prepare(`
      INSERT INTO accounting_periods (year, month, status, closed_by, closed_at)
      VALUES (?, ?, ?, ?, CASE WHEN ? = 'cerrado' THEN to_char(now() AT TIME ZONE 'America/Guayaquil', 'YYYY-MM-DD HH24:MI:SS') END)
      ON CONFLICT (year, month) DO UPDATE SET status = EXCLUDED.status, closed_by = EXCLUDED.closed_by, closed_at = EXCLUDED.closed_at
    `).run(year, month, status, status === 'cerrado' ? req.user.id : null, status);
    await tx.commit();
  } catch (err) {
    await tx.rollback();
    throw err;
  }
  await logActivity(req, `${status === 'cerrado' ? 'Cerró' : 'Reabrió'} el período contable ${label}`);
  res.redirect(withMessage(back, 'ok', `Período ${label} ${status === 'cerrado' ? 'cerrado' : 'reabierto'}.`));
}

router.post('/periodos/cerrar', requirePermission('periodos_contables', 'modificar'), asyncHandler((req, res) => setPeriodStatus(req, res, 'cerrado')));
router.post('/periodos/abrir', requirePermission('periodos_contables', 'modificar'), asyncHandler((req, res) => setPeriodStatus(req, res, 'abierto')));

export default router;
