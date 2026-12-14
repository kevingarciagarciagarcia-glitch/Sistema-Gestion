export const MATERIALS = [
  { key: 'alta_virgen', label: 'Alta virgen' },
  { key: 'baja_virgen', label: 'Baja virgen' },
  { key: 'lineal_virgen', label: 'Lineal virgen' },
  { key: 'metaloceno', label: 'Metaloceno' },
  { key: 'peletizado', label: 'Peletizado' },
  { key: 'chicle', label: 'Chicle' },
  { key: 'reprocesado', label: 'Reprocesado' },
  { key: 'fill1', label: 'Fill1' },
  { key: 'carbonato', label: 'Carbonato' },
  { key: 'pigmento', label: 'Pigmento' },
  { key: 'antiblock', label: 'Antiblock' }
];

export function productionDescription(product) {
  const words = String(product || '').trim().split(/\s+/).filter(Boolean);
  return ['Rollo', ...words.slice(1)].join(' ');
}

export function productionFuelleMeasures(item) {
  if (!item.has_fuelle) return { lateral: 0, superior: 0, fondo: 0 };

  if (item.fuelle_type === 'lateral') {
    return { lateral: Number(item.fuelle_measure_1) || 0, superior: 0, fondo: 0 };
  }
  if (item.fuelle_type === 'fondo') {
    return { lateral: 0, superior: 0, fondo: Number(item.fuelle_measure_1) || 0 };
  }
  if (item.fuelle_type === 'superior_fondo') {
    return {
      lateral: 0,
      superior: Number(item.fuelle_measure_1) || 0,
      fondo: Number(item.fuelle_measure_2) || 0
    };
  }
  return { lateral: 0, superior: 0, fondo: 0 };
}

export function kgForRecipeMaterial(kgToProduce, percentage) {
  return (Number(kgToProduce) * Number(percentage)) / 100;
}

// allowedKeys: claves de los materiales configurados (por defecto, la lista inicial MATERIALS).
export function parseRecipe(rawRecipe, kgToProduce, allowedKeys = null) {
  const rows = rawRecipe || [];
  const lines = [];
  const seen = new Set();
  const allowedMaterials = new Set(allowedKeys || MATERIALS.map((material) => material.key));

  for (const row of rows) {
    if (row.enabled !== '1' && row.enabled !== 'true') continue;
    const material = String(row.material || '');
    const percentage = Number(row.percentage);
    if (!allowedMaterials.has(material) || !Number.isFinite(percentage) || percentage <= 0 || percentage > 100) {
      return { error: 'Revisa los materiales y porcentajes de la receta.' };
    }
    if (seen.has(material)) return { error: 'No se puede repetir un material en la receta.' };
    if (parseProductId(row.product_id) === undefined) return { error: 'Se recibió una materia prima no válida en la receta.' };
    seen.add(material);
    lines.push({
      material,
      percentage,
      kg: kgForRecipeMaterial(kgToProduce, percentage),
      brand: String(row.brand || '').trim() || null,
      material_code: String(row.material_code || '').trim() || null,
      product_id: parseProductId(row.product_id)
    });
  }

  if (lines.length === 0) return { error: 'Selecciona al menos un material para la receta.' };
  const totalPercentage = lines.reduce((sum, line) => sum + line.percentage, 0);
  const difference = recipePercentageDifference(totalPercentage);
  if (Math.abs(totalPercentage - 100) > 0.0001) {
    const amount = Math.abs(difference);
    return {
      error: difference > 0
        ? `A la receta le falta ${amount}% para completar el 100%.`
        : `La receta supera el 100% por ${amount}%.`
    };
  }
  return { lines };
}

// Materia prima de bodega elegida para un material: id, null (sin asignar) o undefined (no válido).
function parseProductId(value) {
  if (value === undefined || value === null || value === '') return null;
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : undefined;
}

export function recipePercentageDifference(totalPercentage) {
  return Math.round((100 - Number(totalPercentage)) * 10000) / 10000;
}

export function defaultKgToProduce(totalKg) {
  return Math.round((Number(totalKg) || 0) * 1.05 * 100) / 100;
}

// La medida del rollo se muestra siempre como "ancho + FL + FF + FS × espesor".
export function rollMeasureLabel({ width, lateral, fondo, superior, thickness }) {
  const show = (value) => (value === null || value === undefined || value === '' ? '—' : Number(value));
  return `${show(width)} + FL ${show(lateral)} + FF ${show(fondo)} + FS ${show(superior)} × ${show(thickness)}`;
}
