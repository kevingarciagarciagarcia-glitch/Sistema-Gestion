// Opciones de la orden de Extrusión que se administran en Configuración de Producción:
// aditivos y materiales de la receta. Y la materia prima de bodega que se asigna a cada material:
// solo la que tiene stock disponible, y lo pedido por la receta queda reservado (bloqueado)
// mientras la orden de Extrusión no esté terminada.

export const MAX_OPTION_NAME_LENGTH = 40;
const EPS = 0.0001;
const round2 = (n) => Math.round(Number(n) * 100) / 100;

export function cleanOptionName(value) {
  const name = String(value ?? '').trim().replace(/\s+/g, ' ');
  if (!name || name.length > MAX_OPTION_NAME_LENGTH) return null;
  return name;
}

// Clave estable de un material a partir de su nombre («Alta virgen» → alta_virgen), sin repetir.
export function materialKeyFromName(name, existingKeys = []) {
  const base = String(name || '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'material';
  const taken = new Set(existingKeys);
  if (!taken.has(base)) return base;
  let n = 2;
  while (taken.has(`${base}_${n}`)) n += 1;
  return `${base}_${n}`;
}

// Lista de valores de un campo de formulario que puede llegar como texto o arreglo.
export function listValues(value) {
  if (value === undefined || value === null || value === '') return [];
  return (Array.isArray(value) ? value : [value]).map((v) => String(v).trim()).filter(Boolean);
}

// Aditivos elegidos, solo de la lista permitida y sin repetir (respeta el orden de la lista).
export function parseAdditives(value, allowedNames) {
  const chosen = new Set(listValues(value).map((v) => v.toLowerCase()));
  const valid = allowedNames.filter((name) => chosen.has(name.toLowerCase()));
  if (valid.length !== chosen.size) return { error: 'Se recibió un aditivo que no está en la lista de Configuración.' };
  return { additives: valid };
}

// Kg pedidos por cada materia prima (un mismo producto puede ir en varios materiales).
export function kgByProduct(lines) {
  const out = {};
  for (const line of lines) {
    if (!line.product_id) continue;
    out[line.product_id] = round2((out[line.product_id] || 0) + Number(line.kg || 0));
  }
  return out;
}

export class RecipeStockError extends Error {}

// Revisa que lo pedido no supere lo disponible. stock: { [productId]: { name, available, unit } }.
// previous: kg que la orden ya tenía reservados por producto; si no pide más, no se vuelve a exigir
// (por ejemplo, si bodega ya entregó parte de ese material a producción).
export function stockShortage(lines, stock, previous = {}) {
  for (const [productId, kg] of Object.entries(kgByProduct(lines))) {
    const item = stock[productId];
    if (!item) return 'Una de las materias primas elegidas no es materia prima de bodega.';
    if (kg <= Number(previous[productId] || 0) + EPS) continue;
    if (kg > Number(item.available) + EPS) {
      const unit = item.unit ? ` ${item.unit}` : '';
      return `No hay stock suficiente de «${item.name}»: la receta pide ${kg} y hay ${round2(item.available)}${unit} disponibles.`;
    }
  }
  return null;
}

// Texto «(pedido X kg · Y kg más)» que acompaña a los kg a fabricar.
export function kgVsOrder(ordered, toProduce) {
  const o = round2(Number(ordered) || 0);
  const diff = round2((Number(toProduce) || 0) - o);
  const fmt = (n) => Number(n).toLocaleString('es-EC', { maximumFractionDigits: 2 });
  let detail;
  if (Math.abs(diff) < 0.005) detail = 'igual al pedido';
  else if (diff > 0) detail = `${fmt(diff)} kg más`;
  else detail = `${fmt(-diff)} kg menos`;
  return { ordered: o, diff, text: `pedido ${fmt(o)} kg · ${detail}` };
}

// ---------------------------------------------------------------- Base de datos

export async function getAdditives(executor) {
  return executor.prepare(`
    SELECT a.id, a.name,
      (SELECT COUNT(*)::int FROM extrusion_orders eo WHERE lower(a.name) = ANY(SELECT lower(x) FROM unnest(eo.additives) x)) AS used
    FROM production_additives a ORDER BY a.position, a.id
  `).all();
}

export async function getMaterials(executor, { includeInactive = false } = {}) {
  const rows = await executor.prepare(`
    SELECT m.id, m.key, m.name, m.active,
      (SELECT COUNT(*)::int FROM extrusion_recipe_lines l WHERE l.material = m.key) AS used
    FROM production_materials m
    ${includeInactive ? '' : 'WHERE m.active'}
    ORDER BY m.position, m.id
  `).all();
  return rows.map((m) => ({ ...m, label: m.name }));
}

export async function materialLabels(executor) {
  const rows = await executor.prepare('SELECT key, name FROM production_materials').all();
  return Object.fromEntries(rows.map((m) => [m.key, m.name]));
}

// Opciones del formulario de una orden: lo configurado más lo que la orden ya usa,
// aunque después se haya quitado de la lista.
export async function extrusionChoices(executor, { additives: currentAdditives = [], materialKeys = [] } = {}) {
  const additives = (await getAdditives(executor)).map((a) => a.name);
  for (const name of currentAdditives || []) {
    if (!additives.some((a) => a.toLowerCase() === String(name).toLowerCase())) additives.push(name);
  }
  const used = new Set(materialKeys);
  const all = await getMaterials(executor, { includeInactive: true });
  const materials = all.filter((m) => m.active || used.has(m.key)).map((m) => ({ key: m.key, label: m.name }));
  for (const key of used) if (!materials.some((m) => m.key === key)) materials.push({ key, label: key });
  return { additives, materials };
}

// Materia prima (categoría Materia Prima y sus subcategorías) con su stock y lo reservado
// por otras órdenes de Extrusión que no han terminado.
export async function rawMaterialStock(executor, { excludeExtrusionOrderId = null, productIds = null, lock = false } = {}) {
  const params = [excludeExtrusionOrderId ?? 0];
  let filter = '';
  if (productIds) {
    filter = 'AND p.id = ANY(?)';
    params.push(productIds);
  }
  if (lock && productIds?.length) {
    // Bloquea las filas de esos productos para que dos órdenes no reserven el mismo stock a la vez.
    await executor.prepare('SELECT id FROM products WHERE id = ANY(?) ORDER BY id FOR UPDATE').all(productIds);
  }
  const rows = await executor.prepare(`
    SELECT p.id, p.sku, p.name, p.spec_brand AS brand, p.spec_code AS code, p.color,
      u.name AS unit, p.quantity, COALESCE(res.kg, 0) AS reserved
    FROM products p
    JOIN categories c ON c.id = p.category_id
    LEFT JOIN categories top ON top.id = c.parent_id
    LEFT JOIN units u ON u.id = p.unit_id
    LEFT JOIN (
      SELECT l.product_id, SUM(l.kg) AS kg
      FROM extrusion_recipe_lines l
      JOIN extrusion_orders eo ON eo.id = l.extrusion_order_id
      JOIN production_orders po ON po.id = eo.production_order_id
      WHERE l.product_id IS NOT NULL AND po.status <> 'terminada' AND eo.id <> ?
      GROUP BY l.product_id
    ) res ON res.product_id = p.id
    WHERE (c.name = 'Materia Prima' AND c.parent_id IS NULL OR top.name = 'Materia Prima' AND top.parent_id IS NULL)
    ${filter}
    ORDER BY p.name
  `).all(...params);
  return rows.map((r) => ({
    ...r,
    quantity: round2(r.quantity),
    reserved: round2(r.reserved),
    available: round2(Number(r.quantity) - Number(r.reserved))
  }));
}

// Lista para el desplegable: solo con stock disponible, más las ya elegidas en la orden.
export async function rawMaterialOptions(executor, { excludeExtrusionOrderId = null, keepIds = [] } = {}) {
  const keep = new Set(keepIds.map(Number));
  return (await rawMaterialStock(executor, { excludeExtrusionOrderId }))
    .filter((p) => p.available > EPS || keep.has(Number(p.id)));
}

// Valida y completa las líneas de la receta con los datos de la materia prima (marca y código).
export async function attachRawMaterials(tx, lines, excludeExtrusionOrderId) {
  const ids = [...new Set(lines.map((l) => l.product_id).filter(Boolean))];
  if (!ids.length) return { lines };
  const rows = await rawMaterialStock(tx, { excludeExtrusionOrderId, productIds: ids, lock: true });
  const stock = Object.fromEntries(rows.map((r) => [r.id, r]));
  const previous = excludeExtrusionOrderId
    ? kgByProduct(await tx.prepare('SELECT product_id, kg FROM extrusion_recipe_lines WHERE extrusion_order_id = ?').all(excludeExtrusionOrderId))
    : {};
  const error = stockShortage(lines, stock, previous);
  if (error) return { error };
  return {
    lines: lines.map((line) => {
      const product = line.product_id ? stock[line.product_id] : null;
      return product
        ? { ...line, brand: product.brand || product.name, material_code: product.code || product.sku }
        : line;
    })
  };
}

// Kg reservados por órdenes de Extrusión sin terminar, por producto (para Stock).
export async function reservedByProduct(executor) {
  const rows = await executor.prepare(`
    SELECT l.product_id, SUM(l.kg) AS kg
    FROM extrusion_recipe_lines l
    JOIN extrusion_orders eo ON eo.id = l.extrusion_order_id
    JOIN production_orders po ON po.id = eo.production_order_id
    WHERE l.product_id IS NOT NULL AND po.status <> 'terminada'
    GROUP BY l.product_id
  `).all();
  return Object.fromEntries(rows.map((r) => [r.product_id, round2(r.kg)]));
}
