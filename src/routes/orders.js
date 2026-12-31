import { Router } from 'express';
import multer from 'multer';
import db from '../db/index.js';
import { hasPermission, requirePermission } from '../auth.js';
import { asyncHandler } from '../asyncHandler.js';
import { logActivity } from '../activityLog.js';
import { listOrderEvents, recordOrderCreated } from '../orderEvents.js';
import { actorOf, emitNotification } from '../notifications.js';
import { DISPATCH_STAGE_LABELS, PRODUCTION_STAGE_LABELS, STAGE_COLORS } from '../orderStatus.js';
import { getColorHexMap } from '../colorPalette.js';
import { orderItemTotalKg } from '../orderKg.js';
import {
  DELIVERY_METHODS, TRANSPORT_PAYMENTS, branchOptions, deliveryMethodLabel, lineTotal, parseOrderDetails,
  addBusinessDays, todayInEcuador, transportPaymentLabel
} from '../orderDetails.js';
import { MAX_IMAGE_BYTES, imageIdOrNull, parseImageUpload } from '../orderImages.js';
import { validateFirstCode } from '../productCodes.js';
import { PRODUCT_TYPES, PRODUCT_TYPE_LABELS, createLabel, getLabels, labelExists, parseCustomProduct } from '../productLabels.js';
import { getTransports } from '../transportsList.js';
import { USE_TYPES_AGG_SQL, compositionChoices, getProductComposition, parseComposition, saveProductComposition, useTypesFromAgg } from '../productComposition.js';
import { firstPhone } from '../personFields.js';
import { ivaRate, statusInfo } from '../einvoice/catalogs.js';
import { LINE_RATES, companyRateCode, parseCustomDescription } from '../services.js';
import { InvoiceError, inTransaction, invoiceLock, orderBilling } from '../einvoice/invoiceStore.js';
import { orderCodeById, orderLabel } from '../orderCode.js';
import { brandTheme } from '../brandTheme.js';
import { icon } from '../uiIcons.js';

const router = Router();
// defParamCharset utf8: conserva tildes y «ñ» en el nombre de la imagen.
const imageUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_IMAGE_BYTES }, defParamCharset: 'utf8' });
// Las imágenes subidas que nunca se guardaron en una línea se borran pasado este tiempo.
const ORPHAN_IMAGE_HOURS = 48;
const ITEM_TYPES = ['rollo', 'funda', 'lamina'];
const SOURCE_TYPES = ['inventario', 'personalizado'];
// Producir: la línea pasa a Producción · Stock: se despacha de la bodega.
const FULFILLMENTS = ['producir', 'stock'];

const PRINTING_TYPE_LABELS = { serigrafia: 'Serigrafía', flexografia: 'Flexografía' };
const PRINTING_SIDE_LABELS = { anverso: 'Anverso', reverso: 'Reverso', anverso_reverso: 'Anverso y Reverso' };
const FUELLE_TYPE_LABELS = { lateral: 'Fuelle Lateral', fondo: 'Fuelle Fondo', superior_fondo: 'Fuelle Superior y Fondo' };

function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function swatchHtml(name, colorHexByName) {
  const hex = (colorHexByName && colorHexByName[String(name).toLowerCase()]) || '#ccc';
  return `<span class="color-swatch" style="width:12px;height:12px;margin-right:2px;vertical-align:middle;background:${hex};" title="${escapeHtml(name)}"></span>`;
}

function printingColorsHtml(text, colorHexByName) {
  return text.split('/').map((s) => s.trim()).filter(Boolean).map((c) => swatchHtml(c, colorHexByName)).join('');
}

export function buildCharacteristicsDetail(f, colorHexByName) {
  const parts = [];
  // Solo los productos del inventario traen product_type (las líneas guardadas muestran el tipo en su propia columna).
  if (f.product_type) parts.push(`Tipo: ${escapeHtml(PRODUCT_TYPE_LABELS[f.product_type] || f.product_type)}`);
  if (f.color) parts.push(`Color: ${swatchHtml(f.color, colorHexByName)}`);
  if (f.width != null || f.length != null) parts.push(`A: ${f.width ?? '—'} · L: ${f.length ?? '—'}`);
  if (f.thickness != null) parts.push(`E: ${f.thickness}`);
  if (f.has_fuelle && f.fuelle_type) {
    const measures = f.fuelle_type === 'superior_fondo'
      ? `Sup: ${f.fuelle_measure_1 ?? '—'} / Fon: ${f.fuelle_measure_2 ?? '—'}`
      : `${f.fuelle_measure_1 ?? '—'}`;
    parts.push(`${FUELLE_TYPE_LABELS[f.fuelle_type]}: ${measures}`);
  }
  if (f.has_printing) {
    const bits = [];
    if (f.printing_type) bits.push(PRINTING_TYPE_LABELS[f.printing_type] || f.printing_type);
    if (f.printing_side) bits.push(PRINTING_SIDE_LABELS[f.printing_side] || f.printing_side);
    parts.push(`Impresión: ${escapeHtml(bits.join(' · ') || 'Sí')}`);
    if (f.printing_colors_text) parts.push(`Colores de Impresión: ${printingColorsHtml(f.printing_colors_text, colorHexByName)}`);
    else if (f.printing_colors) parts.push(`${f.printing_colors} color${Number(f.printing_colors) === 1 ? '' : 'es'}`);
  }
  if (f.printing_reference) parts.push(`Ref: ${escapeHtml(f.printing_reference)}`);
  if (f.label_name) parts.push(`Etiqueta: ${escapeHtml(f.label_name)}`);
  if (f.has_printing && f.printing_image_id) {
    parts.push(`<a href="/pedidos/imagenes/${Number(f.printing_image_id)}" target="_blank" rel="noopener" class="printing-image-link" data-filename="${escapeHtml(f.printing_image_name || '')}">🖼 Imagen de impresión</a>`);
  }
  return parts.join(' · ');
}

function buildSearchDetail(f, colorHexByName) {
  const parts = [];
  if (f.width != null || f.length != null) parts.push(`Medida: ${f.width ?? '—'}x${f.length ?? '—'}`);
  if (f.color) parts.push(`Color: ${swatchHtml(f.color, colorHexByName)}`);
  if (f.has_printing && f.printing_colors_text) {
    parts.push(`Color Impresión: ${printingColorsHtml(f.printing_colors_text, colorHexByName)}`);
  }
  return parts.join(' · ');
}

