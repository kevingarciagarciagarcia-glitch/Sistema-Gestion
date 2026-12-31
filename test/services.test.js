import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CUSTOM_DESCRIPTION_MAX, invoiceDetails, lineRateCode, nextServiceCode, parseCountRange, parseCustomDescription, parseService,
  rateRows, rateTotals, splitInvoiceDetails, usesSeveralRates
} from '../src/services.js';
import { annotateRates, computeTotals, itemSpecs, taxBreakdown } from '../src/proformas.js';
import { computeInvoice } from '../src/einvoice/totals.js';
import { parseInvoiceForm } from '../src/einvoice/invoiceForm.js';
import { isInventoryItem, isServiceItem, itemProgress } from '../src/production/progress.js';
import { lineTotal } from '../src/orderDetails.js';

test('the next service code follows SER-001, SER-002…', () => {
  assert.equal(nextServiceCode([]), 'SER-001');
  assert.equal(nextServiceCode(['SER-001', 'SER-002', 'OTRO-9']), 'SER-003');
  assert.equal(nextServiceCode(['ser-009', 'SER-010']), 'SER-011');
  assert.equal(nextServiceCode(['SER-1234']), 'SER-1235');
});

test('a service needs code, name and IVA; price is optional and never negative', () => {
  const ok = parseService({ sku: ' ser-001 ', name: '  Diseño  de arte ', price: '25,50', iva_rate_code: '4', description: 'Arte para impresión', internal_note: 'Solo interno' });
  assert.deepEqual(ok.service, {
    sku: 'SER-001', name: 'Diseño de arte', category: null, price: 25.5, iva_rate_code: '4', is_active: true,
    description: 'Arte para impresión', internal_note: 'Solo interno'
  });
  assert.equal(parseService({ sku: 'SER-002', name: 'Flete', price: '' }).service.price, null);
  assert.equal(parseService({ sku: '', name: 'X' }).field, 'sku');
  assert.equal(parseService({ sku: 'SER 1', name: 'X' }).field, 'sku');
  assert.equal(parseService({ sku: 'SER-1', name: '' }).field, 'name');
  assert.equal(parseService({ sku: 'SER-1', name: 'X', price: '-5' }).field, 'price');
  assert.equal(parseService({ sku: 'SER-1', name: 'X', iva_rate_code: '2' }).field, 'iva_rate_code');
  assert.equal(parseService({ sku: 'SER-1', name: 'X', is_active: '0' }).service.is_active, false);
  // Viene con el IVA de la empresa si no se elige.
  assert.equal(parseService({ sku: 'SER-1', name: 'X' }, { defaultRateCode: '5' }).service.iva_rate_code, '5');
});

test('the free description of a line admits up to 300 characters', () => {
  assert.deepEqual(parseCustomDescription('  '), { value: null });
  assert.deepEqual(parseCustomDescription(' Instalación\r\nen planta  '), { value: 'Instalación\nen planta' });
  assert.ok(parseCustomDescription('x'.repeat(CUSTOM_DESCRIPTION_MAX)).value);
  assert.ok(parseCustomDescription('x'.repeat(CUSTOM_DESCRIPTION_MAX + 1)).error);
});

test('a line rate falls back to the product or company rate', () => {
  assert.equal(lineRateCode('5', '4'), '5');
  assert.equal(lineRateCode(null, '4'), '4');
  assert.equal(lineRateCode('99', '0'), '0');
});

// Mismas líneas en la proforma y en la factura: cantidad, precio cambiado a mano, descuento e IVA por línea.
const MIXED = [
  { quantity: 1000, unit_price: 0.0875, discount_pct: 0, iva_rate_code: '4' },
  { quantity: 1, unit_price: 49.99, discount_pct: 10, iva_rate_code: '0' },
  { quantity: 3, unit_price: 12.345, discount_pct: 0, iva_rate_code: '5' },
  { quantity: 2, unit_price: 7.5, discount_pct: 0, iva_rate_code: '7' }
].map((it) => ({ ...it, line_total: lineTotal(it.quantity, it.unit_price, it.discount_pct) }));

test('a proforma with several rates gives the same total as the invoice', () => {
  const proforma = computeTotals(MIXED, 15);
  const invoice = computeInvoice(MIXED.map((it) => ({ ...it, rate_code: it.iva_rate_code })));
  assert.equal(Math.round(proforma.total * 100), invoice.total);
  assert.equal(Math.round(proforma.iva * 100), invoice.tax);
  assert.equal(Math.round(proforma.taxable * 100), invoice.subtotal);
  const groups = rateTotals(MIXED, '4');
  assert.deepEqual(groups.map((g) => g.code), ['4', '5', '0', '7']);
  assert.deepEqual(groups.map((g) => Math.round(g.iva * 100)), invoice.groups.map((g) => g.amount));
});

test('with a single rate the proforma total is the same as before', () => {
  const items = [{ quantity: 1000, unit_price: 0.0571, line_total: 57.1 }, { quantity: 2, unit_price: 10, line_total: 20 }];
  const before = { taxable: 77.1, iva: Math.round(77.1 * 15) / 100 };
  const now = computeTotals(items, 15);
  assert.equal(now.taxable, before.taxable);
  assert.equal(now.iva, before.iva);
  assert.equal(now.total, 88.67);
  // Las líneas con la tarifa de la empresa escrita dan lo mismo que las que no la tienen (anteriores).
  assert.deepEqual(computeTotals(items.map((it) => ({ ...it, iva_rate_code: '4' })), 15), now);
});

