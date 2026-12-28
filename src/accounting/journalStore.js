import db from '../db/index.js';
import {
  SOURCE_LABELS, fromCents, periodLabel, periodOf, postingErrors, reverseCheck, reversalDate, reversalLines, toCents
} from './journalRules.js';

// Operaciones del libro diario en la base. Todas reciben «executor»: db o la transacción
// (tx) de un documento, para que el asiento quede en la misma transacción que lo origina.

const NOW = "to_char(now() AT TIME ZONE 'America/Guayaquil', 'YYYY-MM-DD HH24:MI:SS')";

// Error de una regla contable: la ruta lo muestra al usuario; el documento que llamó a
// postFromSource se revierte completo.
export class JournalError extends Error {
  constructor(messages) {
    const list = Array.isArray(messages) ? messages : [messages];
    super(list.join(' '));
    this.messages = list;
  }
}

// ---------- Períodos ----------

export async function isPeriodClosed(executor, year, month) {
  const row = await executor.prepare('SELECT status FROM accounting_periods WHERE year = ? AND month = ?').get(year, month);
  return row?.status === 'cerrado';
}

// Conjunto «año-mes» de los períodos cerrados.
export async function closedPeriodSet(executor = db) {
  const rows = await executor.prepare("SELECT year, month FROM accounting_periods WHERE status = 'cerrado'").all();
  return new Set(rows.map((r) => `${r.year}-${r.month}`));
}

// ---------- Lectura ----------

const toLine = (l) => ({ ...l, debit: toCents(l.debit), credit: toCents(l.credit) });

export async function getEntryLines(executor, entryId) {
  const rows = await executor.prepare(`
    SELECT l.*, a.code AS account_code, a.name AS account_name, a.nature AS account_nature,
           p.name AS person_name
    FROM journal_entry_lines l
    JOIN accounts a ON a.id = l.account_id
    LEFT JOIN people p ON p.id = l.person_id
    WHERE l.entry_id = ?
    ORDER BY l.line_no
  `).all(entryId);
  return rows.map(toLine);
}

export async function getEntry(executor, id) {
  const n = Number(id);
  if (!Number.isInteger(n) || n <= 0) return null;
  const entry = await executor.prepare(`
    SELECT e.*, cu.full_name AS created_by_name, cu.username AS created_by_username,
           pu.full_name AS posted_by_name, pu.username AS posted_by_username,
           orig.number AS reversal_of_number,
           (SELECT r.id FROM journal_entries r WHERE r.reversal_of_id = e.id ORDER BY r.id LIMIT 1) AS reversed_by_id,
           (SELECT r.number FROM journal_entries r WHERE r.reversal_of_id = e.id ORDER BY r.id LIMIT 1) AS reversed_by_number
    FROM journal_entries e
    LEFT JOIN users cu ON cu.id = e.created_by
    LEFT JOIN users pu ON pu.id = e.posted_by
    LEFT JOIN journal_entries orig ON orig.id = e.reversal_of_id
    WHERE e.id = ?
  `).get(n);
  if (!entry) return null;
  entry.lines = await getEntryLines(executor, n);
  return entry;
}

async function accountsByIds(executor, ids) {
  const unique = [...new Set(ids.map(Number))];
  if (!unique.length) return {};
  const rows = await executor.prepare('SELECT id, code, name, active, is_movement, nature FROM accounts WHERE id = ANY(?::int[])').all(unique);
  return Object.fromEntries(rows.map((a) => [a.id, a]));
}

// ---------- Escritura ----------