function nextCodeForExistingSkus(skus) {
  const groups = {};
  for (const raw of skus) {
    const sku = String(raw || '').trim();
    const m = /^(.*?)(\d+)$/.exec(sku);
    if (!m) continue;
    const prefix = m[1];
    const numStr = m[2];
    const num = parseInt(numStr, 10);
    if (!groups[prefix]) groups[prefix] = { count: 0, max: -1, width: numStr.length };
    groups[prefix].count += 1;
    if (num > groups[prefix].max) {
      groups[prefix].max = num;
      groups[prefix].width = numStr.length;
    }
  }

  const prefixes = Object.keys(groups);
  if (prefixes.length === 0) return null;

  prefixes.sort((a, b) => groups[b].count - groups[a].count || groups[b].max - groups[a].max);
  const best = prefixes[0];
  const next = groups[best].max + 1;
  return `${best}${String(next).padStart(groups[best].width, '0')}`;
}

const INVENTORY_PRODUCT_SELECT = `
    SELECT p.*, ppc.printing_colors_text, img.filename AS printing_image_name, lbl.name AS label_name, un.name AS unit_name,
      ${USE_TYPES_AGG_SQL} AS use_types_agg
    FROM products p
    LEFT JOIN units un ON un.id = p.unit_id
    LEFT JOIN sales_item_images img ON img.id = p.printing_image_id
    LEFT JOIN product_labels lbl ON lbl.id = p.label_id
    JOIN categories c ON c.id = p.category_id
    JOIN categories top ON top.id = COALESCE(c.parent_id, c.id)
    LEFT JOIN (
      SELECT product_id, string_agg(color_name, ' / ' ORDER BY position) AS printing_colors_text
      FROM product_printing_colors
      GROUP BY product_id
    ) ppc ON ppc.product_id = p.id
    WHERE top.name = 'Producto Terminado'`;

// Un producto terminado tal como lo usa el buscador de la orden de pedido.
// Los productos antiguos sin tipo se tratan como Funda (la fórmula de kg de siempre).
function inventoryItemFromProduct(p, colorHexByName) {
  const fields = {
    product_code: p.sku,
    product_type: p.product_type || 'funda',
    label_id: p.label_id || null, label_name: p.label_name || '', unit_name: p.unit_name || '',
  unit_id: p.unit_id || null, category_id: p.category_id || null,
  // Los personalizados creados desde la orden de pedido se pueden modificar desde ella.
  editable: Boolean(p.created_from_order),
    color: p.color, width: p.width, length: p.length, thickness: p.thickness,
    has_fuelle: p.has_fuelle, fuelle_type: p.fuelle_type, fuelle_measure_1: p.fuelle_measure_1, fuelle_measure_2: p.fuelle_measure_2,
    has_printing: p.has_printing, printing_type: p.printing_type, printing_side: p.printing_side,
    printing_colors: p.printing_colors, printing_colors_text: p.printing_colors_text, printing_reference: p.printing_reference,
    printing_image_id: p.printing_image_id, printing_image_name: p.printing_image_name,
    resin_type: p.resin_type || null, use_types: useTypesFromAgg(p.use_types_agg), sealing_type: p.sealing_type || null,
    description: p.description || '',
    // IVA propio del producto (Tabla 17); vacío = el de la empresa.
    iva_rate_code: p.iva_rate_code || null
  };
  const medida = (p.width != null || p.length != null) ? `${p.width ?? ''}x${p.length ?? ''}` : '';
  return {
    id: p.id, sku: p.sku, name: p.name,
    searchText: [p.sku, p.name, p.color, medida, p.has_printing ? p.printing_colors_text : '', p.label_name]
      .filter(Boolean).join(' ').toLowerCase(),
    detail: buildCharacteristicsDetail(fields, colorHexByName),
    searchDetail: buildSearchDetail(fields, colorHexByName),
    fields
  };
}

export async function getInventoryItemsFormData() {
  const products = await db.prepare(`${INVENTORY_PRODUCT_SELECT} ORDER BY p.name`).all();
  const colorHexByName = await getColorHexMap();
  const colors = await db.prepare('SELECT * FROM colors ORDER BY name').all();
  const items = products.map((p) => inventoryItemFromProduct(p, colorHexByName));

  const categories = await db.prepare(`
    SELECT c.id, c.name
    FROM categories c
    JOIN categories top ON top.id = c.parent_id
    WHERE top.name = 'Producto Terminado'
    ORDER BY c.name
  `).all();

  const nextCodeByCategory = {};
  for (const cat of categories) {
    const skus = await db.prepare('SELECT sku FROM products WHERE category_id = ?').all(cat.id);
    nextCodeByCategory[cat.id] = nextCodeForExistingSkus(skus.map((r) => r.sku));
  }

  const units = await db.prepare('SELECT * FROM units ORDER BY name').all();

  return { items, colors, categories, nextCodeByCategory, units, labels: await getLabels(db), productTypes: PRODUCT_TYPES, compositionOptions: await compositionChoices(db) };
}

// Servicios activos (botón «Servicio» de las líneas), tarifas de IVA de la línea y la de la empresa.
export async function serviceLineOptions() {
  const company = (await db.prepare('SELECT iva_rate FROM company_settings WHERE id = 1').get()) || {};
  const services = await db.prepare(`
    SELECT id, sku, name, category, price, iva_rate_code, description FROM services WHERE is_active ORDER BY name
  `).all();
  return {
    services: services.map((s) => ({
      id: s.id, sku: s.sku, name: s.name, category: s.category || '', price: s.price, ivaRateCode: s.iva_rate_code, description: s.description || '',
      searchText: [s.sku, s.name, s.category].filter(Boolean).join(' ').toLowerCase()
    })),
    lineRates: LINE_RATES.map((r) => ({ code: r.code, label: r.label, rate: r.rate })),
    defaultRateCode: companyRateCode(company.iva_rate ?? 15)
  };
}

