import { Router } from 'express';
import multer from 'multer';
import db from '../db/index.js';
import { hasPermission, requirePermission } from '../auth.js';
import { asyncHandler } from '../asyncHandler.js';
import { logActivity } from '../activityLog.js';
import {
  defaultKgToProduce,
  fundaMeasures,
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
  formatOrderCode,
  getSackTypes,
  nextArtCode,
  parseCodeSettings
} from '../production/settings.js';
import {
  INVENTORY_MESSAGE, ORDER_STAGES, SERVICE_MESSAGE, filterPlanOrders, isInventoryItem, isServiceItem, itemProgress, orderProgress, parseOrderFilters
} from '../production/progress.js';
import { STATUSES, STATUS_LABELS, allowedManualStatuses, hasStarted, machineSlotLabel } from '../production/dispatch.js';
import { applyManualStatus, detachItemOrders, orderGates, slotsByOrder } from '../production/dispatchStore.js';
import { getParams, getShifts, nextShiftsByOrder, shiftsOfOrder } from '../production/shiftStore.js';
import { DEFAULT_PARAMS, WEEKDAYS, crossesMidnight, formatQty, shiftOverlaps } from '../production/shiftPlan.js';
import { MACHINE_TYPES } from '../production/machineSpecs.js';
import { getTares, orderInfos, progressByOrders, progressWithout, recordUsage, recordsOf, usageText } from '../production/recordStore.js';
import { AREAS as RECORD_AREAS, PIECE_LABELS, SOURCE_LABELS, progressLabel } from '../production/records.js';
import { RollbackError, rollbackItem } from '../production/rollbackStore.js';
import { orderCodeById } from '../orderCode.js';
import { documentLogo } from '../pdfTheme.js';
import { code128Svg } from '../production/records.js';
import { getColorHexMap } from '../colorPalette.js';
import {
  MAX_OPTION_NAME_LENGTH, RecipeStockError, attachRawMaterials, cleanOptionName, extrusionChoices,
  getAdditives, getMaterials, kgVsOrder, materialKeyFromName, materialLabels, parseAdditives, rawMaterialOptions
} from '../production/extrusionOptions.js';
import { ATTRIBUTE_KINDS, getAttributeOptions, matchSealType, sealTypeChoices } from '../productComposition.js';
import { ART_MACHINES, ART_SIDES, MAX_ART_COLORS, MAX_DESIGN_BYTES, parseArtForm } from '../production/artFields.js';

const router = Router();
// defParamCharset utf8: conserva tildes y «ñ» en el nombre del PDF.
const artDesignUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_DESIGN_BYTES }, defParamCharset: 'utf8' });
const PROCESS_LABELS = { extrusion: 'Extrusión', impresion: 'Impresión', sellado: 'Sellado' };
const PROCESS_SEQUENCE = { extrusion: 1, impresion: 2, sellado: 3 };
const ROLL_WIDTH_SOURCES = ['ancho', 'largo', 'manual'];
const PROCESS_LIST_TITLES = {
  extrusion: 'Órdenes de Extrusión',
  impresion: 'Órdenes de Impresión',
  sellado: 'Órdenes de Sellado'
};

function errorRedirect(res, path, message) {
  return res.redirect(`${path}${path.includes('?') ? '&' : '?'}error=${encodeURIComponent(message)}`);
}

