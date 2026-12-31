import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addDays, approvalCheck, balanceDue, bundleCount, clientAcceptCheck, colorSwatch, isApprover, parseClientAcceptance, computeTotals, displayStatus, formatProformaCode, isGenericPrinted, itemSpecs, itemTitle, lineDiscount, parseProformaConditions,
  shareMessage, taxBreakdown, whatsappNumber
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

test('totals: discount is the sum of the per-product discounts, IVA over the net amount', () => {
  // 10 × 2.50 con 50 % → 12.50; 15 × 3 con 1 % → 44.55 (la pantalla del usuario).
  const items = [
    { quantity: 10, unit_price: 2.5, line_total: 12.5 },
    { quantity: 15, unit_price: 3, line_total: 44.55 }
  ];
  assert.deepEqual(computeTotals(items, 15), { subtotal: 70, discount: 12.95, taxable: 57.05, iva: 8.56, total: 65.61 });
  assert.deepEqual(computeTotals([], 15), { subtotal: 0, discount: 0, taxable: 0, iva: 0, total: 0 });
});

test('line discount in dollars, for the label next to «Desc. %»', () => {
  assert.equal(lineDiscount({ quantity: 10, unit_price: 2.5, line_total: 12.5 }), 12.5);
  assert.equal(lineDiscount({ quantity: 15, unit_price: 3, line_total: 44.55 }), 0.45);
  assert.equal(lineDiscount({ quantity: 2, unit_price: 5, line_total: 10 }), 0);
});

test('tax rows like the invoice: Subtotal 15/5/0 % and IVA 15/5 %', () => {
  assert.deepEqual(taxBreakdown({ taxable: 57.05, iva: 8.56, iva_pct: 15 }), {
    subtotals: [{ rate: 15, label: '15 %', amount: 57.05 }, { rate: 5, label: '5 %', amount: 0 }, { rate: 0, label: '0 %', amount: 0 }],
    taxes: [{ rate: 15, label: '15 %', amount: 8.56 }, { rate: 5, label: '5 %', amount: 0 }]
  });
  // Si Administración cambia la tarifa, las líneas van a esa tarifa.
  assert.deepEqual(taxBreakdown({ taxable: 100, iva: 0, iva_pct: 0 }).subtotals, [{ rate: 5, label: '5 %', amount: 0 }, { rate: 0, label: '0 %', amount: 100 }]);
  assert.deepEqual(taxBreakdown({ taxable: 100, iva: 12, iva_pct: 12 }).taxes, [{ rate: 12, label: '12 %', amount: 12 }, { rate: 5, label: '5 %', amount: 0 }]);
});

test('balance due is the total minus the advance', () => {
  assert.equal(balanceDue(930.35), 930.35);
  assert.equal(balanceDue(930.35, 50), 465.18);
  assert.equal(balanceDue(100, 100), 0);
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
  // El IVA y el descuento no se leen del formulario (IVA de Administración; descuento por producto).
  assert.equal('iva_pct' in conditions, false);
  assert.equal('discount_pct' in conditions, false);
  assert.equal(conditions.delivery_days, null);
  assert.equal(conditions.contact_email, 'compras@cliente.ec');
  assert.equal(conditions.payment_terms, 'Crédito 30 días');
  assert.equal(parseProformaConditions({ advance_pct: '2,5' }).conditions.advance_pct, 2.5);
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
    'Funda 30 × 40 × 1.5',
    'Fuelle lateral: 5',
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

test('only the approver users chosen in the company settings approve a proforma', () => {
  const today = '2026-12-15';
  const p = { seller_id: 3, status: 'aceptada', valid_until: '2026-12-30' };
  assert.deepEqual(approvalCheck(p, [7, 9], 7, today), { ok: true });
  assert.deepEqual(approvalCheck({ ...p, seller_id: null }, [7], 7, today), { ok: true });
  assert.match(approvalCheck(p, [7], 8, today).error, /Solo los usuarios aprobadores/);
  assert.match(approvalCheck(p, [], 7, today).error, /No hay usuarios aprobadores/);
  assert.equal(approvalCheck({ ...p, status: 'enviada' }, [7], 7, today).ok, true);
  assert.match(approvalCheck({ ...p, status: 'rechazada' }, [7], 7, today).error, /Rechazada/);
  assert.match(approvalCheck({ ...p, status: 'aprobada' }, [7], 7, today).error, /Aprobada/);
  assert.match(approvalCheck({ ...p, status: 'convertida' }, [7], 7, today).error, /Convertida/);
  assert.match(approvalCheck({ ...p, valid_until: '2026-12-14' }, [7], 7, today).error, /vencida/);
  assert.equal(isApprover(['7'], 7), true);
});

test('the client accepts a sent, valid and unsigned proforma with name and drawn signature', () => {
  const today = '2026-12-15';
  const p = { status: 'enviada', valid_until: '2026-12-30' };
  assert.equal(clientAcceptCheck(p, today).ok, true);
  assert.equal(clientAcceptCheck({ ...p, status: 'aceptada' }, today).ok, true);
  assert.match(clientAcceptCheck({ ...p, client_accepted_at: '2026-12-15 10:00:00' }, today).error, /ya fue aceptada/);
  assert.match(clientAcceptCheck({ ...p, status: 'aprobada' }, today).error, /Aprobada/);
  assert.match(clientAcceptCheck({ ...p, valid_until: '2026-12-14' }, today).error, /vencida/);

  const png = 'data:image/png;base64,' + Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40)]).toString('base64');
  const ok = parseClientAcceptance({ name: '  Juan   Pérez ', doc: '0912345678', signature: png });
  assert.equal(ok.name, 'Juan Pérez');
  assert.equal(ok.doc, '0912345678');
  assert.ok(Buffer.isBuffer(ok.signature));
  assert.equal(parseClientAcceptance({ name: 'Juan Pérez', signature: png }).doc, null);
  assert.match(parseClientAcceptance({ name: 'J', signature: png }).error, /nombre/);
  assert.match(parseClientAcceptance({ name: 'Juan Pérez', signature: '' }).error, /Dibuja tu firma/);
  assert.match(parseClientAcceptance({ name: 'Juan Pérez', signature: 'data:image/png;base64,QUJD' }).error, /no es válida/);
  assert.match(parseClientAcceptance({ name: 'Juan Pérez', doc: '<x>', signature: png }).error, /cédula/);
});