async function insertLines(executor, entryId, lines) {
  let n = 0;
  for (const line of lines) {
    n += 1;
    await executor.prepare(`
      INSERT INTO journal_entry_lines (entry_id, line_no, account_id, debit, credit, description, person_id)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(entryId, n, line.account_id, fromCents(line.debit || 0), fromCents(line.credit || 0), line.description || null, line.person_id || null);
  }
}

// Un período cerrado no recibe asientos nuevos (ni borradores).
async function assertOpenPeriod(executor, date) {
  const period = periodOf(date);
  if (period && await isPeriodClosed(executor, period.year, period.month)) {
    throw new JournalError(`El período ${periodLabel(period)} está cerrado: no recibe asientos nuevos.`);
  }
}

// Crea un asiento en borrador. lines en centavos. Devuelve el id.
export async function createEntry(executor, { date, description, lines, userId = null, sourceType = 'manual', sourceId = null }) {
  await assertOpenPeriod(executor, date);
  const info = await executor.prepare(`
    INSERT INTO journal_entries (date, description, status, source_type, source_id, created_by)
    VALUES (?, ?, 'borrador', ?, ?, ?) RETURNING id
  `).run(date, description, sourceType, sourceType === 'manual' ? null : sourceId, userId);
  await insertLines(executor, info.lastInsertRowid, lines);
  return info.lastInsertRowid;
}

// Reemplaza fecha, glosa y líneas de un borrador.
export async function updateDraft(executor, id, { date, description, lines }) {
  const entry = await executor.prepare('SELECT * FROM journal_entries WHERE id = ? FOR UPDATE').get(id);
  if (!entry) throw new JournalError('El asiento no existe.');
  if (entry.status !== 'borrador') throw new JournalError('Solo un borrador se puede editar; un asiento contabilizado se reversa.');
  await assertOpenPeriod(executor, date);
  await executor.prepare(`UPDATE journal_entries SET date = ?, description = ?, updated_at = ${NOW} WHERE id = ?`).run(date, description, id);
  await executor.prepare('DELETE FROM journal_entry_lines WHERE entry_id = ?').run(id);
  await insertLines(executor, id, lines);
}

export async function deleteDraft(executor, id) {
  const entry = await executor.prepare('SELECT * FROM journal_entries WHERE id = ? FOR UPDATE').get(id);
  if (!entry) throw new JournalError('El asiento no existe.');
  if (entry.status !== 'borrador') throw new JournalError('Un asiento contabilizado no se borra: se reversa.');
  await executor.prepare('DELETE FROM journal_entries WHERE id = ?').run(id);
  return entry;
}

async function assignNumber(executor, id, userId) {
  const { n } = await executor.prepare("SELECT nextval('journal_entry_number_seq')::int AS n").get();
  await executor.prepare(`
    UPDATE journal_entries SET status = 'contabilizado', number = ?, posted_by = ?, posted_at = ${NOW}, updated_at = ${NOW}
    WHERE id = ?
  `).run(n, userId, id);
  return n;
}

// Contabiliza un borrador: valida cuadre, cuentas y período, y le da su número.
// Devuelve el número; lanza JournalError con los motivos si no se puede.
export async function postEntry(executor, id, userId) {
  const entry = await executor.prepare('SELECT * FROM journal_entries WHERE id = ? FOR UPDATE').get(id);
  if (!entry) throw new JournalError('El asiento no existe.');
  if (entry.status !== 'borrador') throw new JournalError('El asiento ya está contabilizado.');
  const lines = await getEntryLines(executor, id);
  const period = periodOf(entry.date);
  const errors = postingErrors({
    entry,
    lines,
    accountsById: await accountsByIds(executor, lines.map((l) => l.account_id)),
    periodClosed: period ? await isPeriodClosed(executor, period.year, period.month) : false
  });
  if (errors.length) throw new JournalError(errors);
  return assignNumber(executor, id, userId);
}

// Reversa un asiento contabilizado: crea otro con las líneas invertidas, enlazado al original
// y con el mismo documento de origen. Se fecha en el período del original si sigue abierto;
// si no, en el primer período abierto. Devuelve { id, number, date }.
export async function reverseEntry(executor, id, userId, reason = '') {
  const original = await executor.prepare('SELECT * FROM journal_entries WHERE id = ? FOR UPDATE').get(id);
  const check = reverseCheck(original);
  if (!check.ok) throw new JournalError(check.reason);
  const closed = await closedPeriodSet(executor);
  const date = reversalDate(original.date, (y, m) => closed.has(`${y}-${m}`));
  if (!date) throw new JournalError('No hay un período abierto para fechar el reverso.');
  const lines = reversalLines(await getEntryLines(executor, id));
  const detail = String(reason || '').trim();
  const description = `Reverso del asiento N° ${original.number}: ${original.description}${detail ? ` (${detail})` : ''}`.slice(0, 300);
  const info = await executor.prepare(`
    INSERT INTO journal_entries (date, description, status, source_type, source_id, reversal_of_id, created_by)
    VALUES (?, ?, 'borrador', ?, ?, ?, ?) RETURNING id
  `).run(date, description, original.source_type, original.source_id, original.id, userId);
  await insertLines(executor, info.lastInsertRowid, lines);
  // Primero se marca el original como reversado para liberar el índice único del documento.
  await executor.prepare(`UPDATE journal_entries SET status = 'reversado', updated_at = ${NOW} WHERE id = ?`).run(original.id);
  // El reverso no valida cuentas activas: debe poder anular aunque una cuenta se haya desactivado.
  const number = await assignNumber(executor, info.lastInsertRowid, userId);
  return { id: info.lastInsertRowid, number, date };
}

// Asiento automático de un documento (movimiento, despacho, registro de producción, factura).
// Se llama con la transacción del documento: si no cuadra o el período está cerrado, lanza
// JournalError y el documento entero se revierte. Un documento se contabiliza una sola vez
// mientras su asiento no esté reversado. Devuelve { id, number }.
export async function postFromSource(client, sourceType, sourceId, { date, description, lines, userId = null }) {
  if (!SOURCE_LABELS[sourceType] || sourceType === 'manual') throw new JournalError(`Origen contable no válido: ${sourceType}.`);
  const existing = await client.prepare(`
    SELECT id, number FROM journal_entries
    WHERE source_type = ? AND source_id = ? AND status = 'contabilizado' AND reversal_of_id IS NULL
  `).get(sourceType, sourceId);
  if (existing) throw new JournalError(`El documento ya tiene el asiento N° ${existing.number}.`);
  const id = await createEntry(client, { date, description, lines, userId, sourceType, sourceId });
  const number = await postEntry(client, id, userId);
  return { id, number };
}

// Reversa el asiento vigente de un documento (al anular la factura o eliminar el despacho).
// Si el documento no tiene asiento, no hace nada. Devuelve el reverso o null.
export async function reverseFromSource(client, sourceType, sourceId, userId = null, reason = '') {
  const current = await client.prepare(`
    SELECT id FROM journal_entries
    WHERE source_type = ? AND source_id = ? AND status = 'contabilizado' AND reversal_of_id IS NULL
  `).get(sourceType, sourceId);
  return current ? reverseEntry(client, current.id, userId, reason) : null;
}

// ---------- Documento de origen ----------

// Texto y enlace del documento de cada asiento: «Hoja de movimiento #12» → /inventario/...
export async function sourceLinks(executor, entries) {
  const out = {};
  const ids = (type) => [...new Set(entries.filter((e) => e.source_type === type && e.source_id).map((e) => Number(e.source_id)))];
  for (const id of ids('movimiento')) {
    out[`movimiento:${id}`] = { label: `Hoja de movimiento #${id}`, url: `/inventario/movimientos/lote/${id}` };
  }
  const dispatchIds = ids('despacho');
  if (dispatchIds.length) {
    const rows = await executor.prepare('SELECT d.id, d.order_id, so.code AS order_code FROM order_dispatches d LEFT JOIN sales_orders so ON so.id = d.order_id WHERE d.id = ANY(?::int[])').all(dispatchIds);
    const byId = new Map(rows.map((r) => [r.id, r]));
    for (const id of dispatchIds) {
      const d = byId.get(id);
      out[`despacho:${id}`] = d
        ? { label: `Despacho #${id} · Orden ${d.order_code || `#${d.order_id}`}`, url: `/logistica/${d.order_id}` }
        : { label: `Despacho #${id} (eliminado)`, url: null };
    }
  }
  const recordIds = ids('registro_produccion');
  if (recordIds.length) {
    const rows = await executor.prepare('SELECT id, code, production_order_id FROM production_records WHERE id = ANY(?::int[])').all(recordIds);
    const byId = new Map(rows.map((r) => [r.id, r]));
    for (const id of recordIds) {
      const r = byId.get(id);
      out[`registro_produccion:${id}`] = r
        ? { label: `Registro ${r.code}`, url: `/produccion/ordenes/${r.production_order_id}` }
        : { label: `Registro de producción #${id} (eliminado)`, url: null };
    }
  }
  const invoiceIds = ids('factura');
  if (invoiceIds.length) {
    const rows = await executor.prepare('SELECT id, number FROM invoices WHERE id = ANY(?::int[])').all(invoiceIds);
    const byId = new Map(rows.map((r) => [r.id, r]));
    for (const id of invoiceIds) {
      const r = byId.get(id);
      out[`factura:${id}`] = r ? { label: `Factura ${r.number}`, url: `/pedidos/facturas/${id}` } : { label: `Factura #${id}`, url: null };
    }
  }
  return out;
}

export const sourceKey = (entry) => (entry.source_type === 'manual' ? null : `${entry.source_type}:${entry.source_id}`);
