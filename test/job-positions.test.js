import test from 'node:test';
import assert from 'node:assert/strict';
import { AREA_LABELS, MAX_NAME_LENGTH, normalizeName, parseArea, parsePositionIds, validateName } from '../src/jobPositions.js';

test('normalizeName junta espacios y pasa a mayúsculas', () => {
  assert.equal(normalizeName('  operador   de máquina '), 'OPERADOR DE MÁQUINA');
  assert.equal(normalizeName(null), '');
});

test('validateName exige nombre y limita el largo', () => {
  assert.deepEqual(validateName(' producción ', 'departamento'), { name: 'PRODUCCIÓN' });
  assert.match(validateName('   ', 'cargo').error, /nombre del cargo/);
  assert.match(validateName('x'.repeat(MAX_NAME_LENGTH + 1), 'cargo').error, /no puede pasar/);
});

test('parseArea acepta vacío o un tipo de máquina conocido', () => {
  assert.deepEqual(parseArea(''), { area: null });
  assert.deepEqual(parseArea('selladora'), { area: 'selladora' });
  assert.ok(parseArea('horno').error);
  assert.deepEqual(Object.keys(AREA_LABELS), ['extrusora', 'impresora', 'selladora', 'troquel', 'sliter']);
});

test('parsePositionIds devuelve ids únicos y válidos', () => {
  assert.deepEqual(parsePositionIds(['3', '3', '5', 'x', '-1', '0']), [3, 5]);
  assert.deepEqual(parsePositionIds('7'), [7]);
  assert.deepEqual(parsePositionIds(undefined), []);
});