// Las líneas de servicio deben apuntar a un servicio que exista. Devuelve el mensaje de error o null.
export async function checkServiceLines(items, executor = db) {
  const ids = [...new Set(items.filter((it) => it.type === 'servicio').map((it) => it.service_id))];
  if (!ids.length) return null;
  const found = new Set((await executor.prepare('SELECT id FROM services WHERE id = ANY(?::int[])').all(ids)).map((r) => r.id));
  const missing = items.find((it) => it.type === 'servicio' && !found.has(it.service_id));
  return missing ? `El servicio «${missing.product}» ya no existe. Elige otro.` : null;
}

function getSellers() {
  return db.prepare('SELECT * FROM sellers ORDER BY name').all();
}

const CLIENT_COLUMNS = 'p.id, p.name, p.commercial_name, p.ruc, p.cedula, p.passport, p.city, p.address, p.delivery_address, p.has_branches, p.email, p.phone, p.payment_days, p.delivery_contact, p.delivery_phone';

async function branchesByPerson(personIds) {
  const byPerson = {};
  if (personIds.length === 0) return byPerson;
  const rows = await db.prepare('SELECT person_id, address FROM person_branches WHERE person_id = ANY(?) ORDER BY person_id, position').all(personIds);
  rows.forEach((b) => { (byPerson[b.person_id] ||= []).push(b); });
  return byPerson;
}

function clientEntry(p, branches) {
  return {
    id: p.id,
    name: p.name,
    city: p.city || '',
    branches: branchOptions(p, branches),
    // Para la proforma: identificación, dirección y contacto del cliente.
    ruc: p.ruc || p.cedula || p.passport || '',
    address: p.address || '',
    email: String(p.email || '').split(/[,;\s]+/).filter(Boolean)[0] || '',
    phone: firstPhone(p.phone) || p.delivery_phone || '',
    contact: p.delivery_contact || '',
    paymentDays: Number(p.payment_days) || 0,
    detail: [p.commercial_name, p.ruc || p.cedula, p.city].filter(Boolean).join(' · '),
    searchText: [p.name, p.commercial_name, p.ruc, p.cedula].filter((v) => v).join(' ').toLowerCase()
  };
}

async function getClients() {
  const rows = await db.prepare(`
    SELECT ${CLIENT_COLUMNS}
    FROM people p
    JOIN person_roles r ON r.person_id = p.id
    WHERE r.role = 'cliente'
    ORDER BY p.name
  `).all();
  const branches = await branchesByPerson(rows.map((p) => p.id));
  return rows.map((p) => clientEntry(p, branches[p.id]));
}

export async function formOptions() {
  return {
    sellers: await getSellers(), clients: await getClients(), transports: await getTransports(),
    deliveryMethods: DELIVERY_METHODS, transportPayments: TRANSPORT_PAYMENTS, today: todayInEcuador()
  };
}

// Valida y arma los datos de cabecera de la orden (la fecha de pedido no viene del formulario).
async function parseOrderHeader(body) {
  const { client, seller_id } = body;
  if (!client?.trim() || !seller_id) return { error: 'Cliente y vendedor son obligatorios' };

  const transportIds = (await db.prepare('SELECT id FROM transports').all()).map((t) => t.id);
  const { details, error } = parseOrderDetails(body, { transportIds });
  if (error) return { error };

  const transport = details.transport_id
    ? await db.prepare('SELECT code, name FROM transports WHERE id = ?').get(details.transport_id)
    : null;

  return {
    header: {
      client: client.trim(),
      client_id: body.client_id || null,
      proforma_number: body.proforma_number?.trim() || null,
      delivery_date: body.delivery_date || null,
      city: body.city?.trim() || null,
      branch: body.branch?.trim() || null,
      seller_id,
      ...details,
      transport_name: transport ? `${transport.code} · ${transport.name}` : null
    }
  };
}

async function getOrderOr404(id) {
  const order = await db.prepare('SELECT * FROM sales_orders WHERE id = ?').get(id);
  if (!order) return null;

  order.items = await db.prepare(`
    SELECT soi.*, img.filename AS printing_image_name, lbl.name AS label_name,
      COALESCE(un.name, CASE WHEN soi.type = 'servicio' THEN 'Unidad' END) AS unit_name
    FROM sales_order_items soi
    LEFT JOIN sales_item_images img ON img.id = soi.printing_image_id
    LEFT JOIN product_labels lbl ON lbl.id = soi.label_id
    LEFT JOIN products prod ON prod.id = soi.product_id
    LEFT JOIN units un ON un.id = prod.unit_id
    WHERE soi.order_id = ? ORDER BY soi.item_number
  `).all(id);
  order.subtotal = order.items.reduce((sum, it) => sum + it.line_total, 0);
  return order;
}

// Bloquea la orden y comprueba que ninguna factura dependa de ella (al guardarla se rehacen sus líneas).
async function lockUninvoicedOrder(tx, orderId) {
  await tx.prepare('SELECT id FROM sales_orders WHERE id = ? FOR UPDATE').get(orderId);
  const lock = await invoiceLock({ orderId }, tx);
  if (lock) throw new InvoiceError(`El pedido no se puede modificar ni eliminar: ${lock}.`);
}

async function orderHasProductionPlan(orderId) {
  const result = await db.prepare(`
    SELECT COUNT(*) AS count
    FROM production_item_plans plan
    JOIN sales_order_items item ON item.id = plan.sales_order_item_id
    WHERE item.order_id = ?
  `).get(orderId);
  return Number(result.count) > 0;
}

function round(num) {
  return Math.round(num * 100) / 100;
}

