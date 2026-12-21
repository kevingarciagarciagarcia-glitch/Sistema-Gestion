// Composición del producto terminado:
//   · Tipo de resina (Alta Densidad, Baja Densidad…): se elige una sola.
//   · Tipo de uso (Material Virgen, Material Reciclado…): uno o varios; con uno es el 100 %,
//     con varios cada uno lleva su porcentaje y deben sumar 100 %.
// Las opciones se configuran en Producción › Configuración › Composición del producto.
// En el producto se guarda el nombre: quitar una opción no cambia los productos que ya la usan.
import { MAX_OPTION_NAME_LENGTH, cleanOptionName } from './production/extrusionOptions.js';

export const ATTRIBUTE_KINDS = {
  resina: { label: 'Tipo de resina', singular: 'tipo de resina', defaults: ['Alta Densidad', 'Baja Densidad'] },
  uso: { label: 'Tipo de uso', singular: 'tipo de uso', defaults: ['Material Virgen', 'Material Reciclado'] }
};
export { MAX_OPTION_NAME_LENGTH, cleanOptionName };

const asList = (value) => (Array.isArray(value) ? value : (value === undefined || value === null || value === '' ? [] : [value]));
const findAllowed = (allowed, name) => allowed.find((n) => n.toLowerCase() === String(name).trim().toLowerCase());

// Porcentaje con hasta 2 decimales (acepta coma). Devuelve el número o null.
export function parsePercent(value) {
  const text = String(value ?? '').trim().replace(',', '.');
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(text)) return null;
  const n = Number(text);
  return n > 0 && n <= 100 ? n : null;
}

export const formatPercent = (n) => String(Math.round(Number(n) * 100) / 100).replace('.', ',');

export function useTypesTotal(useTypes) {
  return Math.round(useTypes.reduce((sum, u) => sum + Number(u.percent), 0) * 100) / 100;
}

// Lee resin_type (uno solo) y use_type[] / use_pct[] del formulario.
// allowed: { resina: [...], uso: [...] } con las opciones activas y las que el producto ya tenía.
// required: en producto terminado hay que elegir el tipo de resina y al menos un tipo de uso.
// Devuelve { resinType, useTypes: [{ name, percent }] } o { error }.
export function parseComposition(body, allowed, { required = false } = {}) {
  let resinType = null;
  const resinRaw = String(body.resin_type ?? '').trim();
  if (resinRaw) {
    resinType = findAllowed(allowed.resina, resinRaw);
    if (!resinType) return { error: `El tipo de resina «${resinRaw}» no está en la lista.` };
  }

  const names = asList(body.use_type).map((n) => String(n).trim()).filter(Boolean);
  const percents = asList(body.use_pct);
  const useTypes = [];
  for (let i = 0; i < names.length; i++) {
    const name = findAllowed(allowed.uso, names[i]);
    if (!name) return { error: `El tipo de uso «${names[i]}» no está en la lista.` };
    if (useTypes.some((u) => u.name === name)) return { error: `El tipo de uso «${name}» está repetido.` };
    useTypes.push({ name, percent: null, raw: percents[i] });
  }
  if (useTypes.length === 1) {
    useTypes[0].percent = 100; // con un solo tipo de uso es el 100 %
  } else {
    for (const u of useTypes) {
      u.percent = parsePercent(u.raw);
      if (u.percent === null || u.percent >= 100) return { error: `Escribe el porcentaje de uso de «${u.name}» (mayor que 0 y menor que 100).` };
    }
    const total = useTypesTotal(useTypes);
    if (useTypes.length && Math.abs(total - 100) > 0.001) {
      return { error: `Los porcentajes del tipo de uso deben sumar 100 % (suman ${formatPercent(total)} %).` };
    }
  }
  if (required && !resinType) return { error: 'Selecciona el tipo de resina.' };
  if (required && !useTypes.length) return { error: 'Selecciona el tipo de uso.' };
  return { resinType, useTypes: useTypes.map(({ name, percent }) => ({ name, percent })) };
}

// «Material Virgen 70 % · Material Reciclado 30 %»
export function useTypesText(useTypes) {
  return (useTypes || []).map((u) => `${u.name} ${formatPercent(u.percent)} %`).join(' · ');
}

// Texto guardado en una sola columna (para refrescar formularios): «Material Virgen:70|Material Reciclado:30».
export function useTypesFromAgg(text) {
  if (!text) return [];
  return String(text).split('|').map((part) => {
    const i = part.lastIndexOf(':');
    return { name: part.slice(0, i), percent: Number(part.slice(i + 1)) };
  }).filter((u) => u.name);
}

// ---------------------------------------------------------------- Base de datos

export async function getAttributeOptions(executor, kind) {
  return executor.prepare(`
    SELECT o.id, o.kind, o.name,
      (CASE WHEN o.kind = 'resina'
        THEN (SELECT COUNT(*) FROM products p WHERE lower(p.resin_type) = lower(o.name))
        ELSE (SELECT COUNT(DISTINCT u.product_id) FROM product_use_types u WHERE lower(u.name) = lower(o.name))
      END)::int AS used
    FROM product_attribute_options o
    WHERE o.active AND o.kind = ?
    ORDER BY o.position, o.id
  `).all(kind);
}

// Nombres para los desplegables: los activos y los que el producto ya tiene (aunque se hayan quitado).
export async function compositionChoices(executor, current = {}) {
  const resina = (await getAttributeOptions(executor, 'resina')).map((o) => o.name);
  const uso = (await getAttributeOptions(executor, 'uso')).map((o) => o.name);
  if (current.resinType && !findAllowed(resina, current.resinType)) resina.push(current.resinType);
  (current.useTypes || []).forEach((u) => { if (!findAllowed(uso, u.name)) uso.push(u.name); });
  return { resina, uso };
}

export async function getProductComposition(executor, productId) {
  if (!productId) return { resinType: null, useTypes: [] };
  const product = await executor.prepare('SELECT resin_type FROM products WHERE id = ?').get(productId);
  const rows = await executor.prepare('SELECT name, percent FROM product_use_types WHERE product_id = ? ORDER BY position').all(productId);
  return { resinType: product?.resin_type || null, useTypes: rows.map((r) => ({ name: r.name, percent: Number(r.percent) })) };
}

export async function saveProductComposition(executor, productId, { resinType, useTypes }) {
  await executor.prepare('UPDATE products SET resin_type = ? WHERE id = ?').run(resinType || null, productId);
  await executor.prepare('DELETE FROM product_use_types WHERE product_id = ?').run(productId);
  for (let i = 0; i < useTypes.length; i++) {
    await executor.prepare('INSERT INTO product_use_types (product_id, position, name, percent) VALUES (?, ?, ?, ?)')
      .run(productId, i + 1, useTypes[i].name, useTypes[i].percent);
  }
}

// SQL: subconsulta con los tipos de uso de un producto en una sola cadena (ver useTypesFromAgg).
export const USE_TYPES_AGG_SQL = `(SELECT string_agg(u.name || ':' || (u.percent::float8)::text, '|' ORDER BY u.position) FROM product_use_types u WHERE u.product_id = p.id)`;
