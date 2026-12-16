import db from '../db/index.js';
import { compareCodes } from './accountRules.js';

// Lecturas del plan de cuentas. Las reglas (qué se puede hacer con cada cuenta) están en
// accountRules.js; aquí solo se consulta la base.

const NOW = "to_char(now() AT TIME ZONE 'America/Guayaquil', 'YYYY-MM-DD HH24:MI:SS')";
export const ACCOUNT_NOW = NOW;

export async function getAccount(id, executor = db) {
  const n = Number(id);
  if (!Number.isInteger(n) || n <= 0) return null;
  return (await executor.prepare('SELECT * FROM accounts WHERE id = ?').get(n)) || null;
}

// Todas las cuentas en el orden del árbol, con la cantidad de hijas.
export async function listAccounts(executor = db) {
  const rows = await executor.prepare(`
    SELECT a.*, (SELECT COUNT(*) FROM accounts c WHERE c.parent_id = a.id)::int AS child_count
    FROM accounts a
  `).all();
  return rows.sort((a, b) => compareCodes(a.code, b.code));
}

export async function childCodes(parentId, executor = db) {
  return (await executor.prepare('SELECT code FROM accounts WHERE parent_id = ?').all(parentId)).map((r) => r.code);
}

export async function childCount(parentId, executor = db) {
  const { n } = await executor.prepare('SELECT COUNT(*)::int AS n FROM accounts WHERE parent_id = ?').get(parentId);
  return n;
}

// Lo que ata una cuenta a documentos: líneas de asiento (de cualquier estado, también
// borradores) y enlaces a configuraciones. Los enlaces llegan con el costo en inventario
// (tarea 3); por ahora son 0.
export async function accountUsage(id, executor = db) {
  if (!id) return { entries: 0, links: 0 };
  const { n } = await executor.prepare('SELECT COUNT(*)::int AS n FROM journal_entry_lines WHERE account_id = ?').get(id);
  return { entries: n, links: 0 };
}

// Uso de todas las cuentas a la vez (para pintar el árbol): { [id]: { entries, links } }.
export async function usageByAccount(executor = db) {
  const rows = await executor.prepare('SELECT account_id, COUNT(*)::int AS n FROM journal_entry_lines GROUP BY account_id').all();
  return Object.fromEntries(rows.map((r) => [r.account_id, { entries: r.n, links: 0 }]));
}

// Ids de una cuenta y todas sus descendientes.
export async function branchIds(id, executor = db) {
  const rows = await executor.prepare(`
    WITH RECURSIVE branch AS (
      SELECT id FROM accounts WHERE id = ?
      UNION ALL
      SELECT a.id FROM accounts a JOIN branch b ON a.parent_id = b.id
    )
    SELECT id FROM branch
  `).all(id);
  return rows.map((r) => r.id);
}