export function parseOrderItems(body) {
  const rawItems = body.items ? Object.values(body.items) : [];
  const items = [];
  let itemNumber = 1;

  for (const raw of rawItems) {
    const product = raw.product?.trim();
    if (!product) continue;

    // Descripción libre (todas las líneas) e IVA elegido en la línea (vacío = el del producto o la empresa).
    const description = parseCustomDescription(raw.custom_description);
    if (description.error) return { error: `«${product}»: ${description.error}` };
    const ivaRateCode = ivaRate(raw.iva_rate_code) ? String(raw.iva_rate_code) : null;
    const quantityValue = Number(raw.quantity) || 0;
    const priceValue = Number(raw.unit_price) || 0;
    const discountText = String(raw.discount_pct ?? '').trim().replace(',', '.');
    const discountValue = discountText === '' ? 0 : Number(discountText);
    if (!Number.isFinite(discountValue) || discountValue < 0 || discountValue > 100) {
      return { error: `El descuento de «${product}» debe estar entre 0 y 100 %` };
    }

    // Servicio: no mueve inventario, no se produce ni se despacha. Siempre en «Unidad».
    if (raw.type === 'servicio') {
      const serviceId = /^\d{1,9}$/.test(String(raw.service_id ?? '')) ? Number(raw.service_id) : 0;
      if (!serviceId) return { error: `Elige de nuevo el servicio «${product}»` };
      items.push({
        item_number: itemNumber++, source_type: 'personalizado', product_id: null, product_code: raw.product_code?.trim() || null,
        type: 'servicio', product, color: null, width: null, length: null, thickness: null,
        has_fuelle: 0, fuelle_type: null, fuelle_measure_1: null, fuelle_measure_2: null,
        has_printing: 0, printing_type: null, printing_side: null, printing_colors: null, printing_colors_text: null, printing_reference: null, printing_image_id: null,
        quantity: quantityValue, qty_per_bundle: null, qty_per_package: null, total_kg: null,
        unit_price: priceValue, discount_pct: round(discountValue), line_total: lineTotal(quantityValue, priceValue, discountValue),
        observation: raw.observation?.trim() || null, label_id: null, fulfillment: 'stock',
        service_id: serviceId, custom_description: description.value, iva_rate_code: ivaRateCode
      });
      continue;
    }

    if (!ITEM_TYPES.includes(raw.type)) {
      return { error: `Falta el tipo de producto (Funda, Rollo o Lámina) de "${product}"` };
    }

    const sourceType = SOURCE_TYPES.includes(raw.source_type) ? raw.source_type : 'personalizado';
    if (raw.fulfillment && !FULFILLMENTS.includes(raw.fulfillment)) {
      return { error: `Elige si «${product}» se produce o se despacha de stock` };
    }
    // Sin elegir: un producto del inventario se despacha de stock; uno sin inventario, se produce.
    const fulfillment = raw.fulfillment || (sourceType === 'inventario' && raw.product_id ? 'stock' : 'producir');
    if (fulfillment === 'stock' && !(sourceType === 'inventario' && raw.product_id)) {
      return { error: `«${product}» no está en el inventario: solo puede marcarse «Producir»` };
    }
    const hasFuelle = raw.has_fuelle === '1' || raw.has_fuelle === 'true';
    const hasPrinting = raw.has_printing === '1' || raw.has_printing === 'true';
    const quantity = Number(raw.quantity) || 0;
    const unitPrice = Number(raw.unit_price) || 0;
    const discountRaw = String(raw.discount_pct ?? '').trim().replace(',', '.');
    const discountPct = discountRaw === '' ? 0 : Number(discountRaw);
    if (!Number.isFinite(discountPct) || discountPct < 0 || discountPct > 100) {
      return { error: `El descuento de «${product}» debe estar entre 0 y 100 %` };
    }

    items.push({
      item_number: itemNumber++,
      source_type: sourceType,
      product_id: sourceType === 'inventario' && raw.product_id ? Number(raw.product_id) : null,
      product_code: raw.product_code?.trim() || null,
      type: raw.type,
      product,
      color: raw.color?.trim() || null,
      width: raw.width ? Number(raw.width) : null,
      length: raw.length ? Number(raw.length) : null,
      thickness: raw.thickness ? Number(raw.thickness) : null,
      has_fuelle: hasFuelle ? 1 : 0,
      fuelle_type: hasFuelle && raw.fuelle_type ? raw.fuelle_type : null,
      fuelle_measure_1: hasFuelle && raw.fuelle_measure_1 ? Number(raw.fuelle_measure_1) : null,
      fuelle_measure_2: hasFuelle && raw.fuelle_measure_2 ? Number(raw.fuelle_measure_2) : null,
      has_printing: hasPrinting ? 1 : 0,
      printing_type: hasPrinting && raw.printing_type ? raw.printing_type : null,
      printing_side: hasPrinting && raw.printing_side ? raw.printing_side : null,
      printing_colors: hasPrinting && raw.printing_colors ? Number(raw.printing_colors) : null,
      printing_colors_text: hasPrinting ? (raw.printing_colors_text?.trim() || null) : null,
      printing_reference: hasPrinting ? (raw.printing_reference?.trim() || null) : null,
      printing_image_id: hasPrinting ? imageIdOrNull(raw.printing_image_id) : null,
      quantity,
      qty_per_bundle: raw.qty_per_bundle ? Number(raw.qty_per_bundle) : null,
      qty_per_package: raw.qty_per_package ? Number(raw.qty_per_package) : null,
      total_kg: null,
      unit_price: unitPrice,
      discount_pct: round(discountPct),
      line_total: lineTotal(quantity, unitPrice, discountPct),
      observation: raw.observation?.trim() || null,
      label_id: Number(raw.label_id) > 0 ? Number(raw.label_id) : null,
      fulfillment,
      service_id: null, custom_description: description.value, iva_rate_code: ivaRateCode
    });
    items[items.length - 1].total_kg = orderItemTotalKg(items[items.length - 1]);
  }

  if (items.length === 0) {
    return { error: 'Agrega al menos una línea de producto' };
  }

  return { items };
}

