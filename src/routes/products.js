import { Router } from 'express';
import multer from 'multer';
import { ivaRate, selectableRates } from '../einvoice/catalogs.js';
import db from '../db/index.js';
import { hasPermission, requirePermission } from '../auth.js';
import { buildTemplateWorkbook, buildExportWorkbook, importFromBuffer, MAX_IMPORT_PRINTING_COLORS } from '../bulkImport.js';
import { asyncHandler } from '../asyncHandler.js';
import { logActivity } from '../activityLog.js';
import { getColorHexMap } from '../colorPalette.js';
import { imageIdOrNull } from '../orderImages.js';
import { documentTheme } from '../pdfTheme.js';
import { compositionChoices, getProductComposition, parseComposition, saveProductComposition } from '../productComposition.js';
import { PRODUCT_TYPES, createLabel, getLabels, labelExists, parseLabelChoice, parseProductType } from '../productLabels.js';

const router = Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });
const PRODUCT_WINDOW_KEYS = ['materia_prima', 'produccion', 'terminado'];
const MAX_CONVERSIONS = 4;
const MAX_PRINTING_COLORS = 10;
const PRINTING_TYPES = ['serigrafia', 'flexografia'];
const PRINTING_SIDES = ['anverso', 'reverso', 'anverso_reverso'];
const FUELLE_TYPES = ['lateral', 'fondo', 'superior_fondo'];

function getProductOr404(id) {
  return db.prepare(`
    SELECT p.*, img.filename AS printing_image_name
    FROM products p
    LEFT JOIN sales_item_images img ON img.id = p.printing_image_id
    WHERE p.id = ?
  `).get(id);
}

// Imagen de referencia de impresión (subida desde la orden de pedido): solo se enlaza si existe.
async function existingImageId(id) {
  if (!id) return null;
  const image = await db.prepare('SELECT id FROM sales_item_images WHERE id = ?').get(id);
  return image ? image.id : null;
}

async function getCategoryOptions() {
  const categories = await db.prepare('SELECT * FROM categories ORDER BY name').all();
  const topLevel = categories.filter((c) => !c.parent_id);

  const options = [];
  topLevel.forEach((parent) => {
    const terminado = parent.name === 'Producto Terminado';
    options.push({ id: parent.id, label: parent.name, terminado });
    categories
      .filter((c) => c.parent_id === parent.id)
      .forEach((sub) => options.push({ id: sub.id, label: `— ${sub.name}`, terminado }));
  });
  return options;
}

function getUnits() {
  return db.prepare('SELECT * FROM units ORDER BY name').all();
}

function getColors() {
  return db.prepare('SELECT * FROM colors ORDER BY name').all();
}

function getSelectedColorTokens(product) {
  if (!product?.color) return [];
  return product.color.split('/').map((s) => s.trim()).filter(Boolean);
}

async function getProductPrintingColors(productId) {
  const rows = await db.prepare('SELECT color_name FROM product_printing_colors WHERE product_id = ? ORDER BY position').all(productId);
  return rows.map((r) => r.color_name);
}

async function saveProductPrintingColors(productId, colorNames) {
  await db.prepare('DELETE FROM product_printing_colors WHERE product_id = ?').run(productId);
  for (let i = 0; i < colorNames.length; i++) {
    await db.prepare('INSERT INTO product_printing_colors (product_id, position, color_name) VALUES (?, ?, ?)')
      .run(productId, i + 1, colorNames[i]);
  }
}

async function getFixedCategoryTree(name) {
  const top = await db.prepare('SELECT * FROM categories WHERE name = ? AND parent_id IS NULL').get(name);
  if (!top) return { top: null, categoryIds: [] };

  const subIds = (await db.prepare('SELECT id FROM categories WHERE parent_id = ?').all(top.id)).map((c) => c.id);
  return { top, categoryIds: [top.id, ...subIds] };
}

