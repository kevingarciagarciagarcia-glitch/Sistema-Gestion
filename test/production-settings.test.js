import test from 'node:test';
import assert from 'node:assert/strict';
import { CODE_PROCESSES, formatOrderCode, parseCodeSettings } from '../src/production/settings.js';

const current = {
  extrusion_prefix: 'OE-', extrusion_start: 1, sellado_prefix: 'OS-', sellado_start: 1,
  impresion_prefix: 'OI-', impresion_start: 1, troquelado_prefix: 'OT-', troquelado_start: 1,
  sliter_prefix: 'OSL-', sliter_start: 1, arte_prefix: 'ART-', arte_start: 1
};
const lastUsed = { extrusion: 12, sellado: 3, impresion: 0, troquelado: 0, sliter: 0, arte: 4 };
const body = (extra = {}) => ({ ...current, ...extra });

test('order codes are prefix plus a 5-digit number', () => {
  assert.equal(formatOrderCode('OE-', 7), 'OE-00007');
  assert.equal(formatOrderCode('EXT-', 1500), 'EXT-01500');
  assert.equal(formatOrderCode('S', 123456), 'S123456');
});

test('the five processes and the print arts are configurable', () => {
  assert.deepEqual(CODE_PROCESSES.map((p) => p.key), ['extrusion', 'sellado', 'impresion', 'troquelado', 'sliter', 'arte']);
});

test('unchanged start numbers are accepted even below the last used number', () => {
  const parsed = parseCodeSettings(body(), current, lastUsed);
  assert.equal(parsed.error, undefined);
  assert.equal(parsed.values.extrusion.startChanged, false);
});

test('a new start number must be greater than the last used number', () => {
  assert.match(parseCodeSettings(body({ extrusion_start: '12' }), current, lastUsed).error, /mayor que el último número ya usado \(12\)/);
  const ok = parseCodeSettings(body({ extrusion_start: '1500', extrusion_prefix: 'EXT-' }), current, lastUsed);
  assert.deepEqual(ok.values.extrusion, { prefix: 'EXT-', start: 1500, startChanged: true });
});

test('prefix and start number are validated', () => {
  assert.match(parseCodeSettings(body({ sellado_prefix: '' }), current, lastUsed).error, /Sellado: el prefijo/);
  assert.match(parseCodeSettings(body({ sliter_prefix: 'MUY-LARGO-123' }), current, lastUsed).error, /Sliter: el prefijo/);
  assert.match(parseCodeSettings(body({ troquelado_start: '0' }), current, lastUsed).error, /Troquelado: el número inicial/);
  assert.match(parseCodeSettings(body({ impresion_start: '2.5' }), current, lastUsed).error, /Impresión: el número inicial/);
});