// table/fk: también guarda las líneas de la proforma (proforma_items / proforma_id).
export async function saveOrderItems(orderId, items, { executor = db, table = 'sales_order_items', fk = 'order_id' } = {}) {
  // Solo se enlazan imágenes que existen.
  const imageIds = [...new Set(items.map((it) => it.printing_image_id).filter(Boolean))];
  const existing = imageIds.length
    ? new Set((await executor.prepare('SELECT id FROM sales_item_images WHERE id = ANY(?)').all(imageIds)).map((r) => r.id))
    : new Set();
  items.forEach((it) => { if (it.printing_image_id && !existing.has(it.printing_image_id)) it.printing_image_id = null; });
  const labelIds = [...new Set(items.map((it) => it.label_id).filter(Boolean))];
  const labels = labelIds.length
    ? new Set((await executor.prepare('SELECT id FROM product_labels WHERE id = ANY(?)').all(labelIds)).map((r) => r.id))
    : new Set();
  items.forEach((it) => { if (it.label_id && !labels.has(it.label_id)) it.label_id = null; });

  await executor.prepare(`DELETE FROM ${table} WHERE ${fk} = ?`).run(orderId);

  for (const it of items) {
    await executor.prepare(`
      INSERT INTO ${table} (
        ${fk}, item_number, source_type, product_id, product_code, type, product, color, width, length, thickness,
        has_fuelle, fuelle_type, fuelle_measure_1, fuelle_measure_2,
        has_printing, printing_type, printing_side, printing_colors, printing_colors_text, printing_reference,
        quantity, qty_per_bundle, qty_per_package, total_kg, unit_price, discount_pct, line_total, observation, printing_image_id, label_id, fulfillment,
        service_id, custom_description, iva_rate_code
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      orderId, it.item_number, it.source_type, it.product_id, it.product_code, it.type, it.product, it.color,
      it.width, it.length, it.thickness,
      it.has_fuelle, it.fuelle_type, it.fuelle_measure_1, it.fuelle_measure_2,
      it.has_printing, it.printing_type, it.printing_side, it.printing_colors, it.printing_colors_text, it.printing_reference,
      it.quantity, it.qty_per_bundle, it.qty_per_package, it.total_kg, it.unit_price, Number(it.discount_pct) || 0, it.line_total, it.observation,
      it.printing_image_id, it.label_id, it.fulfillment,
      it.type === 'servicio' ? it.service_id : null, it.custom_description ?? null, it.iva_rate_code ?? null
    );
  }
}

router.get('/', requirePermission('ordenes', 'consultar'), asyncHandler(async (req, res) => {
  // Se envían todas las órdenes y la búsqueda por referencia se hace en la pantalla mientras
  // se escribe; q / vendedor / estado / desde / hasta de la dirección rellenan los buscadores.
  const text = (v) => String(v ?? '').trim().slice(0, 100);
  const filters = { q: text(req.query.q), vendedor: text(req.query.vendedor), estado: text(req.query.estado), desde: text(req.query.desde), hasta: text(req.query.hasta) };
  const orders = await db.prepare(`
    SELECT o.*, s.name AS seller_name, COALESCE(SUM(i.line_total), 0) AS subtotal,
      COUNT(DISTINCT plan.id) > 0 AS has_production_plan
    FROM sales_orders o
    LEFT JOIN sellers s ON s.id = o.seller_id
    LEFT JOIN sales_order_items i ON i.order_id = o.id
    LEFT JOIN production_item_plans plan ON plan.sales_order_item_id = i.id
    GROUP BY o.id, s.name
    ORDER BY o.id DESC
  `).all();

  const orderIds = orders.map((o) => o.id);
  const items = orderIds.length > 0
    ? await db.prepare(`
      SELECT soi.*, lbl.name AS label_name, COALESCE(un.name, CASE WHEN soi.type = 'servicio' THEN 'Unidad' END) AS unit_name
      FROM sales_order_items soi
      LEFT JOIN product_labels lbl ON lbl.id = soi.label_id
      LEFT JOIN products prod ON prod.id = soi.product_id
      LEFT JOIN units un ON un.id = prod.unit_id
      WHERE soi.order_id = ANY(?) ORDER BY soi.order_id, soi.item_number
    `).all(orderIds)
    : [];

  const colorHexByName = await getColorHexMap();
  items.forEach((it) => { it.characteristicsDetail = buildCharacteristicsDetail(it, colorHexByName); });

  const itemsByOrder = {};
  items.forEach((it) => {
    if (!itemsByOrder[it.order_id]) itemsByOrder[it.order_id] = [];
    itemsByOrder[it.order_id].push(it);
  });
  orders.forEach((o) => { o.items = itemsByOrder[o.id] || []; });

  const sellerOptions = [...new Set(orders.map((o) => o.seller_name).filter(Boolean))].sort((x, y) => x.localeCompare(y, 'es'));
  res.render('orders/list', { orders, filters, sellerOptions, icon });
}));

router.get('/new', requirePermission('ordenes', 'agregar'), asyncHandler(async (req, res) => {
  const { items: inventoryItems, colors, categories, nextCodeByCategory, units, labels, productTypes, compositionOptions } = await getInventoryItemsFormData();
  res.render('orders/form', {
    order: null, ...(await formOptions()), ...(await serviceLineOptions()), pfTheme: await brandTheme(db),
    inventoryItems, colors, categories, nextCodeByCategory, units, labels, productTypes, compositionOptions, colorHexByName: await getColorHexMap()
  });
}));

router.post('/', requirePermission('ordenes', 'agregar'), asyncHandler(async (req, res) => {
  const { header, error: headerError } = await parseOrderHeader(req.body);
  if (headerError) {
    return res.redirect(`/pedidos/new?error=${encodeURIComponent(headerError)}`);
  }

  const { items, error } = parseOrderItems(req.body);
  const serviceError = error ? null : await checkServiceLines(items);
  if (error || serviceError) {
    return res.redirect(`/pedidos/new?error=${encodeURIComponent(error || serviceError)}`);
  }

  // La fecha de pedido es siempre la fecha de registro.
  const info = await db.prepare(`
    INSERT INTO sales_orders (
      client, client_id, proforma_number, order_date, delivery_date, city, branch, seller_id,
      general_observation, delivery_method, transport_id, transport_name, transport_payment
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    RETURNING id
  `).run(
    header.client, header.client_id, header.proforma_number, todayInEcuador(), header.delivery_date,
    header.city, header.branch, header.seller_id,
    header.general_observation, header.delivery_method, header.transport_id, header.transport_name, header.transport_payment
  );

  await saveOrderItems(info.lastInsertRowid, items);
  await recordOrderCreated(req, info.lastInsertRowid);
  await logActivity(req, `Creó la orden de pedido ${await orderCodeById(db, info.lastInsertRowid)} para "${header.client}"`);
  res.redirect(`/pedidos/${info.lastInsertRowid}`);
}));

// ---- Imagen de referencia de impresión ----
// También desde la proforma, que usa el mismo editor de líneas.
const canEditOrders = (req) => ['ordenes', 'proformas'].some((key) => hasPermission(req.user, key, 'agregar') || hasPermission(req.user, key, 'modificar'));
// Las ven quienes consultan pedidos, producción o la ficha de Producto Terminado (donde también se guardan).
const IMAGE_VIEW_WINDOWS = ['ordenes', 'proformas', 'ordenes_produccion', 'detalle_planificacion', 'terminado'];
const canSeeImages = (req) => IMAGE_VIEW_WINDOWS.some((key) => hasPermission(req.user, key, 'consultar'));

// Se sube al elegirla en el formulario y devuelve su id, que viaja con la línea al guardar la orden.
router.post('/imagenes', (req, res, next) => {
  if (!canEditOrders(req)) return res.status(403).json({ error: 'No tienes permiso para adjuntar imágenes' });
  imageUpload.single('image')(req, res, (err) => {
    if (err) {
      const error = err.code === 'LIMIT_FILE_SIZE'
        ? `La imagen supera el máximo de ${MAX_IMAGE_BYTES / 1024 / 1024} MB`
        : 'No se pudo recibir la imagen';
      return res.status(400).json({ error });
    }
    next();
  });
}, asyncHandler(async (req, res) => {
  const { image, error } = parseImageUpload(req.file);
  if (error) return res.status(400).json({ error });

  await db.prepare(`
    DELETE FROM sales_item_images img
    WHERE img.created_at < now() - make_interval(hours => ?::int)
      AND NOT EXISTS (SELECT 1 FROM sales_order_items soi WHERE soi.printing_image_id = img.id)
      AND NOT EXISTS (SELECT 1 FROM products p WHERE p.printing_image_id = img.id)
  `).run(ORPHAN_IMAGE_HOURS);
  const saved = await db.prepare(`
    INSERT INTO sales_item_images (data, mime, filename, size, created_by) VALUES (?, ?, ?, ?, ?) RETURNING id
  `).run(image.data, image.mime, image.filename, image.size, req.user.id);
  const id = saved.lastInsertRowid;
  res.json({ id, url: `/pedidos/imagenes/${id}`, filename: image.filename });
}));

// ---- Producto personalizado: se guarda directamente en Inventario › Producto Terminado ----

function bumpCode(code) {
  const m = /^(.*?)(\d+)$/.exec(code);
  return m ? `${m[1]}${String(Number(m[2]) + 1).padStart(m[2].length, '0')}` : null;
}

function terminadoCategory(id) {
  return db.prepare(`
    SELECT c.id, c.name FROM categories c JOIN categories top ON top.id = c.parent_id
    WHERE c.id = ? AND top.name = 'Producto Terminado'
  `).get(id);
}

// Siguiente código de la categoría (la ventana lo pide al elegirla). nextCode = null → es el primer
// producto de la categoría y la persona escribe el código inicial.
router.get('/productos/siguiente-codigo', asyncHandler(async (req, res) => {
  if (!canEditOrders(req)) return res.status(403).json({ error: 'No tienes permiso para crear productos desde la orden de pedido' });
  const category = await terminadoCategory(Number(req.query.categoria) || 0);
  if (!category) return res.status(404).json({ error: 'La categoría elegida no es de Producto Terminado' });
  const skus = (await db.prepare('SELECT sku FROM products WHERE category_id = ?').all(category.id)).map((r) => r.sku);
  res.set('Cache-Control', 'no-store');
  res.json({ nextCode: nextCodeForExistingSkus(skus) });
}));

router.post('/productos', asyncHandler(async (req, res) => {
  if (!canEditOrders(req)) return res.status(403).json({ error: 'No tienes permiso para crear productos desde la orden de pedido' });
  const { product: p, error } = parseCustomProduct(req.body);
  if (error) return res.status(400).json({ error });
  const composition = parseComposition(req.body, await compositionChoices(db), { required: true });
  if (composition.error) return res.status(400).json({ error: composition.error });

  const category = await terminadoCategory(p.category_id);
  if (!category) return res.status(400).json({ error: 'La categoría elegida no es de Producto Terminado' });
  if (!(await db.prepare('SELECT 1 FROM units WHERE id = ?').get(p.unit_id))) return res.status(400).json({ error: 'La unidad de medida elegida ya no existe' });
  if (p.label_id && !(await labelExists(db, p.label_id))) return res.status(400).json({ error: 'La etiqueta elegida ya no existe' });
  if (p.printing_image_id && !(await db.prepare('SELECT 1 FROM sales_item_images WHERE id = ?').get(p.printing_image_id))) p.printing_image_id = null;

  // El código sigue la numeración de la categoría; se calcula aquí para no repetir uno ya usado.
  // Primer producto de la categoría: se usa el código inicial que escribió la persona.
  const skus = (await db.prepare('SELECT sku FROM products WHERE category_id = ?').all(category.id)).map((r) => r.sku);
  let sku = nextCodeForExistingSkus(skus);
  const firstOfCategory = !sku;
  if (firstOfCategory) {
    const first = validateFirstCode(req.body.product_code);
    if (first.error) return res.status(400).json({ error: first.error, field: 'product_code' });
    if (await db.prepare('SELECT 1 FROM products WHERE upper(sku) = ?').get(first.code)) {
      return res.status(409).json({ error: `El código «${first.code}» ya lo usa otro producto. Elige otro código inicial.`, field: 'product_code' });
    }
    sku = first.code;
  }

  const tx = await db.beginTransaction();
  let id;
  try {
    for (let attempt = 0; !firstOfCategory; attempt++) {
      if (await tx.prepare('SELECT 1 FROM products WHERE sku = ?').get(sku)) {
        if (attempt >= 50) throw new Error('No se encontró un código libre');
        sku = bumpCode(sku);
        continue;
      }
      break;
    }
    const info = await tx.prepare(`
      INSERT INTO products (
        sku, name, description, category_id, unit_id, quantity, min_stock, width, length, thickness, color,
        has_printing, printing_type, printing_side, printing_reference, printing_colors,
        has_fuelle, fuelle_type, fuelle_measure_1, fuelle_measure_2, printing_image_id, product_type, label_id, created_from_order
      ) VALUES (?, ?, ?, ?, ?, 0, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, true) RETURNING id
    `).run(
      sku, p.name, p.description, category.id, p.unit_id, p.width, p.length, p.thickness, p.color,
      p.has_printing, p.printing_type, p.printing_side, p.printing_reference, p.printing_colors,
      p.has_fuelle, p.fuelle_type, p.fuelle_measure_1, p.fuelle_measure_2, p.printing_image_id, p.product_type, p.label_id
    );
    id = info.lastInsertRowid;
    for (let i = 0; i < p.printingColorNames.length; i++) {
      await tx.prepare('INSERT INTO product_printing_colors (product_id, position, color_name) VALUES (?, ?, ?)').run(id, i + 1, p.printingColorNames[i]);
    }
    await saveProductComposition(tx, id, composition);
    await tx.commit();
  } catch (err) {
    await tx.rollback();
    if (err.code === '23505') return res.status(409).json({ error: 'Otro usuario acaba de usar ese código. Vuelve a intentarlo.' });
    throw err;
  }

  await logActivity(req, `Creó el producto "${sku} — ${p.name}" (${PRODUCT_TYPE_LABELS[p.product_type]}) desde la orden de pedido${firstOfCategory ? ` (código inicial de «${category.name}»)` : ''}`);
  const saved = await db.prepare(`${INVENTORY_PRODUCT_SELECT} AND p.id = ?`).get(id);
  res.json({ item: inventoryItemFromProduct(saved, await getColorHexMap()), nextCode: bumpCode(sku) });
}));

// Modifica un personalizado creado desde la orden de pedido. El código y la categoría no cambian.
// Las órdenes ya guardadas conservan los datos que tenían sus líneas.
router.post('/productos/:id(\\d+)', asyncHandler(async (req, res) => {
  if (!canEditOrders(req)) return res.status(403).json({ error: 'No tienes permiso para modificar productos desde la orden de pedido' });
  const current = await db.prepare('SELECT * FROM products WHERE id = ?').get(req.params.id);
  if (!current) return res.status(404).json({ error: 'El producto ya no existe en el inventario' });
  if (!current.created_from_order) return res.status(400).json({ error: 'Este producto no se creó desde una orden de pedido; modifícalo en Inventario' });
  const { product: p, error } = parseCustomProduct({ ...req.body, category_id: current.category_id });
  if (error) return res.status(400).json({ error });
  const composition = parseComposition(req.body, await compositionChoices(db, await getProductComposition(db, current.id)), { required: true });
  if (composition.error) return res.status(400).json({ error: composition.error });
  if (!(await db.prepare('SELECT 1 FROM units WHERE id = ?').get(p.unit_id))) return res.status(400).json({ error: 'La unidad de medida elegida ya no existe' });
  if (p.label_id && !(await labelExists(db, p.label_id))) return res.status(400).json({ error: 'La etiqueta elegida ya no existe' });
  if (p.printing_image_id && !(await db.prepare('SELECT 1 FROM sales_item_images WHERE id = ?').get(p.printing_image_id))) p.printing_image_id = null;

  const tx = await db.beginTransaction();
  try {
    await tx.prepare(`
      UPDATE products SET name = ?, description = ?, unit_id = ?, width = ?, length = ?, thickness = ?, color = ?,
        has_printing = ?, printing_type = ?, printing_side = ?, printing_reference = ?, printing_colors = ?,
        has_fuelle = ?, fuelle_type = ?, fuelle_measure_1 = ?, fuelle_measure_2 = ?, printing_image_id = ?, product_type = ?, label_id = ?
      WHERE id = ?
    `).run(
      p.name, p.description, p.unit_id, p.width, p.length, p.thickness, p.color,
      p.has_printing, p.printing_type, p.printing_side, p.printing_reference, p.printing_colors,
      p.has_fuelle, p.fuelle_type, p.fuelle_measure_1, p.fuelle_measure_2, p.printing_image_id, p.product_type, p.label_id,
      current.id
    );
    await tx.prepare('DELETE FROM product_printing_colors WHERE product_id = ?').run(current.id);
    for (let i = 0; i < p.printingColorNames.length; i++) {
      await tx.prepare('INSERT INTO product_printing_colors (product_id, position, color_name) VALUES (?, ?, ?)').run(current.id, i + 1, p.printingColorNames[i]);
    }
    await saveProductComposition(tx, current.id, composition);
    await tx.commit();
  } catch (err) {
    await tx.rollback();
    throw err;
  }

  await logActivity(req, `Modificó el producto "${current.sku} — ${p.name}" desde la orden de pedido`);
  const saved = await db.prepare(`${INVENTORY_PRODUCT_SELECT} AND p.id = ?`).get(current.id);
  res.json({ item: inventoryItemFromProduct(saved, await getColorHexMap()) });
}));

router.post('/etiquetas', asyncHandler(async (req, res) => {
  if (!canEditOrders(req)) return res.status(403).json({ error: 'No tienes permiso para crear etiquetas' });
  const { label, existed, error } = await createLabel(db, req.body.name);
  if (error) return res.status(400).json({ error });
  if (!existed) await logActivity(req, `Creó la etiqueta "${label.name}"`);
  res.json({ label, existed });
}));

router.get('/imagenes/:id', asyncHandler(async (req, res) => {
  if (!canSeeImages(req)) return res.status(403).send('No tienes permiso para ver esta imagen');
  const id = imageIdOrNull(req.params.id);
  const image = id ? await db.prepare('SELECT data, mime, filename FROM sales_item_images WHERE id = ?').get(id) : null;
  if (!image) return res.status(404).send('Imagen no encontrada');
  res.set({
    'Content-Type': image.mime,
    'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(image.filename)}`,
    'Cache-Control': 'private, max-age=86400',
    'X-Content-Type-Options': 'nosniff'
  });
  res.send(image.data);
}));

