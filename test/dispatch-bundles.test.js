import test from 'node:test';
import assert from 'node:assert/strict';
import { bundleSummary, bundlesQuantity, isKgUnit, parseBundles } from '../src/dispatchBundles.js';

test('kg units are recognized by name', () => {
  for (const name of ['Kg', 'kg', 'Kilo', 'Kilogramos', ' KG ']) assert.ok(isKgUnit(name), name);
  for (const name of ['Unidad', 'Rollo', 'Paquete', '', null]) assert.ok(!isKgUnit(name), String(name));
});

test('bundles give the dispatched quantity: units per thousand, or kilos for kg items', () => {
  const raw = { 0: { units: '500', weight: '12.4' }, 1: { units: '500', weight: '12,35' }, 2: { units: '', weight: '' }, 3: { units: '250', weight: '6.2' } };
  const byUnits = parseBundles(raw);
  assert.equal(byUnits.error, null);
  assert.equal(byUnits.bundles.length, 3);
  assert.equal(byUnits.quantity, 1.25); // 1250 unidades / 1000
  assert.equal(parseBundles(raw, { kgUnit: true }).quantity, 30.95);
});

test('every bundle needs a weight above zero', () => {
  assert.match(parseBundles([{ units: '500', weight: '' }], { label: 'el ítem 1' }).error, /peso del bulto 1 de el ítem 1/);
  assert.match(parseBundles([{ units: '5', weight: '3' }, { weight: '0' }]).error, /bulto 2/);
  assert.match(parseBundles([{ units: '-3', weight: '3' }]).error, /unidades del bulto 1/);
});

test('bundles without units still count their weight', () => {
  const { bundles, quantity } = parseBundles([{ weight: '10' }, { weight: '11.5' }]);
  assert.deepEqual(bundles, [{ units: null, weight: 10 }, { units: null, weight: 11.5 }]);
  assert.equal(quantity, 0);
  assert.equal(bundlesQuantity(bundles, true), 21.5);
});

test('the summary reads bundles, units and kilos', () => {
  assert.equal(bundleSummary([{ units: 500, weight: 12.4 }, { units: 250, weight: 6.2 }]), '2 bultos · 750 u · 18.6 kg');
  assert.equal(bundleSummary([{ units: null, weight: 10 }]), '1 bulto · 10 kg');
  assert.equal(bundleSummary([]), '');
});
