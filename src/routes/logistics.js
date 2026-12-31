import { Router } from 'express';
import db from '../db/index.js';
import { requirePermission } from '../auth.js';
import { asyncHandler } from '../asyncHandler.js';
import { logActivity } from '../activityLog.js';
import { getColorHexMap } from '../colorPalette.js';
import { statusInfo } from '../einvoice/catalogs.js';
import { invoiceLock, orderBilling } from '../einvoice/invoiceStore.js';
import { todayInEcuador } from '../orderDetails.js';
import { orderCodeById, orderLabel, orderNumberMatches } from '../orderCode.js';
import { bundleSummary, isKgUnit, parseBundles } from '../dispatchBundles.js';
import { LAST_MOVE_SQL, TRIAGE_LEVELS, cityKey, compareByTriage, countByTriage, groupByProvince, levelsFor, provinceOf, stalledDaysOf, triageOf } from '../orderTriage.js';
import { loadTriageLimits } from '../triageStore.js';
import { adjustWarehouseStock, getWarehouseStock, findConversionFactor, reverseLineEffect } from './movements.js';

const router = Router();

function round(num) {
  return Math.round(num * 100) / 100;
}

// La usa también el módulo Triage (routes/triage.js). Los servicios no se despachan: no cuentan, y un
// pedido que solo tiene servicios no se devuelve (no aparece en Logística ni en Triage).
export async function getOrdersWithProgress() {
  const orders = await db.prepare(`
    SELECT o.*, s.name AS seller_name, cp.province AS client_province, ${LAST_MOVE_SQL} AS last_move
    FROM sales_orders o
    LEFT JOIN sellers s ON s.id = o.seller_id
    LEFT JOIN people cp ON cp.id = o.client_id
    ORDER BY o.id DESC
  `).all();

  const items = await db.prepare(`
    SELECT i.*, COALESCE(d.dispatched, 0) AS dispatched, un.name AS unit_name,
      COALESCE(b.bundles, 0)::int AS dispatched_bundles, COALESCE(b.kg, 0) AS dispatched_kg
    FROM sales_order_items i
    LEFT JOIN (
      SELECT order_item_id, SUM(quantity) AS dispatched
      FROM order_dispatch_items
      GROUP BY order_item_id
    ) d ON d.order_item_id = i.id
    -- Bultos despachados del ítem y su peso total.
    LEFT JOIN (
      SELECT di.order_item_id, COUNT(*) AS bundles, SUM(b.weight_kg) AS kg
      FROM order_dispatch_bundles b JOIN order_dispatch_items di ON di.id = b.dispatch_item_id
      GROUP BY di.order_item_id
    ) b ON b.order_item_id = i.id
    LEFT JOIN products prod ON prod.id = i.product_id
    LEFT JOIN units un ON un.id = prod.unit_id
    WHERE i.type <> 'servicio'
    ORDER BY i.order_id, i.item_number
  `).all();
  const onlyServices = new Set((await db.prepare(`
    SELECT order_id FROM sales_order_items GROUP BY order_id HAVING bool_and(type = 'servicio')
  `).all()).map((r) => r.order_id));

  const itemsByOrder = {};
  items.forEach((it) => {
    if (!itemsByOrder[it.order_id]) itemsByOrder[it.order_id] = [];
    itemsByOrder[it.order_id].push(it);
  });

  const today = todayInEcuador();
  const limits = await loadTriageLimits();
  orders.forEach((o) => {
    const orderItems = itemsByOrder[o.id] || [];
    const totalRequested = round(orderItems.reduce((s, it) => s + it.quantity, 0));
    const totalDispatched = round(orderItems.reduce((s, it) => s + Math.min(it.dispatched, it.quantity), 0));
    const totalOverDispatched = round(orderItems.reduce((s, it) => s + it.dispatched, 0));
    const anyDispatched = orderItems.some((it) => it.dispatched > 0);
    const allComplete = orderItems.length > 0 && orderItems.every((it) => it.dispatched >= it.quantity);

    orderItems.forEach((it) => {
      it.pendingBalance = round(Math.max(0, it.quantity - it.dispatched));
      it.dispatched_kg = round(it.dispatched_kg);
      it.kgUnit = isKgUnit(it.unit_name);
    });
    o.items = orderItems;
    o.totalBundles = orderItems.reduce((s, it) => s + it.dispatched_bundles, 0);
    o.totalKg = round(orderItems.reduce((s, it) => s + it.dispatched_kg, 0));
    o.totalRequested = totalRequested;
    o.totalDispatched = totalOverDispatched;
    o.pendingBalance = round(Math.max(0, totalRequested - totalDispatched));
    o.progressPct = totalRequested > 0 ? Math.min(100, round((totalDispatched / totalRequested) * 100)) : 0;
    o.status = !anyDispatched ? 'pendiente' : (allComplete ? 'completo' : 'parcial');
    o.triage = triageOf(o, today, limits.of(o.city, o.client_province));
    o.stalledDays = stalledDaysOf(o, today);
  });

  return orders.filter((o) => !onlyServices.has(o.id));
}

