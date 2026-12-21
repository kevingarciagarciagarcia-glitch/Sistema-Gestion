import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  rangeFromPreset, comparisonRange, bucketFor, bucketKeys, variation, goalForRange, goalStatus,
  parseRangeQuery, formatNumber, isValidDate
} from '../src/dashboard/dateRanges.js';

test('atajos de período', () => {
  const today = '2026-12-21';
  assert.deepEqual(rangeFromPreset('hoy', today), { from: today, to: today, preset: 'hoy' });
  assert.deepEqual(rangeFromPreset('ayer', today), { from: '2026-12-20', to: '2026-12-20', preset: 'ayer' });
  assert.deepEqual(rangeFromPreset('7d', today), { from: '2026-12-15', to: today, preset: '7d' });
  assert.deepEqual(rangeFromPreset('mes', today), { from: '2026-12-01', to: today, preset: 'mes' });
  assert.deepEqual(rangeFromPreset('mes_anterior', today), { from: '2026-11-01', to: '2026-11-30', preset: 'mes_anterior' });
  assert.deepEqual(rangeFromPreset('trimestre', today), { from: '2026-10-01', to: today, preset: 'trimestre' });
  assert.deepEqual(rangeFromPreset('anio', today), { from: '2026-01-01', to: today, preset: 'anio' });
  assert.deepEqual(rangeFromPreset('mes_anterior', '2026-01-15'), { from: '2025-12-01', to: '2025-12-31', preset: 'mes_anterior' });
  // Personalizado: ordena las fechas; si no son válidas usa «Este mes».
  assert.deepEqual(rangeFromPreset('personalizado', today, { from: '2026-12-10', to: '2026-12-01' }),
    { from: '2026-12-01', to: '2026-12-10', preset: 'personalizado' });
  assert.equal(rangeFromPreset('personalizado', today, { from: 'x', to: '2026-12-01' }).preset, 'mes');
  // Máximo 3 años.
  const long = rangeFromPreset('personalizado', today, { from: '2010-01-01', to: today });
  assert.ok(long.from > '2023-01-01');
});

test('comparación con el período anterior', () => {
  // «Este mes» se compara con los mismos días del mes anterior.
  assert.deepEqual(comparisonRange({ from: '2026-12-01', to: '2026-12-21', preset: 'mes' }, 'anterior'),
    { from: '2026-11-01', to: '2026-11-21' });
  // 31 de marzo -> 28 de febrero.
  assert.deepEqual(comparisonRange({ from: '2026-03-01', to: '2026-03-31', preset: 'personalizado' }, 'anterior'),
    { from: '2026-02-01', to: '2026-02-28' });
  assert.deepEqual(comparisonRange({ from: '2026-03-01', to: '2026-03-30', preset: 'mes' }, 'anterior'),
    { from: '2026-02-01', to: '2026-02-28' });
  // Mes anterior completo -> el mes de antes completo.
  assert.deepEqual(comparisonRange({ from: '2026-11-01', to: '2026-11-30', preset: 'mes_anterior' }, 'anterior'),
    { from: '2026-10-01', to: '2026-10-31' });
  // Hoy -> ayer; 7 días -> los 7 anteriores.
  assert.deepEqual(comparisonRange({ from: '2026-12-01', to: '2026-12-01', preset: 'hoy' }, 'anterior'),
    { from: '2026-11-30', to: '2026-11-30' });
  assert.deepEqual(comparisonRange({ from: '2026-12-15', to: '2026-12-21', preset: '7d' }, 'anterior'),
    { from: '2026-12-08', to: '2026-12-14' });
  // Año y trimestre hasta hoy.
  assert.deepEqual(comparisonRange({ from: '2026-01-01', to: '2026-12-21', preset: 'anio' }, 'anterior'),
    { from: '2025-01-01', to: '2025-12-21' });
  assert.deepEqual(comparisonRange({ from: '2026-10-01', to: '2026-12-21', preset: 'trimestre' }, 'anterior'),
    { from: '2026-07-01', to: '2026-09-21' });
});

