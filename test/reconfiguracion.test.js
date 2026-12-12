import test from 'node:test';
import assert from 'node:assert/strict';
import {
  advance, nextEnabled, operationalBadge, orderGate
} from '../src/production/dispatch.js';

test('orderGate: sin anterior o anterior terminada → habilitada', () => {
  assert.deepEqual(orderGate(null), { enabled: true, reason: null });
  assert.equal(orderGate({ process: 'impresion', status: 'terminada', code: 'IMP1' }).enabled, true);
  assert.equal(orderGate({ process: 'extrusion', status: 'terminada', code: 'EXT1', kgDone: 0, kgTarget: 50 }).enabled, true);
});

test('orderGate: extrusión al 0 %, 49,9 %, 50 % y 100 %', () => {
  const ext = (done) => ({ process: 'extrusion', status: 'en_proceso', code: 'EXT00041', kgDone: done, kgTarget: 50 });
  const zero = orderGate(ext(0));
  assert.equal(zero.enabled, false);
  assert.match(zero.reason, /Esperando EXT00041 · 0 % \(0 de 50 kg; necesita 50 %\)/);
  assert.equal(orderGate(ext(24.95)).enabled, false);
  assert.equal(orderGate(ext(25)).enabled, true);
  assert.equal(orderGate(ext(50)).enabled, true);
  assert.match(orderGate(ext(16)).reason, /32 % \(16 de 50 kg/);
  // % configurable
  assert.equal(orderGate(ext(25), 60).enabled, false);
  assert.equal(orderGate(ext(30), 60).enabled, true);
  // Extrusión sin kg a producir: espera a que termine.
  assert.equal(orderGate({ process: 'extrusion', status: 'pendiente', code: 'E', kgDone: 10, kgTarget: 0 }).enabled, false);
});

test('orderGate: Sellado después de Impresión espera a que la Impresión termine', () => {
  const g = orderGate({ process: 'impresion', status: 'en_proceso', code: 'IMP00012', kgDone: 999, kgTarget: 10 });
  assert.equal(g.enabled, false);
  assert.equal(g.reason, 'Esperando IMP00012 (en proceso; debe terminar)');
});

test('nextEnabled / advance saltan las OP apagadas', () => {
  const enabled = new Set([3, 4]);
  assert.deepEqual(nextEnabled([1, 2, 3, 4], (id) => enabled.has(id)), { active: 3, queue: [1, 2, 4], skipped: [1, 2] });
  assert.deepEqual(nextEnabled([1, 2], (id) => enabled.has(id)), { active: null, queue: [1, 2], skipped: [1, 2] });
  assert.deepEqual(advance([1, 3], 'en_marcha', (id) => enabled.has(id)), { active: 3, queue: [1], skipped: [1] });
  assert.deepEqual(advance([1, 3], 'detenida', (id) => enabled.has(id)), { active: null, queue: [1, 3], skipped: [] });
});

test('operationalBadge muestra el motivo de la detención', () => {
  assert.equal(operationalBadge('detenida', 'sin_ordenes'), '⏸ Detenida · sin órdenes');
  assert.equal(operationalBadge('detenida', 'planta_apagada'), '⏸ Detenida · planta apagada');
  assert.equal(operationalBadge('detenida', 'manual'), '⏸ Detenida');
  assert.equal(operationalBadge('mantenimiento', null), '🔧 Mantenimiento');
  assert.equal(operationalBadge('en_marcha', null), 'En marcha');
});
