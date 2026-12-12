import test from 'node:test';
import assert from 'node:assert/strict';
import {
  STATUSES, advance, allowedManualStatuses, canAdvance, cleanIds, hasStarted,
  machineAcceptsProcess, machineSlotLabel, moveInQueue, validReorder
} from '../src/production/dispatch.js';

test('statuses include «planificado» between pendiente and en proceso', () => {
  assert.deepEqual(STATUSES, ['pendiente', 'planificado', 'en_proceso', 'terminada']);
  assert.equal(hasStarted('planificado'), false);
  assert.equal(hasStarted('pendiente'), false);
  assert.equal(hasStarted('en_proceso'), true);
  assert.equal(hasStarted('terminada'), true);
});

test('process ↔ machine type', () => {
  assert.equal(machineAcceptsProcess('extrusora', 'extrusion'), true);
  assert.equal(machineAcceptsProcess('impresora', 'impresion'), true);
  assert.equal(machineAcceptsProcess('selladora', 'sellado'), true);
  assert.equal(machineAcceptsProcess('extrusora', 'sellado'), false);
  assert.equal(machineAcceptsProcess('troquel', null), false);
  assert.equal(machineAcceptsProcess('sliter', 'sliter'), false);
});

test('advance: first of the queue enters, the rest move up', () => {
  assert.deepEqual(advance([7, 8, 9], 'en_marcha'), { active: 7, queue: [8, 9], skipped: [] });
  assert.deepEqual(advance([7, 8, 9], 'en_preparacion'), { active: 7, queue: [8, 9], skipped: [] });
  assert.deepEqual(advance([7, 8], 'detenida'), { active: null, queue: [7, 8], skipped: [] });
  assert.deepEqual(advance([7], 'mantenimiento'), { active: null, queue: [7], skipped: [] });
  assert.deepEqual(advance([], 'en_marcha'), { active: null, queue: [], skipped: [] });
  assert.equal(canAdvance('detenida'), false);
});

test('move, prioritize and reorder keep positions contiguous', () => {
  assert.deepEqual(moveInQueue([1, 2, 3, 4], 4, 1), [4, 1, 2, 3]);
  assert.deepEqual(moveInQueue([1, 2, 3, 4], 1, 3), [2, 3, 1, 4]);
  assert.deepEqual(moveInQueue([1, 2, 3], 2, 99), [1, 3, 2]);
  assert.deepEqual(moveInQueue([1, 2, 3], 3, 0), [3, 1, 2]);
  assert.deepEqual(moveInQueue([1, 2], 5, 2), [1, 5, 2]);
  assert.equal(validReorder([1, 2, 3], [3, 1, 2]), true);
  assert.equal(validReorder([1, 2, 3], [3, 1]), false);
  assert.equal(validReorder([1, 2, 3], [3, 1, 4]), false);
});

test('ids from a request', () => {
  assert.deepEqual(cleanIds(['3', 3, '5', 'x', -1, 2.5, 7]), [3, 5, 7]);
  assert.deepEqual(cleanIds('4'), [4]);
  assert.deepEqual(cleanIds(undefined), []);
});

test('manual status choices depend on where the order is', () => {
  assert.deepEqual(allowedManualStatuses('pendiente', null), ['pendiente', 'terminada']);
  assert.deepEqual(allowedManualStatuses('planificado', 2), ['pendiente', 'planificado', 'terminada']);
  assert.deepEqual(allowedManualStatuses('en_proceso', 0), ['pendiente', 'en_proceso', 'terminada']);
  // Datos anteriores: «En proceso» sin máquina se conserva como opción actual.
  assert.deepEqual(allowedManualStatuses('en_proceso', null), ['pendiente', 'en_proceso', 'terminada']);
  assert.equal(machineSlotLabel('EXT-01', 0), 'EXT-01 · en máquina');
  assert.equal(machineSlotLabel('EXT-01', 2), 'EXT-01 · #2');
  assert.equal(machineSlotLabel(null, 2), null);
});
