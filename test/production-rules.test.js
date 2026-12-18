import test from 'node:test';
import assert from 'node:assert/strict';
import {
  defaultKgToProduce,
  kgForRecipeMaterial,
  parseRecipe,
  productionDescription,
  productionFuelleMeasures,
  recipePercentageDifference,
  rollMeasureLabel
} from '../src/production/rules.js';

test('production description replaces only the first product word', () => {
  assert.equal(productionDescription('Funda Basura Negra 60x90'), 'Rollo Basura Negra 60x90');
  assert.equal(productionDescription('Rollo'), 'Rollo');
  assert.equal(productionDescription('  Lámina blanca  '), 'Rollo blanca');
});

test('production fuelle dimensions map to the order fields', () => {
  assert.deepEqual(productionFuelleMeasures({
    has_fuelle: 1, fuelle_type: 'lateral', fuelle_measure_1: 12
  }), { lateral: 12, superior: 0, fondo: 0 });
  assert.deepEqual(productionFuelleMeasures({
    has_fuelle: 1, fuelle_type: 'superior_fondo', fuelle_measure_1: 8, fuelle_measure_2: 6
  }), { lateral: 0, superior: 8, fondo: 6 });
  assert.deepEqual(productionFuelleMeasures({ has_fuelle: 0 }), { lateral: 0, superior: 0, fondo: 0 });
});

test('recipe kg and percentage difference use the production rules', () => {
  assert.equal(kgForRecipeMaterial(1050, 40), 420);
  assert.equal(recipePercentageDifference(95), 5);
  assert.equal(recipePercentageDifference(105), -5);
});

test('recipe validation requires a unique material mix totaling 100%', () => {
  const valid = parseRecipe([
    { enabled: '1', material: 'alta_virgen', percentage: '40', brand: 'A', material_code: 'AV-1' },
    { enabled: '1', material: 'lineal_virgen', percentage: '60', brand: '', material_code: '' }
  ], 1050);
  assert.deepEqual(valid.lines.map((line) => line.kg), [420, 630]);

  assert.match(parseRecipe([
    { enabled: '1', material: 'alta_virgen', percentage: '99.5' }
  ], 1050).error, /falta 0.5%/);

  assert.match(parseRecipe([
    { enabled: '1', material: 'alta_virgen', percentage: '50' },
    { enabled: '1', material: 'alta_virgen', percentage: '50' }
  ], 1050).error, /No se puede repetir/);
});

test('default kg to produce adds 5% rounded to two decimals', () => {
  assert.equal(defaultKgToProduce(1000), 1050);
  assert.equal(defaultKgToProduce(333.33), 350);
  assert.equal(defaultKgToProduce(null), 0);
});

test('roll measure is shown as width + FL + FF + FS x thickness', () => {
  assert.equal(
    rollMeasureLabel({ width: 60, lateral: 12, fondo: 0, superior: 0, thickness: 0.05 }),
    '60 + FL 12 × 0.05'
  );
  assert.equal(
    rollMeasureLabel({ width: 20, lateral: 2, fondo: 3, superior: 4, thickness: 1.2 }),
    '20 + FL 2 + FF 3 + FS 4 × 1.2'
  );
  assert.equal(rollMeasureLabel({ width: 60, lateral: 0, fondo: 0, superior: 0, thickness: 0.05 }), '60 × 0.05');
  assert.equal(rollMeasureLabel({ width: 60 }), '60 × —');
});
