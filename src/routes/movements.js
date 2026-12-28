import { Router } from 'express';
import multer from 'multer';
import ExcelJS from 'exceljs';
import db from '../db/index.js';
import { requirePermission } from '../auth.js';
import { asyncHandler } from '../asyncHandler.js';
import { logActivity } from '../activityLog.js';
import { getColorHexMap } from '../colorPalette.js';
import { sheetRows } from '../bulkImport.js';

const router = Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });

function round(num) {
  return Math.round(num * 10000) / 10000;
}

// Fecha/hora actual en Ecuador con formato del input datetime-local (YYYY-MM-DDTHH:MM).
function nowLocalInputValue() {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Guayaquil',
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
    }).formatToParts(new Date()).map((p) => [p.type, p.value])
  );
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

// Convierte el valor de created_at guardado (YYYY-MM-DD HH:MM:SS) al formato del input.
function toLocalInputValue(createdAt) {
  return createdAt ? String(createdAt).slice(0, 16).replace(' ', 'T') : '';
}

// Valida la fecha enviada por el formulario y la devuelve como YYYY-MM-DD HH:MM:SS, o null si es inválida.
function parseMovementDate(value) {
  const match = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(?::(\d{2}))?$/.exec(String(value || '').trim());
  if (!match) return null;
  const [, datePart, timePart, seconds] = match;
  const iso = `${datePart}T${timePart}:${seconds || '00'}`;
  const d = new Date(`${iso}Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 19) !== iso) return null;
  return `${datePart} ${timePart}:${seconds || '00'}`;
}

function cleanText(value) {
  const trimmed = String(value ?? '').trim();
  return trimmed || null;
}

function getStockTable(itemType) {
  return itemType === 'product' ? 'product_warehouse_stock' : 'supply_warehouse_stock';
}

function getItemColumn(itemType) {
  return itemType === 'product' ? 'product_id' : 'supply_id';
}

export async function adjustWarehouseStock(executor, itemType, itemId, warehouseId, delta) {
  const table = getStockTable(itemType);
  const column = getItemColumn(itemType);
  const existing = await executor.prepare(`SELECT * FROM ${table} WHERE ${column} = ? AND warehouse_id = ?`).get(itemId, warehouseId);
  if (existing) {
    await executor.prepare(`UPDATE ${table} SET quantity = ? WHERE id = ?`).run(round(existing.quantity + delta), existing.id);
  } else {
    await executor.prepare(`INSERT INTO ${table} (${column}, warehouse_id, quantity) VALUES (?, ?, ?)`).run(itemId, warehouseId, round(delta));
  }
}

export async function getWarehouseStock(executor, itemType, itemId, warehouseId) {
  const table = getStockTable(itemType);
  const column = getItemColumn(itemType);
  const row = await executor.prepare(`SELECT quantity FROM ${table} WHERE ${column} = ? AND warehouse_id = ?`).get(itemId, warehouseId);
  return row ? row.quantity : 0;
}

// factor: 1 unidad de esta opción equivale a `factor` unidades base del producto
function getUnitOptionsForProduct(product, conversionsByProduct, unitsById) {
  const options = [];
  if (product.unit_id && unitsById[product.unit_id]) {
    options.push({ unitId: product.unit_id, unitName: unitsById[product.unit_id].name, factor: 1 });
  }

  (conversionsByProduct[product.id] || []).forEach((c) => {
    options.push({
      unitId: c.target_unit_id,
      unitName: unitsById[c.target_unit_id]?.name,
      factor: round(c.base_quantity / c.target_quantity)
    });
  });

  return options;
}

const DIMENSION_CATEGORIES = ['Producto Terminado', 'Producto en Producción'];
const SPEC_CATEGORIES = ['Materia Prima'];

function getFixedCategoryName(categoryId, categoriesById) {
  if (!categoryId) return null;
  const category = categoriesById[categoryId];
  if (!category) return null;
  const top = category.parent_id ? categoriesById[category.parent_id] : category;
  return top ? top.name : null;
}

function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function swatchHtml(name, colorHexByName) {
  const hex = (colorHexByName && colorHexByName[String(name).toLowerCase()]) || '#ccc';
  return `<span class="color-swatch" style="width:12px;height:12px;margin-right:2px;vertical-align:middle;background:${hex};" title="${escapeHtml(name)}"></span>`;
}

function buildProductSearchMeta(product, categoriesById, colorHexByName, printingColorsByProduct) {
  const fixedCategory = getFixedCategoryName(product.category_id, categoriesById);
  const extraFields = [];
  const detailParts = [];
  const printingColors = (printingColorsByProduct && printingColorsByProduct[product.id]) || [];

  if (DIMENSION_CATEGORIES.includes(fixedCategory)) {
    extraFields.push(product.color, product.width, product.length, product.thickness);
    if (product.width !== null && product.width !== undefined && product.length !== null && product.length !== undefined) {
      extraFields.push(`${product.width}x${product.length}`);
    }
    if (product.color) detailParts.push(`Color: ${swatchHtml(product.color, colorHexByName)}`);
    if (product.width !== null && product.width !== undefined) detailParts.push(`A: ${product.width}`);
    if (product.length !== null && product.length !== undefined) detailParts.push(`L: ${product.length}`);
    if (product.thickness !== null && product.thickness !== undefined) detailParts.push(`E: ${product.thickness}`);
  }
  if (SPEC_CATEGORIES.includes(fixedCategory)) {
    extraFields.push(product.spec_code, product.spec_brand, product.spec_family, product.color);
    if (product.spec_code) detailParts.push(`Código: ${escapeHtml(product.spec_code)}`);
    if (product.spec_brand) detailParts.push(`Marca: ${escapeHtml(product.spec_brand)}`);
    if (product.spec_family) detailParts.push(`Familia: ${escapeHtml(product.spec_family)}`);
    if (product.color) detailParts.push(`Color: ${swatchHtml(product.color, colorHexByName)}`);
  }

  if (product.has_printing && printingColors.length > 0) {
    extraFields.push(...printingColors);
    detailParts.push(`Impresión: ${printingColors.map((c) => swatchHtml(c, colorHexByName)).join('')}`);
  }

  const searchText = [product.sku, product.name, ...extraFields]
    .filter((v) => v !== null && v !== undefined && v !== '')
    .join(' ')
    .toLowerCase();

  return { searchText, detail: detailParts.join(' · ') };
}

function buildSupplySearchMeta(supply) {
  const detailParts = [];
  if (supply.associated_machine) detailParts.push(`Máquina: ${escapeHtml(supply.associated_machine)}`);
  if (supply.condition) detailParts.push(`Condición: ${escapeHtml(supply.condition)}`);
  if (supply.supplier) detailParts.push(`Proveedor: ${escapeHtml(supply.supplier)}`);

  const searchText = [supply.code, supply.description, supply.associated_machine, supply.condition, supply.supplier]
    .filter((v) => v !== null && v !== undefined && v !== '')
    .join(' ')
    .toLowerCase();

  return { searchText, detail: detailParts.join(' · ') };
}

export async function findConversionFactor(executor, item, chosenUnitId) {
  if (Number(chosenUnitId) === Number(item.unit_id)) return 1;

  const conv = await executor.prepare(`
    SELECT * FROM product_unit_conversions WHERE product_id = ? AND target_unit_id = ?
  `).get(item.id, chosenUnitId);

  if (!conv) return null;

  return conv.base_quantity / conv.target_quantity;
}

async function getItemsFormData() {
  const products = await db.prepare('SELECT * FROM products ORDER BY name').all();
  const supplies = await db.prepare('SELECT * FROM supplies ORDER BY description').all();
  const units = await db.prepare('SELECT * FROM units ORDER BY name').all();
  const warehouses = await db.prepare('SELECT * FROM warehouses ORDER BY name').all();
  const allConversions = await db.prepare('SELECT * FROM product_unit_conversions').all();
  const categories = await db.prepare('SELECT * FROM categories').all();
  const printingColorRows = await db.prepare('SELECT product_id, position, color_name FROM product_printing_colors ORDER BY position').all();
  const colorHexByName = await getColorHexMap();
  const unitsById = Object.fromEntries(units.map((u) => [u.id, u]));
  const categoriesById = Object.fromEntries(categories.map((c) => [c.id, c]));

  const printingColorsByProduct = {};
  printingColorRows.forEach((r) => {
    if (!printingColorsByProduct[r.product_id]) printingColorsByProduct[r.product_id] = [];
    printingColorsByProduct[r.product_id].push(r.color_name);
  });

  const conversionsByProduct = {};
  allConversions.forEach((c) => {
    if (!conversionsByProduct[c.product_id]) conversionsByProduct[c.product_id] = [];
    conversionsByProduct[c.product_id].push(c);
  });

  const itemUnitOptions = {};
  const items = [];

  products.forEach((p) => {
    itemUnitOptions[`product:${p.id}`] = getUnitOptionsForProduct(p, conversionsByProduct, unitsById);
    const { searchText, detail } = buildProductSearchMeta(p, categoriesById, colorHexByName, printingColorsByProduct);
    items.push({ type: 'product', id: p.id, sku: p.sku, name: p.name, quantity: p.quantity, searchText, detail });
  });

  supplies.forEach((s) => {
    itemUnitOptions[`supply:${s.id}`] = (s.unit_id && unitsById[s.unit_id])
      ? [{ unitId: s.unit_id, unitName: unitsById[s.unit_id].name, factor: 1 }]
      : [];
    const { searchText, detail } = buildSupplySearchMeta(s);
    items.push({ type: 'supply', id: s.id, sku: s.code, name: s.description, quantity: s.quantity, searchText, detail });
  });

  return { items, warehouses, itemUnitOptions };
}

async function buildMovementImportTemplate() {
  const workbook = new ExcelJS.Workbook();

  const sheet = workbook.addWorksheet('Movimiento');
  sheet.addRow(['SKU o Código', 'Cantidad', 'Unidad']);
  sheet.getRow(1).font = { bold: true };
  sheet.columns.forEach((col) => { col.width = 26; });

  const instructions = workbook.addWorksheet('Instrucciones');
  [
    ['Columna', 'Valores válidos / notas'],
    ['SKU o Código', 'SKU del producto o código del suministro, tal como aparece en Inventario. Debe existir previamente.'],
    ['Cantidad', 'Número mayor a 0.'],
    ['Unidad', 'Opcional. Si la dejas en blanco se usa la unidad base del producto/suministro. Si la completas, debe coincidir exactamente con una unidad válida para ese ítem (incluye sus conversiones).'],
    ['Tipo de movimiento, fecha, cliente, orden de pedido, bodega(s) y motivo', 'Se seleccionan en la pantalla de carga, no en este archivo: aplican a todas las filas del archivo.'],
    ['Filas vacías', 'Se ignoran automáticamente.'],
    ['Revisión', 'Al cargar el archivo, las líneas NO se guardan de inmediato: se muestran en el formulario para que las revises, corrijas o completes antes de registrar el movimiento.']
  ].forEach((row) => instructions.addRow(row));
  instructions.getRow(1).font = { bold: true };
  instructions.columns = [{ width: 30 }, { width: 70 }];

  return workbook;
}

async function parseMovementImportFile(buffer, type, items, itemUnitOptions) {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer);
  const sheet = workbook.worksheets[0];
  const rows = sheetRows(sheet);

  const bySku = new Map();
  items.forEach((it) => {
    if (it.sku) bySku.set(String(it.sku).trim().toLowerCase(), it);
  });

  const lines = [];
  const warnings = [];

  for (const { rowNumber, data } of rows) {
    const rawSku = data['SKU o Código'];
    const rawQty = data['Cantidad'];
    const rawUnit = data['Unidad'];

    const it = bySku.get(String(rawSku || '').trim().toLowerCase());
    if (!it) {
      warnings.push(`Fila ${rowNumber}: SKU/Código "${rawSku}" no encontrado, no se cargó`);
      continue;
    }

    if (it.type === 'supply' && type === 'traspaso') {
      warnings.push(`Fila ${rowNumber}: "${it.sku} — ${it.name}" es un suministro y los traspasos no admiten suministros, no se cargó`);
      continue;
    }

    const quantity = Number(rawQty);
    if (!quantity || quantity <= 0) {
      warnings.push(`Fila ${rowNumber}: cantidad inválida para "${it.sku} — ${it.name}", no se cargó`);
      continue;
    }

    const options = itemUnitOptions[`${it.type}:${it.id}`] || [];
    let unitId = null;
    if (rawUnit && rawUnit.trim()) {
      const match = options.find((o) => (o.unitName || '').toLowerCase() === rawUnit.trim().toLowerCase());
      if (!match) {
        warnings.push(`Fila ${rowNumber}: unidad "${rawUnit}" no es válida para "${it.sku} — ${it.name}", no se cargó`);
        continue;
      }
      unitId = match.unitId;
    } else if (options.length > 0) {
      unitId = options[0].unitId;
    } else {
      warnings.push(`Fila ${rowNumber}: "${it.sku} — ${it.name}" no tiene una unidad disponible, no se cargó`);
      continue;
    }

    const typeLabel = it.type === 'product' ? 'Producto' : 'Suministro';
    lines.push({
      itemType: it.type,
      itemId: it.id,
      label: `[${typeLabel}] ${it.sku} — ${it.name}`,
      detail: it.detail || '',
      quantity,
      unitId
    });
  }

  return { lines, warnings };
}

function parseLinesFromBody(body, type) {
  const rawItems = body.items ? Object.values(body.items) : [];
  const lines = [];

  for (const raw of rawItems) {
    if (!raw.item_type || !raw.item_id) continue;

    const errorItemKey = `${raw.item_type}:${raw.item_id}`;

    if (!['product', 'supply'].includes(raw.item_type)) {
      return { error: 'Hay un elemento inválido en una de las líneas', errorItemKey };
    }
    if (raw.item_type === 'supply' && type === 'traspaso') {
      return { error: 'Los suministros solo admiten entradas y salidas', errorItemKey };
    }

    const enteredQty = Number(raw.quantity);
    if (!raw.unit_id || !enteredQty || enteredQty <= 0) {
      return { error: 'Completa la cantidad y la unidad de cada línea agregada', errorItemKey };
    }

    lines.push({ item_type: raw.item_type, item_id: raw.item_id, quantity: enteredQty, unit_id: raw.unit_id });
  }

  if (lines.length === 0) {
    return { error: 'Agrega al menos un producto o suministro' };
  }

  const seen = new Set();
  for (const line of lines) {
    const key = `${line.item_type}:${line.item_id}`;
    if (seen.has(key)) {
      return { error: 'Un mismo producto o suministro aparece en más de una línea: suma la cantidad en una sola línea', errorItemKey: key };
    }
    seen.add(key);
  }

  return { lines };
}

async function resolveLines(executor, lines, type, { warehouse_id, from_warehouse_id, to_warehouse_id }) {
  const resolved = [];

  for (const line of lines) {
    const item = line.item_type === 'product'
      ? await executor.prepare('SELECT * FROM products WHERE id = ?').get(line.item_id)
      : await executor.prepare('SELECT * FROM supplies WHERE id = ?').get(line.item_id);

    const errorItemKey = `${line.item_type}:${line.item_id}`;

    if (!item) {
      return { error: 'Uno de los elementos no fue encontrado', errorItemKey };
    }

    const label = `${item.sku || item.code} — ${item.name || item.description}`;

    const factor = line.item_type === 'product'
      ? await findConversionFactor(executor, item, line.unit_id)
      : (Number(line.unit_id) === Number(item.unit_id) ? 1 : null);

    if (factor === null) {
      return { error: `No existe una conversión de unidad para "${label}"`, errorItemKey };
    }

    const convertedQty = round(line.quantity * factor);

    if (type === 'traspaso') {
      const stockAtOrigin = await getWarehouseStock(executor, line.item_type, item.id, from_warehouse_id);
      if (convertedQty > stockAtOrigin) {
        return { error: `No hay suficiente stock en la bodega origen para "${label}"`, errorItemKey };
      }
    } else if (type === 'out' && convertedQty > item.quantity) {
      return { error: `No hay suficiente stock para la salida de "${label}"`, errorItemKey };
    }

    resolved.push({ ...line, item, convertedQty });
  }

  return { resolved };
}

async function applyResolvedLines(tx, batchId, type, { warehouse_id, from_warehouse_id, to_warehouse_id }, reason, userId, resolved) {
  for (const r of resolved) {
    const itemTable = r.item_type === 'product' ? 'products' : 'supplies';

    if (type === 'traspaso') {
      await adjustWarehouseStock(tx, r.item_type, r.item.id, from_warehouse_id, -r.convertedQty);
      await adjustWarehouseStock(tx, r.item_type, r.item.id, to_warehouse_id, r.convertedQty);
      await tx.prepare(`
        INSERT INTO movements (batch_id, item_type, product_id, supply_id, type, quantity, input_unit_id, input_quantity, from_warehouse_id, to_warehouse_id, reason, created_by)
        VALUES (?, ?, ?, ?, 'traspaso', ?, ?, ?, ?, ?, ?, ?)
      `).run(
        batchId, r.item_type,
        r.item_type === 'product' ? r.item.id : null,
        r.item_type === 'supply' ? r.item.id : null,
        r.convertedQty, r.unit_id, r.quantity, from_warehouse_id, to_warehouse_id, reason?.trim() || null, userId
      );
    } else {
      const freshItem = await tx.prepare(`SELECT quantity FROM ${itemTable} WHERE id = ?`).get(r.item.id);
      const newQuantity = round(type === 'in' ? freshItem.quantity + r.convertedQty : freshItem.quantity - r.convertedQty);
      const warehouseDelta = type === 'in' ? r.convertedQty : -r.convertedQty;

      await tx.prepare(`UPDATE ${itemTable} SET quantity = ? WHERE id = ?`).run(newQuantity, r.item.id);
      await adjustWarehouseStock(tx, r.item_type, r.item.id, warehouse_id, warehouseDelta);
      await tx.prepare(`
        INSERT INTO movements (batch_id, item_type, product_id, supply_id, type, quantity, input_unit_id, input_quantity, warehouse_id, reason, created_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        batchId, r.item_type,
        r.item_type === 'product' ? r.item.id : null,
        r.item_type === 'supply' ? r.item.id : null,
        type, r.convertedQty, r.unit_id, r.quantity, warehouse_id, reason?.trim() || null, userId
      );
    }
  }
}