test('whatsappNumber usa el primero de varios teléfonos', () => {
  assert.equal(whatsappNumber('0991234567, 0987654321'), '593991234567');
  assert.equal(whatsappNumber('099 123 4567 / 02 2345678'), '593991234567');
});

test('item title is name and color, without the code', () => {
  assert.equal(itemTitle({ product: 'IMPGEN-166 — FDA BOLITA', product_code: 'IMPGEN-166', color: 'Surtido' }), 'FDA BOLITA, Surtido');
  assert.equal(itemTitle({ product: 'Funda 20x30', product_code: null, color: '' }), 'Funda 20x30');
  assert.equal(itemTitle({ product: 'COL-001 - A/D Pigmentada', product_code: 'COL-001', color: 'Blanco' }), 'A/D Pigmentada, Blanco');
});

test('generic printed items show only measures, color swatch and packing', () => {
  const base = { type: 'funda', width: 12, length: 14, thickness: 1.6, has_printing: 1, printing_type: 'flexografia', qty_per_bundle: 2500, qty_per_package: 50, observation: 'x' };
  assert.equal(isGenericPrinted({ category_path: ['Impreso Genérico', 'Producto Terminado'] }), true);
  assert.equal(isGenericPrinted({ category_path: ['Producto Terminado'] }), false);
  const generic = { ...base, category_path: ['IMPRESO GENERICO'], color: 'Azul', color_hex: '#2563EB' };
  assert.deepEqual(itemSpecs(generic), ['Funda 12 × 14 × 1.6', 'Empaque: 2500 por bulto, 50 por paquete']);
  assert.deepEqual(colorSwatch(generic), { hex: '#2563EB' });
  assert.deepEqual(colorSwatch({ color: 'Surtido' }), { mixed: true });
  assert.equal(colorSwatch({ color: 'Perla' }), null);
  assert.deepEqual(itemSpecs({ ...generic, color: 'Perla', color_hex: null }), ['Funda 12 × 14 × 1.6 · Perla', 'Empaque: 2500 por bulto, 50 por paquete']);
  assert.equal(itemSpecs({ ...base, color: 'Azul' }).length, 4);
});

test('bundle count: quantity x 1000 / units per bundle', () => {
  assert.equal(bundleCount({ quantity: 10, qty_per_bundle: 2000 }), '5');
  assert.equal(bundleCount({ quantity: '7.5', qty_per_bundle: '2500' }), '3');
  assert.equal(bundleCount({ quantity: 1, qty_per_bundle: 3000 }), '0.33');
  assert.equal(bundleCount({ quantity: 10, qty_per_bundle: null }), null);
  assert.equal(bundleCount({ quantity: 10, qty_per_bundle: 0 }), null);
});