function listProductsByFixedCategory(categoryName, view) {
  return asyncHandler(async (req, res) => {
    const { top, categoryIds } = await getFixedCategoryTree(categoryName);
    const search = req.query.q?.trim() || '';
    const measures = req.query.medidas?.trim() || '';
    const color = req.query.color?.trim() || '';
    const brand = req.query.marca?.trim() || '';
    const family = req.query.familia?.trim() || '';
    const subcategoryId = Number(req.query.categoria) || null;

    // Subcategorías creadas dentro de la categoría fija (lista desplegable del filtro).
    const subcategories = top
      ? await db.prepare('SELECT id, name FROM categories WHERE parent_id = ? ORDER BY name').all(top.id)
      : [];
    const selectedCategoryId = subcategoryId && categoryIds.includes(subcategoryId) ? subcategoryId : null;

    let products = [];
    if (categoryIds.length > 0) {
      const placeholders = categoryIds.map(() => '?').join(', ');
      const conditions = [`p.category_id IN (${placeholders})`, '(p.name ILIKE ? OR p.sku ILIKE ?)'];
      const params = [...categoryIds, `%${search}%`, `%${search}%`];

      if (measures) {
        conditions.push("(COALESCE(p.width::text, '') || 'x' || COALESCE(p.length::text, '')) ILIKE ?");
        params.push(`%${measures.replace(/x/gi, 'x')}%`);
      }
      if (color) {
        conditions.push('p.color ILIKE ?');
        params.push(`%${color}%`);
      }
      if (brand) {
        conditions.push('p.spec_brand ILIKE ?');
        params.push(`%${brand}%`);
      }
      if (family) {
        conditions.push('p.spec_family ILIKE ?');
        params.push(`%${family}%`);
      }
      if (selectedCategoryId) {
        conditions.push('p.category_id = ?');
        params.push(selectedCategoryId);
      }

      products = await db.prepare(`
        SELECT p.*, c.name AS category_name, u.name AS unit_name, ppc.printing_colors_text
        FROM products p
        LEFT JOIN categories c ON c.id = p.category_id
        LEFT JOIN units u ON u.id = p.unit_id
        LEFT JOIN (
          SELECT product_id, string_agg(color_name, ' / ' ORDER BY position) AS printing_colors_text
          FROM product_printing_colors
          GROUP BY product_id
        ) ppc ON ppc.product_id = p.id
        WHERE ${conditions.join(' AND ')}
        ORDER BY p.name
      `).all(...params);
    }

    const importResult = req.session.importResult || null;
    delete req.session.importResult;

    res.render(view, {
      products, search, measures, color, brand, family,
      subcategories, selectedCategoryId,
      colors: await getColors(),
      topCategoryId: top?.id || '', importResult, colorHexByName: await getColorHexMap()
    });
  });
}

const BULK_IMPORT_TYPES = {
  'materia-prima': { type: 'materia_prima', windowKey: 'materia_prima' },
  'produccion': { type: 'produccion', windowKey: 'produccion' },
  'terminado': { type: 'terminado', windowKey: 'terminado' }
};