// Resuelve el ítem + cantidad convertida de una línea nueva, sin validar stock todavía
// (para usar junto con applyLineDelta, que valida el efecto neto real).
async function resolveLineQuantity(executor, line) {
  const item = line.item_type === 'product'
    ? await executor.prepare('SELECT * FROM products WHERE id = ?').get(line.item_id)
    : await executor.prepare('SELECT * FROM supplies WHERE id = ?').get(line.item_id);

  if (!item) return { error: 'Uno de los elementos no fue encontrado' };

  const label = `${item.sku || item.code} — ${item.name || item.description}`;
  const factor = line.item_type === 'product'
    ? await findConversionFactor(executor, item, line.unit_id)
    : (Number(line.unit_id) === Number(item.unit_id) ? 1 : null);

  if (factor === null) {
    return { error: `No existe una conversión de unidad para "${label}"` };
  }

  return { item, convertedQty: round(line.quantity * factor) };
}

// Aplica el cambio NETO de stock al pasar de oldQty -> newQty para un mismo ítem
// (oldQty=0 equivale a una línea nueva, newQty=0 equivale a eliminar la línea).
// Valida que el resultado nunca quede negativo, considerando el stock actual real.
async function applyLineDelta(tx, type, warehouseContext, itemType, itemId, label, oldQty, newQty) {
  const itemTable = itemType === 'product' ? 'products' : 'supplies';

  if (type === 'traspaso') {
    const delta = round(newQty - oldQty);
    if (delta === 0) return { ok: true };

    const fromStock = await getWarehouseStock(tx, itemType, itemId, warehouseContext.from_warehouse_id);
    if (round(fromStock - delta) < 0) {
      return { ok: false, error: `No hay suficiente stock en la bodega origen para "${label}"` };
    }
    const toStock = await getWarehouseStock(tx, itemType, itemId, warehouseContext.to_warehouse_id);
    if (round(toStock + delta) < 0) {
      return { ok: false, error: `No hay suficiente stock en la bodega destino para "${label}"` };
    }

    await adjustWarehouseStock(tx, itemType, itemId, warehouseContext.from_warehouse_id, -delta);
    await adjustWarehouseStock(tx, itemType, itemId, warehouseContext.to_warehouse_id, delta);
    return { ok: true };
  }

  const signedDelta = round((type === 'in' ? 1 : -1) * (newQty - oldQty));
  if (signedDelta === 0) return { ok: true };

  const item = await tx.prepare(`SELECT quantity FROM ${itemTable} WHERE id = ?`).get(itemId);
  const newTotal = round(item.quantity + signedDelta);
  if (newTotal < 0) {
    return { ok: false, error: `No hay suficiente stock para aplicar el cambio en "${label}"` };
  }
  const warehouseStock = await getWarehouseStock(tx, itemType, itemId, warehouseContext.warehouse_id);
  if (round(warehouseStock + signedDelta) < 0) {
    return { ok: false, error: `No hay suficiente stock en esa bodega para aplicar el cambio en "${label}"` };
  }

  await tx.prepare(`UPDATE ${itemTable} SET quantity = ? WHERE id = ?`).run(newTotal, itemId);
  await adjustWarehouseStock(tx, itemType, itemId, warehouseContext.warehouse_id, signedDelta);
  return { ok: true };
}