test('comparación con el año anterior, personalizada y sin comparación', () => {
  assert.deepEqual(comparisonRange({ from: '2028-02-01', to: '2028-02-29' }, 'anio_anterior'),
    { from: '2027-02-01', to: '2027-02-28' });
  assert.deepEqual(comparisonRange({ from: '2026-12-01', to: '2026-12-21' }, 'personalizado', { from: '2026-06-30', to: '2026-06-01' }),
    { from: '2026-06-01', to: '2026-06-30' });
  assert.equal(comparisonRange({ from: '2026-12-01', to: '2026-12-21' }, 'ninguna'), null);
});

test('agrupación y claves de los gráficos', () => {
  assert.equal(bucketFor({ from: '2026-11-01', to: '2027-01-01' }), 'dia');
  assert.equal(bucketFor({ from: '2026-01-01', to: '2026-12-31' }), 'semana');
  assert.equal(bucketFor({ from: '2025-01-01', to: '2026-12-31' }), 'mes');
  assert.deepEqual(bucketKeys({ from: '2026-12-01', to: '2026-12-03' }, 'dia'), ['2026-12-01', '2026-12-02', '2026-12-03']);
  // Semanas desde el lunes.
  assert.deepEqual(bucketKeys({ from: '2026-12-02', to: '2026-12-15' }, 'semana'), ['2026-11-30', '2026-12-07', '2026-12-14']);
  assert.deepEqual(bucketKeys({ from: '2026-10-15', to: '2026-12-21' }, 'mes'), ['2026-10-01', '2026-11-01', '2026-12-01']);
});

test('variación: porcentaje, puntos, «Nuevo» y color por sentido', () => {
  assert.deepEqual(variation(118.4, 100), { delta: 18.400000000000006, pct: 18.4, arrow: '▲', tone: 'good', text: '+18,4 %' });
  assert.equal(variation(90, 100, { direction: 'down' }).tone, 'good');
  assert.equal(variation(110, 100, { direction: 'down' }).tone, 'bad');
  assert.equal(variation(5, 0).text, 'Nuevo');
  assert.equal(variation(0, 0).text, '0 %');
  const pts = variation(84, 80, { unit: '%' });
  assert.equal(pts.text, '+4,0 pts');
  assert.equal(variation(10, 12, { unit: '%', direction: 'down' }).tone, 'good');
  assert.equal(variation(5, null), null);
  assert.equal(variation(3, 4, { direction: 'none' }).tone, 'neutral');
});

test('metas prorrateadas y semáforo', () => {
  // Meta mensual en 21 días de diciembre.
  assert.equal(goalForRange(31000, 'mes', { from: '2026-12-01', to: '2026-12-21' }), 21000);
  assert.equal(goalForRange(100, 'dia', { from: '2026-12-01', to: '2026-12-07' }), 700);
  assert.equal(goalForRange(700, 'semana', { from: '2026-12-01', to: '2026-12-14' }), 1400);
  assert.equal(goalStatus(100, 100).tone, 'good');
  assert.equal(goalStatus(95, 100).tone, 'warn');
  assert.equal(goalStatus(50, 100).tone, 'bad');
  // Menos es mejor: 5 % de merma con meta de 4 % queda en ámbar/rojo.
  assert.equal(goalStatus(4, 5, 'down').tone, 'good');
  assert.equal(goalStatus(5, 4, 'down').tone, 'bad');
  assert.equal(goalStatus(5, 0), null);
});

test('lectura de la dirección y formato de números', () => {
  const p = parseRangeQuery({ desde: '2026-12-01', hasta: '2026-12-10', comparar: 'anio_anterior' }, '2026-12-21');
  assert.deepEqual(p.range, { from: '2026-12-01', to: '2026-12-10', preset: 'personalizado' });
  assert.deepEqual(p.compare, { from: '2025-12-01', to: '2025-12-10' });
  assert.equal(p.bucket, 'dia');
  const d = parseRangeQuery({}, '2026-12-21', { preset: '7d', compare: 'ninguna' });
  assert.equal(d.range.preset, '7d');
  assert.equal(d.compare, null);
  assert.equal(formatNumber(1234.5, 2), '1.234,50');
  assert.equal(formatNumber(-1500), '−1.500');
  assert.ok(isValidDate('2028-02-29'));
  assert.ok(!isValidDate('2027-02-29'));
});
