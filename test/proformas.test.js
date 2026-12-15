import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addDays, approvalCheck, computeTotals, displayStatus, formatProformaCode, itemSpecs, parseProformaConditions, shareMessage, whatsappNumber
} from '../src/proformas.js';

test('proforma code: prefix plus at least five digits', () => {
  assert.equal(formatProformaCode('PF-', 7), 'PF-00007');
  assert.equal(formatProformaCode('', 123456), '123456');
  assert.equal(formatProformaCode(undefined, 1), 'PF-00001');
});

test('addDays crosses months and years without time zone drift', () => {
  assert.equal(addDays('2026-12-15', 15), '2026-12-30');
  assert.equal(addDays('2026-12-20', 15), '2027-01-04');
  assert.equal(addDays('2028-02-28', 1), '2028-02-29');
});

test('totals: subtotal, general discount, IVA over the net amount', () => {
  const items = [{ line_total: 100 }, { line_total: '50.555' }];
  assert.deepEqual(computeTotals(items, 10, 15), { subtotal: 150.56, discount: 15.06, taxable: 135.5, iva: 20.33, total: 155.83 });
  assert.deepEqual(computeTotals([], 0, 15), { subtotal: 0, discount: 0, taxable: 0, iva: 0, total: 0 });
});

test('unanswered proformas past their validity show as expired', () => {
  const today = '2026-12-15';
  assert.equal(displayStatus({ status: 'enviada', valid_until: '2026-12-14' }, today).value, 'vencida');
  assert.equal(displayStatus({ status: 'borrador', valid_until: '2026-12-15' }, today).value, 'borrador');
  assert.equal(displayStatus({ status: 'aceptada', valid_until: '2026-01-01' }, today).value, 'aceptada');
  assert.equal(displayStatus({ status: 'convertida', valid_until: '2026-01-01' }, today).value, 'convertida');
});

test('conditions: defaults from the company and validation messages', () => {
  const { conditions } = parseProformaConditions({ contact_email: ' compras@cliente.ec ', payment_terms: 'Crédito 30 días' }, { validityDays: 20, ivaRate: 15 });
  assert.equal(conditions.validity_days, 20);
  assert.equal(conditions.iva_pct, 15);
  assert.equal(conditions.discount_pct, 0);
  assert.equal(conditions.delivery_days, null);
  assert.equal(conditions.contact_email, 'compras@cliente.ec');
  assert.equal(conditions.payment_terms, 'Crédito 30 días');
  assert.equal(parseProformaConditions({ discount_pct: '2,5' }).conditions.discount_pct, 2.5);
  assert.match(parseProformaConditions({ validity_days: '0' }).error, /validez/);
  assert.match(parseProformaConditions({ validity_days: '1.5' }).error, /validez/);
  assert.match(parseProformaConditions({ quantity_tolerance: '60' }).error, /tolerancia/);
  assert.match(parseProformaConditions({ contact_email: 'a@b.com, c@d.com' }).error, /correo/);
  assert.match(parseProformaConditions({ contact_phone: '12-34' }).error, /teléfono/);
});

test('WhatsApp numbers are normalized to the international format', () => {
  assert.equal(whatsappNumber('099 123 4567'), '593991234567');
  assert.equal(whatsappNumber('+593 99 123 4567'), '593991234567');
  assert.equal(whatsappNumber('00593991234567'), '593991234567');
  assert.equal(whatsappNumber('(02) 234-5678'), '59322345678');
  assert.equal(whatsappNumber('12345'), null);
  assert.equal(whatsappNumber(''), null);
});

test('item specs describe measures, gusset, color, printing and packing', () => {
  const specs = itemSpecs({
    type: 'funda', width: 30, length: 40, thickness: 1.5, has_fuelle: 1, fuelle_type: 'lateral', fuelle_measure_1: 5,
    color: 'Blanco', has_printing: 1, printing_type: 'flexografia', printing_side: 'anverso', printing_colors: 2,
    qty_per_bundle: 1000, observation: 'Con asa'
  });
  assert.deepEqual(specs, [
    'Funda 30 × 40 × 1.5 (A × L × E)',
    'Fuelle lateral: 5',
    'Color: Blanco',
    'Impresión Flexografía a anverso (2 color(es))',
    'Empaque: 1000 por bulto',
    'Obs.: Con asa'
  ]);
  assert.deepEqual(itemSpecs({}), []);
});

test('share message greets the contact and includes the link', () => {
  const text = shareMessage({ code: 'PF-00001', client: 'ACME', contact_name: 'Ana', total: 115, valid_until: '2026-12-30' }, { companyName: 'Plásticos', link: 'https://x/doc' });
  assert.match(text, /^Estimado\/a Ana:/);
  assert.match(text, /PF-00001 de Plásticos por un total de \$115\.00, válida hasta el 30\/12\/2026/);
  assert.match(text, /https:\/\/x\/doc/);
});

test('only the user linked to the proforma seller approves it', () => {
  const today = '2026-12-15';
  const p = { seller_id: 3, status: 'aceptada', valid_until: '2026-12-30' };
  assert.deepEqual(approvalCheck(p, 7, 7, today), { ok: true });
  assert.match(approvalCheck(p, 7, 8, today).error, /Solo el vendedor/);
  assert.match(approvalCheck(p, null, 7, today).error, /no tiene un usuario/);
  assert.match(approvalCheck({ ...p, seller_id: null }, 7, 7, today).error, /no tiene vendedor/);
  assert.equal(approvalCheck({ ...p, status: 'enviada' }, 7, 7, today).ok, true);
  assert.match(approvalCheck({ ...p, status: 'rechazada' }, 7, 7, today).error, /Rechazada/);
  assert.match(approvalCheck({ ...p, status: 'aprobada' }, 7, 7, today).error, /Aprobada/);
  assert.match(approvalCheck({ ...p, status: 'convertida' }, 7, 7, today).error, /Convertida/);
  assert.match(approvalCheck({ ...p, valid_until: '2026-12-14' }, 7, 7, today).error, /vencida/);
});