function registerBulkRoutes(slug) {
  const { type, windowKey } = BULK_IMPORT_TYPES[slug];

  router.get(`/${slug}/plantilla`, requirePermission(windowKey, 'agregar'), asyncHandler(async (req, res) => {
    const workbook = await buildTemplateWorkbook(type);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="plantilla-${slug}.xlsx"`);
    await workbook.xlsx.write(res);
    res.end();
  }));

  router.post(`/${slug}/importar`, requirePermission(windowKey, 'agregar'), upload.single('file'), asyncHandler(async (req, res) => {
    if (!req.file) {
      return res.redirect(`/inventario/productos/${slug}?error=Selecciona un archivo Excel para importar`);
    }

    try {
      req.session.importResult = await importFromBuffer(type, req.file.buffer);
      await logActivity(req, `Importó ${req.session.importResult.created} producto(s) desde Excel en ${slug}`);
    } catch (err) {
      req.session.importResult = { created: 0, errors: ['No se pudo leer el archivo. Verifica que sea el formato de la plantilla descargada.'] };
    }

    res.redirect(`/inventario/productos/${slug}`);
  }));
}

const FIXED_CATEGORY_SLUGS = {
  'Materia Prima': 'materia-prima',
  'Producto en Producción': 'produccion',
  'Producto Terminado': 'terminado'
};

// Datos breves del producto recién guardado para el cuadro de "guardado exitoso".
async function getSavedNotice(query) {
  const id = Number(query.saved);
  if (!Number.isInteger(id) || id <= 0) return null;
  const product = await db.prepare(`
    SELECT p.id, p.sku, p.name, p.color, c.name AS category_name, parent.name AS parent_category_name
    FROM products p
    LEFT JOIN categories c ON c.id = p.category_id
    LEFT JOIN categories parent ON parent.id = c.parent_id
    WHERE p.id = ?
  `).get(id);
  if (!product) return null;
  return {
    id: product.id,
    action: query.saved_action === 'created' ? 'created' : 'updated',
    sku: product.sku,
    name: product.name,
    color: product.color,
    category: product.parent_category_name
      ? `${product.parent_category_name} / ${product.category_name}`
      : (product.category_name || 'Sin categoría')
  };
}

async function getProductListUrl(categoryId) {
  if (categoryId) {
    const category = await db.prepare('SELECT * FROM categories WHERE id = ?').get(categoryId);
    const top = category?.parent_id
      ? await db.prepare('SELECT * FROM categories WHERE id = ?').get(category.parent_id)
      : category;
    const slug = top ? FIXED_CATEGORY_SLUGS[top.name] : null;
    if (slug) return `/inventario/productos/${slug}`;
  }
  return '/inventario/productos';
}

const FIXED_CATEGORY_WINDOW_KEYS = {
  'Materia Prima': 'materia_prima',
  'Producto en Producción': 'produccion',
  'Producto Terminado': 'terminado'
};

async function getWindowKeyForCategory(categoryId) {
  if (!categoryId) return null;
  const category = await db.prepare('SELECT * FROM categories WHERE id = ?').get(categoryId);
  const top = category?.parent_id
    ? await db.prepare('SELECT * FROM categories WHERE id = ?').get(category.parent_id)
    : category;
  return top ? FIXED_CATEGORY_WINDOW_KEYS[top.name] || null : null;
}

// Tipo de producto y etiqueta: solo para Producto Terminado (el tipo es obligatorio ahí).
async function parseTerminadoData(body) {
  const windowKey = await getWindowKeyForCategory(body.category_id);
  if (windowKey !== 'terminado') return { data: { product_type: null, label_id: null } };
  const productType = parseProductType(body.product_type);
  if (!productType) return { error: 'Selecciona el tipo de producto (Funda, Rollo o Lámina)' };
  const { labelId, error } = parseLabelChoice(body);
  if (error) return { error };
  if (labelId && !(await labelExists(db, labelId))) return { error: 'La etiqueta elegida ya no existe' };
  return { data: { product_type: productType, label_id: labelId } };
}

// Colores del logo de la empresa para el formulario.
async function brandTheme() {
  return documentTheme((await db.prepare('SELECT * FROM company_settings WHERE id = 1').get()) || {});
}

// Tipo de resina y tipo de uso: obligatorios en Producto Terminado (en otras categorías se vacían).
async function parseCompositionData(body, productId = null) {
  const windowKey = await getWindowKeyForCategory(body.category_id);
  if (windowKey !== 'terminado') return { composition: { resinType: null, useTypes: [] } };
  const parsed = parseComposition(body, await compositionChoices(db, await getProductComposition(db, productId)), { required: true });
  return parsed.error ? { error: parsed.error } : { composition: parsed };
}

function requireProductPermission(action) {
  return asyncHandler(async (req, res, next) => {
    let categoryId = req.body?.category_id || req.query?.category_id;
    if (!categoryId && req.params?.id) {
      const product = await db.prepare('SELECT category_id FROM products WHERE id = ?').get(req.params.id);
      categoryId = product?.category_id;
    }

    const windowKey = await getWindowKeyForCategory(categoryId);
    const keysToCheck = windowKey ? [windowKey] : PRODUCT_WINDOW_KEYS;
    const allowed = keysToCheck.some((key) => hasPermission(req.user, key, action));

    if (!allowed) {
      return res.status(403).render('403', { windowKey: windowKey || 'productos', action });
    }
    next();
  });
}

async function getProductConversions(productId) {
  const rows = await db.prepare(`
    SELECT * FROM product_unit_conversions WHERE product_id = ? ORDER BY id
  `).all(productId);

  const padded = rows.slice(0, MAX_CONVERSIONS);
  while (padded.length < MAX_CONVERSIONS) padded.push(null);
  return padded;
}

async function saveProductConversions(productId, body) {
  await db.prepare('DELETE FROM product_unit_conversions WHERE product_id = ?').run(productId);

  for (let i = 1; i <= MAX_CONVERSIONS; i++) {
    const base = Number(body[`conv_base_${i}`]);
    const unitId = body[`conv_unit_${i}`];
    const target = Number(body[`conv_qty_${i}`]);

    if (base > 0 && target > 0 && unitId) {
      await db.prepare(`
        INSERT INTO product_unit_conversions (product_id, base_quantity, target_unit_id, target_quantity)
        VALUES (?, ?, ?, ?)
      `).run(productId, base, unitId, target);
    }
  }
}

function parseProductExtras(body) {
  const hasPrinting = body.has_printing === 'on' || body.has_printing === '1' || body.has_printing === 'true';
  const hasFuelle = body.has_fuelle === 'on' || body.has_fuelle === '1' || body.has_fuelle === 'true';

  const selectedColors = Array.isArray(body.colors) ? body.colors : (body.colors ? [body.colors] : []);

  const extras = {
    width: body.width ? Number(body.width) : null,
    length: body.length ? Number(body.length) : null,
    thickness: body.thickness ? Number(body.thickness) : null,
    color: selectedColors.length > 0 ? selectedColors.join(' / ') : null,
    has_printing: hasPrinting ? 1 : 0,
    printing_type: null,
    printing_side: null,
    printing_reference: null,
    printing_colors: null,
    printing_image_id: null,
    printingColorNames: [],
    has_fuelle: hasFuelle ? 1 : 0,
    fuelle_type: null,
    fuelle_measure_1: null,
    fuelle_measure_2: null,
    spec_code: body.spec_code?.trim() || null,
    spec_brand: body.spec_brand?.trim() || null,
    spec_family: body.spec_family?.trim() || null,
    spec_presentation: body.spec_presentation?.trim() || null
  };

  if (hasPrinting) {
    if (!PRINTING_TYPES.includes(body.printing_type)) {
      return { error: 'Selecciona un tipo de impresión válido' };
    }
    if (!PRINTING_SIDES.includes(body.printing_side)) {
      return { error: 'Selecciona el lado de impresión' };
    }

    const colorsCount = body.printing_colors ? Number(body.printing_colors) : null;
    if (!colorsCount || colorsCount < 1 || colorsCount > MAX_PRINTING_COLORS) {
      return { error: `Ingresa una cantidad de colores de impresión válida (1 a ${MAX_PRINTING_COLORS})` };
    }

    const printingColorNames = [];
    for (let i = 1; i <= colorsCount; i++) {
      const name = body[`printing_color_${i}`]?.trim();
      if (!name) {
        return { error: `Selecciona el Color ${i} de impresión en la paleta` };
      }
      printingColorNames.push(name);
    }

    extras.printing_type = body.printing_type;
    extras.printing_side = body.printing_side;
    extras.printing_reference = body.printing_reference?.trim() || null;
    extras.printing_image_id = imageIdOrNull(body.printing_image_id);
    extras.printing_colors = colorsCount;
    extras.printingColorNames = printingColorNames;
  }

  if (hasFuelle) {
    if (!FUELLE_TYPES.includes(body.fuelle_type)) {
      return { error: 'Selecciona el tipo de fuelle' };
    }
    extras.fuelle_type = body.fuelle_type;
    extras.fuelle_measure_1 = body.fuelle_measure_1 ? Number(body.fuelle_measure_1) : null;
    extras.fuelle_measure_2 = body.fuelle_type === 'superior_fondo' && body.fuelle_measure_2
      ? Number(body.fuelle_measure_2)
      : null;
  }

  return { extras };
}

router.get('/', requireProductPermission('consultar'), asyncHandler(async (req, res) => {
  const search = req.query.q?.trim() || '';
  const products = await db.prepare(`
    SELECT p.*, c.name AS category_name, parent.name AS parent_category_name, u.name AS unit_name
    FROM products p
    LEFT JOIN categories c ON c.id = p.category_id
    LEFT JOIN categories parent ON parent.id = c.parent_id
    LEFT JOIN units u ON u.id = p.unit_id
    WHERE p.name ILIKE ? OR p.sku ILIKE ?
    ORDER BY p.name
  `).all(`%${search}%`, `%${search}%`);

  res.render('products/list', { products, search, colorHexByName: await getColorHexMap() });
}));

router.get('/materia-prima', requirePermission('materia_prima', 'consultar'), listProductsByFixedCategory('Materia Prima', 'products/list-materia-prima'));
router.get('/produccion', requirePermission('produccion', 'consultar'), listProductsByFixedCategory('Producto en Producción', 'products/list-produccion'));
router.get('/terminado', requirePermission('terminado', 'consultar'), listProductsByFixedCategory('Producto Terminado', 'products/list-terminado'));

registerBulkRoutes('materia-prima');
registerBulkRoutes('produccion');
registerBulkRoutes('terminado');

router.get('/new', requireProductPermission('agregar'), asyncHandler(async (req, res) => {
  const preselectCategoryId = req.query.category_id ? Number(req.query.category_id) : null;
  const modal = req.query.modal === '1';

  let product = null;
  let printingColors = [];
  if (modal) {
    const q = req.query;
    product = {
      sku: q.sku || '', name: q.name || '',
      unit_id: q.unit_id ? Number(q.unit_id) : null,
      color: q.color || null,
      width: q.width || null, length: q.length || null, thickness: q.thickness || null,
      has_fuelle: q.has_fuelle === '1' ? 1 : 0,
      fuelle_type: q.fuelle_type || null,
      fuelle_measure_1: q.fuelle_measure_1 || null,
      fuelle_measure_2: q.fuelle_measure_2 || null,
      has_printing: q.has_printing === '1' ? 1 : 0,
      printing_type: q.printing_type || null,
      printing_side: q.printing_side || null,
      printing_reference: q.printing_reference || '',
      printing_colors: q.printing_colors || null,
      product_type: parseProductType(q.product_type),
      label_id: Number(q.label_id) || null,
      printing_image_id: q.has_printing === '1' ? await existingImageId(imageIdOrNull(q.printing_image_id)) : null
    };
    if (product.printing_image_id) {
      product.printing_image_name = (await db.prepare('SELECT filename FROM sales_item_images WHERE id = ?').get(product.printing_image_id))?.filename || '';
    }
    printingColors = q.printing_colors_prefill ? String(q.printing_colors_prefill).split(',').filter(Boolean) : [];
  }

  res.render('products/form', {
    ivaRates: selectableRates(),
    product,
    categoryOptions: await getCategoryOptions(),
    units: await getUnits(),
    colors: await getColors(),
    selectedColors: getSelectedColorTokens(product),
    printingColors,
    maxPrintingColors: MAX_PRINTING_COLORS,
    conversions: Array(MAX_CONVERSIONS).fill(null),
    preselectCategoryId,
    cancelUrl: await getProductListUrl(preselectCategoryId),
    modal,
    savedNotice: modal ? null : await getSavedNotice(req.query),
    colorHexByName: await getColorHexMap(),
    labels: await getLabels(db),
    productTypes: PRODUCT_TYPES,
    compositionOptions: await compositionChoices(db),
    theme: await brandTheme(),
    composition: { resinType: null, useTypes: [] }
  });
}));

router.post('/', requireProductPermission('agregar'), asyncHandler(async (req, res) => {
  // El stock no se recibe del formulario: todo producto nuevo empieza en 0 y se carga con Movimientos.
  const { sku, name, category_id, unit_id, min_stock, description } = req.body;
  const modal = req.body.modal === '1';
  const modalParam = modal ? '&modal=1' : '';
  const categoryParam = category_id ? `&category_id=${category_id}` : '';

  if (!sku?.trim() || !name?.trim() || !unit_id) {
    return res.redirect(`/inventario/productos/new?error=SKU, nombre y unidad de medida son obligatorios${categoryParam}${modalParam}`);
  }

  const { extras, error } = parseProductExtras(req.body);
  if (error) {
    return res.redirect(`/inventario/productos/new?error=${encodeURIComponent(error)}${categoryParam}${modalParam}`);
  }
  const terminado = await parseTerminadoData(req.body);
  if (terminado.error) {
    return res.redirect(`/inventario/productos/new?error=${encodeURIComponent(terminado.error)}${categoryParam}${modalParam}`);
  }
  const composition = await parseCompositionData(req.body);
  if (composition.error) {
    return res.redirect(`/inventario/productos/new?error=${encodeURIComponent(composition.error)}${categoryParam}${modalParam}`);
  }

  let productId;
  try {
    const info = await db.prepare(`
      INSERT INTO products (
        sku, name, category_id, unit_id, quantity, min_stock, description,
        width, length, thickness, color,
        has_printing, printing_type, printing_side, printing_reference, printing_colors,
        has_fuelle, fuelle_type, fuelle_measure_1, fuelle_measure_2,
        spec_code, spec_brand, spec_family, spec_presentation, printing_image_id, product_type, label_id, iva_rate_code
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      RETURNING id
    `).run(
      sku.trim(),
      name.trim(),
      category_id || null,
      unit_id,
      0,
      Number(min_stock) || 0,
      description?.trim() || null,
      extras.width,
      extras.length,
      extras.thickness,
      extras.color,
      extras.has_printing,
      extras.printing_type,
      extras.printing_side,
      extras.printing_reference,
      extras.printing_colors,
      extras.has_fuelle,
      extras.fuelle_type,
      extras.fuelle_measure_1,
      extras.fuelle_measure_2,
      extras.spec_code,
      extras.spec_brand,
      extras.spec_family,
      extras.spec_presentation,
      await existingImageId(extras.printing_image_id),
      terminado.data.product_type,
      terminado.data.label_id,
      ivaRate(req.body.iva_rate_code)?.code || null
    );
    productId = info.lastInsertRowid;
  } catch (err) {
    return res.redirect(`/inventario/productos/new?error=Ya existe un producto con ese SKU${categoryParam}${modalParam}`);
  }

  await saveProductConversions(productId, req.body);
  await saveProductPrintingColors(productId, extras.printingColorNames);
  await saveProductComposition(db, productId, composition.composition);

  await logActivity(req, `Creó el producto "${sku.trim()} — ${name.trim()}"`);

  if (modal) {
    const created = await getProductOr404(productId);
    const printingColorsText = extras.printingColorNames.length ? extras.printingColorNames.join(' / ') : null;
    return res.render('products/created', { product: created, printingColorsText });
  }

  // Se queda en "Nuevo producto" (misma categoría) y muestra el cuadro de guardado exitoso.
  const keepCategory = category_id ? `category_id=${encodeURIComponent(category_id)}&` : '';
  res.redirect(`/inventario/productos/new?${keepCategory}saved=${productId}&saved_action=created`);
}));

// Crea una etiqueta desde el formulario de producto (responde JSON).
router.post('/etiquetas', requireProductPermission('agregar'), asyncHandler(async (req, res) => {
  const { label, existed, error } = await createLabel(db, req.body.name);
  if (error) return res.status(400).json({ error });
  if (!existed) await logActivity(req, `Creó la etiqueta "${label.name}"`);
  res.json({ label, existed });
}));

router.post('/bulk-delete', requireProductPermission('eliminar'), asyncHandler(async (req, res) => {
  const redirectTo = req.body.redirect_to || '/inventario/productos';
  const rawIds = Array.isArray(req.body.ids) ? req.body.ids : (req.body.ids ? [req.body.ids] : []);
  const ids = rawIds.map(Number).filter((n) => Number.isInteger(n));

  if (ids.length === 0) {
    return res.redirect(redirectTo);
  }

  let categoryFilterIds = null;
  const topCategoryId = Number(req.body.category_id) || null;
  if (topCategoryId) {
    const top = await db.prepare('SELECT * FROM categories WHERE id = ?').get(topCategoryId);
    if (top) {
      const subIds = (await db.prepare('SELECT id FROM categories WHERE parent_id = ?').all(top.id)).map((c) => c.id);
      categoryFilterIds = [top.id, ...subIds];
    }
  }

  const placeholders = ids.map(() => '?').join(', ');
  const conditions = [`id IN (${placeholders})`];
  const params = [...ids];

  if (categoryFilterIds) {
    const categoryPlaceholders = categoryFilterIds.map(() => '?').join(', ');
    conditions.push(`category_id IN (${categoryPlaceholders})`);
    params.push(...categoryFilterIds);
  }

  const whereClause = conditions.join(' AND ');
  const products = await db.prepare(`SELECT * FROM products WHERE ${whereClause}`).all(...params);

  if (products.length > 0) {
    await db.prepare(`DELETE FROM products WHERE ${whereClause}`).run(...params);
    const labels = products.map((p) => `${p.sku} — ${p.name}`).join(', ');
    await logActivity(req, `Eliminó ${products.length} producto(s): ${labels}`);
  }

  res.redirect(redirectTo);
}));

router.post('/export', requireProductPermission('consultar'), asyncHandler(async (req, res) => {
  const redirectTo = req.body.redirect_to || '/inventario/productos';
  const rawIds = Array.isArray(req.body.ids) ? req.body.ids : (req.body.ids ? [req.body.ids] : []);
  const ids = rawIds.map(Number).filter((n) => Number.isInteger(n));

  if (ids.length === 0) {
    return res.redirect(redirectTo);
  }

  const topCategoryId = Number(req.body.category_id) || null;
  const type = await getWindowKeyForCategory(topCategoryId);
  if (!type) {
    return res.redirect(redirectTo);
  }

  const placeholders = ids.map(() => '?').join(', ');
  const products = await db.prepare(`
    SELECT p.*, c.name AS category_name, u.name AS unit_name
    FROM products p
    LEFT JOIN categories c ON c.id = p.category_id
    LEFT JOIN units u ON u.id = p.unit_id
    WHERE p.id IN (${placeholders})
    ORDER BY p.name
  `).all(...ids);

  if (type !== 'materia_prima') {
    const printingRows = await db.prepare(`
      SELECT product_id, position, color_name FROM product_printing_colors WHERE product_id IN (${placeholders})
    `).all(...ids);
    const byProduct = {};
    printingRows.forEach((r) => {
      byProduct[r.product_id] = byProduct[r.product_id] || {};
      byProduct[r.product_id][r.position] = r.color_name;
    });
    products.forEach((p) => {
      const positions = byProduct[p.id] || {};
      for (let i = 1; i <= MAX_IMPORT_PRINTING_COLORS; i++) {
        p[`printing_color_${i}`] = positions[i] || '';
      }
    });
  }

  const workbook = await buildExportWorkbook(type, products);
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="productos-${type}-exportados.xlsx"`);
  await workbook.xlsx.write(res);
  res.end();
}));

router.get('/:id/edit', requireProductPermission('modificar'), asyncHandler(async (req, res) => {
  const product = await getProductOr404(req.params.id);
  if (!product) return res.redirect('/inventario/productos');
  const composition = await getProductComposition(db, product.id);

  res.render('products/form', {
    ivaRates: selectableRates(),
    product,
    categoryOptions: await getCategoryOptions(),
    units: await getUnits(),
    colors: await getColors(),
    selectedColors: getSelectedColorTokens(product),
    printingColors: await getProductPrintingColors(product.id),
    maxPrintingColors: MAX_PRINTING_COLORS,
    conversions: await getProductConversions(product.id),
    preselectCategoryId: null,
    cancelUrl: await getProductListUrl(product.category_id),
    savedNotice: await getSavedNotice(req.query),
    colorHexByName: await getColorHexMap(),
    labels: await getLabels(db),
    productTypes: PRODUCT_TYPES,
    compositionOptions: await compositionChoices(db, composition),
    theme: await brandTheme(),
    composition
  });
}));

router.post('/:id', requireProductPermission('modificar'), asyncHandler(async (req, res) => {
  const { sku, name, category_id, unit_id, min_stock, description } = req.body;

  if (!sku?.trim() || !name?.trim() || !unit_id) {
    return res.redirect(`/inventario/productos/${req.params.id}/edit?error=SKU, nombre y unidad de medida son obligatorios`);
  }

  const { extras, error } = parseProductExtras(req.body);
  if (error) {
    return res.redirect(`/inventario/productos/${req.params.id}/edit?error=${encodeURIComponent(error)}`);
  }
  const terminado = await parseTerminadoData(req.body);
  if (terminado.error) {
    return res.redirect(`/inventario/productos/${req.params.id}/edit?error=${encodeURIComponent(terminado.error)}`);
  }
  const composition = await parseCompositionData(req.body, req.params.id);
  if (composition.error) {
    return res.redirect(`/inventario/productos/${req.params.id}/edit?error=${encodeURIComponent(composition.error)}`);
  }

  try {
    await db.prepare(`
      UPDATE products
      SET sku = ?, name = ?, category_id = ?, unit_id = ?, min_stock = ?, description = ?,
          width = ?, length = ?, thickness = ?, color = ?,
          has_printing = ?, printing_type = ?, printing_side = ?, printing_reference = ?, printing_colors = ?,
          has_fuelle = ?, fuelle_type = ?, fuelle_measure_1 = ?, fuelle_measure_2 = ?,
          spec_code = ?, spec_brand = ?, spec_family = ?, spec_presentation = ?, printing_image_id = ?,
          product_type = ?, label_id = ?, iva_rate_code = ?
      WHERE id = ?
    `).run(
      sku.trim(),
      name.trim(),
      category_id || null,
      unit_id,
      Number(min_stock) || 0,
      description?.trim() || null,
      extras.width,
      extras.length,
      extras.thickness,
      extras.color,
      extras.has_printing,
      extras.printing_type,
      extras.printing_side,
      extras.printing_reference,
      extras.printing_colors,
      extras.has_fuelle,
      extras.fuelle_type,
      extras.fuelle_measure_1,
      extras.fuelle_measure_2,
      extras.spec_code,
      extras.spec_brand,
      extras.spec_family,
      extras.spec_presentation,
      await existingImageId(extras.printing_image_id),
      terminado.data.product_type,
      terminado.data.label_id,
      ivaRate(req.body.iva_rate_code)?.code || null,
      req.params.id
    );
  } catch (err) {
    return res.redirect(`/inventario/productos/${req.params.id}/edit?error=Ya existe un producto con ese SKU`);
  }

  await saveProductConversions(req.params.id, req.body);
  await saveProductPrintingColors(req.params.id, extras.printingColorNames);
  await saveProductComposition(db, req.params.id, composition.composition);

  await logActivity(req, `Editó el producto "${sku.trim()} — ${name.trim()}"`);
  // Se queda en la misma ventana de edición y muestra el cuadro de guardado exitoso.
  res.redirect(`/inventario/productos/${req.params.id}/edit?saved=${req.params.id}&saved_action=updated`);
}));

router.post('/:id/delete', requireProductPermission('eliminar'), asyncHandler(async (req, res) => {
  const product = await db.prepare('SELECT * FROM products WHERE id = ?').get(req.params.id);
  await db.prepare('DELETE FROM products WHERE id = ?').run(req.params.id);
  await logActivity(req, `Eliminó el producto "${product ? `${product.sku} — ${product.name}` : req.params.id}"`);
  res.redirect(await getProductListUrl(product?.category_id));
}));

export default router;
