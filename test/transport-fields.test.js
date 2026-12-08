import test from 'node:test';
import assert from 'node:assert/strict';
import { describeDays, formatTransportCode, isLocationUrl, parseTransportForm } from '../src/transportFields.js';

const valid = (extra = {}) => ({
  id_number: '', name: 'Transportes Andinos', contact_name: 'Carlos Ruiz', contact_phone: '0991234567',
  location_url: 'https://maps.app.goo.gl/abc123', service_from: '08:00', service_to: '17:00',
  departure_days: ['lun', 'mie', 'vie'], reception_from: '08:00', reception_to: '12:00',
  departure_times: ['18:00', '14:00'], destinations: ['Quito', ' ', 'Cuenca', 'quito'],
  rate_count: '2', rates: { r0: { unit: 'Bulto', price: '2,50' }, r1: { unit: 'Kg', price: '0.35' } },
  ...extra
});

test('transport codes are TR- plus a 5-digit number', () => {
  assert.equal(formatTransportCode(7), 'TR-00007');
});

test('a complete form is normalized', () => {
  const { transport, destinations, rates, error } = parseTransportForm(valid({ insured: '1' }));
  assert.equal(error, undefined);
  assert.equal(transport.id_number, null);
  assert.equal(transport.departure_days, 'lun,mie,vie');
  assert.equal(transport.departure_times, '14:00,18:00');
  assert.equal(transport.insured, 1);
  assert.deepEqual(destinations, ['Quito', 'Cuenca']);
  assert.deepEqual(rates, [{ unit: 'Bulto', price: 2.5 }, { unit: 'Kg', price: 0.35 }]);
});

test('only the RUC or cédula is optional', () => {
  for (const [field, pattern] of [
    ['name', /nombre del transporte/], ['contact_name', /nombre de contacto/], ['contact_phone', /teléfono de contacto/],
    ['location_url', /enlace de la ubicación/], ['service_from', /Horario de atención/], ['departure_days', /al menos un día/],
    ['reception_to', /horas de recepción/], ['departure_times', /al menos una hora de salida/], ['destinations', /al menos un destino/]
  ]) {
    assert.match(parseTransportForm(valid({ [field]: '' })).error, pattern, field);
  }
  assert.equal(parseTransportForm(valid({ id_number: '1790012345001' })).transport.id_number, '1790012345001');
  assert.match(parseTransportForm(valid({ id_number: 'abc def' })).error, /RUC o cédula/);
});

test('the address must be a web link', () => {
  assert.ok(isLocationUrl('https://www.google.com/maps/place/-2.17,-79.9'));
  assert.equal(isLocationUrl('Av. 9 de Octubre'), false);
  assert.equal(isLocationUrl('javascript:alert(1)'), false);
  assert.match(parseTransportForm(valid({ location_url: 'Av. Principal 123' })).error, /enlace que empiece con https/);
});

test('hours must be in order', () => {
  assert.match(parseTransportForm(valid({ service_from: '18:00' })).error, /Horario de atención: la hora «desde»/);
  assert.match(parseTransportForm(valid({ reception_from: '13:00' })).error, /recepción «desde»/);
  assert.match(parseTransportForm(valid({ departure_times: ['25:00'] })).error, /HH:MM/);
});

test('prices need as many rows as the count, each with unit and value', () => {
  assert.match(parseTransportForm(valid({ rate_count: '3' })).error, /completa la unidad/);
  assert.match(parseTransportForm(valid({ rate_count: '0' })).error, /entre 1 y 20/);
  assert.match(parseTransportForm(valid({ rates: { r0: { unit: '', price: '2' }, r1: { unit: 'Kg', price: '1' } } })).error, /unidad de medida del cobro 1/);
  assert.match(parseTransportForm(valid({ rates: { r0: { unit: 'Bulto', price: '0' }, r1: { unit: 'Kg', price: '1' } } })).error, /cobro 1 debe ser mayor que 0/);
  assert.match(parseTransportForm(valid({ rates: { r0: { unit: 'Kg', price: '1' }, r1: { unit: 'kg', price: '2' } } })).error, /repetida/);
  assert.equal(parseTransportForm(valid({ rate_count: '1' })).rates.length, 1);
});

test('departure days are described for the list', () => {
  assert.equal(describeDays('lun,mar,mie,jue,vie,sab,dom'), 'Todos los días');
  assert.equal(describeDays('vie,lun'), 'Lunes, Viernes');
});