test('tax rows by line rate keep the company rate, 5 % and 0 % and add the others', () => {
  const rows = rateRows(MIXED, '4');
  assert.deepEqual(rows.subtotals.map((r) => r.label), ['15 %', '5 %', '0 %', 'Exento de IVA']);
  assert.deepEqual(rows.taxes.map((r) => r.label), ['15 %', '5 %']);
  assert.equal(usesSeveralRates(MIXED, '4'), true);
  assert.equal(usesSeveralRates([{ iva_rate_code: '4' }, { iva_rate_code: null }], '4'), false);
  // Proforma guardada con varias tarifas: las filas salen de sus líneas.
  const tax = taxBreakdown({ taxable: 0, iva: 0, iva_pct: 15, items: MIXED });
  assert.equal(tax.subtotals.find((r) => r.label === '0 %').amount, MIXED[1].line_total);
  // Una sola tarifa distinta de la empresa: los importes guardados en esa tarifa.
  const zero = taxBreakdown({ taxable: 40, iva: 0, iva_pct: 15, items: [{ line_total: 40, iva_rate_code: '0' }] });
  assert.deepEqual(zero.subtotals.map((r) => [r.label, r.amount]), [['15 %', 0], ['5 %', 0], ['0 %', 40]]);
});

test('with several rates each proforma line says its rate', () => {
  const items = annotateRates([{ type: 'funda', iva_rate_code: '4' }, { type: 'servicio', iva_rate_code: '0', custom_description: 'Diseño del arte' }], 15);
  assert.deepEqual(items.map((it) => it.rate_label), ['15 %', '0 %']);
  assert.deepEqual(itemSpecs(items[1]), ['Diseño del arte', 'IVA 0 %']);
  const single = annotateRates([{ type: 'funda', iva_rate_code: '4' }, { type: 'funda' }], 15);
  assert.deepEqual(single.map((it) => it.rate_label), [null, null]);
});

test('a product line shows its free description in the proforma', () => {
  const specs = itemSpecs({ type: 'funda', width: 10, length: 20, thickness: 1.5, custom_description: 'Con logo centrado', observation: 'Urgente' });
  assert.deepEqual(specs, ['Funda 10 × 20 × 1.5', 'Con logo centrado', 'Obs.: Urgente']);
});

test('the invoice keeps three details: the description and the others joined in two', () => {
  const details = [{ name: 'Unidad', value: 'Millar' }, { name: 'Color', value: 'Azul' }, { name: 'Medida', value: '10 x 20' }];
  assert.deepEqual(invoiceDetails(details, null), details);
  assert.deepEqual(invoiceDetails(details, 'Logo a 2 colores'), [
    { name: 'Descripción', value: 'Logo a 2 colores' },
    { name: 'Unidad', value: 'Millar' },
    { name: 'Color / Medida', value: 'Azul / 10 x 20' }
  ]);
  assert.deepEqual(invoiceDetails([{ name: 'Unidad', value: 'Unidad' }], 'Instalación'), [{ name: 'Descripción', value: 'Instalación' }, { name: 'Unidad', value: 'Unidad' }]);
  assert.deepEqual(splitInvoiceDetails(invoiceDetails(details, 'Logo')), {
    customDescription: 'Logo', details: [{ name: 'Unidad', value: 'Millar' }, { name: 'Color / Medida', value: 'Azul / 10 x 20' }]
  });
});

test('the invoice form reads the service and the free description of a line', () => {
  const form = parseInvoiceForm({
    emission_point_id: '1', buyer_id_type: '04', buyer_id: '1790012345001', buyer_name: 'Cliente',
    items: {
      0: { main_code: 'SER-001', description: 'Diseño de arte', quantity: '1', unit_price: '30', discount_pct: '0', rate_code: '0', service_id: '7', product_id: '3',
        custom_description: 'Arte para funda 10x20', details: JSON.stringify([{ name: 'Unidad', value: 'Unidad' }]) },
      1: { main_code: 'P-1', description: 'Funda', quantity: '100', unit_price: '0.5', discount_pct: '0', rate_code: '4', product_id: '3', details: '[]' }
    },
    payments: { 0: { method: '20' } }
  });
  assert.ok(!form.error, form.error);
  assert.equal(form.items[0].service_id, 7);
  assert.equal(form.items[0].product_id, null);
  assert.deepEqual(form.items[0].details, [{ name: 'Descripción', value: 'Arte para funda 10x20' }, { name: 'Unidad', value: 'Unidad' }]);
  assert.equal(form.items[1].service_id, null);
  assert.equal(form.totals.total, 3000 + 5000 + 750);
});

test('a service never goes to production', () => {
  const service = { type: 'servicio', fulfillment: 'stock', source_type: 'personalizado' };
  assert.equal(isServiceItem(service), true);
  assert.equal(isInventoryItem(service), true);
  assert.equal(itemProgress(service).state, 'inventario');
  assert.equal(isServiceItem({ type: 'funda' }), false);
  assert.equal(isInventoryItem({ type: 'funda', fulfillment: 'producir' }), false);
});

test('the count range accepts dates only and orders them', () => {
  assert.deepEqual(parseCountRange({ desde: '2026-01-01', hasta: 'x' }), { desde: '2026-01-01', hasta: '' });
  assert.deepEqual(parseCountRange({ desde: '2026-12-31', hasta: '2026-01-01' }), { desde: '2026-01-01', hasta: '2026-12-31' });
});
