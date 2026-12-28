import { imageIdOrNull } from './orderImages.js';

// Etiquetas que puede llevar un producto terminado y tipos de producto (Funda, Rollo, Lámina).

export const PRODUCT_TYPES = [
  { key: 'funda', label: 'Funda' },
  { key: 'rollo', label: 'Rollo' },
  { key: 'lamina', label: 'Lámina' }
];
export const PRODUCT_TYPE_LABELS = Object.fromEntries(PRODUCT_TYPES.map((t) => [t.key, t.label]));
export const MAX_LABEL_NAME = 80;

export function normalizeLabelName(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

export function parseProductType(value) {
  const type = String(value ?? '').trim();
  return PRODUCT_TYPE_LABELS[type] ? type : null;
}

// Lee «Lleva etiqueta» y la etiqueta elegida. Devuelve { labelId } o { error }.
export function parseLabelChoice(body) {
  const hasLabel = ['on', '1', 'true'].includes(String(body.has_label ?? ''));
  if (!hasLabel) return { labelId: null };
  const id = Number(body.label_id);
  if (!Number.isInteger(id) || id <= 0) return { error: 'Elige la etiqueta del producto o crea una nueva' };
  return { labelId: id };
}

export function getLabels(db) {
  return db.prepare('SELECT id, name FROM product_labels ORDER BY name').all();
}

export async function labelExists(db, id) {
  return Boolean(id && await db.prepare('SELECT 1 FROM product_labels WHERE id = ?').get(id));
}

// Crea la etiqueta (o devuelve la que ya existe con ese nombre, sin distinguir mayúsculas).
export async function createLabel(db, rawName) {
  const name = normalizeLabelName(rawName);
  if (!name) return { error: 'Escribe el nombre de la etiqueta' };
  if (name.length > MAX_LABEL_NAME) return { error: `El nombre de la etiqueta no puede pasar de ${MAX_LABEL_NAME} caracteres` };
  const existing = await db.prepare('SELECT id, name FROM product_labels WHERE lower(name) = lower(?)').get(name);
  if (existing) return { label: existing, existed: true };
  const label = await db.prepare('INSERT INTO product_labels (name) VALUES (?) ON CONFLICT (name) DO UPDATE SET name = EXCLUDED.name RETURNING id, name').get(name);
  return { label, existed: false };
}

// ---- Producto personalizado de la orden de pedido (se guarda en Producto Terminado) ----

const flag = (v) => ['1', 'on', 'true'].includes(String(v ?? ''));
const numOrNull = (v) => (v === undefined || v === null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));


export function parseCustomProduct(body) {
  const name = String(body.name ?? '').replace(/\s+/g, ' ').trim();
  if (!name) return { error: 'Escribe el nombre del producto' };
  const categoryId = Number(body.category_id);
  if (!Number.isInteger(categoryId) || categoryId <= 0) return { error: 'Selecciona la categoría del producto' };
  const unitId = Number(body.unit_id);
  if (!Number.isInteger(unitId) || unitId <= 0) return { error: 'Selecciona la unidad de medida' };
  const productType = parseProductType(body.product_type);
  if (!productType) return { error: 'Selecciona el tipo de producto (Funda, Rollo o Lámina)' };
  // «Determinar uso» (description del producto): obligatorio en el producto personalizado.
  const description = String(body.description ?? '').replace(/\s+/g, ' ').trim();
  if (!description) return { error: 'Escribe para qué se usa el producto (Determinar uso)' };
  const { labelId, error: labelError } = parseLabelChoice(body);
  if (labelError) return { error: labelError };
  const hasFuelle = flag(body.has_fuelle);
  const fuelleType = hasFuelle && ['lateral', 'fondo', 'superior_fondo'].includes(body.fuelle_type) ? body.fuelle_type : null;
  if (hasFuelle && !fuelleType) return { error: 'Selecciona el tipo de fuelle' };
  const hasPrinting = flag(body.has_printing);
  const printingColorNames = hasPrinting
    ? String(body.printing_colors_text ?? '').split('/').map((c) => c.trim()).filter(Boolean)
    : [];
  return {
    product: {
      name, description, category_id: categoryId, unit_id: unitId, product_type: productType, label_id: labelId,
      color: String(body.color ?? '').trim() || null,
      width: numOrNull(body.width), length: numOrNull(body.length), thickness: numOrNull(body.thickness),
      has_fuelle: hasFuelle ? 1 : 0, fuelle_type: fuelleType,
      fuelle_measure_1: hasFuelle ? numOrNull(body.fuelle_measure_1) : null,
      fuelle_measure_2: fuelleType === 'superior_fondo' ? numOrNull(body.fuelle_measure_2) : null,
      has_printing: hasPrinting ? 1 : 0,
      printing_type: hasPrinting && ['serigrafia', 'flexografia'].includes(body.printing_type) ? body.printing_type : null,
      printing_side: hasPrinting && ['anverso', 'reverso', 'anverso_reverso'].includes(body.printing_side) ? body.printing_side : null,
      printing_colors: hasPrinting ? (numOrNull(body.printing_colors) ?? (printingColorNames.length || null)) : null,
      printing_reference: hasPrinting ? (String(body.printing_reference ?? '').trim() || null) : null,
      printing_image_id: hasPrinting ? imageIdOrNull(body.printing_image_id) : null,
      printingColorNames
    }
  };
}
