import test from 'node:test';
import assert from 'node:assert/strict';
import {
  canDeleteEntry, canEditEntry, canPostEntry, closingColumns, formatMoney, fromCents, isValidDate, ledgerRows,
  monthEnd, parseEntryForm, periodOf, postingErrors, reversalDate, reversalLines, reverseCheck, rollUp,
  signedBalance, toCents, totals
} from '../src/accounting/journalRules.js';

const ACCOUNTS = {
  1: { code: '1010101', name: 'CAJA', active: 1, is_movement: 1 },
  2: { code: '1010102', name: 'BANCOS', active: 1, is_movement: 1 },
  3: { code: '10101', name: 'EFECTIVO', active: 1, is_movement: 0 },
  4: { code: '1010103', name: 'VIEJA', active: 0, is_movement: 1 }
};
const entry = { date: '2026-03-10', description: 'Prueba' };
const line = (account_id, debit, credit, line_no) => ({ account_id, debit, credit, line_no });

test('toCents y formatMoney manejan los formatos habituales sin errores de redondeo', () => {
  assert.equal(toCents('1.234,50'), 123450);
  assert.equal(toCents('1,234.50'), 123450);
  assert.equal(toCents('0.1'), 10);
  assert.equal(toCents(19.99), 1999);
  assert.equal(toCents(''), 0);
  assert.ok(Number.isNaN(toCents('abc')));
  assert.equal(fromCents(123450), '1234.50');
  assert.equal(formatMoney(123450), '1,234.50');
  assert.equal(toCents('0.1') + toCents('0.2'), toCents('0.3'));
});

test('fechas y períodos', () => {
  assert.ok(isValidDate('2026-02-28'));
  assert.ok(!isValidDate('2026-02-30'));
  assert.deepEqual(periodOf('2026-07-15'), { year: 2026, month: 7 });
  assert.equal(monthEnd(2024, 2), '2024-02-29');
  assert.equal(monthEnd(2026, 12), '2026-12-31');
});

test('parseEntryForm valida la cabecera y cada línea e ignora las filas vacías', () => {
  assert.match(parseEntryForm({ date: 'x', description: 'a' }).error, /fecha/);
  assert.match(parseEntryForm({ date: '2026-03-10', description: '  ' }).error, /glosa/);
  const both = parseEntryForm({ ...entry, lines: [{ account_id: 1, debit: '10', credit: '5' }] });
  assert.match(both.error, /Línea 1: va al debe o al haber/);
  assert.match(parseEntryForm({ ...entry, lines: [{ debit: '10' }] }).error, /Línea 1: elige la cuenta/);
  assert.match(parseEntryForm({ ...entry, lines: [{ account_id: 1 , description: 'x' }] }).error, /debe o en el haber/);
  assert.match(parseEntryForm({ ...entry, lines: [{ account_id: 1, debit: '-5' }] }).error, /negativos|no es válido/);

  const ok = parseEntryForm({
    ...entry,
    lines: { 0: { account_id: '1', debit: '100.50' }, 1: { account_id: '', debit: '', credit: '' }, 2: { account_id: '2', credit: '100,50', person_id: '7' } }
  });
  assert.equal(ok.error, undefined);
  assert.equal(ok.lines.length, 2);
  assert.deepEqual(ok.lines.map((l) => [l.line_no, l.account_id, l.debit, l.credit, l.person_id]), [[1, 1, 10050, 0, null], [2, 2, 0, 10050, 7]]);
  // Un borrador descuadrado se puede guardar.
  assert.equal(parseEntryForm({ ...entry, lines: [{ account_id: 1, debit: '5' }] }).lines.length, 1);
});

test('totals detecta el descuadre al centavo', () => {
  assert.deepEqual(totals([line(1, 1000, 0), line(2, 0, 1000)]), { debit: 1000, credit: 1000, difference: 0, balanced: true });
  const t = totals([line(1, 1001, 0), line(2, 0, 1000)]);
  assert.equal(t.balanced, false);
  assert.equal(t.difference, 1);
});

