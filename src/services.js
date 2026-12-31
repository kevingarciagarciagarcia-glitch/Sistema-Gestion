// Inventario › Servicios: reglas sin acceso a la base (código, campos, IVA por línea, descripción libre).
import { IVA_RATES, ivaCodeForRate, ivaRate } from './einvoice/catalogs.js';

export const SERVICE_PREFIX = 'SER-';
// Límite del SRI para un detalle adicional (y para la descripción libre de cada línea).
export const CUSTOM_DESCRIPTION_MAX = 300;
const NAME_MAX = 200;
const CATEGORY_MAX = 80;
const SKU_MAX = 25;
const NOTE_MAX = 1000;

// Tarifas que se eligen en un servicio o en una línea de venta: las vigentes del SRI.
export const LINE_RATES = IVA_RATES.filter((r) => r.current);

const text = (value) => String(value ?? '').replace(/\s+/g, ' ').trim();
const multiline = (value) => String(value ?? '').replace(/\r\n?/g, '\n').split('\n').map((l) => l.replace(/[ \t]+/g, ' ').trim()).join('\n').replace(/\n{3,}/g, '\n\n').trim();

// Siguiente código SER-001, SER-002… según los códigos con ese prefijo que ya existen.
export function nextServiceCode(skus = [], prefix = SERVICE_PREFIX) {
  const escaped = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`^${escaped}(\\d+)$`, 'i');
  let max = 0;
  let width = 3;
  for (const sku of skus) {
    const m = pattern.exec(String(sku || '').trim());
    if (!m) continue;
    const n = Number(m[1]);
    if (n > max) max = n;
    width = Math.max(width, m[1].length);
  }
  return `${prefix}${String(max + 1).padStart(width, '0')}`;
}

// Código de tarifa válido para una línea; si no lo es, el de reserva (el del producto o el de la empresa).
export function lineRateCode(code, fallback) {
  return ivaRate(code) ? String(code) : (ivaRate(fallback) ? String(fallback) : null);
}

// Tarifa de la empresa (porcentaje de Datos de la empresa) como código de la Tabla 17; '4' (15 %) si no hay.
export const companyRateCode = (companyRate) => ivaCodeForRate(companyRate) || '4';

// Descripción libre de una línea: hasta 300 caracteres, con saltos de línea. Vacía → null.
export function parseCustomDescription(value) {
  const clean = multiline(value);
  if (!clean) return { value: null };
  if (clean.length > CUSTOM_DESCRIPTION_MAX) return { error: `La descripción admite hasta ${CUSTOM_DESCRIPTION_MAX} caracteres.` };
  return { value: clean };
}

// Formulario del servicio. Devuelve { service } o { error, field }.
export function parseService(body, { defaultRateCode = '4' } = {}) {
  const sku = text(body.sku).toUpperCase();
  const name = text(body.name);
  const category = text(body.category) || null;
  const priceRaw = text(body.price).replace(',', '.');
  const rateCode = String(body.iva_rate_code ?? defaultRateCode).trim();
  if (!sku) return { error: 'Escribe el código del servicio.', field: 'sku' };
  if (sku.length > SKU_MAX || !/^[A-Z0-9][A-Z0-9._/-]*$/.test(sku)) {
    return { error: `El código admite hasta ${SKU_MAX} letras, números, guiones o puntos, sin espacios.`, field: 'sku' };
  }
  if (!name) return { error: 'Escribe el nombre del servicio.', field: 'name' };
  if (name.length > NAME_MAX) return { error: `El nombre admite hasta ${NAME_MAX} caracteres.`, field: 'name' };
  if (category && category.length > CATEGORY_MAX) return { error: `La categoría admite hasta ${CATEGORY_MAX} caracteres.`, field: 'category' };
  let price = null;
  if (priceRaw !== '') {
    price = Number(priceRaw);
    if (!Number.isFinite(price) || !/^\d+(\.\d+)?$/.test(priceRaw)) return { error: 'El precio debe ser un número sin signo.', field: 'price' };
    if (price < 0) return { error: 'El precio no puede ser negativo.', field: 'price' };
    if (price > 99999999) return { error: 'El precio es demasiado grande.', field: 'price' };
    price = Math.round(price * 1e6) / 1e6;
  }
  if (!LINE_RATES.some((r) => r.code === rateCode)) return { error: 'Elige el IVA del servicio.', field: 'iva_rate_code' };
  const description = parseCustomDescription(body.description);
  if (description.error) return { error: description.error, field: 'description' };
  const note = multiline(body.internal_note);
  if (note.length > NOTE_MAX) return { error: `La nota interna admite hasta ${NOTE_MAX} caracteres.`, field: 'internal_note' };
  const active = !['0', 'false', 'inactivo'].includes(String(body.is_active ?? '1'));
  return {
    service: { sku, name, category, price, iva_rate_code: rateCode, is_active: active, description: description.value, internal_note: note || null }
  };
}

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