function numberOrNull(value) {
  if (value === undefined || value === null || String(value).trim() === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : NaN;
}

function validOptionalNonNegativeNumbers(values) {
  return values.every((value) => value === null || (Number.isFinite(value) && value >= 0));
}

// choices: aditivos y materiales permitidos (extrusionChoices).
function parseExtrusionInput(input = {}, choices = { additives: [], materials: [] }) {
  const kgToProduce = Number(input.kg_to_produce);
  const rollWidth = Number(input.roll_width);
  const rollWidthSource = String(input.roll_width_source || '');
  if (!Number.isFinite(kgToProduce) || kgToProduce <= 0 || !Number.isFinite(rollWidth) || rollWidth <= 0) {
    return { error: 'Kg a fabricar y ancho del rollo deben ser mayores que cero.' };
  }
  if (!ROLL_WIDTH_SOURCES.includes(rollWidthSource)) {
    return { error: 'Selecciona un origen válido para el ancho del rollo.' };
  }
  const recipe = parseRecipe(input.recipe ? Object.values(input.recipe) : [], kgToProduce, choices.materials.map((m) => m.key));
  if (recipe.error) return { error: recipe.error };
  const additives = parseAdditives(input.additives, choices.additives);
  if (additives.error) return { error: additives.error };
  const kgPerStop = numberOrNull(input.kg_per_stop);
  if (!validOptionalNonNegativeNumbers([kgPerStop])) {
    return { error: 'Kg por parada debe ser un valor igual o mayor que cero.' };
  }
  return {
    data: {
      kgToProduce,
      rollWidth,
      rollWidthSource,
      additives: additives.additives,
      kgPerStop,
      instructions: String(input.instructions || '').trim() || null,
      recipeLines: recipe.lines
    }
  };
}

// Tipo de sellado del producto de una línea de pedido (o null).
async function productSealingType(salesOrderItemId) {
  if (!salesOrderItemId) return null;
  const row = await db.prepare(`
    SELECT p.sealing_type FROM sales_order_items soi JOIN products p ON p.id = soi.product_id WHERE soi.id = ?
  `).get(salesOrderItemId);
  return row?.sealing_type || null;
}

// Nombres de los tipos de saco configurados (y el de la orden, aunque ya no esté en la lista).
async function allowedSackTypes(currentSackType = null) {
  const names = (await getSackTypes(db)).map((sack) => sack.name);
  if (currentSackType && !names.includes(currentSackType)) names.push(currentSackType);
  return names;
}

function parseSealingInput(input = {}, sackTypes = [], sealTypes = []) {
  const sealType = matchSealType(sealTypes, input.seal_type);
  const sackType = String(input.sack_type || '');
  if (!sealType || !sackTypes.includes(sackType)) {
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

// Guarda los datos de Extrusión. La materia prima elegida debe tener stock disponible
// (lanza RecipeStockError); lo pedido queda reservado mientras la orden no termine.
async function saveExtrusionData(tx, extrusionOrderId, data) {
  const recipe = await attachRawMaterials(tx, data.recipeLines, extrusionOrderId);
  if (recipe.error) throw new RecipeStockError(recipe.error);
  // Las columnas antiguas (UV, OXO, AB, Tratado) se mantienen al día por compatibilidad.
  const has = (name) => (data.additives.some((a) => a.toLowerCase() === name.toLowerCase()) ? 1 : 0);
  await tx.prepare(`
    UPDATE extrusion_orders
    SET kg_to_produce = ?, roll_width = ?, roll_width_source = ?, additives = ?,
      additive_uv = ?, additive_oxo = ?, additive_ab = ?, additive_tratado = ?,
      kg_per_stop = ?, instructions = ?
    WHERE id = ?
  `).run(
    data.kgToProduce, data.rollWidth, data.rollWidthSource, data.additives,
    has('UV'), has('OXO'), has('AB'), has('Tratado'),
    data.kgPerStop, data.instructions, extrusionOrderId
  );
  await tx.prepare('DELETE FROM extrusion_recipe_lines WHERE extrusion_order_id = ?').run(extrusionOrderId);
  for (const line of recipe.lines) {
    await tx.prepare(`
      INSERT INTO extrusion_recipe_lines (extrusion_order_id, material, percentage, kg, brand, material_code, product_id)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(extrusionOrderId, line.material, line.percentage, line.kg, line.brand, line.material_code, line.product_id);
  }
}

// Líneas de receta con el nombre de la materia prima elegida.
async function recipeLinesOf(extrusionOrderIds) {
  if (!extrusionOrderIds.length) return [];
  return db.prepare(`
    SELECT l.*, p.name AS product_name, p.sku AS product_sku
    FROM extrusion_recipe_lines l
    LEFT JOIN products p ON p.id = l.product_id
    WHERE l.extrusion_order_id = ANY(?)
    ORDER BY l.id
  `).all(extrusionOrderIds);
}

async function getProductionOrder(id) {
  return db.prepare(`
    SELECT
      po.id AS production_id, po.process, po.sequence, po.status, po.created_at,
      so.id AS sales_order_id, so.code AS sales_order_code, so.client, so.order_date, so.delivery_date, so.proforma_number,
      soi.id AS sales_order_item_id, soi.item_number, soi.type AS item_type, soi.product,
      soi.color AS item_color, soi.width AS item_width, soi.length AS item_length,
      soi.thickness AS item_thickness, soi.has_fuelle, soi.fuelle_type,
      soi.fuelle_measure_1, soi.fuelle_measure_2, soi.total_kg, soi.quantity,
      soi.qty_per_bundle, soi.qty_per_package, soi.printing_reference,
      eo.id AS extrusion_order_id, eo.extrusion_number, eo.extrusion_code, eo.extrusion_date,
      eo.product_description, eo.color, eo.kg_to_produce, eo.roll_width,
      eo.roll_width_source, eo.thickness, eo.fuelle_lateral, eo.fuelle_superior,
      eo.fuelle_fondo, eo.additives, eo.kg_per_stop, eo.instructions,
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
      so.id AS sales_order_id, so.code AS sales_order_code, so.client, so.delivery_date,
      soi.id AS item_id, soi.item_number, soi.product,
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

  const slots = await slotsByOrder(db, orders.map((o) => o.production_id));
  const nextShifts = await nextShiftsByOrder(db, orders.map((o) => o.production_id));
  const progress = await progressByOrders(db, orders.map((o) => o.production_id));
  orders.forEach((order) => {
    const p = progress[order.production_id];
    order.progress = p && (p.pieces > 0 || ['en_proceso', 'terminada'].includes(order.status))
      ? { label: progressLabel(order.process, p), pct: p.pct } : null;
    if (order.is_manual) {
      order.client = order.manual_client;
      order.product = order.manual_product;
    }
    order.process_label = PROCESS_LABELS[order.process];
    order.status_label = STATUS_LABELS[order.status];
    const slot = slots[order.production_id];
    order.machine_slot = slot ? machineSlotLabel(slot.machine, slot.position) : null;
    const next = nextShifts[order.production_id];
    order.next_shift = next ? `${next.label}${next.more ? ` +${next.more}` : ''}` : null;
  });

  res.render('production/list', {
    orders,
    process,
    statuses: STATUSES,
    statusLabels: STATUS_LABELS,
    title: process ? PROCESS_LIST_TITLES[process] : 'Todas las órdenes de producción'
  });
}

// Inicio del módulo: ya no hay lista de «Todas las órdenes»; se abre Planificar pedido
// (o Extrusión si el usuario no puede planificar), conservando avisos como ?error=.
router.get('/', requirePermission('ordenes_produccion', 'consultar'), (req, res) => {
  const target = hasPermission(req.user, 'ordenes_produccion', 'agregar') ? '/produccion/pedidos' : '/produccion/extrusion';
  const query = req.originalUrl.includes('?') ? req.originalUrl.slice(req.originalUrl.indexOf('?')) : '';
  res.redirect(target + query);
});

router.get('/:process(extrusion|impresion|sellado)', requirePermission('ordenes_produccion', 'consultar'),
  asyncHandler((req, res) => renderOrderList(req, res, req.params.process)));

// Ítems de varias órdenes de pedido con sus procesos de producción y su avance.
async function itemsWithProgress(orderIds) {
  if (orderIds.length === 0) return [];
  const items = await db.prepare(`
    SELECT soi.id, soi.order_id, soi.item_number, soi.source_type, soi.fulfillment, soi.product_code, soi.product, soi.type,
      soi.color, soi.has_printing, soi.printing_colors_text, soi.width, soi.length, soi.thickness, soi.quantity, soi.total_kg, plan.id AS plan_id,
      un.name AS unit_name
    FROM sales_order_items soi
    LEFT JOIN production_item_plans plan ON plan.sales_order_item_id = soi.id
    LEFT JOIN products prod ON prod.id = soi.product_id
    LEFT JOIN units un ON un.id = prod.unit_id
    WHERE soi.order_id = ANY(?) AND soi.type <> 'servicio'
    ORDER BY soi.order_id, soi.item_number
  `).all(orderIds);
  const processes = await db.prepare(`
    SELECT po.id AS production_id, po.sales_order_item_id, po.process, po.status,
      COALESCE(eo.extrusion_code, io.impresion_code, se.sellado_code) AS order_code
    FROM production_orders po
    JOIN sales_order_items soi ON soi.id = po.sales_order_item_id
    LEFT JOIN extrusion_orders eo ON eo.production_order_id = po.id
    LEFT JOIN impresion_orders io ON io.production_order_id = po.id
    LEFT JOIN sellado_orders se ON se.production_order_id = po.id
    WHERE soi.order_id = ANY(?)
    ORDER BY po.sequence
  `).all(orderIds);

  const slots = await slotsByOrder(db, processes.map((p) => p.production_id));
  items.forEach((item) => {
    item.processes = processes.filter((p) => p.sales_order_item_id === item.id).map((p) => ({
      ...p, process_label: PROCESS_LABELS[p.process], status_label: STATUS_LABELS[p.status],
      machine_slot: slots[p.production_id] ? machineSlotLabel(slots[p.production_id].machine, slots[p.production_id].position) : null
    }));
    item.progress = itemProgress(item, item.processes);
    item.has_started = item.processes.some((p) => hasStarted(p.status));
  });
  return items;
}

router.get('/pedidos', requirePermission('ordenes_produccion', 'consultar'), asyncHandler(async (req, res) => {
  const orders = await db.prepare(`
    SELECT so.id, so.number, so.code, so.client, so.order_date, so.delivery_date, so.proforma_number
    FROM sales_orders so
    ORDER BY so.id DESC
  `).all();
  // Solo las líneas «Producir»: las de stock no se muestran, y los pedidos sin nada que producir tampoco.
  const items = (await itemsWithProgress(orders.map((o) => o.id))).filter((item) => !isInventoryItem(item));

  orders.forEach((order) => {
    order.items = items.filter((item) => item.order_id === order.id);
    order.item_count = order.items.length;
    order.available_items = order.items.filter((item) => !item.plan_id).length;
    order.planned_items = order.items.filter((item) => item.plan_id).length;
    order.progress = orderProgress(order.items.map((item) => item.progress));
  });
  // Se envían todos los pedidos con su etapa; la vista filtra mientras se escribe (búsqueda por referencia)
  // y parte de los filtros que vienen en la URL.
  const filters = parseOrderFilters(req.query);
  const result = filterPlanOrders(orders.filter((order) => order.item_count > 0), parseOrderFilters({}));
  res.render('production/orders', {
    orders: result.orders,
    stageCounts: result.counts,
    totalOrders: result.total,
    stages: ORDER_STAGES,
    filters,
    inventoryMessage: INVENTORY_MESSAGE,
    colorHexByName: await getColorHexMap()
  });
}));

// Reversa la planificación de un ítem: borra sus órdenes de producción y lo deja libre
// para planificarlo de nuevo. Solo si ninguno de sus procesos empezó (todos en «Pendiente»).
// Los códigos de las órdenes borradas no se reutilizan.
router.post('/pedidos/:orderId/items/:itemId/reversar', requirePermission('reversar_planificacion', 'eliminar'), asyncHandler(async (req, res) => {
  const orderId = Number(req.params.orderId);
  const opLabel = await orderCodeById(db, orderId);
  const itemId = Number(req.params.itemId);
  // Se vuelve a la pantalla desde donde se pulsó RP: la lista de pedidos o el detalle de planificación.
  const back = req.body?.return_to === 'detalle'
    ? `/produccion/pedidos/${orderId}/detalle?item=${itemId}`
    : `/produccion/pedidos?abrir=${orderId}`;

  const tx = await db.beginTransaction();
  let item;
  let processes;
  try {
    item = await tx.prepare(`
      SELECT soi.id, soi.item_number, so.client
      FROM sales_order_items soi
      JOIN sales_orders so ON so.id = soi.order_id
      WHERE soi.id = ? AND soi.order_id = ?
      FOR UPDATE OF soi
    `).get(itemId, orderId);
    if (!item) {
      await tx.rollback();
      return errorRedirect(res, back, 'El ítem no pertenece a esta orden de pedido.');
    }
    const plan = await tx.prepare('SELECT id FROM production_item_plans WHERE sales_order_item_id = ?').get(itemId);
    if (!plan) {
      await tx.rollback();
      return errorRedirect(res, back, `Pedido ${opLabel}, ítem ${item.item_number}: no tiene planificación.`);
    }
    processes = await tx.prepare(`
      SELECT id, process, status FROM production_orders WHERE sales_order_item_id = ? ORDER BY sequence FOR UPDATE
    `).all(itemId);
    const started = processes.filter((p) => hasStarted(p.status));
    // Por turno: si ya se registró producción en algún turno, no se puede reversar.
    const producedInShift = processes.length ? await tx.prepare(`
      SELECT 1 FROM shift_allocations WHERE production_order_id = ANY(?) AND produced_qty > 0 LIMIT 1
    `).get(processes.map((p) => p.id)) : null;
    const recorded = processes.length ? await tx.prepare(`
      SELECT 1 FROM production_records WHERE production_order_id = ANY(?) LIMIT 1
    `).get(processes.map((p) => p.id)) : null;
    if (recorded) {
      await tx.rollback();
      return errorRedirect(res, back, `Pedido ${opLabel}, ítem ${item.item_number}: No se puede reversar, ya tiene rollos o bultos registrados en Registro de producción.`);
    }
    if (producedInShift) {
      await tx.rollback();
      return errorRedirect(res, back, `Pedido ${opLabel}, ítem ${item.item_number}: No se puede reversar, ya tiene producción registrada en un turno.`);
    }
    if (started.length > 0) {
      await tx.rollback();
      const detail = started.map((p) => `${PROCESS_LABELS[p.process]} (${STATUS_LABELS[p.status]})`).join(', ');
      return errorRedirect(res, back, `Pedido ${opLabel}, ítem ${item.item_number}: No se puede reversar, mantiene producciones en proceso (${detail}).`);
    }

    // Las OP «Planificado» se sacan primero de las colas de sus máquinas.
    await detachItemOrders(tx, itemId);
    await tx.prepare('DELETE FROM production_orders WHERE sales_order_item_id = ?').run(itemId);
    await tx.prepare('DELETE FROM production_item_plans WHERE id = ?').run(plan.id);
    await tx.commit();
  } catch (error) {
    await tx.rollback();
    throw error;
  }

  const labels = processes.map((p) => PROCESS_LABELS[p.process]).join(', ') || 'sin órdenes';
  await logActivity(req, `Reversó la planificación del ítem ${item.item_number} del pedido ${opLabel} ("${item.client}"): ${labels}`);
  res.redirect(`${back}&ok=${encodeURIComponent(`Pedido ${opLabel}, ítem ${item.item_number}: se reversó la planificación. Ya se puede volver a planificar.`)}`);
}));

// Retroceso total de un ítem (permiso especial «Eliminar historial de producción»): borra su
// producción registrada y su planificación aunque ya haya empezado. Pide escribir ELIMINAR.
router.post('/pedidos/:orderId/items/:itemId/retroceso', requirePermission('eliminar_historial_produccion', 'eliminar'), asyncHandler(async (req, res) => {
  const orderId = Number(req.params.orderId);
  const opLabel = await orderCodeById(db, orderId);
  const itemId = Number(req.params.itemId);
  const back = req.body?.return_to === 'detalle'
    ? `/produccion/pedidos/${orderId}/detalle?item=${itemId}`
    : `/produccion/pedidos?abrir=${orderId}`;
  if (String(req.body?.confirm || '').trim().toUpperCase() !== 'ELIMINAR') {
    return errorRedirect(res, back, 'Para eliminar el historial de producción escribe ELIMINAR en la confirmación.');
  }

  const tx = await db.beginTransaction();
  let result;
  try {
    result = await rollbackItem(tx, orderId, itemId);
    await tx.commit();
  } catch (error) {
    await tx.rollback();
    if (error instanceof RollbackError) return errorRedirect(res, back, error.message);
    throw error;
  }

  const { item, processes, records, allocations } = result;
  const labels = processes.map((p) => `${PROCESS_LABELS[p.process]} (${STATUS_LABELS[p.status]})`).join(', ') || 'sin órdenes';
  await logActivity(req, `Eliminó el historial de producción del ítem ${item.item_number} del pedido ${opLabel} ("${item.client}"): ${labels}; ${records} rollos/bultos y ${allocations} asignaciones de turno borrados`);
  // El detalle ya no existe si el pedido se quedó sin planificación: se vuelve a la lista.
  const target = back.includes('/detalle') ? `/produccion/pedidos?abrir=${orderId}` : back;
  res.redirect(`${target}&ok=${encodeURIComponent(`Pedido ${opLabel}, ítem ${item.item_number}: se eliminó su historial de producción (${records} rollos/bultos). Ya se puede volver a planificar.`)}`);
}));

// Detalle de solo lectura de lo ya planificado en un pedido (permiso especial).
router.get('/pedidos/:orderId/detalle', requirePermission('detalle_planificacion', 'consultar'), asyncHandler(async (req, res) => {
  const order = await db.prepare('SELECT * FROM sales_orders WHERE id = ?').get(req.params.orderId);
  if (!order) return errorRedirect(res, '/produccion/pedidos', 'No se encontró la orden de pedido.');

  const items = await db.prepare(`
    SELECT soi.*, plan.id AS plan_id, plan.created_at AS planned_at,
      COALESCE(u.full_name, u.username) AS planned_by, img.filename AS printing_image_name
    FROM sales_order_items soi
    LEFT JOIN production_item_plans plan ON plan.sales_order_item_id = soi.id
    LEFT JOIN users u ON u.id = plan.created_by
    LEFT JOIN sales_item_images img ON img.id = soi.printing_image_id
    WHERE soi.order_id = ? AND soi.type <> 'servicio'
    ORDER BY soi.item_number
  `).all(order.id);

  const productionOrders = await db.prepare(`
    SELECT po.id AS production_id, po.sales_order_item_id, po.process, po.status,
      eo.id AS extrusion_order_id, eo.extrusion_number, eo.extrusion_code, eo.extrusion_date, eo.product_description,
      eo.color, eo.kg_to_produce, eo.roll_width, eo.roll_width_source, eo.thickness,
      eo.fuelle_lateral, eo.fuelle_superior, eo.fuelle_fondo,
      eo.additives, eo.kg_per_stop, eo.instructions,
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
  const recipeLines = await recipeLinesOf(extrusionIds);
  const labels = await materialLabels(db);

  const planSlots = await slotsByOrder(db, productionOrders.map((po) => po.production_id));
  productionOrders.forEach((po) => {
    const slot = planSlots[po.production_id];
    po.machine_slot = slot ? machineSlotLabel(slot.machine, slot.position) : null;
  });
  items.forEach((item) => {
    item.orders = productionOrders.filter((po) => po.sales_order_item_id === item.id);
    item.is_inventory = isInventoryItem(item);
    item.progress = itemProgress(item, item.orders);
    item.has_started = item.orders.some((po) => hasStarted(po.status));
    const extrusion = item.orders.find((po) => po.process === 'extrusion');
    item.rollMeasure = extrusion ? rollMeasureLabel({
      width: extrusion.roll_width,
      lateral: extrusion.fuelle_lateral,
      fondo: extrusion.fuelle_fondo,
      superior: extrusion.fuelle_superior,
      thickness: extrusion.thickness
    }) : null;
    item.kgToProduce = extrusion?.kg_to_produce ?? null;
    item.kgNote = extrusion ? kgVsOrder(item.total_kg, extrusion.kg_to_produce).text : null;
    item.orders.forEach((po) => {
      po.recipe = recipeLines
        .filter((line) => line.extrusion_order_id === po.extrusion_order_id)
        .map((line) => ({ ...line, label: labels[line.material] || line.material }));
    });
  });

  res.render('production/plan-detail', {
    order,
    items: items.filter((item) => !item.is_inventory),
    inventoryMessage: INVENTORY_MESSAGE,
    processLabels: PROCESS_LABELS,
    statusLabels: STATUS_LABELS
  });
}));

// Hoja de producción imprimible (A5): una página por área (Extrusión, Impresión, Sellado) con las órdenes
// de un ítem ya planificado. ?area= deja solo esa área; ?imprimir=1 abre el diálogo de impresión.
router.get('/pedidos/:orderId/items/:itemId/hoja', requirePermission('ordenes_produccion', 'consultar'), asyncHandler(async (req, res) => {
  const orderId = Number(req.params.orderId) || 0;
  const itemId = Number(req.params.itemId) || 0;
  const rows = await db.prepare(`
    SELECT po.id FROM production_orders po
    JOIN sales_order_items soi ON soi.id = po.sales_order_item_id
    WHERE soi.id = ? AND soi.order_id = ?
    ORDER BY po.sequence
  `).all(itemId, orderId);
  if (!rows.length) return errorRedirect(res, `/produccion/pedidos?abrir=${orderId}`, 'El ítem todavía no tiene órdenes de producción para imprimir.');

  const allOrders = (await Promise.all(rows.map((row) => getProductionOrder(row.id)))).filter(Boolean);
  const area = Object.hasOwn(PROCESS_SEQUENCE, req.query.area) && allOrders.some((o) => o.process === req.query.area) ? req.query.area : '';
  const orders = area ? allOrders.filter((o) => o.process === area) : allOrders;

  const item = await db.prepare(`
    SELECT soi.*, un.name AS unit_name, un.abbreviation AS unit_abbr
    FROM sales_order_items soi
    LEFT JOIN products prod ON prod.id = soi.product_id
    LEFT JOIN units un ON un.id = prod.unit_id
    WHERE soi.id = ?
  `).get(itemId);
  const extrusionIds = allOrders.filter((o) => o.process === 'extrusion').map((o) => o.extrusion_order_id);
  const recipeLines = await recipeLinesOf(extrusionIds);
  const { materials } = await extrusionChoices(db, { materialKeys: recipeLines.map((l) => l.material) });
  const artIds = orders.filter((o) => o.art_code_id).map((o) => o.art_code_id);
  const artColors = artIds.length
    ? await db.prepare('SELECT art_code_id, color_name, color_code FROM art_code_colors WHERE art_code_id = ANY(?) ORDER BY art_code_id, position').all(artIds)
    : [];
  const company = (await db.prepare('SELECT * FROM company_settings WHERE id = 1').get()) || {};
  const logoImage = documentLogo(company);
  const logo = logoImage && ['image/png', 'image/jpeg', 'image/jpg'].includes(String(logoImage.mime).toLowerCase())
    ? `data:${logoImage.mime};base64,${Buffer.from(logoImage.data).toString('base64')}` : null;

  res.render('production/print-sheet', {
    orders,
    allOrders,
    area,
    item,
    recipeLines,
    materialLabels: Object.fromEntries(materials.map((m) => [m.key, m.label])),
    artColors,
    colorHexByName: await getColorHexMap(),
    companyName: company.trade_name || company.business_name || '',
    logo,
    processLabels: PROCESS_LABELS,
    barcode: (text) => code128Svg(text, { height: 40 }),
    funda: fundaMeasures({
      width: item.width, length: item.length, thickness: item.thickness, has_fuelle: item.has_fuelle,
      fuelle_type: item.fuelle_type, fuelle_measure_1: item.fuelle_measure_1, fuelle_measure_2: item.fuelle_measure_2
    }),
    rollMeasure: (o) => rollMeasureLabel({
      width: o.source_roll_width, lateral: o.source_fuelle_lateral, fondo: o.source_fuelle_fondo,
      superior: o.source_fuelle_superior, thickness: o.source_thickness
    }),
    extMeasure: (o) => rollMeasureLabel({
      width: o.roll_width, lateral: o.fuelle_lateral, fondo: o.fuelle_fondo,
      superior: o.fuelle_superior, thickness: o.thickness
    }),
    autoPrint: req.query.imprimir === '1',
    baseUrl: `/produccion/pedidos/${orderId}/items/${itemId}/hoja`
  });
}));

router.get('/pedidos/:orderId', requirePermission('ordenes_produccion', 'agregar'), asyncHandler(async (req, res) => {
  const order = await db.prepare('SELECT * FROM sales_orders WHERE id = ?').get(req.params.orderId);
  if (!order) return errorRedirect(res, '/produccion/pedidos', 'No se encontró la orden de pedido.');

  const items = await db.prepare(`
    SELECT soi.*, plan.id AS plan_id, prod.sealing_type AS product_sealing_type,
      COALESCE(
        array_agg(DISTINCT po.process) FILTER (WHERE po.process IS NOT NULL),
        ARRAY[]::TEXT[]
      ) AS selected_processes
    FROM sales_order_items soi
    LEFT JOIN production_item_plans plan ON plan.sales_order_item_id = soi.id
    LEFT JOIN production_orders po ON po.sales_order_item_id = soi.id
    LEFT JOIN products prod ON prod.id = soi.product_id
    WHERE soi.order_id = ? AND soi.type <> 'servicio'
    GROUP BY soi.id, plan.id, prod.sealing_type
    ORDER BY soi.item_number
  `).all(req.params.orderId);

  const progressById = Object.fromEntries((await itemsWithProgress([order.id])).map((item) => [item.id, item]));
  items.forEach((item) => {
    item.is_inventory = isInventoryItem(item);
    item.progress = progressById[item.id].progress;
    item.processes = progressById[item.id].processes;
    const fuelle = productionFuelleMeasures(item);
    item.preload = {
      description: productionDescription(item.product),
      kgToProduce: defaultKgToProduce(item.total_kg),
      width: Number(item.width) || 0,
      length: Number(item.length) || 0,
      thickness: item.thickness,
      fuelle,
      funda: fundaMeasures(item)
    };
  });
  const artCodes = await db.prepare('SELECT * FROM art_codes ORDER BY code').all();
  const choices = await extrusionChoices(db);

  res.render('production/select-items', {
    order,
    items: items.filter((item) => !item.is_inventory),
    artCodes,
    additives: choices.additives,
    materials: choices.materials,
    rawMaterials: await rawMaterialOptions(db),
    sackTypes: await getSackTypes(db),
    sealTypes: await sealTypeChoices(db, ...items.map((item) => item.product_sealing_type)),
    inventoryMessage: INVENTORY_MESSAGE
  });
}));

router.post('/pedidos/:orderId/items/:itemId', requirePermission('ordenes_produccion', 'agregar'), asyncHandler(async (req, res) => {
  const orderId = Number(req.params.orderId);
  const opLabel = await orderCodeById(db, orderId);
  const itemId = Number(req.params.itemId);
  const back = `/produccion/pedidos/${orderId}`;
  const rawProcesses = req.body.processes || [];
  const processes = [...new Set((Array.isArray(rawProcesses) ? rawProcesses : [rawProcesses]).filter(Boolean))];

  // Las líneas que se despachan de stock no pasan por producción: se avisa antes de revisar las ventanas.
  const target = await db.prepare('SELECT item_number, source_type, fulfillment, type FROM sales_order_items WHERE id = ? AND order_id = ?').get(itemId, orderId);
  if (target && isInventoryItem(target)) {
    return errorRedirect(res, back, `Ítem ${target.item_number}: ${isServiceItem(target) ? SERVICE_MESSAGE : INVENTORY_MESSAGE}, no pasa por producción.`);
  }

  if (processes.length === 0) return errorRedirect(res, back, 'Selecciona al menos un proceso para el ítem.');
  if (processes.some((process) => !Object.hasOwn(PROCESS_SEQUENCE, process))) {
    return errorRedirect(res, back, 'Se recibió un proceso no válido.');
  }
  if (!processes.includes('extrusion')) {
    return errorRedirect(res, back, 'Impresión y Sellado requieren seleccionar Extrusión para el mismo ítem.');
  }

  // Se validan todas las ventanas antes de guardar: o se crea todo, o nada.
  const extrusion = parseExtrusionInput(req.body.extrusion, await extrusionChoices(db));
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
    sealing = parseSealingInput(req.body.sellado, await allowedSackTypes(), await sealTypeChoices(db));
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
    if (isInventoryItem(item)) {
      await tx.rollback();
      return errorRedirect(res, back, `Ítem ${item.item_number}: ${isServiceItem(item) ? SERVICE_MESSAGE : INVENTORY_MESSAGE}, no pasa por producción.`);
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
    if (error instanceof RecipeStockError) return errorRedirect(res, back, `Extrusión: ${error.message}`);
    throw error;
  }

  const labels = processes.map((process) => PROCESS_LABELS[process]).join(', ');
  await logActivity(req, `Creó las órdenes de ${labels} del ítem ${item.item_number} de la orden de pedido ${opLabel}`);
  // ?hoja= ofrece imprimir enseguida la hoja de producción de cada área del ítem.
  res.redirect(`${back}?ok=${encodeURIComponent(`Ítem ${item.item_number}: se crearon las órdenes de ${labels}.`)}&hoja=${itemId}`);
}));

router.get('/sellado/manual', requirePermission('ordenes_produccion', 'agregar'), asyncHandler(async (req, res) => {
  res.render('production/manual-sealing', { order: null, sackTypes: await getSackTypes(db), sealTypes: await sealTypeChoices(db) });
}));

router.post('/sellado/manual', requirePermission('ordenes_produccion', 'agregar'), asyncHandler(async (req, res) => {
  const client = String(req.body.manual_client || '').trim();
  const product = String(req.body.manual_product || '').trim();
  const quantity = numberOrNull(req.body.manual_quantity);
  const sealType = matchSealType(await sealTypeChoices(db), req.body.seal_type);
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
  if (!sealType || !(await allowedSackTypes()).includes(sackType)) {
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

// --- Artes de impresión -------------------------------------------------------

async function getArtClients() {
  return db.prepare(`
    SELECT p.id, p.name, p.commercial_name, COALESCE(p.ruc, p.cedula, p.passport) AS id_number, p.city
    FROM people p
    JOIN person_roles r ON r.person_id = p.id AND r.role = 'cliente'
    ORDER BY p.name
  `).all();
}

async function getPalette() {
  return db.prepare('SELECT name, hex FROM colors ORDER BY name').all();
}

async function getArt(id) {
  const art = await db.prepare(`
    SELECT ac.*, COALESCE(p.name, ac.client_name) AS client_display,
      d.file_name AS design_name, d.size AS design_size, d.uploaded_at AS design_uploaded_at
    FROM art_codes ac
    LEFT JOIN people p ON p.id = ac.client_id
    LEFT JOIN art_code_designs d ON d.art_code_id = ac.id
    WHERE ac.id = ?
  `).get(id);
  if (!art) return null;
  art.colors = await db.prepare('SELECT color_name, color_code FROM art_code_colors WHERE art_code_id = ? ORDER BY position').all(id);
  return art;
}

async function renderArtForm(res, { art, formError = null, status = 200 }) {
  const settings = await getProductionSettings(db);
  const artProcess = CODE_PROCESSES.find((p) => p.key === 'arte');
  res.status(status).render('production/art-code-form', {
    art,
    formError,
    clients: await getArtClients(),
    palette: await getPalette(),
    ART_SIDES,
    ART_MACHINES,
    MAX_ART_COLORS,
    maxDesignMb: MAX_DESIGN_BYTES / 1024 / 1024,
    nextCode: formatOrderCode(settings.arte_prefix, await getNextNumber(db, artProcess)),
    today: new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Guayaquil' }).format(new Date())
  });
}

// Lo que se escribió, para volver a mostrar el formulario si hay un error.
function artFromBody(body, base = {}) {
  const colors = body.colors && typeof body.colors === 'object' ? Object.values(body.colors) : [];
  return {
    ...base,
    received_date: body.received_date, reference: body.reference, measure: body.measure, printed_area: body.printed_area,
    sealing: body.sealing, barcode: body.barcode, sides_to_print: body.sides_to_print, roller: body.roller,
    clises: body.clises, machine: body.machine, plate: body.plate, client_id: Number(body.client_id) || null,
    color_count: body.color_count,
    colors: colors.map((c) => ({ color_name: c?.name || null, color_code: c?.code || null }))
  };
}

// Recibe el PDF (si viene) y traduce los errores de tamaño a un mensaje claro.
function receiveDesign(req, res, next) {
  artDesignUpload.single('design')(req, res, (err) => {
    if (!err) return next();
    req.designError = err.code === 'LIMIT_FILE_SIZE'
      ? `El PDF del diseño supera el máximo de ${MAX_DESIGN_BYTES / 1024 / 1024} MB`
      : 'No se pudo recibir el archivo del diseño';
    next();
  });
}

async function parseArtRequest(req, hasDesign) {
  if (req.designError) return { error: req.designError };
  const clients = await getArtClients();
  const palette = await getPalette();
  const parsed = parseArtForm(req.body, {
    clientIds: clients.map((c) => c.id),
    paletteNames: palette.map((c) => c.name),
    design: req.file || null,
    hasDesign
  });
  if (!parsed.error) parsed.art.client_name = clients.find((c) => c.id === parsed.art.client_id).name;
  return parsed;
}

async function saveArtDetails(tx, artId, colors, design) {
  await tx.prepare('DELETE FROM art_code_colors WHERE art_code_id = ?').run(artId);
  for (let i = 0; i < colors.length; i += 1) {
    await tx.prepare('INSERT INTO art_code_colors (art_code_id, position, color_name, color_code) VALUES (?, ?, ?, ?)')
      .run(artId, i + 1, colors[i].name, colors[i].code);
  }
  if (design) {
    await tx.prepare(`
      INSERT INTO art_code_designs (art_code_id, file_name, size, data) VALUES (?, ?, ?, ?)
      ON CONFLICT (art_code_id) DO UPDATE
      SET file_name = EXCLUDED.file_name, size = EXCLUDED.size, data = EXCLUDED.data,
          uploaded_at = to_char(now() AT TIME ZONE 'America/Guayaquil', 'YYYY-MM-DD HH24:MI:SS')
    `).run(artId, design.originalname || 'diseno.pdf', design.size, design.buffer);
  }
}

router.get('/codigos-arte', requirePermission('codigos_arte', 'consultar'), asyncHandler(async (req, res) => {
  const arts = await db.prepare(`
    SELECT ac.*, COALESCE(p.name, ac.client_name) AS client_display,
      (d.art_code_id IS NOT NULL) AS has_design, d.file_name AS design_name
    FROM art_codes ac
    LEFT JOIN people p ON p.id = ac.client_id
    LEFT JOIN art_code_designs d ON d.art_code_id = ac.id
    ORDER BY ac.art_number DESC NULLS LAST, ac.code
  `).all();
  const colorRows = await db.prepare('SELECT art_code_id, color_name, color_code FROM art_code_colors ORDER BY art_code_id, position').all();
  const colorsByArt = {};
  colorRows.forEach((c) => { (colorsByArt[c.art_code_id] ||= []).push(c); });
  const palette = Object.fromEntries((await getPalette()).map((c) => [c.name, c.hex]));
  res.render('production/art-codes-list', { arts, colorsByArt, palette });
}));

router.get('/codigos-arte/lista', requirePermission('ordenes_produccion', 'consultar'), asyncHandler(async (req, res) => {
  res.json(await db.prepare('SELECT * FROM art_codes ORDER BY code').all());
}));

router.get('/codigos-arte/:id/datos', requirePermission('ordenes_produccion', 'consultar'), asyncHandler(async (req, res) => {
  const artCode = await db.prepare('SELECT * FROM art_codes WHERE id = ?').get(req.params.id);
  if (!artCode) return res.status(404).json({ error: 'No se encontró el arte de impresión.' });
  res.json(artCode);
}));

// PDF del diseño: se muestra dentro de la página (vista previa) o se descarga.
router.get('/codigos-arte/:id/diseno', requirePermission('codigos_arte', 'consultar'), asyncHandler(async (req, res) => {
  const design = await db.prepare('SELECT file_name, data FROM art_code_designs WHERE art_code_id = ?').get(req.params.id);
  if (!design) return res.status(404).send('Este arte no tiene un diseño adjunto.');
  const fileName = design.file_name.replace(/[^\w.\- ()áéíóúÁÉÍÓÚñÑ]/g, '_');
  const disposition = req.query.descargar === '1' ? 'attachment' : 'inline';
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `${disposition}; filename="${fileName.replace(/[^\x20-\x7e]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(fileName)}`);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.send(design.data);
}));

router.get('/codigos-arte/new', requirePermission('codigos_arte', 'agregar'), asyncHandler(async (req, res) => {
  await renderArtForm(res, { art: null });
}));

router.post('/codigos-arte', requirePermission('codigos_arte', 'agregar'), receiveDesign, asyncHandler(async (req, res) => {
  const { art, colors, error } = await parseArtRequest(req, false);
  if (error) return renderArtForm(res, { art: artFromBody(req.body), formError: error, status: 400 });

  const tx = await db.beginTransaction();
  let created;
  try {
    const { number, code } = await nextArtCode(tx);
    const result = await tx.prepare(`
      INSERT INTO art_codes (code, art_number, received_date, reference, measure, printed_area, sealing, barcode,
        sides_to_print, roller, clises, machine, plate, client_id, client_name)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      RETURNING id
    `).run(
      code, number, art.received_date, art.reference, art.measure, art.printed_area, art.sealing, art.barcode,
      art.sides_to_print, art.roller, art.clises, art.machine, art.plate, art.client_id, art.client_name
    );
    created = { id: result.lastInsertRowid, code };
    await saveArtDetails(tx, created.id, colors, req.file);
    await tx.commit();
  } catch (err) {
    await tx.rollback();
    throw err;
  }

  await logActivity(req, `Creó el arte de impresión "${created.code}" (${art.reference})`);
  res.redirect(`/produccion/codigos-arte?ok=${encodeURIComponent(`Arte ${created.code} guardado.`)}`);
}));

router.get('/codigos-arte/:id/edit', requirePermission('codigos_arte', 'modificar'), asyncHandler(async (req, res) => {
  const art = await getArt(req.params.id);
  if (!art) return errorRedirect(res, '/produccion/codigos-arte', 'No se encontró el arte de impresión.');
  art.color_count = art.colors.length || '';
  await renderArtForm(res, { art });
}));

router.post('/codigos-arte/:id', requirePermission('codigos_arte', 'modificar'), receiveDesign, asyncHandler(async (req, res) => {
  const existing = await getArt(req.params.id);
  if (!existing) return errorRedirect(res, '/produccion/codigos-arte', 'No se encontró el arte de impresión.');

  const { art, colors, error } = await parseArtRequest(req, Boolean(existing.design_name));
  if (error) return renderArtForm(res, { art: artFromBody(req.body, existing), formError: error, status: 400 });

  const tx = await db.beginTransaction();
  try {
    await tx.prepare(`
      UPDATE art_codes
      SET received_date = ?, reference = ?, measure = ?, printed_area = ?, sealing = ?, barcode = ?,
          sides_to_print = ?, roller = ?, clises = ?, machine = ?, plate = ?, client_id = ?, client_name = ?
      WHERE id = ?
    `).run(
      art.received_date, art.reference, art.measure, art.printed_area, art.sealing, art.barcode,
      art.sides_to_print, art.roller, art.clises, art.machine, art.plate, art.client_id, art.client_name, existing.id
    );
    await saveArtDetails(tx, existing.id, colors, req.file);
    await tx.commit();
  } catch (err) {
    await tx.rollback();
    throw err;
  }

  await logActivity(req, `Actualizó el arte de impresión "${existing.code}"`);
  res.redirect(`/produccion/codigos-arte?ok=${encodeURIComponent(`Arte ${existing.code} actualizado.`)}`);
}));

router.post('/codigos-arte/:id/delete', requirePermission('codigos_arte', 'eliminar'), asyncHandler(async (req, res) => {
  const artCode = await db.prepare('SELECT code FROM art_codes WHERE id = ?').get(req.params.id);
  await db.prepare('DELETE FROM art_codes WHERE id = ?').run(req.params.id);
  if (artCode) await logActivity(req, `Eliminó el arte de impresión "${artCode.code}"`);
  res.redirect('/produccion/codigos-arte');
}));

router.get('/ordenes/:id', requirePermission('ordenes_produccion', 'consultar'), asyncHandler(async (req, res) => {
  const order = await getProductionOrder(req.params.id);
  if (!order) return errorRedirect(res, '/produccion/extrusion', 'No se encontró la orden de producción.');
  if ((order.process === 'impresion' || (order.process === 'sellado' && !order.is_manual))
    && !await extrusionRecipeIsSaved(order.source_extrusion_order_id)) {
    return errorRedirect(
      res,
      `/produccion/ordenes/${order.source_extrusion_production_id}`,
      'Completa y guarda primero la orden de Extrusión con una receta al 100%.'
    );
  }

  const recipeLines = order.process === 'extrusion' ? await recipeLinesOf([order.extrusion_order_id]) : [];
  const choices = order.process === 'extrusion'
    ? await extrusionChoices(db, { additives: order.additives || [], materialKeys: recipeLines.map((l) => l.material) })
    : { additives: [], materials: [] };
  const rawMaterials = order.process === 'extrusion'
    ? await rawMaterialOptions(db, { excludeExtrusionOrderId: order.extrusion_order_id, keepIds: recipeLines.map((l) => l.product_id).filter(Boolean) })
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

  const slot = (await slotsByOrder(db, [order.production_id]))[order.production_id] || null;
  const orderShifts = await shiftsOfOrder(db, order.production_id);
  const orderRecords = await recordsOf(db, order.production_id);
  const recordProgress = (await progressByOrders(db, [order.production_id]))[order.production_id] || null;
  // Kg del pedido frente a los kg a fabricar (de la Extrusión propia o la de origen).
  const kgGoal = order.process === 'extrusion' ? order.kg_to_produce : order.source_kg_to_produce;
  const kgNote = order.total_kg === null || order.total_kg === undefined || kgGoal === null || kgGoal === undefined
    ? null : kgVsOrder(order.total_kg, kgGoal).text;
  // Eliminar registros: qué piezas ya usó un proceso siguiente y cómo quedaría la meta sin cada una.
  const canDeleteRecords = hasPermission(req.user, 'eliminar_registro_produccion', 'eliminar');
  let recordDeletion = {};
  if (canDeleteRecords && orderRecords.length) {
    const usage = await recordUsage(db, orderRecords.map((r) => r.id));
    const info = (await orderInfos(db, [order.production_id]))[order.production_id];
    const without = info ? progressWithout(info, orderRecords) : {};
    recordDeletion = Object.fromEntries(orderRecords.map((r) => [r.id, {
      usage: (usage[r.id] || []).map(usageText),
      after: without[r.id] || null
    }]));
  }
  // OP apagada: su proceso anterior todavía no termina (ni llega al % configurado).
  const gate = ['pendiente', 'planificado'].includes(order.status) ? (await orderGates(db, [order.production_id]))[order.production_id] : null;
  res.render('production/form', {
    funda: order.is_manual ? null : fundaMeasures({
      width: order.item_width, length: order.item_length, thickness: order.item_thickness,
      has_fuelle: order.has_fuelle, fuelle_type: order.fuelle_type,
      fuelle_measure_1: order.fuelle_measure_1, fuelle_measure_2: order.fuelle_measure_2
    }),
    orderShifts,
    orderRecords,
    recordProgress,
    recordProgressLabel: recordProgress ? progressLabel(order.process, recordProgress) : '',
    pieceLabels: PIECE_LABELS,
    sourceLabels: SOURCE_LABELS,
    canSeeRecords: hasPermission(req.user, 'registrar_produccion', 'consultar') || hasPermission(req.user, 'produccion_realizada', 'consultar'),
    canAdditional: hasPermission(req.user, 'registrar_rollo_adicional', 'agregar'),
    canTrace: hasPermission(req.user, 'produccion_realizada', 'consultar'),
    canDeleteRecords,
    recordDeletion,
    formatQty,
    order,
    rollMeasure,
    recipeLines,
    artCodes,
    additives: choices.additives,
    materials: choices.materials,
    rawMaterials,
    kgNote,
    statuses: allowedManualStatuses(order.status, slot ? slot.position : null),
    machineSlot: slot ? machineSlotLabel(slot.machine, slot.position) : null,
    lockedReason: gate?.enabled === false ? gate.reason : null,
    statusLabels: STATUS_LABELS,
    sackTypes: order.process === 'sellado' ? await allowedSackTypes(order.sack_type) : [],
    sealTypes: order.process === 'sellado' ? await sealTypeChoices(db, order.seal_type) : [],
    productSealingType: order.process === 'sellado' && !order.is_manual ? await productSealingType(order.sales_order_item_id) : null,
    canModify: req.user.profile?.is_fixed || req.user.permissions?.has('ordenes_produccion:modificar')
  });
}));

router.post('/ordenes/:id', requirePermission('ordenes_produccion', 'modificar'), asyncHandler(async (req, res) => {
  const order = await getProductionOrder(req.params.id);
  if (!order) return errorRedirect(res, '/produccion/extrusion', 'No se encontró la orden de producción.');
  if ((order.process === 'impresion' || (order.process === 'sellado' && !order.is_manual))
    && !await extrusionRecipeIsSaved(order.source_extrusion_order_id)) {
    return errorRedirect(
      res,
      `/produccion/ordenes/${order.source_extrusion_production_id}`,
      'Completa y guarda primero la orden de Extrusión con una receta al 100%.'
    );
  }
  const status = String(req.body.status || order.status);
  const slot = (await slotsByOrder(db, [order.production_id]))[order.production_id] || null;
  if (!allowedManualStatuses(order.status, slot ? slot.position : null).includes(status)) {
    return errorRedirect(res, `/produccion/ordenes/${order.production_id}`, 'Ese estado lo asigna Planificar producción al programar la orden en una máquina.');
  }

  if (order.process === 'extrusion') {
    const currentLines = await recipeLinesOf([order.extrusion_order_id]);
    const choices = await extrusionChoices(db, { additives: order.additives || [], materialKeys: currentLines.map((l) => l.material) });
    const extrusion = parseExtrusionInput(req.body, choices);
    if (extrusion.error) return errorRedirect(res, `/produccion/ordenes/${order.production_id}`, extrusion.error);

    const tx = await db.beginTransaction();
    try {
      await saveExtrusionData(tx, order.extrusion_order_id, extrusion.data);
      await applyManualStatus(tx, order.production_id, status, req.user.id);
      await tx.commit();
    } catch (error) {
      await tx.rollback();
      if (error instanceof RecipeStockError) return errorRedirect(res, `/produccion/ordenes/${order.production_id}`, error.message);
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
      await applyManualStatus(tx, order.production_id, status, req.user.id);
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
    const sealType = matchSealType(await sealTypeChoices(db, order.seal_type), req.body.seal_type);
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
    if (!sealType || !(await allowedSackTypes(order.sack_type)).includes(sackType)) {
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
      await applyManualStatus(tx, order.production_id, status, req.user.id);
      await tx.commit();
    } catch (error) {
      await tx.rollback();
      throw error;
    }
    await logActivity(req, `Actualizó la orden manual de Sellado #${order.sellado_number}`);
  } else {
    const sealing = parseSealingInput(req.body, await allowedSackTypes(order.sack_type), await sealTypeChoices(db, order.seal_type));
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
      await applyManualStatus(tx, order.production_id, status, req.user.id);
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
  const shifts = await getShifts(db);
  res.render('production/settings', {
    processes,
    sackTypes,
    additives: await getAdditives(db),
    materials: await getMaterials(db),
    resinOptions: await getAttributeOptions(db, 'resina'),
    sealingOptions: await getAttributeOptions(db, 'sellado'),
    useOptions: await getAttributeOptions(db, 'uso'),
    maxOptionNameLength: MAX_OPTION_NAME_LENGTH,
    shifts: shifts.map((s) => ({ ...s, crosses: crossesMidnight(s) })),
    shiftWarnings: shiftOverlaps(shifts),
    shiftParams: await getParams(db),
    paramTypes: MACHINE_TYPES.filter((t) => DEFAULT_PARAMS[t.key]),
    weekdays: WEEKDAYS,
    maxSackTypeLength: MAX_SACK_TYPE_LENGTH,
    tares: hasPermission(req.user, 'taras', 'consultar') ? await getTares(db) : [],
    tareAreas: RECORD_AREAS,
    canEditTares: hasPermission(req.user, 'taras', 'modificar'),
    updatedAt: settings.updated_at,
    unlockPct: Number(settings.sequence_unlock_pct ?? 50),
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

// Planificar producción: % de los kg de la Extrusión que habilita la OP siguiente (Impresión o Sellado).
router.post('/configuracion/secuencia', requirePermission('config_produccion', 'modificar'), asyncHandler(async (req, res) => {
  const back = '/produccion/configuracion';
  const pct = Number(String(req.body.sequence_unlock_pct ?? '').replace(',', '.'));
  if (!Number.isFinite(pct) || pct <= 0 || pct > 100) return errorRedirect(res, back, 'El porcentaje debe ser mayor que 0 y hasta 100.');
  const value = Math.round(pct * 100) / 100;
  await db.prepare('UPDATE production_settings SET sequence_unlock_pct = ? WHERE id = 1').run(value);
  await logActivity(req, `Cambió a ${value} % el avance de la extrusión que habilita el proceso siguiente`);
  res.redirect(`${back}?ok=${encodeURIComponent(`Se habilita el proceso siguiente desde el ${value} % de la extrusión.`)}`);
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

// Aditivos de Extrusión: lista de opciones del desplegable «Aditivos».
router.post('/configuracion/aditivos', requirePermission('config_produccion', 'modificar'), asyncHandler(async (req, res) => {
  const back = '/produccion/configuracion';
  const name = cleanOptionName(req.body.name);
  if (!name) return errorRedirect(res, back, `Escribe el aditivo (hasta ${MAX_OPTION_NAME_LENGTH} caracteres).`);
  if (await db.prepare('SELECT id FROM production_additives WHERE lower(name) = lower(?)').get(name)) {
    return errorRedirect(res, back, `El aditivo «${name}» ya existe.`);
  }
  await db.prepare(`
    INSERT INTO production_additives (name, position)
    VALUES (?, (SELECT COALESCE(MAX(position), 0) + 1 FROM production_additives))
  `).run(name);
  await logActivity(req, `Agregó el aditivo de extrusión «${name}»`);
  res.redirect(`/produccion/configuracion?ok=${encodeURIComponent(`Aditivo «${name}» agregado.`)}#aditivos`);
}));

router.post('/configuracion/aditivos/:id/delete', requirePermission('config_produccion', 'modificar'), asyncHandler(async (req, res) => {
  const additive = await db.prepare('SELECT * FROM production_additives WHERE id = ?').get(req.params.id);
  if (!additive) return res.redirect('/produccion/configuracion#aditivos');
  await db.prepare('DELETE FROM production_additives WHERE id = ?').run(additive.id);
  await logActivity(req, `Quitó el aditivo de extrusión «${additive.name}»`);
  res.redirect(`/produccion/configuracion?ok=${encodeURIComponent(`Aditivo «${additive.name}» quitado. Las órdenes que ya lo usan lo conservan.`)}#aditivos`);
}));

// Materiales de la receta de Extrusión. Un material que se quita solo se oculta: las recetas guardadas lo conservan.
router.post('/configuracion/materiales', requirePermission('config_produccion', 'modificar'), asyncHandler(async (req, res) => {
  const back = '/produccion/configuracion';
  const name = cleanOptionName(req.body.name);
  if (!name) return errorRedirect(res, back, `Escribe el material (hasta ${MAX_OPTION_NAME_LENGTH} caracteres).`);
  const existing = await db.prepare('SELECT * FROM production_materials WHERE lower(name) = lower(?)').get(name);
  if (existing?.active) return errorRedirect(res, back, `El material «${name}» ya existe.`);
  if (existing) {
    await db.prepare(`
      UPDATE production_materials SET active = true, name = ?, position = (SELECT COALESCE(MAX(position), 0) + 1 FROM production_materials)
      WHERE id = ?
    `).run(name, existing.id);
  } else {
    const keys = (await db.prepare('SELECT key FROM production_materials').all()).map((m) => m.key);
    await db.prepare(`
      INSERT INTO production_materials (key, name, position)
      VALUES (?, ?, (SELECT COALESCE(MAX(position), 0) + 1 FROM production_materials))
    `).run(materialKeyFromName(name, keys), name);
  }
  await logActivity(req, `Agregó el material de receta «${name}»`);
  res.redirect(`/produccion/configuracion?ok=${encodeURIComponent(`Material «${name}» agregado.`)}#materiales`);
}));

router.post('/configuracion/materiales/:id/delete', requirePermission('config_produccion', 'modificar'), asyncHandler(async (req, res) => {
  const back = '/produccion/configuracion';
  const material = await db.prepare('SELECT * FROM production_materials WHERE id = ? AND active').get(req.params.id);
  if (!material) return res.redirect(back);
  const { n } = await db.prepare('SELECT COUNT(*) AS n FROM production_materials WHERE active').get();
  if (Number(n) <= 1) return errorRedirect(res, back, 'Debe quedar al menos un material para la receta de Extrusión.');
  await db.prepare('UPDATE production_materials SET active = false WHERE id = ?').run(material.id);
  await logActivity(req, `Quitó el material de receta «${material.name}»`);
  res.redirect(`/produccion/configuracion?ok=${encodeURIComponent(`Material «${material.name}» quitado. Las recetas que ya lo usan lo conservan.`)}#materiales`);
}));

// Composición del producto terminado: opciones de «Tipo de resina», «Tipo de uso» y «Tipo de sellado».
// Quitar una solo la oculta: los productos que ya la usan la conservan.
router.post('/configuracion/composicion', requirePermission('config_produccion', 'modificar'), asyncHandler(async (req, res) => {
  const back = '/produccion/configuracion';
  const kind = ATTRIBUTE_KINDS[req.body.kind] ? req.body.kind : null;
  if (!kind) return errorRedirect(res, back, 'Opción no válida.');
  const { label, singular } = ATTRIBUTE_KINDS[kind];
  const name = cleanOptionName(req.body.name);
  if (!name) return errorRedirect(res, back, `Escribe el ${singular} (hasta ${MAX_OPTION_NAME_LENGTH} caracteres).`);
  const existing = await db.prepare('SELECT * FROM product_attribute_options WHERE kind = ? AND lower(name) = lower(?)').get(kind, name);
  if (existing?.active) return errorRedirect(res, back, `«${name}» ya está en ${label}.`);
  const nextPosition = '(SELECT COALESCE(MAX(position), 0) + 1 FROM product_attribute_options WHERE kind = ?)';
  if (existing) {
    await db.prepare(`UPDATE product_attribute_options SET active = true, name = ?, position = ${nextPosition} WHERE id = ?`).run(name, kind, existing.id);
  } else {
    await db.prepare(`INSERT INTO product_attribute_options (kind, name, position) VALUES (?, ?, ${nextPosition})`).run(kind, name, kind);
  }
  await logActivity(req, `Agregó «${name}» a ${label}`);
  res.redirect(`/produccion/configuracion?ok=${encodeURIComponent(`«${name}» agregado a ${label}.`)}#composicion-producto`);
}));

router.post('/configuracion/composicion/:id/delete', requirePermission('config_produccion', 'modificar'), asyncHandler(async (req, res) => {
  const option = await db.prepare('SELECT * FROM product_attribute_options WHERE id = ? AND active').get(req.params.id);
  if (!option) return res.redirect('/produccion/configuracion#composicion-producto');
  const { label } = ATTRIBUTE_KINDS[option.kind];
  await db.prepare('UPDATE product_attribute_options SET active = false WHERE id = ?').run(option.id);
  await logActivity(req, `Quitó «${option.name}» de ${label}`);
  res.redirect(`/produccion/configuracion?ok=${encodeURIComponent(`«${option.name}» quitado de ${label}. Los productos que ya lo usan lo conservan.`)}#composicion-producto`);
}));

// Materia prima con stock disponible para la receta (se vuelve a pedir al abrir el desplegable).
router.get('/materias-primas', asyncHandler(async (req, res) => {
  const allowed = ['consultar', 'agregar', 'modificar'].some((action) => hasPermission(req.user, 'ordenes_produccion', action));
  if (!allowed) return res.status(403).json({ error: 'Sin permiso.' });
  const exclude = Number(req.query.excluir) || null;
  const keepIds = String(req.query.mantener || '').split(',').map(Number).filter((id) => Number.isInteger(id) && id > 0);
  res.set('Cache-Control', 'no-store');
  res.json(await rawMaterialOptions(db, { excludeExtrusionOrderId: exclude, keepIds }));
}));

export default router;
