import test from 'node:test';
import assert from 'node:assert/strict';
import { STALLED_DAYS, agoText, cityKey, compareByTriage, countByTriage, groupByCity, groupByProvince, levelsFor, limitsForRedDays, parseLimits, parseProvinceDays, provinceOf, parsePageSeconds, recentlyDelivered, stalledDaysOf, summarize, triageOf } from '../src/orderTriage.js';

const TODAY = '2026-12-24';
const triage = (delivery_date, status = 'pendiente') => triageOf({ delivery_date, status }, TODAY);

test('triageOf asigna el color según los días que faltan', () => {
  const cases = [
    ['2026-12-20', 'rojo', 'Vencido hace 4 días'],
    ['2026-12-23', 'rojo', 'Venció ayer'],
    ['2026-12-24', 'rojo', 'Vence hoy'],
    ['2026-12-25', 'rojo', 'Vence mañana'],
    ['2026-12-26', 'naranja', 'Faltan 2 días'],
    ['2026-12-27', 'naranja', 'Faltan 3 días'],
    ['2026-12-28', 'azul', 'Faltan 4 días'],
    ['2026-12-31', 'azul', 'Faltan 7 días'],
    ['2027-01-01', 'verde', 'Faltan 8 días']
  ];
  for (const [date, key, text] of cases) {
    assert.equal(triage(date).key, key, date);
    assert.equal(triage(date).text, text, date);
  }
});

test('triageOf deja sin clasificar los pedidos sin una fecha válida', () => {
  for (const date of [null, '', 'pronto', '2026-02-31']) assert.equal(triage(date).key, 'sin_fecha');
});

test('triageOf no clasifica los pedidos despachados y sí los parciales', () => {
  assert.equal(triage('2026-12-20', 'completo'), null);
  assert.equal(triage('2026-12-20', 'parcial').key, 'rojo');
});

test('compareByTriage pone primero lo más urgente y al final lo despachado', () => {
  const orders = [
    { id: 1, delivery_date: '2027-01-20', status: 'pendiente' },
    { id: 2, delivery_date: '2026-12-01', status: 'completo' },
    { id: 3, delivery_date: null, status: 'pendiente' },
    { id: 4, delivery_date: '2026-12-26', status: 'parcial' },
    { id: 5, delivery_date: '2026-12-20', status: 'pendiente' },
    { id: 6, delivery_date: '2026-12-26', status: 'pendiente' }
  ].map((o) => ({ ...o, triage: triageOf(o, TODAY) }));
  assert.deepEqual(orders.sort(compareByTriage).map((o) => o.id), [5, 6, 4, 1, 3, 2]);
});

test('countByTriage cuenta los pedidos de cada color, sin los despachados', () => {
  const orders = [['2026-12-20', 'pendiente'], ['2026-12-24', 'parcial'], ['2027-01-20', 'pendiente'], ['2026-12-01', 'completo']]
    .map(([date, status]) => ({ triage: triage(date, status) }));
  assert.deepEqual(countByTriage(orders), { rojo: 2, naranja: 0, azul: 0, verde: 1, sin_fecha: 0 });
});

test('stalledDaysOf marca el pedido al llegar al límite, salvo que ya se haya despachado', () => {
  assert.equal(STALLED_DAYS, 3);
  assert.equal(stalledDaysOf({ last_move: '2026-12-22', status: 'pendiente' }, TODAY), null);
  assert.equal(stalledDaysOf({ last_move: '2026-12-21', status: 'pendiente' }, TODAY), 3);
  assert.equal(stalledDaysOf({ last_move: '2026-12-10', status: 'parcial' }, TODAY), 14);
  assert.equal(stalledDaysOf({ last_move: '2026-12-10', status: 'completo' }, TODAY), null);
});

