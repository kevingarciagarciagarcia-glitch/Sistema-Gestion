import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { parseInvoiceForm, MAX_ITEMS } from '../src/einvoice/invoiceForm.js';
import { renderRide, rideTotals } from '../src/einvoice/ridePdf.js';
import { code128CSymbols } from '../src/production/records.js';
import { sampleInvoice } from './helpers/einvoice.js';

// Estos módulos importan la base. Se apunta a un puerto cerrado para no tocar nunca una base real.
process.env.DATABASE_URL = 'postgresql://nadie:nada@127.0.0.1:1/ninguna';
const database = await import('../src/db/index.js');
database.ready.catch(() => {});
const { encrypt, decrypt, encryptionKey } = await import('../src/einvoice/certificateStore.js');
const { localDateTime, retryDelay, voidCheck, voidDeadline } = await import('../src/einvoice/invoiceStore.js');
test.after(() => database.pool.end());

const line = (extra = {}) => ({ main_code: 'A1', description: 'Funda', quantity: '10', unit_price: '1', discount_pct: '0', rate_code: '4', ...extra });
const form = (extra = {}) => ({
  emission_point_id: '1', buyer_id_type: '04', buyer_id: '1790016919001', buyer_name: 'Cliente', buyer_email: 'a@b.ec; c@d.ec',
  items: [line()], payments: [{ method: '20', amount: '', term: '30' }], info: [{ name: 'Nota', value: 'ok' }, { name: '', value: '' }], ...extra
});

test('formulario: calcula los totales y asigna el total al único pago', () => {
  const r = parseInvoiceForm(form());
  assert.equal(r.error, undefined);
  assert.equal(r.totals.total, 1150);
  assert.deepEqual(r.payments, [{ method: '20', amount: 1150, term: 30, time_unit: 'dias' }]);
  assert.equal(r.header.buyer_email, 'a@b.ec, c@d.ec');
  assert.deepEqual(r.info, [{ name: 'Nota', value: 'ok' }]);
});

test('formulario: rechaza datos que el SRI devolvería', () => {
  const bad = [
    [{ emission_point_id: '' }, /punto de emisión/], [{ buyer_name: '' }, /razón social/], [{ buyer_email: 'malo' }, /correo/],
    [{ remission_guide: '1-1-1' }, /guía/], [{ items: [] }, /al menos un producto/], [{ items: [line({ quantity: '0' })] }, /cantidad/],
    [{ items: [line({ quantity: '-1' })] }, /cantidad/], [{ items: [line({ discount_pct: '101' })] }, /descuento/], [{ items: [line({ rate_code: '99' })] }, /tarifa/],
    [{ items: Array.from({ length: MAX_ITEMS + 1 }, () => line()) }, /hasta/], [{ payments: [] }, /forma de pago/],
    [{ payments: [{ method: '20', amount: '5' }, { method: '01', amount: '5' }] }, /suman/]
  ];
  for (const [extra, message] of bad) assert.match(parseInvoiceForm(form(extra)).error || '', message);
  assert.equal(parseInvoiceForm(form({ payments: [{ method: '20', amount: '10' }, { method: '01', amount: '1.50' }] })).error, undefined);
});

test('código de barras tipo C: pares, último dígito impar y suma de control', () => {
  assert.deepEqual(code128CSymbols('1234'), [105, 12, 34, (105 + 12 + 68) % 103, 106]);
  assert.deepEqual(code128CSymbols('123'), [105, 12, 100, 19, (105 + 12 + 200 + 57) % 103, 106]);
  assert.throws(() => code128CSymbols('12A4'));
});

test('certificado: se cifra y no se abre con otra clave, otra etiqueta ni datos alterados', () => {
  const key = crypto.randomBytes(32);
  const secret = encrypt(Buffer.from('p12'), 'p12', key);
  assert.equal(decrypt(secret, 'p12', key).toString(), 'p12');
  assert.ok(!secret.includes('p12'));
  assert.throws(() => decrypt(secret, 'p12', crypto.randomBytes(32)), /EINVOICE_KEY/);
  assert.throws(() => decrypt(secret, 'password', key));
  const altered = Buffer.from(secret);
  altered[altered.length - 1] ^= 1;
  assert.throws(() => decrypt(altered, 'p12', key));
  assert.throws(() => encryptionKey({}), /Falta/);
  assert.throws(() => encryptionKey({ EINVOICE_KEY: 'corta' }), /32 bytes/);
});

test('anulación: plazo hasta el 7 del mes siguiente y facturas que no se anulan', () => {
  assert.equal(voidDeadline('2026-12-17'), '2027-01-07');
  assert.equal(voidDeadline('2026-08-31'), '2026-09-07');
  assert.ok(voidCheck({ status: 'firmada', buyer_id_type: '04' }).error);
  assert.ok(voidCheck({ status: 'autorizada', buyer_id_type: '07' }).error);
  assert.deepEqual(voidCheck({ status: 'autorizada', buyer_id_type: '04' }), {});
});

test('fechas del SRI en hora de Ecuador y espera entre reintentos', () => {
  assert.equal(localDateTime('2026-12-17T13:42:47-05:00'), '2026-12-17 13:42:47');
  assert.equal(localDateTime('2026-12-18T02:00:00Z'), '2026-12-17 21:00:00');
  assert.equal(localDateTime('2026-12-17T13:42:47.123'), '2026-12-17 13:42:47');
  assert.equal(localDateTime('17/12/2026 13:42:47'), '2026-12-17 13:42:47');
  assert.equal(retryDelay(0), 10);
  assert.equal(retryDelay(500), 1800);
});

test('RIDE: totales por tarifa', () => {
  const totals = Object.fromEntries(rideTotals(sampleInvoice()));
  assert.equal(totals['SUBTOTAL 0 %'], 2000);
  assert.equal(totals['SUBTOTAL 15 %'] + totals['SUBTOTAL 0 %'], totals['SUBTOTAL SIN IMPUESTOS']);
});
