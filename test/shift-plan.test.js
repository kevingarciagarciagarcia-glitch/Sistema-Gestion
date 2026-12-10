import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_SHIFTS, capacityLevel, currentOccurrence, distribute, estimateMinutes, filmKgPerMeter, mergeParams, parseParamsForm,
  parseShiftForm, plantToday, productionRate, queueOrderFromShifts, shiftCapacity, shiftDuration, shiftOccurrences, shiftOverlaps,
  slotShortLabel, slotWindow, worksOn
} from '../src/production/shiftPlan.js';

const [DAY_SHIFT, NIGHT_SHIFT] = DEFAULT_SHIFTS.map((s, i) => ({ ...s, id: i + 1, active: true }));

test('default shifts: 2 de 12 h, la noche cruza la medianoche', () => {
  assert.equal(shiftDuration(DAY_SHIFT), 720);
  assert.equal(shiftDuration(NIGHT_SHIFT), 720);
  assert.equal(shiftCapacity(DAY_SHIFT), 660); // 12 h − 60 min de descanso
  const w = slotWindow(NIGHT_SHIFT, '2026-12-14');
  assert.equal(w.end - w.start, 720);
  assert.equal(w.start % 1440, 19 * 60);
  assert.deepEqual(shiftOverlaps([DAY_SHIFT, NIGHT_SHIFT]), []);
});

test('turnos solo los días que trabajan (lunes a sábado por defecto)', () => {
  assert.equal(worksOn(DAY_SHIFT, '2026-12-14'), true); // lunes
  assert.equal(worksOn(DAY_SHIFT, '2026-12-13'), false); // domingo
  const occ = shiftOccurrences([DAY_SHIFT, NIGHT_SHIFT], '2026-12-12', 2); // sábado y domingo
  assert.deepEqual(occ.map((o) => `${o.date} ${o.shift_id}`), ['2026-12-12 1', '2026-12-12 2']);
});

test('turno actual en hora de planta (UTC−5), incluida la noche del día anterior', () => {
  // 2026-12-15 03:00 en Guayaquil = 08:00 UTC → turno Noche del 14.
  const now = Date.parse('2026-12-15T08:00:00Z');
  assert.equal(plantToday(now), '2026-12-15');
  const cur = currentOccurrence([DAY_SHIFT, NIGHT_SHIFT], now);
  assert.equal(cur.shift_id, 2);
  assert.equal(cur.date, '2026-12-14');
  // 10:00 local → turno Día de hoy.
  assert.equal(currentOccurrence([DAY_SHIFT, NIGHT_SHIFT], Date.parse('2026-12-15T15:00:00Z')).shift_id, 1);
});

test('aviso de solape entre turnos activos', () => {
  const late = { id: 3, name: 'Tarde', code: 'T', start_time: '15:00', end_time: '23:00', break_minutes: 0, weekdays: [1], active: true };
  const warnings = shiftOverlaps([DAY_SHIFT, NIGHT_SHIFT, late]);
  assert.equal(warnings.length, 2);
  assert.match(warnings[0], /Día.*Tarde.*lunes/);
  assert.deepEqual(shiftOverlaps([DAY_SHIFT, { ...late, active: false }]), []);
});

test('formulario de turno', () => {
  const ok = parseShiftForm({ name: ' Noche ', code: 'n', start_time: '19:00', end_time: '07:00', break_minutes: '60', weekdays: ['1', '2', '9'], color: '#6366F1', active: ['1', '0'] });
  assert.equal(ok.error, undefined);
  assert.deepEqual(ok.shift, { name: 'Noche', code: 'N', start_time: '19:00', end_time: '07:00', break_minutes: 60, weekdays: [1, 2], color: '#6366f1', active: true });
  assert.equal(parseShiftForm({ name: 'X', code: 'X', start_time: '07:00', end_time: '19:00', weekdays: '1', active: '0' }).shift.active, false);
  assert.match(parseShiftForm({ name: 'X', code: 'X', start_time: '07:00', end_time: '07:00', weekdays: '1' }).error, /iguales/);
  assert.match(parseShiftForm({ name: 'X', code: 'X', start_time: '07:00', end_time: '08:00', break_minutes: 60, weekdays: '1' }).error, /descanso/);
  assert.match(parseShiftForm({ name: 'X', code: 'X', start_time: '07:00', end_time: '08:00' }).error, /día/);
});

test('peso por metro de la película (pulgadas y milésimas, como la fórmula del Millar)', () => {
  // 1 m de manga de 10" × 1 mil ≈ el peso de un largo de 39,37" con A×L×E/33 g.
  const kgm = filmKgPerMeter({ width: 10, thickness: 1 });
  const byFormula = (10 * 39.37 * 1) / 33 / 1000;
  assert.ok(Math.abs(kgm - byFormula) / byFormula < 0.01);
  // El fuelle lateral suma 2 veces al ancho.
  assert.ok(Math.abs(filmKgPerMeter({ width: 10, lateral: 2, thickness: 1 }) / kgm - 1.4) < 1e-9);
  assert.equal(filmKgPerMeter({ width: 10 }), null);
});