test('groupByCity junta las formas de escribir una ciudad y pone primero la más urgente', () => {
  assert.equal(cityKey('  QUÍTO '), 'quito');
  const orders = [
    { id: 1, city: 'Guayaquil', delivery_date: '2026-12-30' },
    { id: 2, city: 'Quito', delivery_date: '2027-01-20' },
    { id: 3, city: 'QUITO ', delivery_date: '2026-12-24', stalledDays: 5 },
    { id: 4, city: null, delivery_date: null }
  ].map((o) => ({ ...o, status: 'pendiente', triage: triageOf({ ...o, status: 'pendiente' }, TODAY) }));
  const groups = groupByCity(orders);
  assert.deepEqual(groups.map((g) => [g.key, g.orders.map((o) => o.id)]), [['quito', [3, 2]], ['guayaquil', [1]], ['sin_ciudad', [4]]]);
  assert.equal(groups[0].triage.key, 'rojo');
  assert.equal(groups[0].counts.verde, 1);
  assert.equal(groups[0].stalled, 1);
  assert.equal(groups[2].label, 'Sin ciudad');
});

test('summarize separa los completos de los parciales y deja los parciales por entregar', () => {
  const orders = [
    { id: 1, status: 'completo' }, { id: 2, status: 'completo' }, { id: 3, status: 'parcial' },
    { id: 4, status: 'parcial' }, { id: 5, status: 'pendiente' }
  ];
  assert.deepEqual(summarize(orders, new Set([1, 3])), { pending: 3, pendingPartial: 2, completeToday: 1, partialToday: 1 });
});

test('cada ciudad puede tener sus plazos y el orden sigue al color', () => {
  const loja = limitsForRedDays(4);
  assert.deepEqual(loja, { red: 4, orange: 6, blue: 10 });
  const at = (date) => triageOf({ delivery_date: date, status: 'pendiente' }, TODAY, loja);
  assert.deepEqual(['2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-03', '2027-01-04'].map((d) => at(d).key),
    ['rojo', 'naranja', 'naranja', 'azul', 'azul', 'verde']);
  // Loja en rojo con 4 días va antes que un pedido naranja con 2 días.
  const orders = [{ id: 1, triage: triage('2026-12-26') }, { id: 2, triage: at('2026-12-28') }];
  assert.deepEqual(orders.sort(compareByTriage).map((o) => o.id), [2, 1]);
});

test('levelsFor describe los plazos', () => {
  const ranges = (limits) => levelsFor(limits).map((l) => l.range);
  assert.deepEqual(ranges({ red: 1, orange: 3, blue: 7 }), ['Vencido o hasta 1 día', '2 a 3 días', '4 a 7 días', 'Más de 7 días', 'Sin fecha de entrega']);
  assert.deepEqual(ranges({ red: 0, orange: 1, blue: 2 }).slice(0, 3), ['Vencido o vence hoy', '1 día', '2 días']);
});

test('parseLimits exige enteros de menor a mayor', () => {
  assert.deepEqual(parseLimits({ red: '2', orange: ' 4', blue: '9' }), { limits: { red: 2, orange: 4, blue: 9 } });
  for (const bad of [{}, { red: '1.5', orange: '3', blue: '7' }, { red: '-1', orange: '3', blue: '7' }, { red: '1', orange: '3', blue: '400' }, { red: '3', orange: '3', blue: '7' }, { red: '1', orange: '8', blue: '7' }]) {
    assert.ok(parseLimits(bad).error, JSON.stringify(bad));
  }
});

test('parseProvinceDays devuelve solo las provincias que cambiaron', () => {
  const provinces = [{ key: 'pichincha', province: 'Pichincha', days: null }, { key: 'loja', province: 'Loja', days: 4 }, { key: 'azuay', province: 'Azuay', days: 2 }, { key: 'manabi', province: 'Manabí', days: 3 }];
  assert.deepEqual(parseProvinceDays({ 'd:pichincha': '0', 'd:loja': '', 'd:azuay': '2' }, provinces).changes,
    [{ key: 'pichincha', province: 'Pichincha', days: 0 }, { key: 'loja', province: 'Loja', days: null }]);
  assert.match(parseProvinceDays({ 'd:pichincha': '-1' }, provinces).error, /Pichincha/);
});

