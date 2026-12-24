import test from 'node:test';
import assert from 'node:assert/strict';
import { SEAL_ONLY_CUT, matchSealType, parseComposition, parsePercent, sealTypeChoices, useTypesFromAgg, useTypesText } from '../src/productComposition.js';

const allowed = { resina: ['Alta Densidad', 'Baja Densidad'], uso: ['Material Virgen', 'Material Reciclado'], sellado: ['Lateral', 'Fondo'] };

test('nothing chosen is fine (both optional)', () => {
  assert.deepEqual(parseComposition({}, allowed), { resinType: null, useTypes: [], sealingType: null });
});

test('resin type: only one, from the list (case ignored)', () => {
  assert.equal(parseComposition({ resin_type: 'alta densidad' }, allowed).resinType, 'Alta Densidad');
  assert.match(parseComposition({ resin_type: 'Lineal' }, allowed).error, /no está en la lista/);
});

test('a single use type is always 100 %', () => {
  assert.deepEqual(parseComposition({ use_type: 'Material Virgen' }, allowed).useTypes, [{ name: 'Material Virgen', percent: 100 }]);
  // El porcentaje enviado se ignora con un solo tipo.
  assert.deepEqual(parseComposition({ use_type: ['material reciclado'], use_pct: ['40'] }, allowed).useTypes, [{ name: 'Material Reciclado', percent: 100 }]);
});

test('two use types need percentages that add up to 100', () => {
  const r = parseComposition({ use_type: ['Material Virgen', 'Material Reciclado'], use_pct: ['70', '30'] }, allowed);
  assert.deepEqual(r.useTypes, [{ name: 'Material Virgen', percent: 70 }, { name: 'Material Reciclado', percent: 30 }]);
  assert.deepEqual(parseComposition({ use_type: ['Material Virgen', 'Material Reciclado'], use_pct: ['33,5', '66.5'] }, allowed).useTypes.map((u) => u.percent), [33.5, 66.5]);
  assert.match(parseComposition({ use_type: ['Material Virgen', 'Material Reciclado'], use_pct: ['60', '30'] }, allowed).error, /suman 90/);
  assert.match(parseComposition({ use_type: ['Material Virgen', 'Material Reciclado'], use_pct: ['60', ''] }, allowed).error, /porcentaje de uso de «Material Reciclado»/);
  assert.ok(parseComposition({ use_type: ['Material Virgen', 'Material Reciclado'], use_pct: ['100', '0'] }, allowed).error);
});

test('unknown or repeated use types are rejected', () => {
  assert.match(parseComposition({ use_type: 'Reprocesado' }, allowed).error, /no está en la lista/);
  assert.match(parseComposition({ use_type: ['Material Virgen', 'material virgen'], use_pct: ['50', '50'] }, allowed).error, /repetido/);
});

test('percent parsing, text and aggregated column', () => {
  assert.equal(parsePercent('12.345'), null);
  assert.equal(parsePercent('abc'), null);
  assert.equal(parsePercent('12,5'), 12.5);
  assert.equal(useTypesText([{ name: 'Material Virgen', percent: 70 }, { name: 'Material Reciclado', percent: 30.5 }]), 'Material Virgen 70 % · Material Reciclado 30,5 %');
  assert.deepEqual(useTypesFromAgg('Material Virgen:70|Material Reciclado:30'), [{ name: 'Material Virgen', percent: 70 }, { name: 'Material Reciclado', percent: 30 }]);
  assert.deepEqual(useTypesFromAgg(null), []);
});

test('finished product: resin type and use type are required', () => {
  const required = { required: true };
  assert.equal(parseComposition({ use_type: 'Material Virgen' }, allowed, required).error, 'Selecciona el tipo de resina.');
  assert.equal(parseComposition({ resin_type: 'Alta Densidad' }, allowed, required).error, 'Selecciona el tipo de uso.');
  assert.equal(parseComposition({ resin_type: 'Baja Densidad', use_type: 'Material Virgen' }, allowed, required).error, 'Selecciona el tipo de sellado.');
  assert.deepEqual(parseComposition({ resin_type: 'Baja Densidad', use_type: 'Material Virgen', sealing_type: 'Fondo' }, allowed, required),
    { resinType: 'Baja Densidad', useTypes: [{ name: 'Material Virgen', percent: 100 }], sealingType: 'Fondo' });
});

test('tipo de sellado: uno solo y de la lista', () => {
  assert.equal(parseComposition({ sealing_type: ' lateral ' }, allowed).sealingType, 'Lateral');
  assert.match(parseComposition({ sealing_type: 'Superior' }, allowed).error, /tipo de sellado «Superior» no está en la lista/);
  // Si llegan varios, no coincide con ninguna opción: se rechaza en lugar de elegir uno.
  assert.ok(parseComposition({ sealing_type: ['Lateral', 'Fondo'] }, allowed).error);
});

test('orden de Sellado: las opciones del producto, más «Solo corte» y las que ya se usan', async () => {
  const executor = { prepare: () => ({ all: async () => [{ name: 'Lateral' }, { name: 'Fondo' }] }) };
  assert.deepEqual(await sealTypeChoices(executor), ['Lateral', 'Fondo', SEAL_ONLY_CUT]);
  assert.deepEqual(await sealTypeChoices(executor, 'fondo', 'Superior', null), ['Lateral', 'Fondo', SEAL_ONLY_CUT, 'Superior']);
  const choices = ['Lateral', 'Fondo', 'Solo corte'];
  assert.equal(matchSealType(choices, 'solo corte'), 'Solo corte');
  assert.equal(matchSealType(choices, 'lateral'), 'Lateral');
  assert.equal(matchSealType(choices, 'Superior'), null);
  assert.equal(matchSealType(choices, ''), null);
});
