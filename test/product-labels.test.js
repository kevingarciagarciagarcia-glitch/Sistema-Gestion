import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeLabelName, parseCustomProduct, parseLabelChoice, parseProductType } from '../src/productLabels.js';
import { orderItemTotalKg } from '../src/orderKg.js';

test('tipo de producto válido', () => {
  assert.equal(parseProductType('rollo'), 'rollo');
  assert.equal(parseProductType('saco'), null);
});

test('lleva etiqueta exige elegir una', () => {
  assert.deepEqual(parseLabelChoice({}), { labelId: null });
  assert.ok(parseLabelChoice({ has_label: '1' }).error);
  assert.deepEqual(parseLabelChoice({ has_label: '1', label_id: '4' }), { labelId: 4 });
  assert.equal(normalizeLabelName('  Etiqueta   azul '), 'Etiqueta azul');
});

test('producto personalizado: obligatorios y valores', () => {
  const base = { name: ' Funda  camiseta ', category_id: '3', unit_id: '2', product_type: 'funda', description: '  Empaque de  pan ' };
  assert.match(parseCustomProduct({ ...base, description: '  ' }).error, /Determinar uso/);
  assert.equal(parseCustomProduct(base).product.description, 'Empaque de pan');
  assert.match(parseCustomProduct({ ...base, name: '' }).error, /nombre/);
  assert.match(parseCustomProduct({ ...base, category_id: '' }).error, /categoría/);
  assert.match(parseCustomProduct({ ...base, product_type: '' }).error, /tipo de producto/);
  assert.match(parseCustomProduct({ ...base, has_label: '1' }).error, /etiqueta/);
  assert.match(parseCustomProduct({ ...base, has_fuelle: '1' }).error, /fuelle/);
  const { product } = parseCustomProduct({ ...base, width: '20', has_printing: '1', printing_colors_text: 'Rojo / Azul', has_label: '1', label_id: '7' });
  assert.equal(product.name, 'Funda camiseta');
  assert.equal(product.width, 20);
  assert.equal(product.label_id, 7);
  assert.deepEqual(product.printingColorNames, ['Rojo', 'Azul']);
  assert.equal(product.printing_colors, 2);
});

test('total kg según el tipo de producto', () => {
  const item = { width: 20, length: 30, thickness: 1.1, quantity: 10 };
  const funda = (((20 * 30 * 1.1) / 33) * 10);
  assert.equal(orderItemTotalKg({ ...item, type: 'funda' }), Math.round(funda * 100) / 100);
  assert.equal(orderItemTotalKg({ ...item, type: 'lamina' }), Math.round((funda / 2) * 100) / 100);
  assert.equal(orderItemTotalKg({ ...item, type: 'rollo' }), 10);
  assert.equal(orderItemTotalKg({ ...item, type: 'rollo', quantity: 0 }), null);
});
