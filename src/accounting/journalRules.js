// Reglas del libro diario, sin base de datos: se prueban con node --test.
// Los montos se manejan en centavos (enteros) para que debe y haber cuadren al centavo.

export const ENTRY_STATUSES = ['borrador', 'contabilizado', 'reversado'];
export const ENTRY_STATUS_LABELS = { borrador: 'Borrador', contabilizado: 'Contabilizado', reversado: 'Reversado' };

export const SOURCE_TYPES = ['manual', 'movimiento', 'despacho', 'registro_produccion', 'factura'];
export const SOURCE_LABELS = {
  manual: 'Manual',
  movimiento: 'Movimiento de inventario',
  despacho: 'Despacho',
  registro_produccion: 'Registro de producción',
  factura: 'Factura'
};

export const DESCRIPTION_MAX = 300;
export const MAX_LINES = 200;
const MAX_CENTS = 99999999999999; // NUMERIC(14,2)

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isValidDate(value) {
  const m = DATE_RE.exec(String(value || ''));
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(Date.UTC(y, mo - 1, d));
  return y >= 2000 && y <= 2999 && date.getUTCMonth() === mo - 1 && date.getUTCDate() === d;
}

// Monto escrito («1234.5», «1.234,50», 12) → centavos. Vacío → 0. Inválido → NaN.
export function toCents(value) {
  if (value === null || value === undefined) return 0;
  if (typeof value === 'number') return Number.isFinite(value) ? Math.round(value * 100) : NaN;
  let text = String(value).trim().replace(/\s|\$/g, '');
  if (!text) return 0;
  if (/^-?\d{1,3}(\.\d{3})+(,\d+)?$/.test(text)) text = text.replace(/\./g, '').replace(',', '.');
  else if (/^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(text)) text = text.replace(/,/g, '');
  else text = text.replace(',', '.');
  if (!/^-?\d+(\.\d+)?$/.test(text)) return NaN;
  return Math.round(Number(text) * 100);
}

export const fromCents = (cents) => (Number(cents) / 100).toFixed(2);

