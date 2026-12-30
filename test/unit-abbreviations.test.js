import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseAbbreviation, suggestAbbreviation, uniqueAbbreviation } from '../src/unitAbbreviations.js';

test('las unidades conocidas reciben sus siglas, sin importar tildes ni mayúsculas', () => {
  assert.equal(suggestAbbreviation('Kilogramo'), 'kg');
  assert.equal(suggestAbbreviation('UNIDAD'), 'u');
  assert.equal(suggestAbbreviation('Millar'), 'mil');
  assert.equal(suggestAbbreviation('Lámina'), 'lam');
  assert.equal(suggestAbbreviation('Metro cuadrado'), 'm²');
});

test('las desconocidas se generan del nombre', () => {
  assert.equal(suggestAbbreviation('Tubo'), 'tub');
  assert.equal(suggestAbbreviation('Caja master de cartón'), 'cmc');
  assert.equal(suggestAbbreviation(''), '');
});

test('las siglas son obligatorias, cortas y sin espacios', () => {
  assert.deepEqual(parseAbbreviation(' kg '), { value: 'kg' });
  assert.match(parseAbbreviation('').error, /obligatorias/);
  assert.match(parseAbbreviation('k g').error, /espacios/);
  assert.match(parseAbbreviation('abcdefghijk').error, /hasta 10/);
});

test('al completar las existentes no se repiten siglas', () => {
  assert.equal(uniqueAbbreviation('kg', ['u', 'cj']), 'kg');
  assert.equal(uniqueAbbreviation('kg', ['KG', 'kg2']), 'kg3');
});
