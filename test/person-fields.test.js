import test from 'node:test';
import assert from 'node:assert/strict';
import { CITIES_BY_PROVINCE, PROVINCES } from '../src/ecuadorCities.js';
import { MAX_PHONES, firstPhone, parsePersonForm, splitPhones } from '../src/personFields.js';

const general = {
  type: 'natural', cedula: '0912345678', name: 'Ana Pérez', commercial_name: '',
  phone: '0999999999', email: 'ana@example.com', province: 'Guayas', city: 'Guayaquil', address: 'Av. 9 de Octubre 100'
};
const client = {
  payment_days: '', credit_amount: '', client_category: 'Mayorista', seller_id: '3', invoice_cutoff_day: '25',
  delivery_contact: 'Luis', delivery_phone: '0988888888', delivery_days: ['lun', 'vie'],
  delivery_time_from: '08:00', delivery_time_to: '12:30', delivery_address: 'Bodega norte'
};

test('Ecuador has 24 provinces and 221 cantons', () => {
  assert.equal(PROVINCES.length, 24);
  assert.equal(Object.values(CITIES_BY_PROVINCE).flat().length, 221);
});

test('general fields are required for every person', () => {
  const ok = parsePersonForm(general, { isClient: false });
  assert.equal(ok.error, undefined);
  assert.equal(ok.client, null);
  assert.match(parsePersonForm({ ...general, phone: '' }, { isClient: false }).error, /teléfono/);
  assert.match(parsePersonForm({ ...general, email: 'no-es-correo' }, { isClient: false }).error, /correo/);
  assert.match(parsePersonForm({ ...general, address: '' }, { isClient: false }).error, /dirección matriz/);
  assert.match(parsePersonForm({ ...general, city: 'Quito' }, { isClient: false }).error, /ciudad de la provincia/);
});

test('commercial name defaults to the name', () => {
  assert.equal(parsePersonForm(general, { isClient: false }).general.commercial_name, 'Ana Pérez');
  assert.equal(parsePersonForm({ ...general, commercial_name: 'Plásticos Ana' }, { isClient: false }).general.commercial_name, 'Plásticos Ana');
});

test('foreigners need a passport and keep no cedula or RUC', () => {
  const body = { ...general, type: 'extranjero', passport: 'P1234567', cedula: '999', ruc: '888' };
  const parsed = parsePersonForm(body, { isClient: false });
  assert.equal(parsed.general.passport, 'P1234567');
  assert.equal(parsed.general.cedula, null);
  assert.equal(parsed.general.ruc, null);
  assert.match(parsePersonForm({ ...body, passport: '' }, { isClient: false }).error, /pasaporte/);
});

test('client data: defaults to 0 days and 0 credit, and validates every field', () => {
  const parsed = parsePersonForm({ ...general, ...client }, { isClient: true, sellerIds: [3] });
  assert.equal(parsed.error, undefined);
  assert.equal(parsed.client.payment_days, 0);
  assert.equal(parsed.client.credit_amount, 0);
  assert.equal(parsed.client.delivery_days, 'lun,vie');
  assert.deepEqual(parsed.branches, []);
  assert.match(parsePersonForm({ ...general, ...client, seller_id: '9' }, { isClient: true, sellerIds: [3] }).error, /vendedor/);
  assert.match(parsePersonForm({ ...general, ...client, invoice_cutoff_day: '32' }, { isClient: true, sellerIds: [3] }).error, /entre 1 y 31/);
  assert.match(parsePersonForm({ ...general, ...client, delivery_days: [] }, { isClient: true, sellerIds: [3] }).error, /día de entrega/);
  assert.match(parsePersonForm({ ...general, ...client, delivery_time_to: '07:00' }, { isClient: true, sellerIds: [3] }).error, /anterior/);
  assert.match(parsePersonForm({ ...general, ...client, credit_amount: '-5' }, { isClient: true, sellerIds: [3] }).error, /crédito/);
});

test('branches: each one needs address, manager and phone', () => {
  const base = { ...general, ...client, has_branches: '1', branch_count: '2' };
  const branches = [
    { address: 'Sucursal Centro', manager_name: 'Eva', manager_phone: '0977' },
    { address: 'Sucursal Sur', manager_name: 'Raúl', manager_phone: '0966' }
  ];
  const parsed = parsePersonForm({ ...base, branches }, { isClient: true, sellerIds: [3] });
  assert.equal(parsed.branches.length, 2);
  assert.equal(parsed.client.has_branches, 1);
  assert.match(parsePersonForm({ ...base, branches: [branches[0], { ...branches[1], manager_phone: '' }] }, { isClient: true, sellerIds: [3] }).error, /Sucursal 2/);
  assert.match(parsePersonForm({ ...base, branches: [branches[0]] }, { isClient: true, sellerIds: [3] }).error, /cada sucursal/);
  assert.match(parsePersonForm({ ...base, branch_count: '0', branches }, { isClient: true, sellerIds: [3] }).error, /cantidad/);
});

test('a person can have several emails', () => {
  const several = parsePersonForm({ ...general, email: undefined, emails: ['ana@example.com', ' ventas@example.com ', '', 'ANA@example.com'] }, { isClient: false });
  assert.equal(several.error, undefined);
  assert.equal(several.general.email, 'ana@example.com, ventas@example.com');
  assert.equal(parsePersonForm({ ...general, email: 'a@x.com; b@y.com' }, { isClient: false }).general.email, 'a@x.com, b@y.com');
  assert.match(parsePersonForm({ ...general, email: undefined, emails: ['', ''] }, { isClient: false }).error, /correo es obligatorio/);
  assert.match(parsePersonForm({ ...general, email: undefined, emails: ['ana@example.com', 'malo'] }, { isClient: false }).error, /«malo» no es válido/);
});

test('splitPhones: varios teléfonos sin repetir; los espacios no separan', () => {
  assert.deepEqual(splitPhones(['0991234567', ' 02 234 5678 ', '', '099-123-4567']), ['0991234567', '02 234 5678']);
  assert.deepEqual(splitPhones('0991234567, 0987654321; 042 111 222 / 0991234567'), ['0991234567', '0987654321', '042 111 222']);
  assert.equal(firstPhone('0987654321, 0991234567'), '0987654321');
  assert.equal(firstPhone(''), '');
});

test('parsePersonForm guarda varios teléfonos juntos y limita la cantidad', () => {
  const parsed = parsePersonForm({ ...general, phone: undefined, phones: ['0991234567', '022345678'] }, { isClient: false });
  assert.equal(parsed.general.phone, '0991234567, 022345678');
  assert.match(parsePersonForm({ ...general, phone: undefined, phones: ['', ' '] }, { isClient: false }).error, /teléfono/);
  const many = Array.from({ length: MAX_PHONES + 1 }, (_, i) => `09900000${String(i).padStart(2, '0')}`);
  assert.match(parsePersonForm({ ...general, phones: many }, { isClient: false }).error, /hasta/);
});
