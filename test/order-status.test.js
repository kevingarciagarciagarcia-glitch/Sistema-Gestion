import test from 'node:test';
import assert from 'node:assert/strict';
import { describeOrderEvent, formatEventTime, presentOrderEvent } from '../src/orderStatus.js';

test('describeOrderEvent describe los procesos de cada ítem', () => {
  assert.equal(describeOrderEvent({ kind: 'proceso', item_number: 2, process: 'extrusion', from_status: null, to_status: 'pendiente' }).text,
    'Ítem 2 · Extrusión: proceso definido (Pendiente)');
  const advance = describeOrderEvent({ kind: 'proceso', item_number: 1, process: 'sellado', from_status: 'planificado', to_status: 'en_proceso' });
  assert.equal(advance.text, 'Ítem 1 · Sellado: Planificado → En proceso');
  assert.equal(advance.tone, 'info');
  assert.equal(describeOrderEvent({ kind: 'proceso', item_number: 1, process: 'sellado', from_status: 'en_proceso', to_status: 'terminada' }).tone, 'success');
  assert.equal(describeOrderEvent({ kind: 'proceso', item_number: 1, process: 'impresion', from_status: 'en_proceso', to_status: 'planificado' }).tone, 'warning');
  const removed = describeOrderEvent({ kind: 'proceso', item_number: 3, process: 'impresion', from_status: 'terminada', to_status: null });
  assert.equal(removed.text, 'Ítem 3 · Impresión: se quitó el proceso (estaba Terminada)');
  assert.equal(removed.tone, 'warning');
});

test('describeOrderEvent describe la etapa de producción del pedido', () => {
  const stage = (from, to) => describeOrderEvent({ kind: 'produccion', from_status: from, to_status: to });
  assert.equal(stage('sin_procesos', 'pendiente').text, 'Se definieron los procesos de producción');
  assert.equal(stage('pendiente', 'planificado').text, 'Se programó en las máquinas');
  assert.equal(stage('planificado', 'en_proceso').text, 'Entró en producción');
  assert.deepEqual(stage('en_proceso', 'terminada'), { text: 'Producción terminada', tone: 'success', icon: '✅' });
  assert.equal(stage('terminada', 'en_proceso').text, 'Producción volvió a «En producción»');
  assert.equal(stage('terminada', 'en_proceso').tone, 'warning');
  assert.equal(stage('en_proceso', 'sin_procesos').text, 'Se reversó la producción del pedido');
});

test('describeOrderEvent describe los despachos', () => {
  assert.equal(describeOrderEvent({ kind: 'despacho', ref_id: 7, to_status: 'registrado' }).text, 'Se registró el despacho #7');
  assert.equal(describeOrderEvent({ kind: 'despacho', ref_id: 7, to_status: 'eliminado' }).tone, 'warning');
  const stage = (from, to) => describeOrderEvent({ kind: 'estado_despacho', from_status: from, to_status: to });
  assert.equal(stage('pendiente', 'parcial').text, 'Despacho parcial');
  assert.equal(stage('parcial', 'completo').text, 'Pedido despachado por completo');
  assert.equal(stage('parcial', 'completo').tone, 'success');
  assert.equal(stage('completo', 'parcial').text, 'Despacho volvió a «Despacho parcial»');
  assert.equal(describeOrderEvent({ kind: 'pedido', to_status: 'creado' }).text, 'Se registró la orden de pedido');
});

test('formatEventTime usa la hora de Ecuador', () => {
  assert.equal(formatEventTime('2026-12-14T21:35:00Z'), '14/12/2026 16:35');
  assert.equal(formatEventTime('no es fecha'), '');
});

test('presentOrderEvent arma el aviso con enlace al historial', () => {
  const n = presentOrderEvent({
    id: 5, order_id: 12, client: 'ACME', kind: 'produccion', from_status: 'en_proceso', to_status: 'terminada',
    notify: true, display_name: 'Ana', created_at: new Date('2026-12-14T15:00:00Z')
  });
  assert.equal(n.url, '/pedidos/12#historial');
  assert.equal(n.text, 'Producción terminada');
  assert.equal(n.important, true);
  assert.equal(n.by, 'Ana');
  assert.equal(n.time, '14/12/2026 10:00');
});