test('provinceOf saca la provincia de la ciudad del pedido y, si no alcanza, de la ficha del cliente', () => {
  assert.equal(provinceOf('Quito'), 'Pichincha');
  assert.equal(provinceOf(' QUITO '), 'Pichincha');
  assert.equal(provinceOf('Lago Agrio'), 'Sucumbíos');
  assert.equal(provinceOf('Nueva Loja'), 'Sucumbíos');
  // Manda la ciudad de entrega aunque el cliente sea de otra provincia.
  assert.equal(provinceOf('Quito', 'Guayas'), 'Pichincha');
  // Bolívar está en Carchi y en Manabí: decide la ficha del cliente; sin ella no se sabe.
  assert.equal(provinceOf('Bolívar', 'manabi'), 'Manabí');
  assert.equal(provinceOf('Bolívar'), null);
  // Ciudad que no está en el catálogo o pedido sin ciudad: vale la provincia del cliente.
  assert.equal(provinceOf('Recinto La Unión', 'Los Ríos'), 'Los Ríos');
  assert.equal(provinceOf('', 'Azuay'), 'Azuay');
  assert.equal(provinceOf('Recinto La Unión'), null);
  assert.equal(provinceOf('Quito', 'Narnia'), 'Pichincha');
});

test('groupByProvince junta los pedidos de las ciudades de una provincia', () => {
  const orders = [
    { id: 1, city: 'Guayaquil', delivery_date: '2026-12-30' },
    { id: 2, city: 'Quito', delivery_date: '2027-01-20' },
    { id: 3, city: 'Cayambe', delivery_date: '2026-12-24' },
    { id: 4, city: 'Recinto X', client_province: 'Guayas', delivery_date: '2027-02-01' },
    { id: 5, city: 'Bolívar', delivery_date: null }
  ].map((o) => ({ ...o, status: 'pendiente', triage: triageOf({ ...o, status: 'pendiente' }, TODAY) }));
  const groups = groupByProvince(orders);
  assert.deepEqual(groups.map((g) => [g.key, g.label, g.orders.map((o) => o.id)]),
    [['pichincha', 'Pichincha', [3, 2]], ['guayas', 'Guayas', [1, 4]], ['sin_provincia', 'Sin provincia', [5]]]);
  assert.equal(groups[0].triage.key, 'rojo');
});

test('agoText dice hace cuánto en minutos, horas o días', () => {
  const cases = [[null, 'Sin movimientos todavía'], [0.4, 'hace un momento'], [1.9, 'hace 1 minuto'], [40, 'hace 40 minutos'], [60, 'hace 1 hora'], [150, 'hace 2 horas'], [1440, 'hace 1 día'], [4000, 'hace 2 días']];
  for (const [minutes, text] of cases) assert.equal(agoText(minutes), text);
});

test('recentlyDelivered deja los completos de la última semana, el más reciente primero', () => {
  const orders = [
    { id: 1, status: 'completo', deliveredOn: '2026-12-17' },
    { id: 2, status: 'completo', deliveredOn: '2026-12-16' },
    { id: 3, status: 'parcial', deliveredOn: '2026-12-24' },
    { id: 4, status: 'completo', deliveredOn: '2026-12-24' },
    { id: 5, status: 'completo', deliveredOn: undefined }
  ];
  assert.deepEqual(recentlyDelivered(orders, TODAY).map((o) => o.id), [4, 1]);
});

test('parsePageSeconds acepta de 5 a 300 segundos', () => {
  assert.deepEqual(['5', '12', '300'].map((v) => parsePageSeconds(v).pageSeconds), [5, 12, 300]);
  for (const bad of [undefined, '', '4', '301', '7.5', 'doce']) assert.ok(parsePageSeconds(bad).error, String(bad));
});
