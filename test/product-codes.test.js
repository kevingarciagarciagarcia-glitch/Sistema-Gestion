import test from 'node:test';
import assert from 'node:assert/strict';
import { validateFirstCode } from '../src/productCodes.js';

test('a valid first code is trimmed and uppercased', () => {
  assert.deepEqual(validateFirstCode('  bol-001 '), { code: 'BOL-001' });
  assert.deepEqual(validateFirstCode('PT.2026/10'), { code: 'PT.2026/10' });
  assert.deepEqual(validateFirstCode('100'), { code: '100' });
});

test('the first code must end in a number to continue the sequence', () => {
  assert.match(validateFirstCode('BOL-A').error, /terminar en número/);
  assert.match(validateFirstCode('-001').error, /empezar con una letra o número/);
  assert.match(validateFirstCode('BOL 001').error, /espacios/);
  assert.match(validateFirstCode('').error, /código inicial/);
  assert.match(validateFirstCode('A'.repeat(30) + '1').error, /hasta 30/);
});
