import test from 'node:test';
import assert from 'node:assert/strict';
import { complianceByProvince, complianceBySeller, complianceOf, dueInMonth, monthLabel, parseMonth, shiftMonth, summarizeCompliance } from '../src/orderCompliance.js';

const TODAY = '2026-12-24';

test('complianceOf compara la fecha de entrega con el día en que se completó', () => {
  const of = (delivery_date, status, deliveredOn) => complianceOf({ delivery_date, status, deliveredOn }, TODAY);
  assert.equal(of('2026-12-10', 'completo', '2026-12-10'), 'a_tiempo');
  assert.equal(of('2026-12-30', 'completo', '2026-12-20'), 'a_tiempo');
  assert.equal(of('2026-12-10', 'completo', '2026-12-11'), 'tarde');
  assert.equal(of('2026-12-23', 'parcial'), 'vencido');
  assert.equal(of('2026-12-24', 'pendiente'), null); // vence hoy: aún puede cumplir
  assert.equal(of(null, 'completo', '2026-12-10'), null);
});

test('summarizeCompliance calcula el porcentaje y no redondea a 100', () => {
  const list = (a, b, c) => [...Array(a).fill('a_tiempo'), ...Array(b).fill('tarde'), ...Array(c).fill('vencido'), null].map((compliance) => ({ compliance }));
  assert.deepEqual(summarizeCompliance(list(34, 4, 2)), { onTime: 34, late: 4, overdue: 2, total: 40, pct: 85 });
  assert.equal(summarizeCompliance(list(399, 1, 0)).pct, 99);
  assert.equal(summarizeCompliance(list(3, 0, 0)).pct, 100);
  assert.equal(summarizeCompliance([]).pct, null);
});

test('por provincia y por vendedor, primero el cumplimiento más bajo', () => {
  const orders = [
    { city: 'Quito', seller_id: 1, seller_name: 'Ana', compliance: 'a_tiempo' },
    { city: 'Cayambe', seller_id: null, compliance: 'a_tiempo' },
    { city: 'Loja', seller_id: 1, seller_name: 'Ana', compliance: 'tarde' },
    { city: 'Cuenca', seller_id: 1, seller_name: 'Ana', compliance: null },
    { city: 'Recinto X', seller_id: 1, seller_name: 'Ana', compliance: 'a_tiempo' }
  ];
  assert.deepEqual(complianceByProvince(orders).map((g) => [g.label, g.pct]), [['Loja', 0], ['Pichincha', 100], ['Sin provincia', 100]]);
  assert.deepEqual(complianceBySeller(orders).map((g) => [g.label, g.pct]), [['Ana', 67], ['Sin vendedor', 100]]);
});

test('meses', () => {
  assert.equal(parseMonth('2026-11', TODAY), '2026-11');
  for (const bad of [undefined, '2027-01', '2026-13', 'x', ['2026-11']]) assert.equal(parseMonth(bad, TODAY), '2026-12');
  assert.equal(shiftMonth('2026-01', -1), '2025-12');
  assert.equal(shiftMonth('2026-12', 1), '2027-01');
  assert.equal(monthLabel('2026-12'), 'Diciembre 2026');
  assert.equal(dueInMonth([{ delivery_date: '2026-12-31' }, { delivery_date: '2026-11-30' }, { delivery_date: null }], '2026-12').length, 1);
});
