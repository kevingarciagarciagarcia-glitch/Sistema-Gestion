import test from 'node:test';
import assert from 'node:assert/strict';
import { progressWithout, usageText } from '../src/production/recordStore.js';

test('extrusion: the goal after deleting each roll drops by its net kg', () => {
  const info = { process: 'extrusion', kgToProduce: 500.34 };
  const records = [
    { id: 1, status: 'valido', net_kg: 30 },
    { id: 2, status: 'valido', net_kg: 475 },
    { id: 3, status: 'anulado', net_kg: 99 }
  ];
  const after = progressWithout(info, records);
  assert.deepEqual(Object.keys(after), ['1', '2']);
  assert.equal(after[1].done, 475);
  assert.equal(after[1].reached, false);
  assert.equal(after[2].done, 30);
});

test('usage is described for the blocked window', () => {
  assert.equal(usageText({ kind: 'bulto', code: 'B-00007-001', order: 'OS-00007' }), 'Usado en el bulto B-00007-001 (OS-00007)');
  assert.equal(usageText({ kind: 'impreso', code: 'R-00006-002', order: 'OI-00006' }), 'Impreso en R-00006-002 (OI-00006)');
  assert.equal(usageText({ kind: 'montado', code: null, order: 'OS-00007' }), 'Montado en la selladora de OS-00007');
});
