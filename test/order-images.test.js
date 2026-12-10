import test from 'node:test';
import assert from 'node:assert/strict';
import { MAX_IMAGE_BYTES, detectImageType, imageIdOrNull, parseImageUpload } from '../src/orderImages.js';

const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(16)]);
const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(16)]);
const webp = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP'), Buffer.alloc(8)]);
const gif = Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(10)]);

test('image type comes from the file content', () => {
  assert.equal(detectImageType(png), 'image/png');
  assert.equal(detectImageType(jpg), 'image/jpeg');
  assert.equal(detectImageType(webp), 'image/webp');
  assert.equal(detectImageType(gif), 'image/gif');
  assert.equal(detectImageType(Buffer.from('%PDF-1.4 hola mundo')), null);
  assert.equal(detectImageType(Buffer.from('<svg></svg>xxxxxx')), null);
  assert.equal(detectImageType(null), null);
});

test('upload validation', () => {
  assert.match(parseImageUpload(null).error, /Selecciona una imagen/);
  assert.match(parseImageUpload({ buffer: png, size: MAX_IMAGE_BYTES + 1 }).error, /supera el máximo de 5 MB/);
  assert.match(parseImageUpload({ buffer: Buffer.from('no es imagen, solo texto'), size: 24, originalname: 'x.png' }).error, /debe ser una imagen/);
  const { image } = parseImageUpload({ buffer: png, size: png.length, originalname: 'logo "cliente".png', mimetype: 'text/html' });
  assert.equal(image.mime, 'image/png');
  assert.equal(image.filename, 'logo _cliente_.png');
});

test('image id of an order line', () => {
  assert.equal(imageIdOrNull('12'), 12);
  assert.equal(imageIdOrNull(''), null);
  assert.equal(imageIdOrNull('abc'), null);
  assert.equal(imageIdOrNull('-3'), null);
  assert.equal(imageIdOrNull('1.5'), null);
});