// Inserta las filas de movements para un lote YA aplicado al stock (usado al editar,
// donde el stock se ajusta aparte mediante applyLineDelta).
async function insertMovementRows(tx, batchId, type, { warehouse_id, from_warehouse_id, to_warehouse_id }, reason, userId, resolved) {
  for (const r of resolved) {
    if (type === 'traspaso') {
      await tx.prepare(`
        INSERT INTO movements (batch_id, item_type, product_id, supply_id, type, quantity, input_unit_id, input_quantity, from_warehouse_id, to_warehouse_id, reason, created_by)
        VALUES (?, ?, ?, ?, 'traspaso', ?, ?, ?, ?, ?, ?, ?)
      `).run(
        batchId, r.item_type,
        r.item_type === 'product' ? r.item.id : null,
        r.item_type === 'supply' ? r.item.id : null,
        r.convertedQty, r.unit_id, r.quantity, from_warehouse_id, to_warehouse_id, reason?.trim() || null, userId
      );
    } else {
      await tx.prepare(`
        INSERT INTO movements (batch_id, item_type, product_id, supply_id, type, quantity, input_unit_id, input_quantity, warehouse_id, reason, created_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        batchId, r.item_type,
        r.item_type === 'product' ? r.item.id : null,
        r.item_type === 'supply' ? r.item.id : null,
        type, r.convertedQty, r.unit_id, r.quantity, warehouse_id, reason?.trim() || null, userId
      );
    }
  }
}

// Revierte el efecto de stock de una línea de movimiento YA registrada (deshacer).
export async function reverseLineEffect(tx, line) {
  const itemType = line.item_type;
  const itemId = line.product_id || line.supply_id;
  const itemTable = itemType === 'product' ? 'products' : 'supplies';

  if (line.type === 'traspaso') {
    await adjustWarehouseStock(tx, itemType, itemId, line.from_warehouse_id, line.quantity);
    await adjustWarehouseStock(tx, itemType, itemId, line.to_warehouse_id, -line.quantity);
  } else {
    const item = await tx.prepare(`SELECT quantity FROM ${itemTable} WHERE id = ?`).get(itemId);
    const reverseDelta = line.type === 'in' ? -line.quantity : line.quantity;
    await tx.prepare(`UPDATE ${itemTable} SET quantity = ? WHERE id = ?`).run(round(item.quantity + reverseDelta), itemId);
    await adjustWarehouseStock(tx, itemType, itemId, line.warehouse_id, reverseDelta);
  }
}

// Antes de revertir, confirma que no se vaya a dejar stock negativo (p.ej. si ya se consumió
// parte de ese stock en un movimiento posterior).
async function canReverseLine(executor, line) {
  const itemType = line.item_type;
  const itemId = line.product_id || line.supply_id;
  const itemTable = itemType === 'product' ? 'products' : 'supplies';
  const item = await executor.prepare(`SELECT * FROM ${itemTable} WHERE id = ?`).get(itemId);
  const label = item ? `${item.sku || item.code} — ${item.name || item.description}` : `#${itemId}`;

  if (line.type === 'traspaso') {
    const stockAtTo = await getWarehouseStock(executor, itemType, itemId, line.to_warehouse_id);
    if (stockAtTo < line.quantity) {
      return { ok: false, error: `No se puede deshacer el traspaso de "${label}": ya no hay suficiente stock en la bodega destino` };
    }
  } else {
    const current = await executor.prepare(`SELECT quantity FROM ${itemTable} WHERE id = ?`).get(itemId);
    const reverseDelta = line.type === 'in' ? -line.quantity : line.quantity;
    if (round(current.quantity + reverseDelta) < 0) {
      return { ok: false, error: `No se puede deshacer el movimiento de "${label}": ya se usó parte de ese stock en otro movimiento` };
    }
    const warehouseStock = await getWarehouseStock(executor, itemType, itemId, line.warehouse_id);
    if (round(warehouseStock + reverseDelta) < 0) {
      return { ok: false, error: `No se puede deshacer el movimiento de "${label}": ya se usó parte de ese stock en esa bodega` };
    }
  }

  return { ok: true };
}

// Despacho de Logística que generó esta hoja (si lo hay). Esas hojas no se editan ni eliminan
// desde Movimientos: se corrigen eliminando el despacho en Logística, que revierte el stock.
async function getDispatchForBatch(batchId) {
  return db.prepare('SELECT d.id, d.order_id, so.code AS order_code FROM order_dispatches d LEFT JOIN sales_orders so ON so.id = d.order_id WHERE d.movement_batch_id = ?').get(batchId);
}

function dispatchLockMessage(dispatch) {
  return `Esta hoja la generó el despacho #${dispatch.id} de la orden de pedido ${dispatch.order_code || `#${dispatch.order_id}`} y no se puede editar ni eliminar desde Movimientos. Para corregirla, elimina el despacho en Logística.`;
}

async function getBatchLines(batchId) {
  return db.prepare('SELECT * FROM movements WHERE batch_id = ? ORDER BY id').all(batchId);
}

router.get('/', requirePermission('movimientos', 'consultar'), asyncHandler(async (req, res) => {
  const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v || '');
  const filters = {
    from: isDate(req.query.from) ? req.query.from : '',
    to: isDate(req.query.to) ? req.query.to : '',
    client: String(req.query.client || '').trim(),
    order: String(req.query.order || '').trim(),
    q: String(req.query.q || '').trim(),
    medidas: String(req.query.medidas || '').trim(),
    color: String(req.query.color || '').trim()
  };

  const where = [];
  const params = [];
  if (filters.from) {
    where.push('b.created_at >= ?');
    params.push(`${filters.from} 00:00:00`);
  }
  if (filters.to) {
    where.push('b.created_at <= ?');
    params.push(`${filters.to} 23:59:59`);
  }
  if (filters.client) {
    where.push('b.client_name ILIKE ?');
    params.push(`%${filters.client}%`);
  }
  if (filters.order) {
    where.push('b.order_number ILIKE ?');
    params.push(`%${filters.order}%`);
  }

  // Buscador por ítem: la hoja aparece si alguna de sus líneas coincide con los tres campos.
  const itemConditions = [];
  if (filters.q) {
    itemConditions.push('(ip.name ILIKE ? OR ip.sku ILIKE ? OR isup.description ILIKE ? OR isup.code ILIKE ?)');
    params.push(...Array(4).fill(`%${filters.q}%`));
  }
  if (filters.medidas) {
    itemConditions.push(`(COALESCE(ip.width::text, '') || 'x' || COALESCE(ip.length::text, '')) ILIKE ?`);
    params.push(`%${filters.medidas.toLowerCase()}%`);
  }
  if (filters.color) {
    itemConditions.push('ip.color ILIKE ?');
    params.push(`%${filters.color}%`);
  }
  if (itemConditions.length > 0) {
    where.push(`EXISTS (
      SELECT 1 FROM movements im
      LEFT JOIN products ip ON ip.id = im.product_id
      LEFT JOIN supplies isup ON isup.id = im.supply_id
      WHERE im.batch_id = b.id AND ${itemConditions.join(' AND ')}
    )`);
  }
  const hasFilters = where.length > 0;

  const batches = await db.prepare(`
    SELECT b.*,
           w.name AS warehouse_name, fromW.name AS from_warehouse_name, toW.name AS to_warehouse_name,
           COUNT(m.id)::int AS item_count
    FROM movement_batches b
    LEFT JOIN warehouses w ON w.id = b.warehouse_id
    LEFT JOIN warehouses fromW ON fromW.id = b.from_warehouse_id
    LEFT JOIN warehouses toW ON toW.id = b.to_warehouse_id
    LEFT JOIN movements m ON m.batch_id = b.id
    ${hasFilters ? `WHERE ${where.join(' AND ')}` : ''}
    GROUP BY b.id, w.name, fromW.name, toW.name
    ORDER BY b.created_at DESC, b.id DESC
    LIMIT ${hasFilters ? 1000 : 200}
  `).all(...params);

  const batchIds = batches.map((b) => b.id);
  const lines = batchIds.length > 0
    ? await db.prepare(`
        SELECT m.*,
               COALESCE(p.sku, s.code) AS item_code,
               COALESCE(p.name, s.description) AS item_name,
               COALESCE(p.unit_id, s.unit_id) AS item_unit_id,
               p.width, p.length, p.color, p.has_printing, ppc.printing_colors_text,
               p.spec_code, p.spec_brand, p.spec_family,
               baseUnit.name AS unit_name, inputUnit.name AS input_unit_name
        FROM movements m
        LEFT JOIN products p ON p.id = m.product_id
        LEFT JOIN supplies s ON s.id = m.supply_id
        LEFT JOIN units baseUnit ON baseUnit.id = COALESCE(p.unit_id, s.unit_id)
        LEFT JOIN units inputUnit ON inputUnit.id = m.input_unit_id
        LEFT JOIN (
          SELECT product_id, string_agg(color_name, ' / ' ORDER BY position) AS printing_colors_text
          FROM product_printing_colors
          GROUP BY product_id
        ) ppc ON ppc.product_id = p.id
        WHERE m.batch_id = ANY(?)
        ORDER BY m.batch_id, m.id
      `).all(batchIds)
    : [];

  const linesByBatch = {};
  lines.forEach((line) => {
    if (!linesByBatch[line.batch_id]) linesByBatch[line.batch_id] = [];
    linesByBatch[line.batch_id].push(line);
  });

  batches.forEach((b) => { b.lines = linesByBatch[b.id] || []; });

  const itemSearchActive = Boolean(filters.q || filters.medidas || filters.color);
  if (itemSearchActive) {
    const contains = (value, term) => String(value ?? '').toLowerCase().includes(term.toLowerCase());
    lines.forEach((line) => {
      line.matches_search =
        (!filters.q || contains(line.item_name, filters.q) || contains(line.item_code, filters.q)) &&
        (!filters.medidas || contains(`${line.width ?? ''}x${line.length ?? ''}`, filters.medidas)) &&
        (!filters.color || contains(line.color, filters.color));
    });
  }

  res.render('movements/list', { batches, filters, hasFilters, itemSearchActive, colorHexByName: await getColorHexMap() });
}));

router.get('/new', requirePermission('movimientos', 'agregar'), asyncHandler(async (req, res) => {
  const { items, warehouses, itemUnitOptions } = await getItemsFormData();
  res.render('movements/form', { items, warehouses, itemUnitOptions, batch: null, existingLines: [], prefill: { movement_date: nowLocalInputValue() }, importWarnings: null, formError: null, errorItemKey: null, errorFields: [] });
}));

router.get('/plantilla', requirePermission('movimientos', 'agregar'), asyncHandler(async (req, res) => {
  const workbook = await buildMovementImportTemplate();
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', 'attachment; filename="plantilla-movimientos.xlsx"');
  await workbook.xlsx.write(res);
  res.end();
}));

router.get('/importar', requirePermission('movimientos', 'agregar'), asyncHandler(async (req, res) => {
  const { warehouses } = await getItemsFormData();
  res.render('movements/import', { warehouses, error: null, formValues: { movement_date: nowLocalInputValue() } });
}));

router.post('/importar', requirePermission('movimientos', 'agregar'), upload.single('file'), asyncHandler(async (req, res) => {
  const { type, warehouse_id, from_warehouse_id, to_warehouse_id, reason, movement_date, client_name, order_number } = req.body;
  const { items, warehouses, itemUnitOptions } = await getItemsFormData();

  if (!['in', 'out', 'traspaso'].includes(type)) {
    return res.render('movements/import', { warehouses, error: 'Selecciona el tipo de movimiento', formValues: req.body });
  }

  if (!parseMovementDate(movement_date)) {
    return res.render('movements/import', { warehouses, error: 'Ingresa una fecha de movimiento válida', formValues: req.body });
  }

  if (type === 'traspaso') {
    if (!from_warehouse_id || !to_warehouse_id) {
      return res.render('movements/import', { warehouses, error: 'Selecciona bodega origen y destino', formValues: req.body });
    }
    if (from_warehouse_id === to_warehouse_id) {
      return res.render('movements/import', { warehouses, error: 'La bodega origen y destino deben ser distintas', formValues: req.body });
    }
  } else if (!warehouse_id) {
    return res.render('movements/import', { warehouses, error: 'Selecciona la bodega', formValues: req.body });
  }

  if (!req.file) {
    return res.render('movements/import', { warehouses, error: 'Selecciona un archivo Excel para cargar', formValues: req.body });
  }

  let parseResult;
  try {
    parseResult = await parseMovementImportFile(req.file.buffer, type, items, itemUnitOptions);
  } catch (err) {
    return res.render('movements/import', { warehouses, error: 'No se pudo leer el archivo. Verifica que sea un Excel válido con el formato de la plantilla.', formValues: req.body });
  }

  const { lines: existingLines, warnings } = parseResult;

  if (existingLines.length === 0) {
    return res.render('movements/import', {
      warehouses, formValues: req.body,
      error: warnings.length > 0
        ? `No se pudo cargar ninguna línea del archivo: ${warnings.join('; ')}`
        : 'El archivo no tiene filas con datos'
    });
  }

  res.render('movements/form', {
    items, warehouses, itemUnitOptions,
    batch: null,
    existingLines,
    prefill: { type, warehouse_id, from_warehouse_id, to_warehouse_id, reason, movement_date, client_name, order_number },
    importWarnings: warnings,
    formError: null,
    errorItemKey: null,
    errorFields: []
  });
}));

function buildExistingLinesForRerender(rawItemsObj, items) {
  const rawItems = rawItemsObj ? Object.values(rawItemsObj) : [];
  return rawItems
    .filter((raw) => raw.item_type && raw.item_id)
    .map((raw) => {
      const found = items.find((it) => it.type === raw.item_type && String(it.id) === String(raw.item_id));
      const typeLabel = raw.item_type === 'product' ? 'Producto' : 'Suministro';
      return {
        itemType: raw.item_type,
        itemId: raw.item_id,
        label: found ? `[${typeLabel}] ${found.sku} — ${found.name}` : '',
        detail: found ? found.detail : '',
        unitId: raw.unit_id || '',
        quantity: raw.quantity || ''
      };
    });
}

async function renderNewMovementError(req, res, message, { errorItemKey = null, errorFields = [] } = {}) {
  const { items, warehouses, itemUnitOptions } = await getItemsFormData();
  const { type, warehouse_id, from_warehouse_id, to_warehouse_id, reason, load_type, movement_date, client_name, order_number } = req.body;
  const existingLines = buildExistingLinesForRerender(req.body.items, items);

  res.render('movements/form', {
    items, warehouses, itemUnitOptions,
    batch: null,
    existingLines,
    prefill: { type, warehouse_id, from_warehouse_id, to_warehouse_id, reason, load_type, movement_date, client_name, order_number },
    importWarnings: null,
    formError: message,
    errorItemKey,
    errorFields
  });
}

router.post('/', requirePermission('movimientos', 'agregar'), asyncHandler(async (req, res) => {
  const { type, warehouse_id, from_warehouse_id, to_warehouse_id, reason, load_type, client_name, order_number } = req.body;

  if (!['in', 'out', 'traspaso'].includes(type)) {
    return renderNewMovementError(req, res, 'Selecciona el tipo de movimiento', { errorFields: ['type'] });
  }

  if (!['materia_prima', 'terminado'].includes(load_type)) {
    return renderNewMovementError(req, res, 'Selecciona el tipo de carga', { errorFields: ['load_type'] });
  }

  const movementDate = parseMovementDate(req.body.movement_date);
  if (!movementDate) {
    return renderNewMovementError(req, res, 'Ingresa una fecha de movimiento válida', { errorFields: ['movement_date'] });
  }

  const { lines, error: parseError, errorItemKey: parseErrorKey } = parseLinesFromBody(req.body, type);
  if (parseError) {
    return renderNewMovementError(req, res, parseError, { errorItemKey: parseErrorKey });
  }

  if (type === 'traspaso') {
    if (!from_warehouse_id || !to_warehouse_id) {
      return renderNewMovementError(req, res, 'Selecciona bodega origen y destino', {
        errorFields: [!from_warehouse_id && 'from_warehouse_id', !to_warehouse_id && 'to_warehouse_id'].filter(Boolean)
      });
    }
    if (from_warehouse_id === to_warehouse_id) {
      return renderNewMovementError(req, res, 'La bodega origen y destino deben ser distintas', {
        errorFields: ['from_warehouse_id', 'to_warehouse_id']
      });
    }
  } else if (!warehouse_id) {
    return renderNewMovementError(req, res, 'Selecciona la bodega', { errorFields: ['warehouse_id'] });
  }

  const warehouseContext = { warehouse_id, from_warehouse_id, to_warehouse_id };
  const { resolved, error: resolveError, errorItemKey: resolveErrorKey } = await resolveLines(db, lines, type, warehouseContext);
  if (resolveError) {
    return renderNewMovementError(req, res, resolveError, { errorItemKey: resolveErrorKey });
  }

  let batchId;
  const tx = await db.beginTransaction();
  try {
    const batchInfo = await tx.prepare(`
      INSERT INTO movement_batches (type, warehouse_id, from_warehouse_id, to_warehouse_id, reason, load_type, client_name, order_number, created_at, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      RETURNING id
    `).run(
      type,
      type === 'traspaso' ? null : warehouse_id,
      type === 'traspaso' ? from_warehouse_id : null,
      type === 'traspaso' ? to_warehouse_id : null,
      reason?.trim() || null,
      load_type,
      cleanText(client_name),
      cleanText(order_number),
      movementDate,
      req.user.id
    );
    batchId = batchInfo.lastInsertRowid;

    await applyResolvedLines(tx, batchId, type, warehouseContext, reason, req.user.id, resolved);
    // Las líneas toman la misma fecha de la hoja para que Kardex y reportes la respeten.
    await tx.prepare('UPDATE movements SET created_at = ? WHERE batch_id = ?').run(movementDate, batchId);

    await tx.commit();
  } catch (err) {
    await tx.rollback();
    return renderNewMovementError(req, res, 'No se pudo registrar el movimiento');
  }

  const typeLabel = type === 'in' ? 'entrada' : type === 'out' ? 'salida' : 'traspaso';
  const itemsSummary = resolved.map((r) => `${r.item.sku || r.item.code} (${r.quantity})`).join(', ');
  await logActivity(req, `Registró una hoja de ${typeLabel} con ${resolved.length} ítem(s): ${itemsSummary}`);

  res.redirect(`/inventario/movimientos/lote/${batchId}`);
}));

router.get('/lote/:id', requirePermission('movimientos', 'consultar'), asyncHandler(async (req, res) => {
  const batch = await db.prepare(`
    SELECT b.*, w.name AS warehouse_name, fromW.name AS from_warehouse_name, toW.name AS to_warehouse_name,
           u.full_name AS created_by_full_name, u.username AS created_by_username
    FROM movement_batches b
    LEFT JOIN warehouses w ON w.id = b.warehouse_id
    LEFT JOIN warehouses fromW ON fromW.id = b.from_warehouse_id
    LEFT JOIN warehouses toW ON toW.id = b.to_warehouse_id
    LEFT JOIN users u ON u.id = b.created_by
    WHERE b.id = ?
  `).get(req.params.id);

  if (!batch) return res.redirect('/inventario/movimientos');

  const lines = await db.prepare(`
    SELECT m.*,
           COALESCE(p.sku, s.code) AS item_code,
           COALESCE(p.name, s.description) AS item_name,
           COALESCE(p.unit_id, s.unit_id) AS item_unit_id,
           p.width, p.length, p.color, p.has_printing, ppc.printing_colors_text,
           p.spec_code, p.spec_brand, p.spec_family,
           baseUnit.name AS unit_name, inputUnit.name AS input_unit_name
    FROM movements m
    LEFT JOIN products p ON p.id = m.product_id
    LEFT JOIN supplies s ON s.id = m.supply_id
    LEFT JOIN units baseUnit ON baseUnit.id = COALESCE(p.unit_id, s.unit_id)
    LEFT JOIN units inputUnit ON inputUnit.id = m.input_unit_id
    LEFT JOIN (
      SELECT product_id, string_agg(color_name, ' / ' ORDER BY position) AS printing_colors_text
      FROM product_printing_colors
      GROUP BY product_id
    ) ppc ON ppc.product_id = p.id
    WHERE m.batch_id = ?
    ORDER BY m.id
  `).all(req.params.id);

  const dispatch = await getDispatchForBatch(batch.id);
  res.render('movements/batch-view', { batch, lines, dispatch, colorHexByName: await getColorHexMap() });
}));

router.get('/lote/:id/edit', requirePermission('movimientos', 'modificar'), asyncHandler(async (req, res) => {
  const lockedBy = await getDispatchForBatch(req.params.id);
  if (lockedBy) return res.redirect(`/inventario/movimientos/lote/${req.params.id}?error=${encodeURIComponent(dispatchLockMessage(lockedBy))}`);
  const batch = await db.prepare('SELECT * FROM movement_batches WHERE id = ?').get(req.params.id);
  if (!batch) return res.redirect('/inventario/movimientos');

  const rawLines = await getBatchLines(batch.id);
  const { items, warehouses, itemUnitOptions } = await getItemsFormData();
  const itemsByKey = new Map(items.map((it) => [`${it.type}:${it.id}`, it]));

  const existingLines = [];
  for (const line of rawLines) {
    if (line.item_type === 'product') {
      const it = itemsByKey.get(`product:${line.product_id}`);
      if (!it) continue;
      existingLines.push({
        itemType: 'product', itemId: it.id,
        label: `[Producto] ${it.sku} — ${it.name}`,
        detail: it.detail, quantity: line.input_quantity, unitId: line.input_unit_id
      });
    } else {
      const it = itemsByKey.get(`supply:${line.supply_id}`);
      if (!it) continue;
      existingLines.push({
        itemType: 'supply', itemId: it.id,
        label: `[Suministro] ${it.sku} — ${it.name}`,
        detail: it.detail, quantity: line.input_quantity, unitId: line.input_unit_id
      });
    }
  }

  batch.movement_date = toLocalInputValue(batch.created_at);
  res.render('movements/form', { items, warehouses, itemUnitOptions, batch, existingLines, prefill: null, importWarnings: null, formError: null, errorItemKey: null, errorFields: [] });
}));

router.post('/lote/:id', requirePermission('movimientos', 'modificar'), asyncHandler(async (req, res) => {
  const lockedBy = await getDispatchForBatch(req.params.id);
  if (lockedBy) return res.redirect(`/inventario/movimientos/lote/${req.params.id}?error=${encodeURIComponent(dispatchLockMessage(lockedBy))}`);
  const batch = await db.prepare('SELECT * FROM movement_batches WHERE id = ?').get(req.params.id);
  if (!batch) return res.redirect('/inventario/movimientos');

  const { type, warehouse_id, from_warehouse_id, to_warehouse_id, reason, load_type, client_name, order_number } = req.body;
  const editUrl = `/inventario/movimientos/lote/${batch.id}/edit`;

  if (!['in', 'out', 'traspaso'].includes(type)) {
    return res.redirect(`${editUrl}?error=Selecciona el tipo de movimiento`);
  }

  if (!['materia_prima', 'terminado'].includes(load_type)) {
    return res.redirect(`${editUrl}?error=Selecciona el tipo de carga`);
  }

  const parsedDate = parseMovementDate(req.body.movement_date);
  if (!parsedDate) {
    return res.redirect(`${editUrl}?error=${encodeURIComponent('Ingresa una fecha de movimiento válida')}`);
  }
  // Si no se cambió la fecha (el input solo maneja minutos), se conservan los segundos originales.
  const movementDate = batch.created_at && parsedDate.slice(0, 16) === String(batch.created_at).slice(0, 16)
    ? batch.created_at
    : parsedDate;

  const { lines, error: parseError } = parseLinesFromBody(req.body, type);
  if (parseError) {
    return res.redirect(`${editUrl}?error=${encodeURIComponent(parseError)}`);
  }

  if (type === 'traspaso') {
    if (!from_warehouse_id || !to_warehouse_id) {
      return res.redirect(`${editUrl}?error=Selecciona bodega origen y destino`);
    }
    if (from_warehouse_id === to_warehouse_id) {
      return res.redirect(`${editUrl}?error=La bodega origen y destino deben ser distintas`);
    }
  } else if (!warehouse_id) {
    return res.redirect(`${editUrl}?error=Selecciona la bodega`);
  }

  const oldLines = await getBatchLines(batch.id);
  const newContext = { warehouse_id, from_warehouse_id, to_warehouse_id };
  const oldContext = {
    warehouse_id: batch.warehouse_id,
    from_warehouse_id: batch.from_warehouse_id,
    to_warehouse_id: batch.to_warehouse_id
  };
  const sameContext = type === batch.type
    && String(newContext.warehouse_id || '') === String(oldContext.warehouse_id || '')
    && String(newContext.from_warehouse_id || '') === String(oldContext.from_warehouse_id || '')
    && String(newContext.to_warehouse_id || '') === String(oldContext.to_warehouse_id || '');

  const oldByKey = new Map();
  for (const line of oldLines) {
    const itemId = line.product_id || line.supply_id;
    oldByKey.set(`${line.item_type}:${itemId}`, { itemId, itemType: line.item_type, qty: line.quantity });
  }

  const tx = await db.beginTransaction();
  try {
    const resolved = [];
    const newByKey = new Map();
    for (const line of lines) {
      const { item, convertedQty, error } = await resolveLineQuantity(tx, line);
      if (error) throw new Error(error);
      const key = `${line.item_type}:${item.id}`;
      newByKey.set(key, { item, convertedQty });
      resolved.push({ ...line, item, convertedQty });
    }

    const allKeys = new Set([...oldByKey.keys(), ...newByKey.keys()]);
    for (const key of allKeys) {
      const oldEntry = oldByKey.get(key);
      const newEntry = newByKey.get(key);
      const itemType = oldEntry?.itemType || key.split(':')[0];
      const itemId = oldEntry?.itemId || newEntry?.item.id;
      let label = `#${itemId}`;
      if (newEntry?.item) {
        label = `${newEntry.item.sku || newEntry.item.code} — ${newEntry.item.name || newEntry.item.description}`;
      } else {
        const itemTable = itemType === 'product' ? 'products' : 'supplies';
        const existingItem = await tx.prepare(`SELECT * FROM ${itemTable} WHERE id = ?`).get(itemId);
        if (existingItem) label = `${existingItem.sku || existingItem.code} — ${existingItem.name || existingItem.description}`;
      }

      if (sameContext) {
        const result = await applyLineDelta(tx, type, newContext, itemType, itemId, label, oldEntry?.qty || 0, newEntry?.convertedQty || 0);
        if (!result.ok) throw new Error(result.error);
      } else {
        if (oldEntry) {
          const result = await applyLineDelta(tx, batch.type, oldContext, itemType, itemId, label, oldEntry.qty, 0);
          if (!result.ok) throw new Error(result.error);
        }
        if (newEntry) {
          const result = await applyLineDelta(tx, type, newContext, itemType, itemId, label, 0, newEntry.convertedQty);
          if (!result.ok) throw new Error(result.error);
        }
      }
    }

    await tx.prepare('DELETE FROM movements WHERE batch_id = ?').run(batch.id);
    await tx.prepare(`
      UPDATE movement_batches
      SET type = ?, warehouse_id = ?, from_warehouse_id = ?, to_warehouse_id = ?, reason = ?, load_type = ?,
          client_name = ?, order_number = ?, created_at = ?
      WHERE id = ?
    `).run(
      type,
      type === 'traspaso' ? null : warehouse_id,
      type === 'traspaso' ? from_warehouse_id : null,
      type === 'traspaso' ? to_warehouse_id : null,
      reason?.trim() || null,
      load_type,
      cleanText(client_name),
      cleanText(order_number),
      movementDate,
      batch.id
    );

    await insertMovementRows(tx, batch.id, type, newContext, reason, batch.created_by, resolved);
    await tx.prepare('UPDATE movements SET created_at = ? WHERE batch_id = ?').run(movementDate, batch.id);

    await tx.commit();

    const itemsSummary = resolved.map((r) => `${r.item.sku || r.item.code} (${r.quantity})`).join(', ');
    await logActivity(req, `Editó la hoja de movimiento #${batch.id}: ${itemsSummary}`);
  } catch (err) {
    await tx.rollback();
    return res.redirect(`${editUrl}?error=${encodeURIComponent(err.message || 'No se pudo guardar el movimiento')}`);
  }

  res.redirect(`/inventario/movimientos/lote/${batch.id}`);
}));

router.post('/lote/:id/delete', requirePermission('movimientos', 'eliminar'), asyncHandler(async (req, res) => {
  const lockedBy = await getDispatchForBatch(req.params.id);
  if (lockedBy) return res.redirect(`/inventario/movimientos/lote/${req.params.id}?error=${encodeURIComponent(dispatchLockMessage(lockedBy))}`);
  const batch = await db.prepare('SELECT * FROM movement_batches WHERE id = ?').get(req.params.id);
  if (!batch) return res.redirect('/inventario/movimientos');

  const oldLines = await getBatchLines(batch.id);

  const tx = await db.beginTransaction();
  try {
    for (const line of oldLines) {
      const check = await canReverseLine(tx, line);
      if (!check.ok) throw new Error(check.error);
      await reverseLineEffect(tx, line);
    }

    await tx.prepare('DELETE FROM movement_batches WHERE id = ?').run(batch.id);
    await tx.commit();

    await logActivity(req, `Eliminó la hoja de movimiento #${batch.id} y revirtió su efecto en el stock`);
  } catch (err) {
    await tx.rollback();
    return res.redirect(`/inventario/movimientos/lote/${batch.id}?error=${encodeURIComponent(err.message || 'No se pudo eliminar el movimiento')}`);
  }

  res.redirect('/inventario/movimientos');
}));

router.get('/:id', requirePermission('movimientos', 'consultar'), asyncHandler(async (req, res) => {
  const movement = await db.prepare(`
    SELECT m.*,
           COALESCE(p.sku, s.code) AS item_code,
           COALESCE(p.name, s.description) AS item_name,
           COALESCE(p.unit_id, s.unit_id) AS item_unit_id,
           COALESCE(p.category_id, s.category_id) AS category_id,
           c.name AS category_name,
           p.color, p.width, p.length, p.thickness,
           p.has_fuelle, p.fuelle_type, p.fuelle_measure_1, p.fuelle_measure_2,
           p.has_printing, p.printing_type, p.printing_side, p.printing_reference, p.printing_colors,
           p.spec_code, p.spec_brand, p.spec_family, p.spec_presentation,
           baseUnit.name AS unit_name, inputUnit.name AS input_unit_name,
           w.name AS warehouse_name, fromW.name AS from_warehouse_name, toW.name AS to_warehouse_name,
           u.full_name AS created_by_full_name, u.username AS created_by_username
    FROM movements m
    LEFT JOIN products p ON p.id = m.product_id
    LEFT JOIN supplies s ON s.id = m.supply_id
    LEFT JOIN categories c ON c.id = COALESCE(p.category_id, s.category_id)
    LEFT JOIN units baseUnit ON baseUnit.id = COALESCE(p.unit_id, s.unit_id)
    LEFT JOIN units inputUnit ON inputUnit.id = m.input_unit_id
    LEFT JOIN warehouses w ON w.id = m.warehouse_id
    LEFT JOIN warehouses fromW ON fromW.id = m.from_warehouse_id
    LEFT JOIN warehouses toW ON toW.id = m.to_warehouse_id
    LEFT JOIN users u ON u.id = m.created_by
    WHERE m.id = ?
  `).get(req.params.id);

  if (!movement) return res.redirect('/inventario/movimientos');

  if (movement.batch_id) {
    return res.redirect(`/inventario/movimientos/lote/${movement.batch_id}`);
  }

  const categories = await db.prepare('SELECT * FROM categories').all();
  const categoriesById = Object.fromEntries(categories.map((c) => [c.id, c]));
  const fixedCategoryName = getFixedCategoryName(movement.category_id, categoriesById);

  const showDimensions = movement.item_type === 'product' && DIMENSION_CATEGORIES.includes(fixedCategoryName);
  const showSpecs = movement.item_type === 'product' && SPEC_CATEGORIES.includes(fixedCategoryName);
  const showPrinting = movement.item_type === 'product' && !!movement.has_printing;

  res.render('movements/view', { movement, showDimensions, showSpecs, showPrinting, colorHexByName: await getColorHexMap() });
}));

export default router;
