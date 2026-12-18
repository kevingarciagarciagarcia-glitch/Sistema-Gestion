import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cleanOptionName,
  kgByProduct,
  kgVsOrder,
  listValues,
  materialKeyFromName,
  parseAdditives,
  stockShortage
} from '../src/production/extrusionOptions.js';
import { parseRecipe } from '../src/production/rules.js';

test('material keys come from the name and never repeat', () => {
  assert.equal(materialKeyFromName('Alta virgen'), 'alta_virgen');
  assert.equal(materialKeyFromName('Polietileno Reciclado (café)'), 'polietileno_reciclado_cafe');
  assert.equal(materialKeyFromName('Alta virgen', ['alta_virgen']), 'alta_virgen_2');
  assert.equal(materialKeyFromName('Alta virgen', ['alta_virgen', 'alta_virgen_2']), 'alta_virgen_3');
  assert.equal(materialKeyFromName('***'), 'material');
});

test('option names are trimmed and limited', () => {
  assert.equal(cleanOptionName('  Anti   estático '), 'Anti estático');
  assert.equal(cleanOptionName(''), null);
  assert.equal(cleanOptionName('x'.repeat(41)), null);
});

test('additives keep only configured ones in list order', () => {
  const allowed = ['UV', 'OXO', 'AB', 'Tratado'];
  assert.deepEqual(listValues(undefined), []);
  assert.deepEqual(listValues('UV'), ['UV']);
  assert.deepEqual(parseAdditives(['tratado', 'UV'], allowed).additives, ['UV', 'Tratado']);
  assert.deepEqual(parseAdditives(undefined, allowed).additives, []);
  assert.match(parseAdditives(['Plata'], allowed).error, /no está en la lista/);
});

test('recipe accepts configured materials and the chosen raw material', () => {
  const keys = ['alta_virgen', 'reciclado'];
  const { lines } = parseRecipe([
    { enabled: '1', material: 'reciclado', percentage: '30', product_id: '7' },
    { enabled: '1', material: 'alta_virgen', percentage: '70', product_id: '' }
  ], 1000, keys);
  assert.deepEqual(lines.map((l) => [l.material, l.kg, l.product_id]), [['reciclado', 300, 7], ['alta_virgen', 700, null]]);
  assert.match(parseRecipe([{ enabled: '1', material: 'metaloceno', percentage: '100' }], 1000, keys).error, /Revisa los materiales/);
  assert.match(parseRecipe([{ enabled: '1', material: 'reciclado', percentage: '100', product_id: 'abc' }], 1000, keys).error, /materia prima no válida/);
});

test('stock shortage sums the same raw material across materials', () => {
  const lines = [{ product_id: 5, kg: 300 }, { product_id: 5, kg: 250 }, { product_id: null, kg: 450 }];
  assert.deepEqual(kgByProduct(lines), { 5: 550 });
  const stock = { 5: { name: 'Polietileno AD', available: 500, unit: 'kg' } };
  assert.match(stockShortage(lines, stock), /No hay stock suficiente de «Polietileno AD»: la receta pide 550 y hay 500 kg disponibles/);
  assert.equal(stockShortage(lines, { 5: { ...stock[5], available: 550 } }), null);
  // Si la orden ya tenía reservado eso mismo (o más), no se vuelve a exigir el stock.
  assert.equal(stockShortage(lines, stock, { 5: 550 }), null);
  assert.match(stockShortage([{ product_id: 9, kg: 1 }], stock), /no es materia prima de bodega/);
});

test('ordered kg are compared with the kg to produce', () => {
  assert.equal(kgVsOrder(763.64, 801.82).text, 'pedido 763,64 kg · 38,18 kg más');
  assert.equal(kgVsOrder(1000, 950).text, 'pedido 1.000 kg · 50 kg menos');
  assert.equal(kgVsOrder(1050, 1050).text, 'pedido 1.050 kg · igual al pedido');
  assert.equal(kgVsOrder(null, 10).diff, 10);
});
