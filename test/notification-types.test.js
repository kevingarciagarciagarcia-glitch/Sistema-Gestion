import test from 'node:test';
import assert from 'node:assert/strict';
import {
  NOTIFICATION_MODULES, NOTIFICATION_TYPES, defaultScope, describeNotification, normalizeScope, parseToastSeconds, presentNotification, TOAST_SECONDS, typesByModule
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

test('every module has its own color for the floating window', () => {
  const colors = NOTIFICATION_MODULES.map((m) => m.color);
  colors.forEach((c) => assert.match(c, /^#[0-9a-f]{6}$/i));
  assert.equal(new Set(colors).size, colors.length);
  const item = presentNotification({ id: 1, type: 'factura_autorizada', data: {}, read_at: null, created_at: '2026-12-17T15:00:00Z' });
  assert.equal(item.color, NOTIFICATION_MODULES.find((m) => m.key === 'facturacion').color);
  assert.equal(presentNotification({ id: 2, type: 'desconocido', data: {}, created_at: '2026-12-17T15:00:00Z' }).color, '#64748b');
});

test('floating window seconds: whole numbers within range', () => {
  assert.equal(parseToastSeconds('8'), 8);
  assert.equal(parseToastSeconds(' 0 '), 0);
  assert.equal(parseToastSeconds(String(TOAST_SECONDS.max)), TOAST_SECONDS.max);
  [String(TOAST_SECONDS.max + 1), '-1', '2.5', '', 'abc', null, undefined].forEach((v) => assert.equal(parseToastSeconds(v), null, String(v)));
  assert.ok(TOAST_SECONDS.default >= TOAST_SECONDS.min && TOAST_SECONDS.default <= TOAST_SECONDS.max);
});

test('expired proforma notice: text depends on whether the client accepted', () => {
  const sent = describeNotification('pf_vencida', { code: 'PF-00007', client: 'ACME', valid_until: '2026-12-17' });
  assert.equal(sent.title, 'Proforma PF-00007 · ACME');
  assert.match(sent.text, /Venció el 17\/12\/2026 sin respuesta del cliente/);
  assert.equal(sent.tone, 'warning');
  assert.match(describeNotification('pf_vencida', { valid_until: '2026-12-17', accepted: true }).text, /aceptó, pero venció el 17\/12\/2026/);
  assert.equal(defaultScope('pf_vencida', { isSeller: true }), 'mine');
  assert.equal(defaultScope('pf_vencida', { isAdmin: true }), 'all');
});

test('stalled order notice says since when and its delivery date', () => {
  const item = describeNotification('pedido_sin_movimiento', { order_id: 7, client: 'ACME', city: 'Quito', last_move: '2026-12-20', delivery_date: '2026-12-26' });
  assert.deepEqual(item, { title: 'Pedido #7 · ACME', text: 'Sin moverse desde el 20/12/2026 (Quito). Fecha de entrega: 26/12/2026.', tone: 'warning' });
});