// Ciudad y sucursales de un cliente (para el cliente recién creado desde la orden).
router.get('/clientes/:id', asyncHandler(async (req, res) => {
  if (!['ordenes', 'proformas'].some((key) => hasPermission(req.user, key, 'consultar'))) return res.status(403).json({ error: 'Sin permiso' });
  const person = await db.prepare(`SELECT ${CLIENT_COLUMNS} FROM people p WHERE p.id = ?`).get(req.params.id);
  if (!person) return res.status(404).json({ error: 'Cliente no encontrado' });
  const branches = await branchesByPerson([person.id]);
  res.json(clientEntry(person, branches[person.id]));
}));

router.get('/:id/edit', requirePermission('ordenes', 'modificar'), asyncHandler(async (req, res) => {
  if (await orderHasProductionPlan(req.params.id)) {
    return res.redirect(`/pedidos?error=${encodeURIComponent('No se puede editar un pedido que ya tiene procesos de producción definidos')}`);
  }
  const order = await getOrderOr404(req.params.id);
  if (!order) return res.redirect('/pedidos');
  const lock = await invoiceLock({ orderId: order.id });
  if (lock) return res.redirect(`/pedidos/${order.id}?error=${encodeURIComponent(`No se puede editar: el pedido ${lock}.`)}`);

  const { items: inventoryItems, colors, categories, nextCodeByCategory, units, labels, productTypes, compositionOptions } = await getInventoryItemsFormData();
  const colorHexByName = await getColorHexMap();
  order.items.forEach((it) => { it.characteristicsDetail = buildCharacteristicsDetail(it, colorHexByName); });

  // Orden que viene de una proforma: su fecha de entrega sale de los días hábiles de la proforma.
  const sourceProforma = await db.prepare('SELECT code, delivery_days FROM proformas WHERE sales_order_id = ?').get(order.id);
  const suggestedDeliveryDate = sourceProforma?.delivery_days != null ? addBusinessDays(order.order_date, sourceProforma.delivery_days) : null;

  res.render('orders/form', {
    order, ...(await formOptions()), ...(await serviceLineOptions()), pfTheme: await brandTheme(db), sourceProforma, suggestedDeliveryDate,
    inventoryItems, colors, categories, nextCodeByCategory, units, labels, productTypes, compositionOptions, colorHexByName
  });
}));

