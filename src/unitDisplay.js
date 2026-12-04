import db from './db/index.js';

// Producto Terminado se maneja en Millar y además se muestra su equivalente en Kg.
// El factor sale de la conversión del producto a Kilogramo (normalmente la línea 1):
//   1 Millar = ((ancho + 2 * fuelle lateral) * (largo + fuelle superior + fuelle fondo) * espesor) / 33 Kg
export const KG_UNIT_NAME = 'Kilogramo';
export const MILLAR_UNIT_NAME = 'Millar';
export const DUAL_UNIT_LABEL = 'Millar / Kg';

// Medidas de fuelle según el tipo guardado en el producto (sin fuelle = 0).
export function fuelleMeasures(product) {
  const m1 = Number(product.fuelle_measure_1) || 0;
  const m2 = Number(product.fuelle_measure_2) || 0;
  const res = { lateral: 0, superior: 0, fondo: 0 };
  if (!product.has_fuelle) return res;
  if (product.fuelle_type === 'lateral') res.lateral = m1;
  else if (product.fuelle_type === 'fondo') res.fondo = m1;
  else if (product.fuelle_type === 'superior_fondo') { res.superior = m1; res.fondo = m2; }
  return res;
}

export function kgPerMillarFormula(product) {
  const w = Number(product.width);
  const l = Number(product.length);
  const t = Number(product.thickness);
  if (!(w > 0 && l > 0 && t > 0)) return null;
  const f = fuelleMeasures(product);
  return Math.round((((w + 2 * f.lateral) * (l + f.superior + f.fondo) * t) / 33) * 10000) / 10000;
}

function round2(n) {
  return Math.round(Number(n) * 100) / 100;
}

// Devuelve { [productId]: kg por Millar } para los productos con unidad base Millar
// que tienen una conversión a Kilogramo. Si hay varias, se usa la primera línea.
export async function getKgFactorMap(executor = db) {
  const rows = await executor.prepare(`
    SELECT DISTINCT ON (cv.product_id) cv.product_id, cv.target_quantity / cv.base_quantity AS kg
    FROM product_unit_conversions cv
    JOIN units tu ON tu.id = cv.target_unit_id
    JOIN products p ON p.id = cv.product_id
    JOIN units bu ON bu.id = p.unit_id
    WHERE tu.name = ? AND bu.name = ?
    ORDER BY cv.product_id, cv.id
  `).all(KG_UNIT_NAME, MILLAR_UNIT_NAME);
  const map = {};
  rows.forEach((r) => { map[r.product_id] = Number(r.kg); });
  return map;
}

// Texto "cant. millar / cant. kg". Sin factor muestra solo la cantidad.
export function formatDual(quantity, kgFactor) {
  if (quantity === null || quantity === undefined || quantity === '') return '—';
  const qty = round2(quantity);
  if (!kgFactor) return String(qty);
  return `${qty} / ${round2(Number(quantity) * kgFactor)}`;
}

// Agrega a cada fila `<campo>_display` y `unit_display` cuando el producto tiene factor a Kg.
export function applyDualUnits(rows, kgFactors, fields, idField = 'id') {
  rows.forEach((row) => {
    const factor = kgFactors[row[idField]] || null;
    row.kg_factor = factor;
    row.unit_display = factor ? DUAL_UNIT_LABEL : (row.unit_name || '—');
    fields.forEach((f) => { row[`${f}_display`] = formatDual(row[f], factor); });
  });
  return rows;
}

// Crea la conversión 1 Millar = fórmula Kg como primera línea, conservando las demás.
export async function setKgConversionAsFirstLine(executor, productId, product) {
  const kg = kgPerMillarFormula(product);
  if (!kg) return false;
  const kgUnit = await executor.prepare('SELECT id FROM units WHERE name = ?').get(KG_UNIT_NAME);
  if (!kgUnit) return false;

  const others = await executor.prepare(`
    SELECT base_quantity, target_unit_id, target_quantity FROM product_unit_conversions
    WHERE product_id = ? AND target_unit_id <> ? ORDER BY id
  `).all(productId, kgUnit.id);

  await executor.prepare('DELETE FROM product_unit_conversions WHERE product_id = ?').run(productId);
  await executor.prepare(`
    INSERT INTO product_unit_conversions (product_id, base_quantity, target_unit_id, target_quantity) VALUES (?, 1, ?, ?)
  `).run(productId, kgUnit.id, kg);
  for (const o of others.slice(0, 3)) {
    await executor.prepare(`
      INSERT INTO product_unit_conversions (product_id, base_quantity, target_unit_id, target_quantity) VALUES (?, ?, ?, ?)
    `).run(productId, o.base_quantity, o.target_unit_id, o.target_quantity);
  }
  return true;
}

// Kg mínimos = (((ancho + fuelle lateral * 2) * (largo + fuelle fondo + fuelle superior) * espesor) / 33) * stock mínimo
export function kgMinimo(product) {
  const f = fuelleMeasures(product);
  const w = Number(product.width) || 0;
  const l = Number(product.length) || 0;
  const t = Number(product.thickness) || 0;
  const kg = (((w + f.lateral * 2) * (l + f.fondo + f.superior) * t) / 33) * (Number(product.min_stock) || 0);
  return round2(kg);
}

// Total Kg de un ítem de pedido:
// (((ancho + (fuelle lateral * 2)) * (largo + fuelle fondo + fuelle superior) * espesor) / 33) * cantidad
export function orderItemTotalKg(item) {
  const f = fuelleMeasures(item);
  const w = Number(item.width) || 0;
  const l = Number(item.length) || 0;
  const t = Number(item.thickness) || 0;
  const kg = (((w + (f.lateral * 2)) * (l + f.fondo + f.superior) * t) / 33) * (Number(item.quantity) || 0);
  return kg ? round2(kg) : null;
}
