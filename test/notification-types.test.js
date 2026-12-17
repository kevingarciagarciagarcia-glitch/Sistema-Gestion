import test from 'node:test';
import assert from 'node:assert/strict';
import {
  NOTIFICATION_MODULES, NOTIFICATION_TYPES, defaultScope, describeNotification, normalizeScope, presentNotification, typesByModule
} from '../src/notificationTypes.js';

test('every notification type belongs to a module and has a unique key', () => {
  const modules = new Set(NOTIFICATION_MODULES.map((m) => m.key));
  const keys = NOTIFICATION_TYPES.map((t) => t.key);
  assert.equal(new Set(keys).size, keys.length);
  NOTIFICATION_TYPES.forEach((t) => assert.ok(modules.has(t.module), t.key));
  assert.equal(typesByModule().reduce((n, m) => n + m.types.length, 0), NOTIFICATION_TYPES.length);
});

test('customer dispatch notices are only for the seller', () => {
  NOTIFICATION_TYPES.filter((t) => t.module === 'despachos').forEach((t) => assert.equal(t.allowAll, false, t.key));
  assert.equal(normalizeScope('despacho_avance', 'all'), 'mine');
  assert.equal(normalizeScope('pedido_creado', 'all'), 'all');
  assert.equal(normalizeScope('pedido_creado', 'todo'), null);
  assert.equal(normalizeScope('no_existe', 'mine'), null);
});

test('default scope: admin gets all, sellers get theirs, others nothing', () => {
  assert.equal(defaultScope('pedido_creado', { isAdmin: true }), 'all');
  assert.equal(defaultScope('despacho_avance', { isAdmin: true }), 'none');
  assert.equal(defaultScope('despacho_avance', { isAdmin: true, isSeller: true }), 'mine');
  assert.equal(defaultScope('pedido_creado', { isSeller: true }), 'mine');
  assert.equal(defaultScope('pf_enlace_abierto', { isSeller: true }), 'none');
  assert.equal(defaultScope('pedido_creado', {}), 'none');
});

test('notification texts by type', () => {
  assert.deepEqual(describeNotification('produccion_avance', { order_id: 7, client: 'ACME', from: 'pendiente', to: 'terminada' }),
    { title: 'Pedido #7 · ACME', text: 'Producción: Producción terminada.', tone: 'success' });
  assert.equal(describeNotification('produccion_retroceso', { order_id: 7, to: 'sin_procesos' }).text, 'Se reversó la producción del pedido.');
  assert.equal(describeNotification('despacho_avance', { order_id: 7, to: 'completo' }).text, 'Pedido despachado por completo.');
  assert.equal(describeNotification('pf_convertida', { code: 'PF-00001', client: 'ACME', order_id: 9 }).title, 'Proforma PF-00001 · ACME');
  const noSeller = describeNotification('factura_autorizada', { number: '001-001-000000005', buyer: 'ACME', no_seller: true });
  assert.equal(noSeller.title, 'Factura 001-001-000000005 · ACME');
  assert.match(noSeller.text, /no tiene vendedor/);
  assert.equal(describeNotification('factura_rechazada', { status: 'no_autorizada' }).tone, 'warning');
});

test('presentNotification adds module icon, link and read state', () => {
  const item = presentNotification({ id: 3, type: 'despacho_avance', data: { order_id: 1, to: 'parcial' }, link: '/pedidos/1#historial', read_at: null, created_at: '2026-12-17T15:00:00Z', actor_display: 'Ana' });
  assert.equal(item.icon, '🚚');
  assert.equal(item.module, 'despachos');
  assert.equal(item.url, '/pedidos/1#historial');
  assert.equal(item.unread, true);
  assert.equal(item.by, 'Ana');
  assert.equal(item.time, '17/12/2026 10:00');
});