const STATUS_LABELS = { pendiente: 'Pendiente', parcial: 'Parcial', completo: 'Completo' };

// Bodega configurada en Administración › Config. Empresa para los egresos de despacho.
async function getDispatchWarehouse(executor = db) {
  return executor.prepare(`
    SELECT w.* FROM company_settings cs JOIN warehouses w ON w.id = cs.dispatch_warehouse_id WHERE cs.id = 1
  `).get();
}

// Unidades en que se puede indicar la cantidad despachada de un producto: su unidad base y sus conversiones.
async function getUnitOptionsByProduct(productIds) {
  if (productIds.length === 0) return {};
  const products = await db.prepare(`
    SELECT p.id, p.unit_id, u.name AS unit_name, u.abbreviation AS unit_abbr FROM products p LEFT JOIN units u ON u.id = p.unit_id WHERE p.id = ANY(?)
  `).all(productIds);
  const conversions = await db.prepare(`
    SELECT c.product_id, c.target_unit_id, u.name AS unit_name, u.abbreviation AS unit_abbr
    FROM product_unit_conversions c JOIN units u ON u.id = c.target_unit_id
    WHERE c.product_id = ANY(?) ORDER BY c.id
  `).all(productIds);
  const options = {};
  products.forEach((p) => {
    options[p.id] = p.unit_id ? [{ id: p.unit_id, name: p.unit_name, abbr: p.unit_abbr, base: true }] : [];
  });
  conversions.forEach((c) => {
    if (options[c.product_id] && !options[c.product_id].some((o) => o.id === c.target_unit_id)) {
      options[c.product_id].push({ id: c.target_unit_id, name: c.unit_name, abbr: c.unit_abbr, base: false });
    }
  });
  return options;
}

