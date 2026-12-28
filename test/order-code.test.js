import test from 'node:test';
import assert from 'node:assert/strict';
import { formatOrderCode, orderLabel, orderNumberMatches } from '../src/orderCode.js';
import { filterPlanOrders, parseOrderFilters } from '../src/production/progress.js';

test('order codes are the prefix plus the number, without leading zeros', () => {
  assert.equal(formatOrderCode('OP-', 2742), 'OP-2742');
  assert.equal(formatOrderCode('OP-', 1), 'OP-1');
  assert.equal(formatOrderCode('', 18), '18');
  assert.equal(formatOrderCode(undefined, 7), 'OP-7');
});

test('an order shows its code, or #id when it has none', () => {
  assert.equal(orderLabel({ id: 4, code: 'OP-00004' }), 'OP-00004');
  assert.equal(orderLabel({ id: 4 }), '#4');
  assert.equal(orderLabel(null), '');
});

test('an order is found by code, number or #id', () => {
  const order = { id: 3, number: 18, code: 'OP-00018' };
  for (const q of ['OP-00018', 'op-00018', '00018', '18', '#18', '#3', '3']) assert.ok(orderNumberMatches(order, q), q);
  for (const q of ['OP-0001', '1', '', 'cliente']) assert.ok(!orderNumberMatches(order, q), q);
  assert.ok(orderNumberMatches(order, 'op-0001', { partial: true }));
  assert.ok(orderNumberMatches(order, '1', { partial: true }));
});

test('the production order search accepts the order code', () => {
  const orders = [
    { id: 1, number: 1, code: 'OP-00001', client: 'Plásticos Andinos', proforma_number: 'PF-00007', items: [] },
    { id: 2, number: 25, code: 'OP-00025', client: 'Fundas del Sur', proforma_number: '', items: [] }
  ];
  const ids = (q) => filterPlanOrders(orders, parseOrderFilters({ q })).orders.map((o) => o.id);
  assert.deepEqual(ids('OP-00025'), [2]);
  assert.deepEqual(ids('#25'), [2]);
  assert.deepEqual(ids('andinos'), [1]);
});