router.post('/:id', requirePermission('ordenes', 'modificar'), asyncHandler(async (req, res) => {
  if (await orderHasProductionPlan(req.params.id)) {
    return res.redirect(`/pedidos?error=${encodeURIComponent('No se puede editar un pedido que ya tiene procesos de producción definidos')}`);
  }
  const { header, error: headerError } = await parseOrderHeader(req.body);
  if (headerError) {
    return res.redirect(`/pedidos/${req.params.id}/edit?error=${encodeURIComponent(headerError)}`);
  }

  const { items, error } = parseOrderItems(req.body);
  const serviceError = error ? null : await checkServiceLines(items);
  if (error || serviceError) {
    return res.redirect(`/pedidos/${req.params.id}/edit?error=${encodeURIComponent(error || serviceError)}`);
  }

  // La fecha de pedido no se edita: se conserva la del registro.
  try {
    await inTransaction(async (tx) => {
      await lockUninvoicedOrder(tx, req.params.id);
      await tx.prepare(`
        UPDATE sales_orders
        SET client = ?, client_id = ?, proforma_number = ?, delivery_date = ?, city = ?, branch = ?, seller_id = ?,
          general_observation = ?, delivery_method = ?, transport_id = ?, transport_name = ?, transport_payment = ?
        WHERE id = ?
      `).run(
        header.client, header.client_id, header.proforma_number, header.delivery_date, header.city, header.branch, header.seller_id,
        header.general_observation, header.delivery_method, header.transport_id, header.transport_name, header.transport_payment,
        req.params.id
      );
      await saveOrderItems(req.params.id, items, { executor: tx });
    });
  } catch (err) {
    if (!(err instanceof InvoiceError)) throw err;
    return res.redirect(`/pedidos/${req.params.id}?error=${encodeURIComponent(err.message)}`);
  }
  await logActivity(req, `Editó la orden de pedido ${await orderCodeById(db, req.params.id)} para "${header.client}"`);
  res.redirect(`/pedidos/${req.params.id}`);
}));