router.get('/', requirePermission('logistica', 'consultar'), asyncHandler(async (req, res) => {
  const { estado, cliente, from, to, q } = req.query;
  const urgencia = TRIAGE_LEVELS.some((l) => l.key === req.query.urgencia) ? req.query.urgencia : '';
  const search = q?.trim().toLowerCase() || '';

  const allOrders = await getOrdersWithProgress();
  let orders = allOrders;
  // Provincias con pedidos: la de la ciudad del pedido o, si no alcanza, la de la ficha del cliente.
  const provinceKey = (o) => cityKey(provinceOf(o.city, o.client_province)) || 'sin_provincia';
  const provinces = groupByProvince(allOrders).map((p) => ({ key: p.key, label: p.label })).sort((a, b) => a.label.localeCompare(b.label, 'es'));
  const provincia = provinces.some((p) => p.key === req.query.provincia) ? req.query.provincia : '';

  if (estado) orders = orders.filter((o) => o.status === estado);
  if (cliente?.trim()) orders = orders.filter((o) => o.client.toLowerCase().includes(cliente.trim().toLowerCase()));
  if (provincia) orders = orders.filter((o) => provinceKey(o) === provincia);
  if (from) orders = orders.filter((o) => o.order_date && o.order_date >= from);
  if (to) orders = orders.filter((o) => o.order_date && o.order_date <= to);
  if (search) {
    orders = orders.filter((o) => {
      if (orderNumberMatches(o, search, { partial: true })) return true;
      if (o.client.toLowerCase().includes(search)) return true;
      return o.items.some((it) => (it.product || '').toLowerCase().includes(search) || (it.product_code || '').toLowerCase().includes(search));
    });
  }

  // Cuántos pedidos hay por color con los demás filtros aplicados, y luego el filtro de color.
  const triageCounts = countByTriage(orders);
  if (urgencia) orders = orders.filter((o) => o.triage?.key === urgencia);
  orders = [...orders].sort(compareByTriage);

  const kpis = {
    pendiente: allOrders.filter((o) => o.status === 'pendiente').length,
    parcial: allOrders.filter((o) => o.status === 'parcial').length,
    completo: allOrders.filter((o) => o.status === 'completo').length,
    conSaldo: allOrders.filter((o) => o.status !== 'completo').length
  };

  const filters = { estado: estado || '', cliente: cliente || '', from: from || '', to: to || '', q: q || '', urgencia, provincia };
  const triageUrl = (key) => {
    const params = new URLSearchParams(Object.entries({ ...filters, urgencia: key }).filter(([, value]) => value));
    return params.size ? `/logistica?${params}` : '/logistica';
  };
  // Los textos de los plazos son los de la provincia elegida o los generales.
  const limits = await loadTriageLimits();
  const levels = levelsFor(provincia ? limits.ofProvince(provinces.find((p) => p.key === provincia).label) : limits.general);
  res.render('logistics/list', {
    TRIAGE_LEVELS: levels, ownLimits: !provincia && limits.provinceDays.size > 0, orders, kpis, filters, STATUS_LABELS, triageCounts, provinces, triageUrl,
    colorHexByName: await getColorHexMap()
  });
}));

router.get('/:id', requirePermission('logistica', 'consultar'), asyncHandler(async (req, res) => {
  const orders = await getOrdersWithProgress();
  const order = orders.find((o) => o.id === Number(req.params.id));
  if (!order) return res.redirect('/logistica');

  const typeLabels = { rollo: 'Rollo', funda: 'Funda', lamina: 'Lámina' };

  const dispatches = await db.prepare(`
    SELECT d.*, u.full_name AS created_by_full_name, u.username AS created_by_username
    FROM order_dispatches d
    LEFT JOIN users u ON u.id = d.created_by
    WHERE d.order_id = ?
    ORDER BY d.id DESC
  `).all(order.id);

  const dispatchIds = dispatches.map((d) => d.id);
  const dispatchItems = dispatchIds.length > 0
    ? await db.prepare(`
        SELECT di.*, i.product, i.product_code, i.product_id, un.name AS unit_name
        FROM order_dispatch_items di
        JOIN sales_order_items i ON i.id = di.order_item_id
        LEFT JOIN units un ON un.id = di.input_unit_id
        WHERE di.dispatch_id = ANY(?)
        ORDER BY di.id
      `).all(dispatchIds)
    : [];

  const dispatchItemsByDispatch = {};
  dispatchItems.forEach((di) => {
    if (!dispatchItemsByDispatch[di.dispatch_id]) dispatchItemsByDispatch[di.dispatch_id] = [];
    dispatchItemsByDispatch[di.dispatch_id].push(di);
  });
  const bundles = dispatchItems.length
    ? await db.prepare('SELECT * FROM order_dispatch_bundles WHERE dispatch_item_id = ANY(?) ORDER BY bundle_number, id').all(dispatchItems.map((di) => di.id))
    : [];
  dispatchItems.forEach((di) => {
    di.bundles = bundles.filter((b) => b.dispatch_item_id === di.id).map((b) => ({ ...b, weight: b.weight_kg }));
    di.bundleSummary = bundleSummary(di.bundles);
  });
  dispatches.forEach((d) => { d.items = dispatchItemsByDispatch[d.id] || []; });

  const dispatchWarehouse = await getDispatchWarehouse();
  const productIds = [...new Set(order.items.map((it) => it.product_id).filter(Boolean))];
  const unitOptions = await getUnitOptionsByProduct(productIds);
  const stockRows = dispatchWarehouse && productIds.length
    ? await db.prepare('SELECT product_id, quantity FROM product_warehouse_stock WHERE warehouse_id = ? AND product_id = ANY(?)').all(dispatchWarehouse.id, productIds)
    : [];
  const stockByProduct = Object.fromEntries(stockRows.map((row) => [row.product_id, row.quantity]));

  order.items.forEach((it) => {
    // Solo las líneas «Stock» enlazadas a un producto descuentan de la bodega.
    it.fromStock = Boolean(it.product_id) && it.fulfillment !== 'producir';
    it.unitOptions = it.product_id ? (unitOptions[it.product_id] || []) : [];
    it.warehouseStock = it.product_id ? (stockByProduct[it.product_id] ?? 0) : null;
  });

  res.render('logistics/order', {
    order, dispatches, typeLabels, STATUS_LABELS, query: req.query,
    dispatchWarehouse, statusInfo,
    billing: res.locals.hasPermission('facturas', 'consultar') ? await orderBilling(order.id) : null,
    canSeeMovements: res.locals.hasPermission('movimientos', 'consultar'),
    colorHexByName: await getColorHexMap()
  });
}));

