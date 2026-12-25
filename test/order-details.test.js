import test from 'node:test';
import assert from 'node:assert/strict';
import { branchOptions, deliveryMethodLabel, lineTotal, orderGrandTotal, parseOrderDetails, todayInEcuador, transportPaymentLabel } from '../src/orderDetails.js';

test('order date is today in Ecuador (UTC-5), not the server date', () => {
  assert.equal(todayInEcuador(new Date('2026-12-08T03:00:00Z')), '2026-12-07');
  assert.equal(todayInEcuador(new Date('2026-12-08T15:00:00Z')), '2026-12-08');
});

test('branch options: main address plus the client branches', () => {
  assert.deepEqual(branchOptions({ address: 'Av. Amazonas', has_branches: 0 }, [{ address: 'Ignorada' }]), ['Matriz — Av. Amazonas']);
  assert.deepEqual(
    branchOptions({ address: 'Av. Amazonas', delivery_address: 'Bodega Norte', has_branches: 1 }, [{ address: 'Centro' }, { address: 'Sur' }]),
    ['Matriz — Bodega Norte', 'Sucursal 1 — Centro', 'Sucursal 2 — Sur']
  );
  assert.deepEqual(branchOptions({}), ['Matriz']);
});

test('delivery method is required; internal transport needs no carrier', () => {
  assert.match(parseOrderDetails({}).error, /forma de entrega/);
  const { details } = parseOrderDetails({ delivery_method: 'interno', transport_id: '3', transport_payment: 'flete_pagado', general_observation: '  Frágil ' });
  assert.deepEqual(details, { general_observation: 'Frágil', delivery_method: 'interno', transport_id: null, transport_payment: null });
});

test('external delivery needs an existing transport and a freight payment', () => {
  const opts = { transportIds: [3, 4] };
  assert.match(parseOrderDetails({ delivery_method: 'encomienda' }, opts).error, /transporte de la lista/);
  assert.match(parseOrderDetails({ delivery_method: 'carga_pesada', transport_id: '9', transport_payment: 'flete_pagado' }, opts).error, /transporte de la lista/);
  assert.match(parseOrderDetails({ delivery_method: 'encomienda', transport_id: '3', transport_payment: 'contado' }, opts).error, /forma de pago/);
  const { details } = parseOrderDetails({ delivery_method: 'carga_pesada', transport_id: '4', transport_payment: 'flete_al_cobro' }, opts);
  assert.equal(details.transport_id, 4);
  assert.equal(details.transport_payment, 'flete_al_cobro');
  assert.equal(details.general_observation, null);
});

test('labels', () => {
  assert.equal(deliveryMethodLabel('carga_pesada'), 'Transporte de carga pesada');
  assert.equal(transportPaymentLabel('flete_al_cobro'), 'Flete al cobro');
  assert.equal(deliveryMethodLabel(null), '');
});

test('line total applies the per-product discount', () => {
  assert.equal(lineTotal(5000, 0.045), 225);
  assert.equal(lineTotal(5000, 0.045, 10), 202.5);
  assert.equal(lineTotal(3, 9.99, 7.5), 27.72);
  assert.equal(lineTotal(10, 4, 100), 0);
  assert.equal(lineTotal('', '', ''), 0);
});

test('order grand total includes IVA at the rate of each product, or the company rate', () => {
  assert.equal(orderGrandTotal([{ line_total: 32 }, { line_total: 360 }], '4'), 450.8);
  assert.equal(orderGrandTotal([{ line_total: 100, iva_rate_code: '0' }, { line_total: 100 }], '4'), 215);
  assert.equal(orderGrandTotal([{ line_total: 0.33 }, { line_total: 0.33 }, { line_total: 0.33 }], '4'), 1.14);
  assert.equal(orderGrandTotal([], '4'), 0);
});