router.post('/:id/delete', requirePermission('ordenes', 'eliminar'), asyncHandler(async (req, res) => {
  if (await orderHasProductionPlan(req.params.id)) {
    return res.redirect(`/pedidos?error=${encodeURIComponent('No se puede eliminar un pedido que ya tiene procesos de producción definidos')}`);
  }
  const order = await db.prepare('SELECT * FROM sales_orders WHERE id = ?').get(req.params.id);
  try {
    await inTransaction(async (tx) => {
      await lockUninvoicedOrder(tx, req.params.id);
      const { changes } = await tx.prepare('DELETE FROM sales_orders WHERE id = ?').run(req.params.id);
      if (changes && order) {
        await emitNotification(tx, {
          type: 'pedido_eliminado', data: { order_id: order.id, order_code: order.code, client: order.client }, link: '/pedidos',
          sellerId: order.seller_id, actor: actorOf(req.user)
        });
      }
    });
  } catch (err) {
    if (!(err instanceof InvoiceError)) throw err;
    return res.redirect(`/pedidos?error=${encodeURIComponent(err.message)}`);
  }
  await logActivity(req, `Eliminó la orden de pedido ${order ? `${orderLabel(order)} ("${order.client}")` : `#${req.params.id}`}`);
  res.redirect('/pedidos');
}));

router.get('/:id', requirePermission('ordenes', 'consultar'), asyncHandler(async (req, res) => {
  const order = await getOrderOr404(req.params.id);
  if (!order) return res.redirect('/pedidos');

  const seller = order.seller_id ? await db.prepare('SELECT * FROM sellers WHERE id = ?').get(order.seller_id) : null;
  const colorHexByName = await getColorHexMap();
  const isProductionLocked = await orderHasProductionPlan(order.id);
  order.items.forEach((it) => { it.characteristicsDetail = buildCharacteristicsDetail(it, colorHexByName); });
  res.render('orders/view', {
    order, seller, colorHexByName, isProductionLocked, statusInfo,
    billing: hasPermission(req.user, 'facturas', 'consultar') ? await orderBilling(order.id) : null,
    events: await listOrderEvents(order.id),
    stages: {
      production: { label: PRODUCTION_STAGE_LABELS[order.production_stage] || '—', color: STAGE_COLORS[order.production_stage] || '#94a3b8' },
      dispatch: { label: DISPATCH_STAGE_LABELS[order.dispatch_stage] || '—', color: STAGE_COLORS[order.dispatch_stage] || '#64748b' }
    },
    deliveryMethodLabel: deliveryMethodLabel(order.delivery_method),
    transportPaymentLabel: transportPaymentLabel(order.transport_payment)
  });
}));

export default router;
