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

// Medidas de la funda del pedido: ancho × largo × espesor y solo los fuelles que tiene.
export function fundaMeasures(item) {
  const fuelle = productionFuelleMeasures(item);
  const fuelles = [['FL', 'Fuelle lateral', fuelle.lateral], ['FS', 'Fuelle superior', fuelle.superior], ['FF', 'Fuelle de fondo', fuelle.fondo]]
    .filter(([, , value]) => Number(value) > 0)
    .map(([code, name, value]) => ({ code, name, value: Number(value) }));
  return { width: item.width ?? null, length: item.length ?? null, thickness: item.thickness ?? null, fuelles };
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
// Los fuelles en 0 (o sin dato) no se muestran: «60 + FL 12 × 0.05» o «60 × 0.05».
export function rollMeasureLabel({ width, lateral, fondo, superior, thickness }) {
  const empty = (value) => value === null || value === undefined || value === '';
  const show = (value) => (empty(value) ? '—' : Number(value));
  const fuelles = [['FL', lateral], ['FF', fondo], ['FS', superior]]
    .filter(([, value]) => !empty(value) && Number(value) !== 0)
    .map(([label, value]) => ` + ${label} ${Number(value)}`)
    .join('');
  return `${show(width)}${fuelles} × ${show(thickness)}`;
}

// Datos técnicos que se ven al abrir una orden en las listas del celular: [{ label, value }].
// recipe: líneas de la receta de Extrusión ({ label, percentage }).
export function orderListDetails(order, recipe = []) {
  const missing = 'Sin definir';
  const has = (value) => value !== null && value !== undefined && value !== '';
  const number = (value) => (has(value) ? Number(value).toLocaleString('es-EC') : missing);
  const funda = fundaMeasures(order);
  let measure = [funda.width, funda.length, funda.thickness].some(has)
    ? [[funda.width, funda.length, funda.thickness].map((v) => (has(v) ? v : '—')).join(' × '), ...funda.fuelles.map((f) => `${f.code} ${f.value}`)].join(' · ')
    : missing;
  // El sellado manual no viene de un pedido: solo tiene las medidas del rollo.
  if (order.is_manual) {
    measure = [has(order.manual_roll_width) && `Ancho ${order.manual_roll_width}`, has(order.manual_thickness) && `Espesor ${order.manual_thickness}`]
      .filter(Boolean).join(' · ') || missing;
  }
  const details = [{ label: 'Medida de la funda', value: measure }];
  if (order.process === 'extrusion') {
    details.push(
      { label: 'Tipo de resina', value: recipe.map((line) => `${line.label} ${line.percentage} %`).join(' · ') || missing },
      { label: 'Ancho del rollo', value: Number(order.roll_width) > 0 ? number(order.roll_width) : missing },
      { label: 'Aditivos', value: (order.additives || []).join(', ') || 'Sin aditivos' }
    );
  } else if (order.process === 'impresion') {
    details.push(
      { label: 'Referencia de impresión', value: order.printing_reference || order.art_reference || missing },
      { label: 'Código de arte', value: order.art_code || missing }
    );
  } else if (order.process === 'sellado') {
    const manual = Boolean(order.is_manual);
    details.push(
      { label: 'Cantidad (millares)', value: number(manual ? order.manual_quantity : order.quantity) },
      { label: 'Tipo de sello', value: order.seal_type || missing },
      { label: 'Fundas por bulto', value: number(manual ? order.manual_qty_per_bundle : order.qty_per_bundle) },
      { label: 'Fundas por paquete', value: number(manual ? order.manual_qty_per_package : order.qty_per_package) }
    );
  }
  return details;
}
