import test from 'node:test';
import assert from 'node:assert/strict';
import { isInventoryItem, itemProgress, orderProgress } from '../src/production/progress.js';

const custom = { source_type: 'personalizado' };

test('inventory items never go through production', () => {
  assert.ok(isInventoryItem({ source_type: 'inventario' }));
  assert.equal(isInventoryItem(custom), false);
  assert.deepEqual(itemProgress({ source_type: 'inventario' }, [{ status: 'terminada' }]), { state: 'inventario', percent: null, label: 'Stock' });
});

test('Producir / Stock decides over the origin of the product', () => {
  assert.equal(isInventoryItem({ source_type: 'inventario', fulfillment: 'producir' }), false);
  assert.ok(isInventoryItem({ source_type: 'inventario', fulfillment: 'stock' }));
  assert.equal(itemProgress({ source_type: 'inventario', fulfillment: 'producir' }, []).state, 'sin_planificar');
});

test('custom item progress follows the status of its processes', () => {
  assert.deepEqual(itemProgress(custom, []), { state: 'sin_planificar', percent: 0, label: 'Sin planificar' });
  assert.deepEqual(itemProgress(custom, [{ status: 'pendiente' }, { status: 'pendiente' }]),
    { state: 'en_produccion', percent: 0, label: '0 de 2 procesos terminados' });
  assert.deepEqual(itemProgress(custom, [{ status: 'terminada' }, { status: 'en_proceso' }, { status: 'pendiente' }]),
    { state: 'en_produccion', percent: 50, label: '1 de 3 procesos terminados' });
  assert.deepEqual(itemProgress(custom, [{ status: 'terminada' }, { status: 'terminada' }]),
    { state: 'terminado', percent: 100, label: 'Terminado' });
});

test('order progress averages custom items and ignores inventory', () => {
  assert.equal(orderProgress([{ state: 'inventario', percent: null }]), null);
  assert.equal(orderProgress([{ state: 'terminado', percent: 100 }, { state: 'sin_planificar', percent: 0 }, { state: 'inventario', percent: null }]), 50);
});
