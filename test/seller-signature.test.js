import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSellerProfile, signatureImageType, signatureLines } from '../src/sellerSignature.js';

test('signature image type comes from the file bytes, only JPG or PNG', () => {
  assert.equal(signatureImageType(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), 'image/png');
  assert.equal(signatureImageType(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46])), 'image/jpeg');
  assert.equal(signatureImageType(Buffer.from('GIF89a\u0001\u0000')), null);
  assert.equal(signatureImageType(Buffer.from('<svg></svg>')), null);
  assert.equal(signatureImageType(null), null);
});

test('seller profile: title, phone and email are trimmed and validated', () => {
  assert.deepEqual(parseSellerProfile({ title: ' Asesora comercial ', phone: '099 123 4567', email: 'ana@empresa.ec' }).profile,
    { title: 'Asesora comercial', phone: '099 123 4567', email: 'ana@empresa.ec' });
  assert.deepEqual(parseSellerProfile({}).profile, { title: null, phone: null, email: null });
  assert.match(parseSellerProfile({ email: 'ana@' }).error, /correo/);
  assert.match(parseSellerProfile({ phone: '12-34' }).error, /teléfono/);
});

test('signature lines under the advisor line in the PDF', () => {
  assert.deepEqual(signatureLines({ name: 'Ana Pérez', title: 'Gerente de ventas', phone: '0991234567', email: 'ana@empresa.ec' }, 'Plásticos'), {
    name: 'Ana Pérez',
    details: ['Gerente de ventas · Plásticos', '0991234567 · ana@empresa.ec']
  });
  assert.deepEqual(signatureLines({ name: 'Luis' }, ''), { name: 'Luis', details: ['Asesor comercial'] });
  assert.deepEqual(signatureLines(null, 'Plásticos S.A.'), { name: 'Plásticos S.A.', details: ['Firma autorizada'] });
});
