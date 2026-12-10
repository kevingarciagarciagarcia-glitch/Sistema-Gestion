import test from 'node:test';
import assert from 'node:assert/strict';
import { MACHINE_TYPES, capacitySummary, machineCode, parseMachineForm, specSections } from '../src/production/machineSpecs.js';

const extrusora = (specs = {}) => ({
  type: 'extrusora', name: '  Ruian   55 ',
  specs: { output: { min: '20', max: '80' }, ancho_pelicula: { min: '10', max: '60' }, espesor: { min: '12', max: '100' }, ...specs }
});

test('five machine types with prefixes and a required capacity section', () => {
  assert.deepEqual(MACHINE_TYPES.map((t) => t.prefix), ['EXT', 'SEL', 'IMP', 'TRO', 'SLI']);
  MACHINE_TYPES.forEach((t) => assert.equal(t.sections[0].title, 'Capacidad y dimensiones'));
  MACHINE_TYPES.forEach((t) => assert.equal(t.sections.length, 6));
});

test('machine code is numbered by type', () => {
  assert.equal(machineCode('extrusora', 1), 'EXT-01');
  assert.equal(machineCode('sliter', 12), 'SLI-12');
});

test('only section 1 is required', () => {
  const { machine, error } = parseMachineForm(extrusora());
  assert.equal(error, undefined);
  assert.equal(machine.name, 'Ruian 55');
  assert.deepEqual(machine.specs, { output: { min: 20, max: 80 }, ancho_pelicula: { min: 10, max: 60 }, espesor: { min: 12, max: 100 } });

  assert.match(parseMachineForm(extrusora({ output: { min: '', max: '' } })).error, /Completa «Output»/);
  assert.match(parseMachineForm(extrusora({ output: { min: '20', max: '' } })).error, /mínimo y el máximo/);
  assert.match(parseMachineForm(extrusora({ output: { min: '90', max: '80' } })).error, /mínimo no puede ser mayor/);
  assert.match(parseMachineForm(extrusora({ output: { min: 'abc', max: '80' } })).error, /números válidos/);
  assert.match(parseMachineForm({ type: 'otra' }).error, /tipo de máquina/);
});

test('optional fields are validated and kept only when filled', () => {
  const { machine } = parseMachineForm(extrusora({
    resinas: ['PEAD (Alta densidad)', 'Inventada'], cabezal: 'Rotativo', tratador_corona: true, chiller: false,
    diametro_tornillo: '55', relacion_ld: ' 30:1 ', anillo_aire: ''
  }));
  assert.deepEqual(machine.specs.resinas, ['PEAD (Alta densidad)']);
  assert.equal(machine.specs.cabezal, 'Rotativo');
  assert.equal(machine.specs.tratador_corona, true);
  assert.equal('chiller' in machine.specs, false);
  assert.equal(machine.specs.diametro_tornillo, 55);
  assert.equal(machine.specs.relacion_ld, '30:1');
  assert.equal('anillo_aire' in machine.specs, false);
  assert.match(parseMachineForm(extrusora({ cabezal: 'Volador' })).error, /opción no válida/);
});

test('troquel area is largo × ancho', () => {
  const body = { type: 'troquel', specs: { fuerza_corte: '30', area_util: { largo: '60', ancho: '40' }, velocidad: '20', carrera: '150' } };
  const { machine } = parseMachineForm(body);
  assert.deepEqual(machine.specs.area_util, { largo: 60, ancho: 40 });
  assert.match(parseMachineForm({ ...body, specs: { ...body.specs, area_util: { largo: '60' } } }).error, /largo y el ancho/);
  assert.deepEqual(capacitySummary('troquel', machine.specs).map((c) => c.value), ['30 ton', '60 × 40 cm', '20 golpes/min', '150 mm']);
});

test('label summary and full detail', () => {
  const { machine } = parseMachineForm(extrusora({ tratador_corona: true }));
  assert.deepEqual(capacitySummary('extrusora', machine.specs), [
    { label: 'Output', value: '20 – 80 kg/h' },
    { label: 'Ancho de película', value: '10 – 60 cm' },
    { label: 'Calibre / espesor', value: '12 – 100 micras' }
  ]);
  const sections = specSections('extrusora', machine.specs);
  assert.equal(sections.length, 6);
  assert.deepEqual(sections[4].items, [{ label: 'Tratador corona', value: 'Sí' }]);
  assert.deepEqual(sections[1].items, []);
});
