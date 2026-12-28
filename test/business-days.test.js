import test from 'node:test';
import assert from 'node:assert/strict';
import { addBusinessDays } from '../src/orderDetails.js';

test('delivery dates skip Saturdays and Sundays', () => {
  assert.equal(addBusinessDays('2026-12-28', 1), '2026-12-29'); // lunes → martes
  assert.equal(addBusinessDays('2026-12-25', 1), '2026-12-28'); // viernes → lunes
  assert.equal(addBusinessDays('2026-12-26', 1), '2026-12-28'); // sábado → lunes
  assert.equal(addBusinessDays('2026-12-28', 5), '2027-01-04'); // una semana hábil
  assert.equal(addBusinessDays('2026-12-28', 15), '2027-01-18');
});

test('zero days is the same day, or the next Monday on a weekend', () => {
  assert.equal(addBusinessDays('2026-12-29', 0), '2026-12-29');
  assert.equal(addBusinessDays('2026-12-27', 0), '2026-12-28');
});

test('invalid dates or days give no date', () => {
  assert.equal(addBusinessDays('', 3), null);
  assert.equal(addBusinessDays('2026-12-28', -1), null);
  assert.equal(addBusinessDays('2026-12-28', 1.5), null);
});