router.post('/:id/despachar', requirePermission('logistica', 'agregar'), asyncHandler(async (req, res) => {
  const order = await db.prepare('SELECT * FROM sales_orders WHERE id = ?').get(req.params.id);
  if (!order) return res.redirect('/logistica');
  const back = (message) => res.redirect(`/logistica/${order.id}?error=${encodeURIComponent(message)}`);

  const { dispatch_date, reference, observation } = req.body;
  const rawItems = req.body.items ? Object.values(req.body.items) : [];

  // Bultos pesados de cada ítem: la cantidad sale de ellos si no se escribió a mano.
  const kgItems = new Set((await db.prepare(`
    SELECT i.id FROM sales_order_items i JOIN products p ON p.id = i.product_id JOIN units u ON u.id = p.unit_id
    WHERE i.order_id = ? AND u.name ~* '^\\s*k(g|ilo)'
  `).all(order.id)).map((r) => r.id));
  const lines = [];
  for (const raw of rawItems) {
    const orderItemId = Number(raw.order_item_id);
    const parsed = parseBundles(raw.bundles, { kgUnit: kgItems.has(orderItemId), label: `el ítem ${raw.item_number || ''}`.trim() });
    if (parsed.error) return back(parsed.error);
    const typed = Number(raw.quantity) || 0;
    const quantity = typed > 0 ? typed : parsed.quantity;
    if (parsed.bundles.length && !(quantity > 0)) {
      return back(`Escribe las unidades de los bultos o la cantidad a despachar del ítem ${raw.item_number || ''}.`.replace(' .', '.'));
    }
    if (quantity > 0) lines.push({ orderItemId, quantity, unitId: raw.unit_id ? Number(raw.unit_id) : null, bundles: parsed.bundles });
  }

  if (lines.length === 0) return back('Ingresa al menos una cantidad a despachar o pesa los bultos de un ítem');

  const tx = await db.beginTransaction();
  let dispatchId;
  let batchId = null;
  let skipped = [];
  try {
    // Solo se aceptan ítems de esta orden.
    const orderItems = await tx.prepare('SELECT * FROM sales_order_items WHERE order_id = ? AND id = ANY(?)')
      .all(order.id, lines.map((l) => l.orderItemId));
    const itemsById = new Map(orderItems.map((it) => [it.id, it]));
    if (lines.some((l) => !itemsById.has(l.orderItemId))) {
      await tx.rollback();
      return back('Uno de los ítems no pertenece a esta orden de pedido');
    }

    // Egreso: solo las líneas «Stock» enlazadas a un producto del inventario (las «Producir» se despachan sin egreso).
    const egressByProduct = new Map();
    // Un servicio no se despacha ni mueve el inventario.
    const service = lines.map((l) => itemsById.get(l.orderItemId)).find((it) => it.type === 'servicio');
    if (service) {
      await tx.rollback();
      return back(`El ítem ${service.item_number} (${service.product}) es un servicio: no se despacha.`);
    }
    for (const line of lines) {
      const item = itemsById.get(line.orderItemId);
      if (!item.product_id || item.fulfillment === 'producir') {
        skipped.push(`ítem ${item.item_number} (${item.product})`);
        line.unitId = null;
        continue;
      }
      const product = await tx.prepare('SELECT * FROM products WHERE id = ? FOR UPDATE').get(item.product_id);
      if (!product) {
        skipped.push(`ítem ${item.item_number} (${item.product})`);
        line.unitId = null;
        continue;
      }
      const label = `${product.sku} — ${product.name}`;
      if (!line.unitId) line.unitId = product.unit_id;
      const factor = await findConversionFactor(tx, product, line.unitId);
      if (factor === null) {
        await tx.rollback();
        return back(`Selecciona una unidad válida para "${label}"`);
      }
      const entry = egressByProduct.get(product.id) || { product, label, convertedQty: 0, lines: [] };
      entry.convertedQty = round(entry.convertedQty + line.quantity * factor);
      entry.lines.push(line);
      egressByProduct.set(product.id, entry);
    }

    let warehouse = null;
    if (egressByProduct.size > 0) {
      warehouse = await getDispatchWarehouse(tx);
      if (!warehouse) {
        await tx.rollback();
        return back('No hay bodega de despacho configurada. Elígela en Administración › Config. Empresa antes de despachar productos del inventario.');
      }
      for (const entry of egressByProduct.values()) {
        const warehouseStock = await getWarehouseStock(tx, 'product', entry.product.id, warehouse.id);
        if (entry.convertedQty > entry.product.quantity || entry.convertedQty > warehouseStock) {
          await tx.rollback();
          return back(`No hay suficiente stock de "${entry.label}" en la bodega ${warehouse.name}: se necesitan ${entry.convertedQty} y hay ${round(Math.min(warehouseStock, entry.product.quantity))}. No se registró el despacho.`);
        }
      }
    }

    const info = await tx.prepare(`
      INSERT INTO order_dispatches (order_id, dispatch_date, reference, observation, created_by)
      VALUES (?, ?, ?, ?, ?)
      RETURNING id
    `).run(order.id, dispatch_date || null, reference?.trim() || null, observation?.trim() || null, req.user.id);
    dispatchId = info.lastInsertRowid;

    for (const line of lines) {
      const item = await tx.prepare('INSERT INTO order_dispatch_items (dispatch_id, order_item_id, quantity, input_unit_id) VALUES (?, ?, ?, ?) RETURNING id')
        .run(dispatchId, line.orderItemId, line.quantity, line.unitId);
      if (!line.bundles.length) continue;
      // Los bultos siguen la numeración de los ya despachados del mismo ítem.
      const { n } = await tx.prepare(`
        SELECT COUNT(*)::int AS n FROM order_dispatch_bundles b JOIN order_dispatch_items di ON di.id = b.dispatch_item_id
        WHERE di.order_item_id = ? AND di.id <> ?
      `).get(line.orderItemId, item.lastInsertRowid);
      for (const [index, bundle] of line.bundles.entries()) {
        await tx.prepare('INSERT INTO order_dispatch_bundles (dispatch_item_id, bundle_number, units, weight_kg) VALUES (?, ?, ?, ?)')
          .run(item.lastInsertRowid, n + index + 1, bundle.units, bundle.weight);
      }
    }

    if (egressByProduct.size > 0) {
      const reason = `Despacho #${dispatchId} de la orden de pedido ${orderLabel(order)}${reference?.trim() ? ` · ${reference.trim()}` : ''}`;
      const batch = await tx.prepare(`
        INSERT INTO movement_batches (type, warehouse_id, reason, load_type, client_name, order_number, created_by)
        VALUES ('out', ?, ?, 'terminado', ?, ?, ?)
        RETURNING id
      `).run(warehouse.id, reason, order.client, String(order.id), req.user.id);
      batchId = batch.lastInsertRowid;

      for (const entry of egressByProduct.values()) {
        // Una línea de movimiento por línea del despacho, con la unidad y cantidad que eligió Logística.
        for (const line of entry.lines) {
          const factor = await findConversionFactor(tx, entry.product, line.unitId);
          const qty = round(line.quantity * factor);
          await tx.prepare(`
            INSERT INTO movements (batch_id, item_type, product_id, type, quantity, input_unit_id, input_quantity, warehouse_id, reason, created_by)
            VALUES (?, 'product', ?, 'out', ?, ?, ?, ?, ?, ?)
          `).run(batchId, entry.product.id, qty, line.unitId, line.quantity, warehouse.id, reason, req.user.id);
        }
        const fresh = await tx.prepare('SELECT quantity FROM products WHERE id = ?').get(entry.product.id);
        await tx.prepare('UPDATE products SET quantity = ? WHERE id = ?').run(round(fresh.quantity - entry.convertedQty), entry.product.id);
        await adjustWarehouseStock(tx, 'product', entry.product.id, warehouse.id, -entry.convertedQty);
      }
      await tx.prepare('UPDATE order_dispatches SET movement_batch_id = ? WHERE id = ?').run(batchId, dispatchId);
    }

    await tx.commit();
  } catch (err) {
    await tx.rollback().catch(() => {});
    return back('No se pudo registrar el despacho');
  }

  await logActivity(req, `Registró el despacho #${dispatchId} para la orden de pedido ${orderLabel(order)} ("${order.client}")${batchId ? ` con la hoja de salida #${batchId}` : ''}`);
  const notice = [
    batchId ? `Despacho registrado. Se generó la hoja de salida #${batchId} en Movimientos.` : 'Despacho registrado.',
    skipped.length ? `Sin egreso (se producen o no están en inventario): ${skipped.join(', ')}.` : ''
  ].filter(Boolean).join(' ');
  res.redirect(`/logistica/${order.id}?ok=${encodeURIComponent(notice)}`);
}));

router.post('/:id/despachos/:dispatchId/delete', requirePermission('logistica', 'eliminar'), asyncHandler(async (req, res) => {
  const dispatch = await db.prepare('SELECT * FROM order_dispatches WHERE id = ? AND order_id = ?').get(req.params.dispatchId, req.params.id);
  if (!dispatch) return res.redirect(`/logistica/${req.params.id}`);

  const tx = await db.beginTransaction();
  try {
    // Una factura emitida por este despacho se quedaría sin sustento.
    await tx.prepare('SELECT id FROM sales_orders WHERE id = ? FOR UPDATE').get(dispatch.order_id);
    const lock = await invoiceLock({ dispatchId: dispatch.id }, tx);
    if (lock) {
      await tx.rollback();
      return res.redirect(`/logistica/${req.params.id}?error=${encodeURIComponent(`No se puede eliminar: el despacho ${lock}.`)}`);
    }
    // Al eliminar el despacho se elimina su egreso y el stock vuelve a la bodega.
    if (dispatch.movement_batch_id) {
      const lines = await tx.prepare('SELECT * FROM movements WHERE batch_id = ?').all(dispatch.movement_batch_id);
      for (const line of lines) await reverseLineEffect(tx, line);
      await tx.prepare('DELETE FROM movement_batches WHERE id = ?').run(dispatch.movement_batch_id);
    }
    await tx.prepare('DELETE FROM order_dispatches WHERE id = ?').run(dispatch.id);
    await tx.commit();
  } catch (err) {
    await tx.rollback().catch(() => {});
    return res.redirect(`/logistica/${req.params.id}?error=${encodeURIComponent('No se pudo eliminar el despacho')}`);
  }

  await logActivity(req, `Eliminó el despacho #${dispatch.id} de la orden de pedido ${await orderCodeById(db, req.params.id)}${dispatch.movement_batch_id ? ` y su hoja de salida #${dispatch.movement_batch_id}` : ''}`);
  res.redirect(`/logistica/${req.params.id}?ok=${encodeURIComponent(dispatch.movement_batch_id ? 'Despacho eliminado. Se eliminó su hoja de salida y el stock volvió a la bodega.' : 'Despacho eliminado.')}`);
}));

export default router;
