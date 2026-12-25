import { test } from 'node:test';
import assert from 'node:assert/strict';
import { currentModule, quickActions, visibleModules, visibleWindows } from '../src/mobileNav.js';
import { syncModules } from '../src/liveSync.js';
import { SYNC_TABLES } from '../src/db/syncSchema.js';
import { MODULES } from '../src/permissions.js';

const admin = () => true;
const user = (...permissions) => (key, action) => permissions.includes(`${key}:${action}`);

test('el administrador ve todos los módulos y una sola entrada por dirección', () => {
  const modules = visibleModules(admin);
  assert.equal(modules.length, MODULES.length);
  const urls = visibleWindows(modules).map((w) => w.url);
  assert.equal(new Set(urls).size, urls.length);
});

test('el menú solo muestra lo que el perfil puede consultar', () => {
  const modules = visibleModules(user('kardex:consultar'));
  assert.deepEqual(modules.map((m) => [m.key, m.homeUrl]), [['inventario', '/inventario/kardex']]);
  assert.deepEqual(visibleWindows(modules).map((w) => w.label), ['Kardex']);
  assert.deepEqual(visibleModules(user()), []);
});

test('Crear pide el permiso de agregar', () => {
  assert.deepEqual(quickActions(user('ordenes:consultar')), []);
  assert.deepEqual(quickActions(user('ordenes:agregar')).map((a) => a.url), ['/pedidos/new']);
  // Registrar producción abre la ventana de consulta: necesita los dos permisos.
  assert.deepEqual(quickActions(user('registrar_produccion:agregar')), []);
});

test('currentModule reconoce el módulo por la dirección', () => {
  assert.equal(currentModule('/pedidos/12').key, 'pedidos');
  assert.equal(currentModule('/contabilidad/diario').key, 'contabilidad');
  assert.equal(currentModule('/notificaciones').key, 'avisos');
  assert.equal(currentModule('/'), null);
});

test('la sincronización vigila los módulos que alimentan cada pantalla', () => {
  assert.ok(syncModules('/pedidos/3').includes('logistica'));
  assert.deepEqual(syncModules('/inventario'), ['inventario']);
  assert.deepEqual(syncModules('/pedidosx'), []);
  assert.deepEqual(syncModules(undefined), []);
  const tables = Object.values(SYNC_TABLES).flat();
  assert.equal(new Set(tables).size, tables.length);
});