test('postingErrors: cuadrado, mínimo 2 líneas, cuentas de movimiento activas y período abierto', () => {
  const good = [line(1, 5000, 0, 1), line(2, 0, 5000, 2)];
  assert.deepEqual(postingErrors({ entry, lines: good, accountsById: ACCOUNTS }), []);
  assert.ok(postingErrors({ entry, lines: [line(1, 5000, 0, 1), line(2, 0, 4999, 2)], accountsById: ACCOUNTS }).some((e) => /no cuadra.*0\.01/.test(e)));
  assert.ok(postingErrors({ entry, lines: [line(1, 5000, 0, 1)], accountsById: ACCOUNTS }).some((e) => /al menos 2/.test(e)));
  assert.ok(postingErrors({ entry, lines: [line(3, 5000, 0, 1), line(2, 0, 5000, 2)], accountsById: ACCOUNTS }).some((e) => /cuenta de grupo/.test(e)));
  assert.ok(postingErrors({ entry, lines: [line(4, 5000, 0, 1), line(2, 0, 5000, 2)], accountsById: ACCOUNTS }).some((e) => /desactivada/.test(e)));
  assert.ok(postingErrors({ entry, lines: [line(99, 5000, 0, 1), line(2, 0, 5000, 2)], accountsById: ACCOUNTS }).some((e) => /no existe/.test(e)));
  assert.ok(postingErrors({ entry, lines: good, accountsById: ACCOUNTS, periodClosed: true }).some((e) => /Marzo 2026 está cerrado/.test(e)));
});

test('solo un borrador se edita, borra o contabiliza; solo un contabilizado que no es reverso se reversa', () => {
  const draft = { status: 'borrador' };
  const posted = { status: 'contabilizado' };
  assert.ok(canEditEntry(draft) && canDeleteEntry(draft) && canPostEntry(draft));
  assert.ok(!canEditEntry(posted) && !canDeleteEntry(posted) && !canPostEntry(posted));
  assert.equal(reverseCheck(posted).ok, true);
  assert.equal(reverseCheck(draft).ok, false);
  assert.equal(reverseCheck({ status: 'reversado' }).ok, false);
  assert.equal(reverseCheck({ status: 'contabilizado', reversal_of_id: 3 }).ok, false);
});

test('el reverso invierte el debe y el haber y se fecha en el primer período abierto', () => {
  const rev = reversalLines([{ account_id: 1, debit: 700, credit: 0, description: 'x' }, { account_id: 2, debit: 0, credit: 700 }]);
  assert.deepEqual(rev.map((l) => [l.line_no, l.account_id, l.debit, l.credit]), [[1, 1, 0, 700], [2, 2, 700, 0]]);
  assert.equal(totals(rev).balanced, true);
  const closed = new Set(['2026-3', '2026-4', '2026-12']);
  const isClosed = (y, m) => closed.has(`${y}-${m}`);
  assert.equal(reversalDate('2026-05-20', isClosed), '2026-05-20');
  assert.equal(reversalDate('2026-03-10', isClosed), '2026-05-01');
  assert.equal(reversalDate('2026-12-05', isClosed), '2027-01-01');
});

test('mayor: saldo según la naturaleza, saldo acumulado por línea y saldo final', () => {
  assert.equal(signedBalance('deudora', 100, 30), 70);
  assert.equal(signedBalance('acreedora', 100, 30), -70);
  const { openingBalance, rows, debit, credit, closingBalance } = ledgerRows('deudora', { debit: 1000, credit: 200 }, [
    { debit: 500, credit: 0 }, { debit: 0, credit: 300 }
  ]);
  assert.equal(openingBalance, 800);
  assert.deepEqual(rows.map((r) => r.balance), [1300, 1000]);
  assert.equal(debit, 500);
  assert.equal(credit, 300);
  assert.equal(closingBalance, 1000);
  const acc = ledgerRows('acreedora', { debit: 0, credit: 0 }, [{ debit: 0, credit: 400 }, { debit: 100, credit: 0 }]);
  assert.deepEqual(acc.rows.map((r) => r.balance), [400, 300]);
});

test('balance: las madres suman a sus hijas y el total cuadra', () => {
  const accounts = [
    { id: 10, parent_id: null }, { id: 11, parent_id: 10 }, { id: 12, parent_id: 10 },
    { id: 20, parent_id: null }, { id: 21, parent_id: 20 }
  ];
  const rolled = rollUp(accounts, {
    11: { debit: 1000, credit: 0, openDebit: 50, openCredit: 0 },
    12: { debit: 0, credit: 200, openDebit: 0, openCredit: 0 },
    21: { debit: 200, credit: 1000, openDebit: 0, openCredit: 50 }
  });
  assert.deepEqual(rolled[10], { debit: 1000, credit: 200, openDebit: 50, openCredit: 0 });
  assert.deepEqual(rolled[20], { debit: 200, credit: 1000, openDebit: 0, openCredit: 50 });
  const roots = [rolled[10], rolled[20]];
  assert.equal(roots.reduce((s, r) => s + r.debit, 0), roots.reduce((s, r) => s + r.credit, 0));
  const closing = roots.map(closingColumns);
  assert.deepEqual(closing, [{ debtor: 850, creditor: 0 }, { debtor: 0, creditor: 850 }]);
});
