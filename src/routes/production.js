import { Router } from 'express';
import db from '../db/index.js';
import { requirePermission } from '../auth.js';
import { asyncHandler } from '../asyncHandler.js';
import { logActivity } from '../activityLog.js';
import {
  MATERIALS,
  defaultKgToProduce,
  parseRecipe,
  productionDescription,
  productionFuelleMeasures,
  rollMeasureLabel
} from '../production/rules.js';
import {
  CODE_PROCESSES,
  MAX_SACK_TYPE_LENGTH,
  assignOrderCode,
  getLastUsedNumber,
  getNextNumber,
  getProductionSettings,
  getSackTypes,
  parseCodeSettings
} from '../production/settings.js';

const router = Router();
const PROCESS_LABELS = { extrusion: 'Extrusión', impresion: 'Impresión', sellado: 'Sellado' };
const PROCESS_SEQUENCE = { extrusion: 1, impresion: 2, sellado: 3 };
const STATUSES = ['pendiente', 'en_proceso', 'terminada'];
const STATUS_LABELS = { pendiente: 'Pendiente', en_proceso: 'En proceso', terminada: 'Terminada' };
const SEAL_TYPES = ['lateral', 'fondo', 'solo_corte'];
const ROLL_WIDTH_SOURCES = ['ancho', 'largo', 'manual'];
const PROCESS_LIST_TITLES = {
  extrusion: 'Órdenes de Extrusión',
  impresion: 'Órdenes de Impresión',
  sellado: 'Órdenes de Sellado'
};

function errorRedirect(res, path, message) {
  return res.redirect(`${path}?error=${encodeURIComponent(message)}`);
}