test('ritmo de producción por tipo de máquina', () => {
  const params = mergeParams({});
  const ext = productionRate({ type: 'extrusora', specs: { output: { min: 80, max: 120 } } }, { process: 'extrusion' }, params);
  assert.equal(ext.unit, 'kg');
  assert.ok(Math.abs(ext.perMinute - (100 / 60) * 0.85) < 1e-9);
  assert.equal(estimateMinutes(100, ext, 30), Math.ceil(100 / ext.perMinute) + 30);

  const sel = productionRate({ type: 'selladora', specs: { velocidad: 100 } }, { process: 'sellado' }, params);
  assert.equal(sel.unit, 'millar');
  assert.equal(estimateMinutes(17, sel, 0), 200); // 17 000 fundas a 85 fundas/min

  const imp = productionRate({ type: 'impresora', specs: { velocidad: 120 } }, { process: 'impresion', width: 20, thickness: 2 }, params);
  assert.ok(imp.perMinute > 0);
  const missing = productionRate({ type: 'impresora', specs: { velocidad: 120 } }, { process: 'impresion' }, params);
  assert.match(missing.missing, /faltan datos/);
  assert.match(productionRate({ type: 'extrusora', specs: {} }, { process: 'extrusion' }, params).missing, /capacidad/);
  assert.equal(estimateMinutes(10, missing, 0), null);
});

test('parámetros: valores por defecto y validación', () => {
  const merged = mergeParams({ extrusora: { setup_minutes: 10 }, impresora: { density: 'x' } });
  assert.equal(merged.extrusora.setup_minutes, 10);
  assert.equal(merged.extrusora.efficiency, 85);
  assert.equal(merged.impresora.density, 920);
  const body = {};
  for (const [type, values] of Object.entries(mergeParams({}))) for (const [k, v] of Object.entries(values)) body[`${type}_${k}`] = String(v);
  assert.equal(parseParamsForm(body).error, undefined);
  assert.match(parseParamsForm({ ...body, extrusora_efficiency: '0' }).error, /eficiencia/);
  assert.match(parseParamsForm({ ...body, impresora_faces: '3' }).error, /caras/);
});

test('nivel de carga del turno', () => {
  assert.equal(capacityLevel(300, 660), 'ok');
  assert.equal(capacityLevel(620, 660), 'warn');
  assert.equal(capacityLevel(700, 660), 'over');
  assert.equal(capacityLevel(0, 0), 'none');
  assert.equal(capacityLevel(10, 0), 'over');
});

test('distribuir: llena en orden, divide la OP que no cabe y suma la preparación', () => {
  const slots = [{ key: 'a', free: 600 }, { key: 'b', free: 600 }];
  const { allocations, leftovers } = distribute([
    { id: 1, remaining: 500, perMinute: 1, started: false }, // 500 + 30 prep = 530 en a
    { id: 2, remaining: 300, perMinute: 1, started: false } // 70 libres en a − 30 prep = 40 en a; 260 en b
  ], slots, 30);
  assert.deepEqual(allocations, [
    { key: 'a', id: 1, qty: 500, minutes: 530 },
    { key: 'a', id: 2, qty: 40, minutes: 70 },
    { key: 'b', id: 2, qty: 260, minutes: 260 }
  ]);
  assert.deepEqual(leftovers, []);
});

test('distribuir: sin capacidad o sin rango suficiente queda «Sin turno»', () => {
  const r = distribute([
    { id: 1, remaining: 100, perMinute: null },
    { id: 2, remaining: 1000, perMinute: 1, started: true }
  ], [{ key: 'a', free: 300 }, { key: 'b', free: 0 }], 30);
  assert.deepEqual(r.allocations, [{ key: 'a', id: 2, qty: 300, minutes: 300 }]);
  assert.deepEqual(r.leftovers.map((l) => [l.id, l.qty]), [[1, 100], [2, 700]]);
  // Un hueco más pequeño que la preparación se salta.
  const s = distribute([{ id: 3, remaining: 50, perMinute: 1 }], [{ key: 'a', free: 20 }, { key: 'b', free: 200 }], 30);
  assert.deepEqual(s.allocations, [{ key: 'b', id: 3, qty: 50, minutes: 80 }]);
});

test('la cola sigue el orden de los turnos', () => {
  const queue = [10, 11, 12, 13];
  assert.deepEqual(queueOrderFromShifts(queue, { 12: [100, 1], 10: [100, 2], 13: [50, 3] }), [13, 12, 10, 11]);
  assert.deepEqual(queueOrderFromShifts(queue, {}), queue);
});

test('etiqueta corta del turno', () => {
  assert.equal(slotShortLabel('2026-12-14', 'D'), '14/12 D');
});
