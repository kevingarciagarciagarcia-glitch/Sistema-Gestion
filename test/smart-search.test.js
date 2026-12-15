import test from 'node:test';
import assert from 'node:assert/strict';
import { foldText, parseTerms, smartFilter } from '../public/js/smart-search.js';

const ITEMS = [
  { sku: 'IMPGEN-008', searchText: 'IMPGEN-008 FDA BOLITA 6.5x9 Beige Mostaza' },
  { sku: 'IMPGEN-020', searchText: 'IMPGEN-020 FDA BOLITA 14x20 Azul Blanco' },
  { sku: 'IMPGEN-021', searchText: 'IMPGEN-021 FDA BOLITA 14x20 Rojo' },
  { sku: 'IMPGEN-022', searchText: 'IMPGEN-022 FDA BOLITA 14x25 Azul' },
  { sku: 'CAM-001', searchText: 'CAM-001 FDA CAMISETA 14x20 Azul' },
  { sku: 'IMPGEN-023', searchText: 'IMPGEN-023 FDA BOLÍTA 140x200 Azul' }
];
const skus = (r) => r.items.map((it) => it.sku);

test('foldText unifica medidas, tildes y decimales', () => {
  assert.equal(foldText('14 X 20'), '14x20');
  assert.equal(foldText('14*20'), '14x20');
  assert.equal(foldText('14×20'), '14x20');
  assert.equal(foldText('6,5x9'), '6.5x9');
  assert.equal(foldText('  Bolíta   AZUL '), 'bolita azul');
});

test('parseTerms separa por guion', () => {
  assert.deepEqual(parseTerms('BOLITA-14X20-AZUL'), ['bolita', '14x20', 'azul']);
  assert.deepEqual(parseTerms(' fda bolita - 14 x 20 -'), ['fda bolita', '14x20']);
  assert.deepEqual(parseTerms(''), []);
});

test('BOLITA-14X20-AZUL deja solo los que cumplen las tres referencias', () => {
  const r = smartFilter(ITEMS, 'BOLITA-14X20-AZUL');
  assert.equal(r.close, false);
  assert.deepEqual(skus(r), ['IMPGEN-020']);
});

test('la medida no confunde 14x20 con 140x200', () => {
  const r = smartFilter(ITEMS, 'bolita-14x20');
  assert.deepEqual(skus(r), ['IMPGEN-020', 'IMPGEN-021']);
});

test('el orden de las referencias no importa', () => {
  assert.deepEqual(skus(smartFilter(ITEMS, 'azul-14x20-bolita')), ['IMPGEN-020']);
});

test('sin coincidencia exacta devuelve los más cercanos', () => {
  const r = smartFilter(ITEMS, 'BOLITA-14X20-VERDE');
  assert.equal(r.close, true);
  // Cumplen 2 de 3 (bolita y 14x20); los que solo cumplen una quedan fuera.
  assert.deepEqual(skus(r), ['IMPGEN-020', 'IMPGEN-021']);
});

test('un código con guion se encuentra completo', () => {
  assert.deepEqual(skus(smartFilter(ITEMS, 'IMPGEN-021')), ['IMPGEN-021']);
});

test('una sola palabra funciona como antes', () => {
  assert.equal(smartFilter(ITEMS, 'camiseta').items.length, 1);
  assert.equal(smartFilter(ITEMS, '').items.length, ITEMS.length);
});