function numberOrNull(value) {
  if (value === undefined || value === null || String(value).trim() === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : NaN;
}

function validOptionalNonNegativeNumbers(values) {
  return values.every((value) => value === null || (Number.isFinite(value) && value >= 0));
}

function parseExtrusionInput(input = {}) {
  const kgToProduce = Number(input.kg_to_produce);
  const rollWidth = Number(input.roll_width);
  const rollWidthSource = String(input.roll_width_source || '');
  if (!Number.isFinite(kgToProduce) || kgToProduce <= 0 || !Number.isFinite(rollWidth) || rollWidth <= 0) {
    return { error: 'Kg a fabricar y ancho del rollo deben ser mayores que cero.' };
  }
  if (!ROLL_WIDTH_SOURCES.includes(rollWidthSource)) {
    return { error: 'Selecciona un origen válido para el ancho del rollo.' };
  }
  const recipe = parseRecipe(input.recipe ? Object.values(input.recipe) : [], kgToProduce);
  if (recipe.error) return { error: recipe.error };
  const kgPerStop = numberOrNull(input.kg_per_stop);
  if (!validOptionalNonNegativeNumbers([kgPerStop])) {
    return { error: 'Kg por parada debe ser un valor igual o mayor que cero.' };
  }
  return {
    data: {
      kgToProduce,
      rollWidth,
      rollWidthSource,
      additiveUv: input.additive_uv === '1' ? 1 : 0,
      additiveOxo: input.additive_oxo === '1' ? 1 : 0,
      additiveAb: input.additive_ab === '1' ? 1 : 0,
      additiveTratado: input.additive_tratado === '1' ? 1 : 0,
      kgPerStop,
      instructions: String(input.instructions || '').trim() || null,
      recipeLines: recipe.lines
    }
  };
}

// Nombres de los tipos de saco configurados (y el de la orden, aunque ya no esté en la lista).
async function allowedSackTypes(currentSackType = null) {
  const names = (await getSackTypes(db)).map((sack) => sack.name);
  if (currentSackType && !names.includes(currentSackType)) names.push(currentSackType);
  return names;
}

function parseSealingInput(input = {}, sackTypes = []) {
  const sealType = String(input.seal_type || '');
  const sackType = String(input.sack_type || '');
  if (!SEAL_TYPES.includes(sealType) || !sackTypes.includes(sackType)) {
    return { error: 'Selecciona un tipo de sello y tipo de saco válidos.' };
  }
  const strokesPerMinute = numberOrNull(input.strokes_per_minute);
  if (!validOptionalNonNegativeNumbers([strokesPerMinute])) {
    return { error: 'Los golpes por minuto deben ser un número igual o mayor que cero.' };
  }
  return {
    data: {
      sealType,
      sackType,
      strokesPerMinute,
      observation: String(input.observation || '').trim() || null
    }
  };
}

async function saveExtrusionData(tx, extrusionOrderId, data) {
  await tx.prepare(`
    UPDATE extrusion_orders
    SET kg_to_produce = ?, roll_width = ?, roll_width_source = ?,
      additive_uv = ?, additive_oxo = ?, additive_ab = ?, additive_tratado = ?,
      kg_per_stop = ?, instructions = ?
    WHERE id = ?
  `).run(
    data.kgToProduce, data.rollWidth, data.rollWidthSource,
    data.additiveUv, data.additiveOxo, data.additiveAb, data.additiveTratado,
    data.kgPerStop, data.instructions, extrusionOrderId
  );
  await tx.prepare('DELETE FROM extrusion_recipe_lines WHERE extrusion_order_id = ?').run(extrusionOrderId);
  for (const line of data.recipeLines) {
    await tx.prepare(`
      INSERT INTO extrusion_recipe_lines (extrusion_order_id, material, percentage, kg, brand, material_code)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(extrusionOrderId, line.material, line.percentage, line.kg, line.brand, line.material_code);
  }
}

async function getProductionOrder(id) {
  return db.prepare(`
    SELECT
      po.id AS production_id, po.process, po.sequence, po.status, po.created_at,
      so.id AS sales_order_id, so.client, so.order_date, so.delivery_date, so.proforma_number,
      soi.id AS sales_order_item_id, soi.item_number, soi.type AS item_type, soi.product,
      soi.color AS item_color, soi.width AS item_width, soi.length AS item_length,
      soi.thickness AS item_thickness, soi.has_fuelle, soi.fuelle_type,
      soi.fuelle_measure_1, soi.fuelle_measure_2, soi.total_kg, soi.quantity,
      soi.qty_per_bundle, soi.qty_per_package, soi.printing_reference,
      eo.id AS extrusion_order_id, eo.extrusion_number, eo.extrusion_code, eo.extrusion_date,
      eo.product_description, eo.color, eo.kg_to_produce, eo.roll_width,
      eo.roll_width_source, eo.thickness, eo.fuelle_lateral, eo.fuelle_superior,
      eo.fuelle_fondo, eo.additive_uv, eo.additive_oxo, eo.additive_ab,
      eo.additive_tratado, eo.kg_per_stop, eo.instructions,
      source_eo.extrusion_number AS source_extrusion_number,
      source_eo.extrusion_code AS source_extrusion_code,
      source_eo.id AS source_extrusion_order_id,
      source_eo.production_order_id AS source_extrusion_production_id,
      source_eo.kg_to_produce AS source_kg_to_produce,
      source_eo.roll_width AS source_roll_width,
      source_eo.thickness AS source_thickness,
      source_eo.fuelle_lateral AS source_fuelle_lateral,
      source_eo.fuelle_superior AS source_fuelle_superior,
      source_eo.fuelle_fondo AS source_fuelle_fondo,
      io.id AS impresion_order_id, io.impresion_number, io.impresion_code, io.impresion_date, io.art_code_id,
      ac.code AS art_code, ac.reference AS art_reference, ac.measure AS art_measure,
      ac.printed_area, ac.sealing AS art_sealing, ac.sides_to_print,
      ac.roller, ac.clises, ac.plate,
      so2.id AS sellado_order_id, so2.sellado_number, so2.sellado_code, so2.sellado_date,
      so2.is_manual, so2.manual_client, so2.manual_product, so2.manual_quantity,
      so2.manual_qty_per_bundle, so2.manual_qty_per_package, so2.manual_roll_width,
      so2.manual_thickness, so2.manual_fuelle_lateral, so2.manual_fuelle_superior,
      so2.manual_fuelle_fondo, so2.manual_total_kg, so2.seal_type, so2.sack_type,
      so2.strokes_per_minute, so2.observation
    FROM production_orders po
    LEFT JOIN sales_order_items soi ON soi.id = po.sales_order_item_id
    LEFT JOIN sales_orders so ON so.id = soi.order_id
    LEFT JOIN extrusion_orders eo ON eo.production_order_id = po.id
    LEFT JOIN impresion_orders io ON io.production_order_id = po.id
    LEFT JOIN sellado_orders so2 ON so2.production_order_id = po.id
    LEFT JOIN extrusion_orders source_eo
      ON source_eo.id = COALESCE(eo.id, io.extrusion_order_id, so2.extrusion_order_id)
    LEFT JOIN art_codes ac ON ac.id = io.art_code_id
    WHERE po.id = ?
  `).get(id);
}

async function extrusionRecipeIsSaved(extrusionOrderId) {
  const recipe = await db.prepare(`
    SELECT COUNT(line.id) AS line_count, COALESCE(SUM(line.percentage), 0) AS total_percentage
    FROM extrusion_orders extrusion
    LEFT JOIN extrusion_recipe_lines line ON line.extrusion_order_id = extrusion.id
    WHERE extrusion.id = ?
    GROUP BY extrusion.id
  `).get(extrusionOrderId);
  return Boolean(recipe && Number(recipe.line_count) > 0 && Math.abs(Number(recipe.total_percentage) - 100) <= 0.0001);
}

async function renderOrderList(req, res, process) {
  const orders = await db.prepare(`
    SELECT
      po.id AS production_id, po.process, po.status, po.created_at,
      so.id AS sales_order_id, so.client, so.delivery_date,
      soi.item_number, soi.product,
      COALESCE(eo.extrusion_code, io.impresion_code, se.sellado_code) AS order_code,
      se.is_manual, se.manual_client, se.manual_product
    FROM production_orders po
    LEFT JOIN sales_order_items soi ON soi.id = po.sales_order_item_id
    LEFT JOIN sales_orders so ON so.id = soi.order_id
    LEFT JOIN extrusion_orders eo ON eo.production_order_id = po.id
    LEFT JOIN impresion_orders io ON io.production_order_id = po.id
    LEFT JOIN sellado_orders se ON se.production_order_id = po.id
    WHERE (?::TEXT IS NULL OR po.process = ?)
    ORDER BY po.id DESC
  `).all(process, process);

  orders.forEach((order) => {
    if (order.is_manual) {
      order.client = order.manual_client;
      order.product = order.manual_product;
    }
    order.process_label = PROCESS_LABELS[order.process];
    order.status_label = STATUS_LABELS[order.status];
  });

  res.render('production/list', {
    orders,
    process,
    title: process ? PROCESS_LIST_TITLES[process] : 'Todas las órdenes de producción'
  });
}

router.get('/', requirePermission('ordenes_produccion', 'consultar'), asyncHandler((req, res) => renderOrderList(req, res, null)));

router.get('/:process(extrusion|impresion|sellado)', requirePermission('ordenes_produccion', 'consultar'),
  asyncHandler((req, res) => renderOrderList(req, res, req.params.process)));

router.get('/pedidos', requirePermission('ordenes_produccion', 'consultar'), asyncHandler(async (req, res) => {
  const orders = await db.prepare(`
    SELECT so.id, so.client, so.order_date, so.delivery_date, so.proforma_number,
      COUNT(soi.id) AS item_count,
      COUNT(soi.id) FILTER (WHERE plan.id IS NULL) AS available_items,
      COUNT(plan.id) AS planned_items
    FROM sales_orders so
    LEFT JOIN sales_order_items soi ON soi.order_id = so.id
    LEFT JOIN production_item_plans plan ON plan.sales_order_item_id = soi.id
    GROUP BY so.id
    ORDER BY so.id DESC
  `).all();
  res.render('production/orders', { orders });
}));

// Detalle de solo lectura de lo ya planificado en un pedido (permiso especial).
router.get('/pedidos/:orderId/detalle', requirePermission('detalle_planificacion', 'consultar'), asyncHandler(async (req, res) => {
  const order = await db.prepare('SELECT * FROM sales_orders WHERE id = ?').get(req.params.orderId);
  if (!order) return errorRedirect(res, '/produccion/pedidos', 'No se encontró la orden de pedido.');

  const items = await db.prepare(`
    SELECT soi.*, plan.id AS plan_id, plan.created_at AS planned_at,
      COALESCE(u.full_name, u.username) AS planned_by
    FROM sales_order_items soi
    LEFT JOIN production_item_plans plan ON plan.sales_order_item_id = soi.id
    LEFT JOIN users u ON u.id = plan.created_by
    WHERE soi.order_id = ?
    ORDER BY soi.item_number
  `).all(order.id);

  const productionOrders = await db.prepare(`
    SELECT po.id AS production_id, po.sales_order_item_id, po.process, po.status,
      eo.id AS extrusion_order_id, eo.extrusion_number, eo.extrusion_code, eo.extrusion_date, eo.product_description,
      eo.color, eo.kg_to_produce, eo.roll_width, eo.roll_width_source, eo.thickness,
      eo.fuelle_lateral, eo.fuelle_superior, eo.fuelle_fondo,
      eo.additive_uv, eo.additive_oxo, eo.additive_ab, eo.additive_tratado,
      eo.kg_per_stop, eo.instructions,
      io.impresion_number, io.impresion_code, io.impresion_date, ac.code AS art_code, ac.reference AS art_reference,
      se.sellado_number, se.sellado_code, se.sellado_date, se.seal_type, se.sack_type, se.strokes_per_minute, se.observation
    FROM production_orders po
    JOIN sales_order_items soi ON soi.id = po.sales_order_item_id
    LEFT JOIN extrusion_orders eo ON eo.production_order_id = po.id
    LEFT JOIN impresion_orders io ON io.production_order_id = po.id
    LEFT JOIN art_codes ac ON ac.id = io.art_code_id
    LEFT JOIN sellado_orders se ON se.production_order_id = po.id
    WHERE soi.order_id = ?
    ORDER BY po.sequence
  `).all(order.id);

  const extrusionIds = productionOrders.map((po) => po.extrusion_order_id).filter(Boolean);
  const recipeLines = extrusionIds.length
    ? await db.prepare('SELECT * FROM extrusion_recipe_lines WHERE extrusion_order_id = ANY(?) ORDER BY id').all(extrusionIds)
    : [];
  const materialLabels = Object.fromEntries(MATERIALS.map((material) => [material.key, material.label]));

  items.forEach((item) => {
    item.orders = productionOrders.filter((po) => po.sales_order_item_id === item.id);
    const extrusion = item.orders.find((po) => po.process === 'extrusion');
    item.rollMeasure = extrusion ? rollMeasureLabel({
      width: extrusion.roll_width,
      lateral: extrusion.fuelle_lateral,
      fondo: extrusion.fuelle_fondo,
      superior: extrusion.fuelle_superior,
      thickness: extrusion.thickness
    }) : null;
    item.kgToProduce = extrusion?.kg_to_produce ?? null;
    item.orders.forEach((po) => {
      po.recipe = recipeLines
        .filter((line) => line.extrusion_order_id === po.extrusion_order_id)
        .map((line) => ({ ...line, label: materialLabels[line.material] || line.material }));
    });
  });

  res.render('production/plan-detail', {
    order,
    items,
    processLabels: PROCESS_LABELS,
    statusLabels: STATUS_LABELS
  });
}));

router.get('/pedidos/:orderId', requirePermission('ordenes_produccion', 'agregar'), asyncHandler(async (req, res) => {
  const order = await db.prepare('SELECT * FROM sales_orders WHERE id = ?').get(req.params.orderId);
  if (!order) return errorRedirect(res, '/produccion/pedidos', 'No se encontró la orden de pedido.');

  const items = await db.prepare(`
    SELECT soi.*, plan.id AS plan_id,
      COALESCE(
        array_agg(DISTINCT po.process) FILTER (WHERE po.process IS NOT NULL),
        ARRAY[]::TEXT[]
      ) AS selected_processes
    FROM sales_order_items soi
    LEFT JOIN production_item_plans plan ON plan.sales_order_item_id = soi.id
    LEFT JOIN production_orders po ON po.sales_order_item_id = soi.id
    WHERE soi.order_id = ?
    GROUP BY soi.id, plan.id
    ORDER BY soi.item_number
  `).all(req.params.orderId);

  items.forEach((item) => {
    const fuelle = productionFuelleMeasures(item);
    item.preload = {
      description: productionDescription(item.product),
      kgToProduce: defaultKgToProduce(item.total_kg),
      width: Number(item.width) || 0,
      length: Number(item.length) || 0,
      thickness: item.thickness,
      fuelle
    };
  });
  const artCodes = await db.prepare('SELECT * FROM art_codes ORDER BY code').all();

  res.render('production/select-items', { order, items, artCodes, materials: MATERIALS, sackTypes: await getSackTypes(db) });
}));

router.post('/pedidos/:orderId/items/:itemId', requirePermission('ordenes_produccion', 'agregar'), asyncHandler(async (req, res) => {
  const orderId = Number(req.params.orderId);
  const itemId = Number(req.params.itemId);
  const back = `/produccion/pedidos/${orderId}`;
  const rawProcesses = req.body.processes || [];
  const processes = [...new Set((Array.isArray(rawProcesses) ? rawProcesses : [rawProcesses]).filter(Boolean))];

  if (processes.length === 0) return errorRedirect(res, back, 'Selecciona al menos un proceso para el ítem.');
  if (processes.some((process) => !Object.hasOwn(PROCESS_SEQUENCE, process))) {
    return errorRedirect(res, back, 'Se recibió un proceso no válido.');
  }
  if (!processes.includes('extrusion')) {
    return errorRedirect(res, back, 'Impresión y Sellado requieren seleccionar Extrusión para el mismo ítem.');
  }

  // Se validan todas las ventanas antes de guardar: o se crea todo, o nada.
  const extrusion = parseExtrusionInput(req.body.extrusion);
  if (extrusion.error) return errorRedirect(res, back, `Extrusión: ${extrusion.error}`);

  let artCodeId = null;
  if (processes.includes('impresion')) {
    artCodeId = Number(req.body.impresion?.art_code_id);
    if (!Number.isInteger(artCodeId) || !await db.prepare('SELECT id FROM art_codes WHERE id = ?').get(artCodeId)) {
      return errorRedirect(res, back, 'Impresión: selecciona un código de arte válido.');
    }
  }

  let sealing = null;
  if (processes.includes('sellado')) {
    sealing = parseSealingInput(req.body.sellado, await allowedSackTypes());
    if (sealing.error) return errorRedirect(res, back, `Sellado: ${sealing.error}`);
  }

  const tx = await db.beginTransaction();
  let item;
  try {
    item = await tx.prepare('SELECT * FROM sales_order_items WHERE id = ? AND order_id = ? FOR UPDATE').get(itemId, orderId);
    if (!item) {
      await tx.rollback();
      return errorRedirect(res, back, 'El ítem no pertenece a esta orden de pedido.');
    }
    if (await tx.prepare('SELECT id FROM production_item_plans WHERE sales_order_item_id = ?').get(itemId)) {
      await tx.rollback();
      return errorRedirect(res, back, 'Este ítem ya tiene sus procesos definidos; no se pueden cambiar.');
    }

    await tx.prepare('INSERT INTO production_item_plans (sales_order_item_id, created_by) VALUES (?, ?)').run(itemId, req.user.id);

    let extrusionOrderId = null;
    for (const process of processes.sort((a, b) => PROCESS_SEQUENCE[a] - PROCESS_SEQUENCE[b])) {
      const productionOrder = await tx.prepare(`
        INSERT INTO production_orders (sales_order_item_id, process, sequence, created_by)
        VALUES (?, ?, ?, ?)
        RETURNING id
      `).run(itemId, process, PROCESS_SEQUENCE[process], req.user.id);
      const productionOrderId = productionOrder.lastInsertRowid;

      if (process === 'extrusion') {
        const fuelle = productionFuelleMeasures(item);
        const created = await tx.prepare(`
          INSERT INTO extrusion_orders (
            production_order_id, product_description, color, kg_to_produce,
            roll_width, thickness, fuelle_lateral, fuelle_superior, fuelle_fondo
          )
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
          RETURNING id
        `).run(
          productionOrderId, productionDescription(item.product), item.color,
          extrusion.data.kgToProduce, extrusion.data.rollWidth, item.thickness,
          fuelle.lateral, fuelle.superior, fuelle.fondo
        );
        extrusionOrderId = created.lastInsertRowid;
        await saveExtrusionData(tx, extrusionOrderId, extrusion.data);
        await assignOrderCode(tx, 'extrusion', extrusionOrderId);
      } else if (process === 'impresion') {
        const impresion = await tx.prepare(`
          INSERT INTO impresion_orders (production_order_id, extrusion_order_id, art_code_id)
          VALUES (?, ?, ?)
          RETURNING id
        `).run(productionOrderId, extrusionOrderId, artCodeId);
        await assignOrderCode(tx, 'impresion', impresion.lastInsertRowid);
      } else if (process === 'sellado') {
        const sellado = await tx.prepare(`
          INSERT INTO sellado_orders (
            production_order_id, extrusion_order_id, seal_type, sack_type, strokes_per_minute, observation
          )
          VALUES (?, ?, ?, ?, ?, ?)
          RETURNING id
        `).run(
          productionOrderId, extrusionOrderId, sealing.data.sealType, sealing.data.sackType,
          sealing.data.strokesPerMinute, sealing.data.observation
        );
        await assignOrderCode(tx, 'sellado', sellado.lastInsertRowid);
      }
    }
    await tx.commit();
  } catch (error) {
    await tx.rollback();
    if (error.code === '23505') return errorRedirect(res, back, 'Este ítem ya tiene sus procesos definidos.');
    throw error;
  }

  const labels = processes.map((process) => PROCESS_LABELS[process]).join(', ');
  await logActivity(req, `Creó las órdenes de ${labels} del ítem ${item.item_number} de la orden de pedido #${orderId}`);
  res.redirect(`${back}?ok=${encodeURIComponent(`Ítem ${item.item_number}: se crearon las órdenes de ${labels}.`)}`);
}));

router.get('/sellado/manual', requirePermission('ordenes_produccion', 'agregar'), asyncHandler(async (req, res) => {
  res.render('production/manual-sealing', { order: null, sackTypes: await getSackTypes(db) });
}));

router.post('/sellado/manual', requirePermission('ordenes_produccion', 'agregar'), asyncHandler(async (req, res) => {
  const client = String(req.body.manual_client || '').trim();
  const product = String(req.body.manual_product || '').trim();
  const quantity = numberOrNull(req.body.manual_quantity);
  const sealType = String(req.body.seal_type || '');
  const sackType = String(req.body.sack_type || '');
  const optionalNumbers = [
    numberOrNull(req.body.manual_total_kg),
    numberOrNull(req.body.manual_qty_per_bundle),
    numberOrNull(req.body.manual_qty_per_package),
    numberOrNull(req.body.manual_roll_width),
    numberOrNull(req.body.manual_thickness),
    numberOrNull(req.body.manual_fuelle_lateral),
    numberOrNull(req.body.manual_fuelle_superior),
    numberOrNull(req.body.manual_fuelle_fondo),
    numberOrNull(req.body.strokes_per_minute)
  ];
  if (!client || !product || !Number.isFinite(quantity) || quantity <= 0) {
    return errorRedirect(res, '/produccion/sellado/manual', 'Cliente, producto y cantidad mayor que cero son obligatorios.');
  }
  if (!validOptionalNonNegativeNumbers(optionalNumbers)) {
    return errorRedirect(res, '/produccion/sellado/manual', 'Los campos numéricos opcionales deben ser valores iguales o mayores que cero.');
  }
  if (!SEAL_TYPES.includes(sealType) || !(await allowedSackTypes()).includes(sackType)) {
    return errorRedirect(res, '/produccion/sellado/manual', 'Selecciona un tipo de sello y tipo de saco válidos.');
  }

  const tx = await db.beginTransaction();
  let productionOrder;
  try {
    productionOrder = await tx.prepare(`
      INSERT INTO production_orders (process, sequence, created_by)
      VALUES ('sellado', 3, ?)
      RETURNING id
    `).run(req.user.id);
    const manualSellado = await tx.prepare(`
      INSERT INTO sellado_orders (
        production_order_id, is_manual, manual_client, manual_product,
        manual_quantity, manual_qty_per_bundle, manual_qty_per_package,
        manual_roll_width, manual_thickness, manual_fuelle_lateral,
        manual_fuelle_superior, manual_fuelle_fondo, manual_total_kg,
        seal_type, sack_type, strokes_per_minute, observation
      ) VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      RETURNING id
    `).run(
      productionOrder.lastInsertRowid,
      client,
      product,
      quantity,
      optionalNumbers[1],
      optionalNumbers[2],
      optionalNumbers[3],
      optionalNumbers[4],
      optionalNumbers[5] ?? 0,
      optionalNumbers[6] ?? 0,
      optionalNumbers[7] ?? 0,
      optionalNumbers[0],
      sealType,
      sackType,
      optionalNumbers[8],
      String(req.body.observation || '').trim() || null
    );
    await assignOrderCode(tx, 'sellado', manualSellado.lastInsertRowid);
    await tx.commit();
  } catch (error) {
    await tx.rollback();
    throw error;
  }
  await logActivity(req, `Creó una orden manual de Sellado #${productionOrder.lastInsertRowid}`);
  res.redirect(`/produccion/ordenes/${productionOrder.lastInsertRowid}`);
}));

router.get('/codigos-arte', requirePermission('codigos_arte', 'consultar'), asyncHandler(async (req, res) => {
  const artCodes = await db.prepare('SELECT * FROM art_codes ORDER BY code').all();
  res.render('production/art-codes-list', { artCodes });
}));

router.get('/codigos-arte/lista', requirePermission('ordenes_produccion', 'consultar'), asyncHandler(async (req, res) => {
  res.json(await db.prepare('SELECT * FROM art_codes ORDER BY code').all());
}));

router.get('/codigos-arte/:id/datos',requirePermission('ordenes_produccion', 'consultar'), asyncHandler(async (req, res) => {
  const artCode = await db.prepare('SELECT * FROM art_codes WHERE id = ?').get(req.params.id);
  if (!artCode) return res.status(404).json({ error: 'No se encontró el código de arte.' });
  res.json(artCode);
}));

router.get('/codigos-arte/new', requirePermission('codigos_arte', 'agregar'), (req, res) => {
  res.render('production/art-code-form', { artCode: null });
});

router.post('/codigos-arte', requirePermission('codigos_arte', 'agregar'), asyncHandler(async (req, res) => {
  const code = String(req.body.code || '').trim();
  const reference = String(req.body.reference || '').trim();
  if (!code || !reference) return errorRedirect(res, '/produccion/codigos-arte/new', 'Código y referencia son obligatorios.');
  try {
    const result = await db.prepare(`
      INSERT INTO art_codes (code, reference, measure, printed_area, sealing, sides_to_print, roller, clises, plate)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      RETURNING id
    `).run(
      code, reference,
      String(req.body.measure || '').trim() || null,
      String(req.body.printed_area || '').trim() || null,
      String(req.body.sealing || '').trim() || null,
      String(req.body.sides_to_print || '').trim() || null,
      String(req.body.roller || '').trim() || null,
      String(req.body.clises || '').trim() || null,
      String(req.body.plate || '').trim() || null
    );
    await logActivity(req, `Creó el código de arte "${code}"`);
    res.redirect(`/produccion/codigos-arte/${result.lastInsertRowid}/edit`);
  } catch (error) {
    if (error.code === '23505') return errorRedirect(res, '/produccion/codigos-arte/new', 'Ese código de arte ya existe.');
    throw error;
  }
}));

router.get('/codigos-arte/:id/edit', requirePermission('codigos_arte', 'modificar'), asyncHandler(async (req, res) => {
  const artCode = await db.prepare('SELECT * FROM art_codes WHERE id = ?').get(req.params.id);
  if (!artCode) return errorRedirect(res, '/produccion/codigos-arte', 'No se encontró el código de arte.');
  res.render('production/art-code-form', { artCode });
}));

router.post('/codigos-arte/:id', requirePermission('codigos_arte', 'modificar'), asyncHandler(async (req, res) => {
  const code = String(req.body.code || '').trim();
  const reference = String(req.body.reference || '').trim();
  if (!code || !reference) return errorRedirect(res, `/produccion/codigos-arte/${req.params.id}/edit`, 'Código y referencia son obligatorios.');
  try {
    const result = await db.prepare(`
      UPDATE art_codes
      SET code = ?, reference = ?, measure = ?, printed_area = ?, sealing = ?,
        sides_to_print = ?, roller = ?, clises = ?, plate = ?
      WHERE id = ?
    `).run(
      code, reference,
      String(req.body.measure || '').trim() || null,
      String(req.body.printed_area || '').trim() || null,
      String(req.body.sealing || '').trim() || null,
      String(req.body.sides_to_print || '').trim() || null,
      String(req.body.roller || '').trim() || null,
      String(req.body.clises || '').trim() || null,
      String(req.body.plate || '').trim() || null,
      req.params.id
    );
    if (!result.changes) return errorRedirect(res, '/produccion/codigos-arte', 'No se encontró el código de arte.');
    await logActivity(req, `Actualizó el código de arte "${code}"`);
    res.redirect('/produccion/codigos-arte');
  } catch (error) {
    if (error.code === '23505') return errorRedirect(res, `/produccion/codigos-arte/${req.params.id}/edit`, 'Ese código de arte ya existe.');
    throw error;
  }
}));

router.post('/codigos-arte/:id/delete', requirePermission('codigos_arte', 'eliminar'), asyncHandler(async (req, res) => {
  const artCode = await db.prepare('SELECT code FROM art_codes WHERE id = ?').get(req.params.id);
  await db.prepare('DELETE FROM art_codes WHERE id = ?').run(req.params.id);
  if (artCode) await logActivity(req, `Eliminó el código de arte "${artCode.code}"`);
  res.redirect('/produccion/codigos-arte');
}));

router.get('/ordenes/:id', requirePermission('ordenes_produccion', 'consultar'), asyncHandler(async (req, res) => {
  const order = await getProductionOrder(req.params.id);
  if (!order) return errorRedirect(res, '/produccion', 'No se encontró la orden de producción.');
  if ((order.process === 'impresion' || (order.process === 'sellado' && !order.is_manual))
    && !await extrusionRecipeIsSaved(order.source_extrusion_order_id)) {
    return errorRedirect(
      res,
      `/produccion/ordenes/${order.source_extrusion_production_id}`,
      'Completa y guarda primero la orden de Extrusión con una receta al 100%.'
    );
  }

  const recipeLines = order.process === 'extrusion'
    ? await db.prepare('SELECT * FROM extrusion_recipe_lines WHERE extrusion_order_id = ? ORDER BY id')
      .all(order.extrusion_order_id)
    : [];
  const artCodes = order.process === 'impresion'
    ? await db.prepare('SELECT id, code, reference FROM art_codes ORDER BY code').all()
    : [];

  const rollMeasure = rollMeasureLabel({
    width: order.source_roll_width,
    lateral: order.source_fuelle_lateral,
    fondo: order.source_fuelle_fondo,
    superior: order.source_fuelle_superior,
    thickness: order.source_thickness
  });

  res.render('production/form', {
    order,
    rollMeasure,
    recipeLines,
    artCodes,
    materials: MATERIALS,
    statuses: STATUSES,
    statusLabels: STATUS_LABELS,
    sackTypes: order.process === 'sellado' ? await allowedSackTypes(order.sack_type) : [],
    canModify: req.user.profile?.is_fixed || req.user.permissions?.has('ordenes_produccion:modificar')
  });
}));

router.post('/ordenes/:id', requirePermission('ordenes_produccion', 'modificar'), asyncHandler(async (req, res) => {
  const order = await getProductionOrder(req.params.id);
  if (!order) return errorRedirect(res, '/produccion', 'No se encontró la orden de producción.');
  if ((order.process === 'impresion' || (order.process === 'sellado' && !order.is_manual))
    && !await extrusionRecipeIsSaved(order.source_extrusion_order_id)) {
    return errorRedirect(
      res,
      `/produccion/ordenes/${order.source_extrusion_production_id}`,
      'Completa y guarda primero la orden de Extrusión con una receta al 100%.'
    );
  }
  const status = String(req.body.status || order.status);
  if (!STATUSES.includes(status)) return errorRedirect(res, `/produccion/ordenes/${order.production_id}`, 'El estado seleccionado no es válido.');

  if (order.process === 'extrusion') {
    const extrusion = parseExtrusionInput(req.body);
    if (extrusion.error) return errorRedirect(res, `/produccion/ordenes/${order.production_id}`, extrusion.error);

    const tx = await db.beginTransaction();
    try {
      await saveExtrusionData(tx, order.extrusion_order_id, extrusion.data);
      await tx.prepare('UPDATE production_orders SET status = ? WHERE id = ?').run(status, order.production_id);
      await tx.commit();
    } catch (error) {
      await tx.rollback();
      throw error;
    }
    await logActivity(req, `Actualizó la orden de Extrusión #${order.extrusion_number}`);
  } else if (order.process === 'impresion') {
    const artCodeId = Number(req.body.art_code_id);
    if (!Number.isInteger(artCodeId) || !await db.prepare('SELECT id FROM art_codes WHERE id = ?').get(artCodeId)) {
      return errorRedirect(res, `/produccion/ordenes/${order.production_id}`, 'Selecciona un código de arte válido.');
    }
    const tx = await db.beginTransaction();
    try {
      await tx.prepare('UPDATE impresion_orders SET art_code_id = ? WHERE production_order_id = ?')
        .run(artCodeId, order.production_id);
      await tx.prepare('UPDATE production_orders SET status = ? WHERE id = ?').run(status, order.production_id);
      await tx.commit();
    } catch (error) {
      await tx.rollback();
      throw error;
    }
    await logActivity(req, `Actualizó la orden de Impresión #${order.impresion_number}`);
  } else if (order.is_manual) {
    const client = String(req.body.manual_client || '').trim();
    const product = String(req.body.manual_product || '').trim();
    const quantity = numberOrNull(req.body.manual_quantity);
    const sealType = String(req.body.seal_type || '');
    const sackType = String(req.body.sack_type || '');
    const optionalNumbers = [
      numberOrNull(req.body.manual_total_kg),
      numberOrNull(req.body.manual_qty_per_bundle),
      numberOrNull(req.body.manual_qty_per_package),
      numberOrNull(req.body.manual_roll_width),
      numberOrNull(req.body.manual_thickness),
      numberOrNull(req.body.manual_fuelle_lateral),
      numberOrNull(req.body.manual_fuelle_superior),
      numberOrNull(req.body.manual_fuelle_fondo),
      numberOrNull(req.body.strokes_per_minute)
    ];
    if (!client || !product || !Number.isFinite(quantity) || quantity <= 0) {
      return errorRedirect(res, `/produccion/ordenes/${order.production_id}`, 'Cliente, producto y cantidad mayor que cero son obligatorios.');
    }
    if (!validOptionalNonNegativeNumbers(optionalNumbers)) {
      return errorRedirect(res, `/produccion/ordenes/${order.production_id}`, 'Los campos numéricos opcionales deben ser valores iguales o mayores que cero.');
    }
    if (!SEAL_TYPES.includes(sealType) || !(await allowedSackTypes(order.sack_type)).includes(sackType)) {
      return errorRedirect(res, `/produccion/ordenes/${order.production_id}`, 'Selecciona un tipo de sello y tipo de saco válidos.');
    }
    const tx = await db.beginTransaction();
    try {
      await tx.prepare(`
        UPDATE sellado_orders
        SET manual_client = ?, manual_product = ?, manual_quantity = ?,
          manual_qty_per_bundle = ?, manual_qty_per_package = ?, manual_roll_width = ?,
          manual_thickness = ?, manual_fuelle_lateral = ?, manual_fuelle_superior = ?,
          manual_fuelle_fondo = ?, manual_total_kg = ?, seal_type = ?, sack_type = ?,
          strokes_per_minute = ?, observation = ?
        WHERE production_order_id = ?
      `).run(
        client, product, quantity,
        optionalNumbers[1],
        optionalNumbers[2],
        optionalNumbers[3],
        optionalNumbers[4],
        optionalNumbers[5] ?? 0,
        optionalNumbers[6] ?? 0,
        optionalNumbers[7] ?? 0,
        optionalNumbers[0],
        sealType, sackType,
        optionalNumbers[8],
        String(req.body.observation || '').trim() || null,
        order.production_id
      );
      await tx.prepare('UPDATE production_orders SET status = ? WHERE id = ?').run(status, order.production_id);
      await tx.commit();
    } catch (error) {
      await tx.rollback();
      throw error;
    }
    await logActivity(req, `Actualizó la orden manual de Sellado #${order.sellado_number}`);
  } else {
    const sealing = parseSealingInput(req.body, await allowedSackTypes(order.sack_type));
    if (sealing.error) return errorRedirect(res, `/produccion/ordenes/${order.production_id}`, sealing.error);
    const tx = await db.beginTransaction();
    try {
      await tx.prepare(`
        UPDATE sellado_orders
        SET seal_type = ?, sack_type = ?, strokes_per_minute = ?, observation = ?
        WHERE production_order_id = ?
      `).run(
        sealing.data.sealType, sealing.data.sackType, sealing.data.strokesPerMinute,
        sealing.data.observation, order.production_id
      );
      await tx.prepare('UPDATE production_orders SET status = ? WHERE id = ?').run(status, order.production_id);
      await tx.commit();
    } catch (error) {
      await tx.rollback();
      throw error;
    }
    await logActivity(req, `Actualizó la orden de Sellado #${order.sellado_number}`);
  }

  res.redirect(`/produccion/ordenes/${order.production_id}`);
}));

// ---------------------------------------------------------------- Configuración de Producción
router.get('/configuracion', requirePermission('config_produccion', 'consultar'), asyncHandler(async (req, res) => {
  const settings = await getProductionSettings(db);
  const processes = [];
  for (const process of CODE_PROCESSES) {
    processes.push({
      ...process,
      prefix: settings[`${process.key}_prefix`],
      start: settings[`${process.key}_start`],
      lastUsed: await getLastUsedNumber(db, process),
      nextNumber: process.sequence ? await getNextNumber(db, process) : settings[`${process.key}_start`]
    });
  }
  const sackTypes = await db.prepare(`
    SELECT st.id, st.name, COUNT(so.id) AS used
    FROM production_sack_types st
    LEFT JOIN sellado_orders so ON so.sack_type = st.name
    GROUP BY st.id
    ORDER BY st.position, st.id
  `).all();
  res.render('production/settings', {
    processes,
    sackTypes,
    maxSackTypeLength: MAX_SACK_TYPE_LENGTH,
    updatedAt: settings.updated_at,
    canModify: res.locals.hasPermission('config_produccion', 'modificar')
  });
}));

router.post('/configuracion/codigos', requirePermission('config_produccion', 'modificar'), asyncHandler(async (req, res) => {
  const back = '/produccion/configuracion';
  const current = await getProductionSettings(db);
  const lastUsed = {};
  for (const process of CODE_PROCESSES) lastUsed[process.key] = await getLastUsedNumber(db, process);

  const { values, error } = parseCodeSettings(req.body, current, lastUsed);
  if (error) return errorRedirect(res, back, error);

  const tx = await db.beginTransaction();
  try {
    const columns = CODE_PROCESSES.flatMap((process) => [`${process.key}_prefix = ?`, `${process.key}_start = ?`]);
    const params = CODE_PROCESSES.flatMap((process) => [values[process.key].prefix, values[process.key].start]);
    await tx.prepare(`
      UPDATE production_settings
      SET ${columns.join(', ')}, updated_at = to_char(now() AT TIME ZONE 'America/Guayaquil', 'YYYY-MM-DD HH24:MI:SS')
      WHERE id = 1
    `).run(...params);
    // Si cambió el número inicial, la próxima orden de ese proceso toma ese número.
    for (const process of CODE_PROCESSES) {
      if (process.sequence && values[process.key].startChanged) {
        await tx.prepare('SELECT setval(?::regclass, ?, false)').get(process.sequence, values[process.key].start);
      }
    }
    await tx.commit();
  } catch (err) {
    await tx.rollback();
    throw err;
  }

  await logActivity(req, 'Actualizó los códigos de las órdenes de producción');
  res.redirect(`${back}?ok=${encodeURIComponent('Códigos de órdenes guardados.')}`);
}));

router.post('/configuracion/sacos', requirePermission('config_produccion', 'modificar'), asyncHandler(async (req, res) => {
  const back = '/produccion/configuracion';
  const name = String(req.body.name || '').trim().replace(/\s+/g, ' ');
  if (!name || name.length > MAX_SACK_TYPE_LENGTH) {
    return errorRedirect(res, back, `Escribe el tipo de saco (hasta ${MAX_SACK_TYPE_LENGTH} caracteres).`);
  }
  if (await db.prepare('SELECT id FROM production_sack_types WHERE lower(name) = lower(?)').get(name)) {
    return errorRedirect(res, back, `El tipo de saco «${name}» ya existe.`);
  }
  await db.prepare(`
    INSERT INTO production_sack_types (name, position)
    VALUES (?, (SELECT COALESCE(MAX(position), 0) + 1 FROM production_sack_types))
  `).run(name);
  await logActivity(req, `Agregó el tipo de saco «${name}»`);
  res.redirect(`${back}?ok=${encodeURIComponent(`Tipo de saco «${name}» agregado.`)}`);
}));

router.post('/configuracion/sacos/:id/delete', requirePermission('config_produccion', 'modificar'), asyncHandler(async (req, res) => {
  const back = '/produccion/configuracion';
  const sack = await db.prepare('SELECT * FROM production_sack_types WHERE id = ?').get(req.params.id);
  if (!sack) return res.redirect(back);
  const { n } = await db.prepare('SELECT COUNT(*) AS n FROM production_sack_types').get();
  if (Number(n) <= 1) {
    return errorRedirect(res, back, 'Debe quedar al menos un tipo de saco para poder crear órdenes de Sellado.');
  }
  await db.prepare('DELETE FROM production_sack_types WHERE id = ?').run(sack.id);
  await logActivity(req, `Quitó el tipo de saco «${sack.name}»`);
  res.redirect(`${back}?ok=${encodeURIComponent(`Tipo de saco «${sack.name}» quitado. Las órdenes que ya lo usan lo conservan.`)}`);
}));

export default router;
