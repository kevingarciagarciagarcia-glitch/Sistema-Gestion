import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildChart, canAddChild, canDelete, compareCodes, editableFields, natureFor, nextChildCode,
  parseChildForm, parseEditForm, typeForCode, usageReason
} from '../src/accounting/accountRules.js';
import { SUPERCIAS_ACCOUNTS } from '../src/accounting/superciasCatalog.js';

const account = (extra = {}) => ({
  id: 7, code: '1010301', name: 'INVENTARIOS DE MATERIA PRIMA', nature: 'deudora', type: 'activo',
  level: 4, is_movement: 1, is_system: 1, active: 1, ...extra
});
const USED = { entries: 3, links: 0 };

test('naturaleza: por grupo y contraria en las cuentas «(-)»', () => {
  assert.equal(natureFor('1010301', 'INVENTARIOS DE MATERIA PRIMA'), 'deudora');
  assert.equal(natureFor('1020112', '(-) DEPRECIACIÓN ACUMULADA'), 'acreedora');
  assert.equal(natureFor('20101', 'PASIVOS FINANCIEROS'), 'acreedora');
  assert.equal(natureFor('30602', '(-) PÉRDIDAS ACUMULADAS'), 'deudora');
  assert.equal(natureFor('4109', '(-) DESCUENTO EN VENTAS'), 'deudora');
  assert.equal(natureFor('510105', '(+) INVENTARIO INICIAL DE MATERIA PRIMA'), 'deudora');
  assert.equal(natureFor('510108', '(-) INVENTARIO FINAL DE MATERIA PRIMA'), 'acreedora');
});

test('tipo según el código', () => {
  assert.deepEqual(['1', '201', '30101', '4101', '510101', '520201', '5203'].map(typeForCode),
    ['activo', 'pasivo', 'patrimonio', 'ingreso', 'costo', 'gasto', 'gasto']);
});

test('código siguiente: dos dígitos más y el número libre que sigue', () => {
  assert.deepEqual(nextChildCode('1010301', []), { code: '101030101' });
  assert.deepEqual(nextChildCode('1010301', ['101030101', '101030102']), { code: '101030103' });
  // Sigue al mayor aunque falte uno en medio (el borrado no se reutiliza mientras haya mayores).
  assert.deepEqual(nextChildCode('1010301', ['101030101', '101030103']), { code: '101030104' });
  // El grupo 4 tiene hijas de un dígito (41, 43): se respeta ese largo.
  assert.deepEqual(nextChildCode('4', ['41', '43']), { code: '44' });
  assert.deepEqual(nextChildCode('5202', ['520201', '520227']), { code: '520228' });
});

test('código siguiente: al llegar a 99 usa un número libre o avisa', () => {
  const full = Array.from({ length: 99 }, (_, i) => `10101${String(i + 1).padStart(2, '0')}`);
  assert.match(nextChildCode('10101', full).error, /no tiene números libres/);
  assert.deepEqual(nextChildCode('10101', full.filter((c) => c !== '1010105')), { code: '1010105' });
});

test('agregar subcuenta: solo activa y sin movimientos', () => {
  assert.deepEqual(canAddChild(account(), {}), { ok: true });
  const blocked = canAddChild(account(), USED);
  assert.equal(blocked.ok, false);
  assert.equal(blocked.count, 3);
  assert.match(blocked.reason, /3 líneas de asiento/);
  assert.match(canAddChild(account({ active: 0 }), {}).reason, /desactivada/);
  assert.match(canAddChild(account(), { entries: 0, links: 1 }).reason, /1 configuración enlazada/);
  assert.equal(canAddChild(null).ok, false);
});

test('editar: el nombre siempre; naturaleza y tipo solo sin movimientos', () => {
  assert.deepEqual(editableFields(account(), {}), { name: true, nature: true, type: true, reason: null });
  const locked = editableFields(account(), USED);
  assert.equal(locked.name, true);
  assert.equal(locked.nature, false);
  assert.equal(locked.type, false);

  assert.deepEqual(parseEditForm({ name: '  Materia  prima  ' }, account(), {}).changes, { name: 'Materia prima' });
  assert.deepEqual(parseEditForm({ name: 'X', nature: 'acreedora' }, account(), {}).changes, { name: 'X', nature: 'acreedora' });
  assert.match(parseEditForm({ name: 'X', nature: 'acreedora' }, account(), USED).error, /solo se puede cambiar el nombre/);
  assert.deepEqual(parseEditForm({ name: 'Nuevo', nature: 'deudora', type: 'activo' }, account(), USED).changes, { name: 'Nuevo' });
  assert.match(parseEditForm({ name: '' }, account(), {}).error, /obligatorio/);
  assert.match(parseEditForm({ name: 'X', type: 'otro' }, account(), {}).error, /tipo/);
});

