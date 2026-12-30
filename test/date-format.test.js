import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatDmy } from '../src/dateFormat.js';

test('las fechas AAAA-MM-DD se muestran como día/mes/año', () => {
  assert.equal(formatDmy('2026-12-28'), '28/12/2026');
});

test('la fecha y hora conserva la hora sin los segundos', () => {
  assert.equal(formatDmy('2026-12-28 14:05:33'), '28/12/2026 14:05');
  assert.equal(formatDmy('2026-12-28T09:30:00Z'), '28/12/2026 09:30');
});

test('sin fecha se muestra una raya, o el texto que se pida', () => {
  assert.equal(formatDmy(null), '—');
  assert.equal(formatDmy(''), '—');
  assert.equal(formatDmy(undefined, ''), '');
});

test('un texto que ya no es AAAA-MM-DD se deja como está', () => {
  assert.equal(formatDmy('28/12/2026'), '28/12/2026');
});

test('también acepta objetos Date', () => {
  assert.equal(formatDmy(new Date(2026, 0, 5)), '05/01/2026');
});