// Totales de la proforma por tarifa. items: [{ quantity, unit_price, line_total, iva_rate_code }].
// fallbackCode: tarifa de las líneas sin IVA propio (proformas anteriores: la tarifa de la empresa).
// Cada tarifa se suma y se redondea como en la factura; con una sola tarifa da lo mismo que antes.
export function rateTotals(items, fallbackCode) {
  const groups = new Map();
  for (const it of items) {
    const code = lineRateCode(it.iva_rate_code, fallbackCode) || '0';
    const rate = ivaRate(code);
    if (!groups.has(code)) groups.set(code, { code, label: rate.label, rate: rate.rate, base: 0, iva: 0 });
    groups.get(code).base += Number(it.line_total) || 0;
  }
  const list = [...groups.values()].map((g) => {
    const base = round2(g.base);
    // IVA en centavos con redondeo medio hacia arriba, como computeInvoice de la factura.
    return { ...g, base, iva: Math.round((Math.round(base * 100) * g.rate) / 100) / 100 };
  }).sort((a, b) => b.rate - a.rate || Number(a.code) - Number(b.code));
  return list;
}

// Filas «Subtotal …» e «IVA …» del panel de totales: la tarifa de la empresa, 5 % y 0 % siempre
// (como en la factura) y además las otras tarifas que usen las líneas.
export function rateRows(items, fallbackCode) {
  const groups = rateTotals(items, fallbackCode);
  const shown = new Map(groups.map((g) => [g.code, g]));
  for (const code of [fallbackCode, '5', '0']) {
    const rate = ivaRate(code);
    if (rate && !shown.has(code)) shown.set(code, { code, label: rate.label, rate: rate.rate, base: 0, iva: 0 });
  }
  const rows = [...shown.values()].sort((a, b) => b.rate - a.rate || Number(a.code) - Number(b.code));
  return {
    subtotals: rows.map((r) => ({ code: r.code, label: r.label, amount: r.base })),
    taxes: rows.filter((r) => r.rate > 0).map((r) => ({ code: r.code, label: r.label, amount: r.iva }))
  };
}

// Las líneas de la venta usan más de una tarifa (el PDF dice entonces la tarifa de cada línea).
export function usesSeveralRates(items, fallbackCode) {
  return new Set(items.map((it) => lineRateCode(it.iva_rate_code, fallbackCode))).size > 1;
}

// Detalles adicionales de una línea de factura con la descripción libre: el SRI admite tres; la
// descripción ocupa uno y los demás (unidad, color, medida…) se juntan en dos.
export function invoiceDetails(details = [], customDescription = null) {
  const list = (details || []).filter((d) => text(d?.name) && text(d?.value)).map((d) => ({ name: text(d.name), value: text(d.value) }));
  const description = text(customDescription);
  if (!description) return list.slice(0, 3);
  const others = list.filter((d) => d.name !== 'Descripción');
  const merged = others.length > 2
    ? [others[0], { name: others.slice(1).map((d) => d.name).join(' / ').slice(0, CUSTOM_DESCRIPTION_MAX), value: others.slice(1).map((d) => d.value).join(' / ').slice(0, CUSTOM_DESCRIPTION_MAX) }]
    : others;
  return [{ name: 'Descripción', value: description.slice(0, CUSTOM_DESCRIPTION_MAX) }, ...merged];
}

// Separa la descripción libre de los demás detalles (para volver a editar una factura).
export function splitInvoiceDetails(details = []) {
  const list = Array.isArray(details) ? details : [];
  const found = list.find((d) => d?.name === 'Descripción');
  return { customDescription: found ? found.value : '', details: list.filter((d) => d?.name !== 'Descripción') };
}

// Conteo de servicios: pedidos (órdenes de pedido) y facturados (solo facturas autorizadas, no anuladas).
export function parseCountRange(query = {}) {
  const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));
  const desde = isDate(query.desde) ? String(query.desde) : '';
  const hasta = isDate(query.hasta) ? String(query.hasta) : '';
  return desde && hasta && desde > hasta ? { desde: hasta, hasta: desde } : { desde, hasta };
}