test('borrar: solo propias, sin hijas y sin movimientos', () => {
  assert.match(canDelete(account(), {}).reason, /no se borra, se desactiva/);
  const own = account({ is_system: 0 });
  assert.deepEqual(canDelete(own, {}), { ok: true });
  assert.match(canDelete(own, { childCount: 2 }).reason, /subcuentas/);
  assert.match(canDelete(own, { usage: USED }).reason, /desactívala/);
});

test('subcuenta nueva: hereda naturaleza y tipo de la madre, se pueden cambiar', () => {
  const parent = account({ code: '10201', nature: 'deudora', type: 'activo' });
  assert.deepEqual(parseChildForm({ name: 'Banco Pichincha' }, parent).account, { name: 'Banco Pichincha', nature: 'deudora', type: 'activo' });
  assert.deepEqual(parseChildForm({ name: '(-) Depreciación', nature: 'acreedora' }, parent).account,
    { name: '(-) Depreciación', nature: 'acreedora', type: 'activo' });
  assert.match(parseChildForm({ name: ' ' }, parent).error, /nombre/);
  assert.match(parseChildForm({ name: 'X', nature: 'mixta' }, parent).error, /naturaleza/);
  assert.match(parseChildForm({ name: 'x'.repeat(151) }, parent).error, /150/);
});

test('motivo de uso en palabras', () => {
  assert.equal(usageReason({ entries: 1 }), '1 línea de asiento');
  assert.equal(usageReason({ entries: 2, links: 1 }), '2 líneas de asiento y 1 configuración enlazada');
});

test('catálogo Supercias: códigos únicos, toda cuenta cuelga de su madre', () => {
  const codes = SUPERCIAS_ACCOUNTS.map(([code]) => code);
  assert.equal(new Set(codes).size, codes.length);
  assert.equal(codes.length, 304);
  const chart = buildChart(SUPERCIAS_ACCOUNTS);
  const byCode = new Map(chart.map((r) => [r.code, r]));
  // Raíces: los cinco grupos.
  assert.deepEqual(chart.filter((r) => !r.parentCode).map((r) => r.code), ['1', '2', '3', '4', '5']);
  // Cada madre aparece antes que sus hijas y la hija está un nivel abajo.
  const seen = new Set();
  for (const row of chart) {
    if (row.parentCode) {
      assert.ok(seen.has(row.parentCode), `${row.code} antes que su madre`);
      assert.equal(row.level, byCode.get(row.parentCode).level + 1);
    }
    seen.add(row.code);
  }
  // No se cargan las líneas de totales del reporte.
  assert.ok(!codes.some((c) => /^(42|6\d|7\d|8\d|9\d)/.test(c)));
});

test('catálogo Supercias: niveles, movimiento y naturaleza de ejemplo', () => {
  const chart = new Map(buildChart(SUPERCIAS_ACCOUNTS).map((r) => [r.code, r]));
  assert.equal(chart.get('1').level, 1);
  assert.equal(chart.get('101').level, 2);
  assert.equal(chart.get('10103').level, 3);
  assert.equal(chart.get('1010301').level, 4);
  assert.equal(chart.get('102011401').level, 5);
  assert.equal(chart.get('10103').is_movement, 0);
  assert.equal(chart.get('1010301').is_movement, 1);
  assert.equal(chart.get('10101').is_movement, 1);
  assert.equal(chart.get('1020112').nature, 'acreedora');
  assert.equal(chart.get('4109').nature, 'deudora');
  assert.equal(chart.get('520121').name, 'DEPRECIACIONES');
  assert.equal(chart.get('52012101').level, chart.get('520121').level + 1);
  assert.ok(compareCodes('10103', '102') < 0);
});