// Formato para mostrar: 1234.5 → «1,234.50».
export function formatMoney(cents) {
  const n = Number(cents) / 100;
  return n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function periodOf(date) {
  const m = DATE_RE.exec(String(date || ''));
  return m ? { year: Number(m[1]), month: Number(m[2]) } : null;
}

export const MONTH_NAMES = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
export const periodLabel = ({ year, month }) => `${MONTH_NAMES[month - 1]} ${year}`;

// Último día del mes (YYYY-MM-DD).
export function monthEnd(year, month) {
  const day = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}
export const monthStart = (year, month) => `${year}-${String(month).padStart(2, '0')}-01`;

const text = (v) => String(v ?? '').trim().replace(/\s+/g, ' ');
const positiveInt = (v) => {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : null;
};

// Lee el formulario del asiento: fecha, glosa y filas. Las filas vacías se ignoran.
// Un borrador puede quedar descuadrado; aquí solo se valida que cada fila tenga sentido.
// Devuelve { entry, lines } o { error }.
export function parseEntryForm(body) {
  const date = text(body?.date);
  const description = text(body?.description);
  if (!isValidDate(date)) return { error: 'Indica una fecha válida para el asiento.' };
  if (!description) return { error: 'Escribe la glosa (descripción) del asiento.' };
  if (description.length > DESCRIPTION_MAX) return { error: `La glosa admite hasta ${DESCRIPTION_MAX} caracteres.` };

  const raw = Array.isArray(body?.lines) ? body.lines : Object.values(body?.lines || {});
  const lines = [];
  for (let i = 0; i < raw.length; i += 1) {
    const row = raw[i] || {};
    const accountId = positiveInt(row.account_id);
    const debit = toCents(row.debit);
    const credit = toCents(row.credit);
    const lineDescription = text(row.description);
    const empty = !accountId && !debit && !credit && !lineDescription;
    if (empty) continue;
    const n = lines.length + 1;
    if (!accountId) return { error: `Línea ${n}: elige la cuenta.` };
    if (Number.isNaN(debit) || Number.isNaN(credit)) return { error: `Línea ${n}: el monto no es válido.` };
    if (debit < 0 || credit < 0) return { error: `Línea ${n}: los montos no pueden ser negativos.` };
    if (debit > 0 && credit > 0) return { error: `Línea ${n}: va al debe o al haber, no a los dos.` };
    if (!debit && !credit) return { error: `Línea ${n}: escribe el valor en el debe o en el haber.` };
    if (debit > MAX_CENTS || credit > MAX_CENTS) return { error: `Línea ${n}: el monto es demasiado grande.` };
    if (lineDescription.length > DESCRIPTION_MAX) return { error: `Línea ${n}: el detalle admite hasta ${DESCRIPTION_MAX} caracteres.` };
    lines.push({
      line_no: n, account_id: accountId, debit, credit,
      description: lineDescription || null, person_id: positiveInt(row.person_id)
    });
  }
  if (lines.length > MAX_LINES) return { error: `Un asiento admite hasta ${MAX_LINES} líneas.` };
  return { entry: { date, description }, lines };
}

// Totales en centavos. difference > 0: falta haber; < 0: falta debe.
export function totals(lines) {
  const debit = lines.reduce((s, l) => s + (Number(l.debit) || 0), 0);
  const credit = lines.reduce((s, l) => s + (Number(l.credit) || 0), 0);
  return { debit, credit, difference: debit - credit, balanced: debit === credit && debit > 0 };
}

// Motivos por los que un asiento no se puede contabilizar (lista vacía = se puede).
// accountsById: { id: { code, name, active, is_movement } }; periodClosed: bool.
export function postingErrors({ entry, lines, accountsById = {}, periodClosed = false }) {
  const errors = [];
  if (!entry || !isValidDate(entry.date)) errors.push('La fecha del asiento no es válida.');
  const period = entry && periodOf(entry.date);
  if (periodClosed && period) errors.push(`El período ${periodLabel(period)} está cerrado: no acepta asientos.`);
  if (lines.length < 2) errors.push('Un asiento necesita al menos 2 líneas.');
  const t = totals(lines);
  if (t.debit === 0 && t.credit === 0) errors.push('El asiento no tiene valores.');
  else if (t.difference !== 0) {
    errors.push(`El asiento no cuadra: debe ${formatMoney(t.debit)} y haber ${formatMoney(t.credit)} (diferencia ${formatMoney(Math.abs(t.difference))}).`);
  }
  lines.forEach((line, i) => {
    const account = accountsById[line.account_id];
    const n = line.line_no || i + 1;
    if (!account) errors.push(`Línea ${n}: la cuenta no existe.`);
    else if (!account.is_movement) errors.push(`Línea ${n}: ${account.code} ${account.name} es una cuenta de grupo; usa una de sus subcuentas.`);
    else if (!account.active) errors.push(`Línea ${n}: ${account.code} ${account.name} está desactivada.`);
  });
  return errors;
}

export const canEditEntry = (entry) => entry?.status === 'borrador';
export const canDeleteEntry = (entry) => entry?.status === 'borrador';
export const canPostEntry = (entry) => entry?.status === 'borrador';

// Se reversa un asiento contabilizado que no sea a su vez un reverso.
export function reverseCheck(entry) {
  if (!entry) return { ok: false, reason: 'El asiento no existe.' };
  if (entry.status === 'borrador') return { ok: false, reason: 'Un borrador no se reversa: edítalo o elimínalo.' };
  if (entry.status === 'reversado') return { ok: false, reason: 'Este asiento ya fue reversado.' };
  if (entry.reversal_of_id) return { ok: false, reason: 'Es un asiento de reverso: no se reversa de nuevo.' };
  return { ok: true };
}

// Líneas del reverso: las mismas cuentas con debe y haber intercambiados.
export function reversalLines(lines) {
  return lines.map((l, i) => ({
    line_no: i + 1, account_id: l.account_id, debit: Number(l.credit) || 0, credit: Number(l.debit) || 0,
    description: l.description || null, person_id: l.person_id || null
  }));
}

// Fecha del reverso: la del asiento original si su período sigue abierto; si está cerrado,
// el primer día del primer período abierto que le sigue. isClosed(year, month) → bool.
export function reversalDate(originalDate, isClosed) {
  const p = periodOf(originalDate);
  if (!p) return null;
  if (!isClosed(p.year, p.month)) return originalDate;
  let { year, month } = p;
  for (let i = 0; i < 1200; i += 1) {
    month += 1;
    if (month > 12) { month = 1; year += 1; }
    if (!isClosed(year, month)) return monthStart(year, month);
  }
  return null;
}

// Saldo según la naturaleza: deudora = debe - haber; acreedora = haber - debe.
export function signedBalance(nature, debit, credit) {
  return nature === 'acreedora' ? credit - debit : debit - credit;
}

// Mayor: saldo inicial, cada línea con su saldo acumulado y saldo final (centavos).
export function ledgerRows(nature, opening, lines) {
  let balance = signedBalance(nature, opening.debit || 0, opening.credit || 0);
  const openingBalance = balance;
  const rows = lines.map((l) => {
    balance += signedBalance(nature, Number(l.debit) || 0, Number(l.credit) || 0);
    return { ...l, balance };
  });
  const t = totals(lines);
  return { openingBalance, rows, debit: t.debit, credit: t.credit, closingBalance: balance };
}

// Balance de comprobación: suma las líneas de cada cuenta en todas sus madres.
// accounts: [{ id, parent_id }]; sums: { [accountId]: { debit, credit, openDebit, openCredit } }.
// Devuelve { [accountId]: { debit, credit, openDebit, openCredit } } con las madres acumuladas.
export function rollUp(accounts, sums) {
  const parentOf = new Map(accounts.map((a) => [a.id, a.parent_id]));
  const out = {};
  const add = (id, s) => {
    const row = out[id] || (out[id] = { debit: 0, credit: 0, openDebit: 0, openCredit: 0 });
    row.debit += s.debit || 0;
    row.credit += s.credit || 0;
    row.openDebit += s.openDebit || 0;
    row.openCredit += s.openCredit || 0;
  };
  for (const [id, s] of Object.entries(sums)) {
    let current = Number(id);
    const seen = new Set();
    while (current && !seen.has(current)) {
      seen.add(current);
      add(current, s);
      current = parentOf.get(current);
    }
  }
  return out;
}

// Saldo de cierre en columnas deudor / acreedor (centavos) a partir de los acumulados.
export function closingColumns(row) {
  const net = (row.openDebit + row.debit) - (row.openCredit + row.credit);
  return { debtor: net > 0 ? net : 0, creditor: net < 0 ? -net : 0 };
}
