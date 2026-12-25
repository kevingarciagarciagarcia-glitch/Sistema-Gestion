import test from 'node:test';
import assert from 'node:assert/strict';
import { filterPlanOrders, orderStages, parseOrderFilters } from '../src/production/progress.js';

const order = (id, extra) => ({
  id, client: 'Cliente', proforma_number: null, order_date: '2026-12-01', delivery_date: '2026-12-30',
  available_items: 0, planned_items: 1, progress: 0, items: [{ has_started: false }], ...extra
});

const orders = [
  order(1, { client: 'Robayo Cuenca', available_items: 1, planned_items: 0, items: [{ has_started: false }] }),
  order(2, { client: 'Kenny García', progress: 0 }),
  order(3, { proforma_number: '202611001354', progress: 13, items: [{ has_started: true }], order_date: '2026-12-11' }),
  order(4, { progress: 100, items: [{ has_started: true }], delivery_date: '2027-01-15' }),
  order(5, { available_items: 1, planned_items: 1, progress: 25, items: [{ has_started: true }, { has_started: false }] })
];

test('each order falls in the stages that apply to it', () => {
  assert.deepEqual(orderStages(orders[0]), ['por_planificar']);
  assert.deepEqual(orderStages(orders[1]), ['planificado']);
  assert.deepEqual(orderStages(orders[2]), ['en_produccion']);
  assert.deepEqual(orderStages(orders[3]), ['terminado']);
  assert.deepEqual(orderStages(orders[4]), ['por_planificar', 'en_produccion']);
});

test('stage filter keeps matching orders and counts every stage', () => {
  const result = filterPlanOrders(orders, parseOrderFilters({ estado: 'en_produccion' }));
  assert.deepEqual(result.orders.map((o) => o.id), [3, 5]);
  assert.equal(result.total, 5);
  assert.deepEqual(result.counts, { por_planificar: 2, planificado: 1, en_produccion: 2, terminado: 1 });
});

test('search matches order number, client without accents, or proforma', () => {
  const ids = (q) => filterPlanOrders(orders, parseOrderFilters({ q })).orders.map((o) => o.id);
  assert.deepEqual(ids('#2'), [2]);
  assert.deepEqual(ids('OP2'), [2]);
  assert.deepEqual(ids('op2-1'), [2]);
  assert.deepEqual(ids('garcia'), [2]);
  assert.deepEqual(ids('robayo'), [1]);
  assert.deepEqual(ids('2026110'), [3]);
});

test('date range applies to order date or delivery date', () => {
  const ids = (query) => filterPlanOrders(orders, parseOrderFilters(query)).orders.map((o) => o.id);
  assert.deepEqual(ids({ desde: '2026-12-10' }), [3]);
  assert.deepEqual(ids({ fecha: 'entrega', desde: '2027-01-01' }), [4]);
  assert.deepEqual(ids({ fecha: 'entrega', hasta: '2026-12-31' }), [1, 2, 3, 5]);
});

test('invalid filter values are ignored', () => {
  assert.deepEqual(parseOrderFilters({ estado: 'otro', desde: 'ayer', fecha: 'x' }), { q: '', estado: '', fecha: 'pedido', desde: '', hasta: '' });
});
