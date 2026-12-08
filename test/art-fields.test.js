import test from 'node:test';
import assert from 'node:assert/strict';
import { ART_MACHINES, ART_SIDES, isPdf, machineMaxColors, parseArtForm } from '../src/production/artFields.js';

const pdf = { buffer: Buffer.from('%PDF-1.4\n...'), size: 12, originalname: 'diseno.pdf' };
const options = (extra = {}) => ({ clientIds: [5], paletteNames: ['Rojo', 'Azul'], design: pdf, ...extra });
const body = (extra = {}) => ({
  received_date: '2026-12-01', reference: 'Funda Arroz 5 kg', measure: '40x60', printed_area: '', sealing: '',
  barcode: '', sides_to_print: 'Anverso y Reverso', roller: '', clises: '', machine: '1-4 colores', plate: '',
  client_id: '5', color_count: '2', colors: { c0: { code: 'Pantone 286 C', name: '' }, c1: { code: '', name: 'rojo' } },
  ...extra
});

test('fixed lists for sides and machines', () => {
  assert.deepEqual(ART_SIDES, ['Anverso', 'Reverso', 'Anverso y Reverso']);
  assert.deepEqual(ART_MACHINES.map(machineMaxColors), [2, 4, 6, 8, 10, 12]);
});

test('a complete art is normalized; bar code and technical fields are optional', () => {
  const { art, colors, error } = parseArtForm(body(), options());
  assert.equal(error, undefined);
  assert.equal(art.barcode, null);
  assert.equal(art.printed_area, null);
  assert.equal(art.client_id, 5);
  assert.deepEqual(colors, [{ code: 'Pantone 286 C', name: null }, { code: null, name: 'Rojo' }]);
});

test('required fields', () => {
  assert.match(parseArtForm(body({ received_date: '' }), options()).error, /fecha de recepción/);
  assert.match(parseArtForm(body({ reference: ' ' }), options()).error, /referencia es obligatoria/);
  assert.match(parseArtForm(body({ client_id: '9' }), options()).error, /cliente/);
  assert.match(parseArtForm(body({ sides_to_print: 'Ambos' }), options()).error, /lados a imprimir/);
  assert.match(parseArtForm(body({ machine: '1-3 colores' }), options()).error, /máquina/);
});

test('colors: count within the machine, each with a code or a palette color', () => {
  assert.match(parseArtForm(body({ color_count: '0' }), options()).error, /entre 1 y 12/);
  assert.match(parseArtForm(body({ machine: '1-2 colores', color_count: '3' }), options()).error, /hasta 2 colores y el arte tiene 3/);
  assert.match(parseArtForm(body({ color_count: '3' }), options()).error, /completa cada color/);
  assert.match(parseArtForm(body({ colors: { c0: { code: '', name: '' }, c1: { name: 'Rojo' } } }), options()).error, /Color 1: ingresa el código/);
  assert.match(parseArtForm(body({ colors: { c0: { name: 'Fucsia' }, c1: { name: 'Rojo' } } }), options()).error, /no está en la paleta/);
  const both = parseArtForm(body({ colors: { c0: { code: 'P-485', name: 'Rojo' }, c1: { name: 'Azul' } } }), options());
  assert.deepEqual(both.colors[0], { code: 'P-485', name: 'Rojo' });
});

test('the design must be a PDF; required only when the art has none', () => {
  assert.ok(isPdf(pdf));
  assert.equal(isPdf({ buffer: Buffer.from('\x89PNG....') }), false);
  assert.match(parseArtForm(body(), options({ design: null })).error, /Adjunta el PDF/);
  assert.equal(parseArtForm(body(), options({ design: null, hasDesign: true })).error, undefined);
  assert.match(parseArtForm(body(), options({ design: { buffer: Buffer.from('hola mundo'), size: 10 } })).error, /debe ser un archivo PDF/);
});
