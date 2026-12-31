// Inventario › Servicios: catálogo de servicios que se venden en proformas, órdenes de pedido y facturas.
// Un servicio no tiene stock ni movimientos: venderlo no toca el inventario.
import { Router } from 'express';
import db from '../db/index.js';
import { hasPermission, requirePermission } from '../auth.js';
import { asyncHandler } from '../asyncHandler.js';
import { logActivity } from '../activityLog.js';
import { ivaRate } from '../einvoice/catalogs.js';
import { LINE_RATES, companyRateCode, nextServiceCode, parseCountRange, parseService } from '../services.js';

const router = Router();
const BASE = '/inventario/servicios';
const back = (res, url, error) => res.redirect(`${url}${url.includes('?') ? '&' : '?'}error=${encodeURIComponent(error)}`);

async function companyCode() {
  const company = (await db.prepare('SELECT iva_rate FROM company_settings WHERE id = 1').get()) || {};
  return companyRateCode(company.iva_rate ?? 15);
}

async function suggestedCode() {
  const skus = (await db.prepare('SELECT sku FROM services').all()).map((r) => r.sku);
  return nextServiceCode(skus);
}

async function categoryOptions() {
  return (await db.prepare("SELECT DISTINCT category FROM services WHERE category IS NOT NULL AND category <> '' ORDER BY category").all()).map((r) => r.category);
}

// Pedidos (órdenes de pedido) y facturados (facturas autorizadas por el SRI en el ambiente actual; las
// anuladas no suman) de cada servicio, por la fecha del pedido y la de emisión de la factura.
async function serviceCounts({ desde, hasta }) {
  const range = (column) => `${desde ? ` AND ${column} >= ?` : ''}${hasta ? ` AND ${column} <= ?` : ''}`;
  const params = [desde, hasta].filter(Boolean);
  const ordered = await db.prepare(`
    SELECT soi.service_id, SUM(soi.quantity)::float8 AS quantity, COUNT(DISTINCT soi.order_id)::int AS orders, SUM(soi.line_total)::float8 AS amount
    FROM sales_order_items soi JOIN sales_orders o ON o.id = soi.order_id
    WHERE soi.service_id IS NOT NULL${range('o.order_date')}
    GROUP BY soi.service_id
  `).all(...params);
  const invoiced = await db.prepare(`
    SELECT ii.service_id, SUM(ii.quantity)::float8 AS quantity, COUNT(DISTINCT ii.invoice_id)::int AS invoices, SUM(ii.subtotal)::float8 AS amount
    FROM invoice_items ii JOIN invoices i ON i.id = ii.invoice_id
    WHERE ii.service_id IS NOT NULL AND i.status = 'autorizada'
      AND i.environment = (SELECT sri_environment FROM company_settings WHERE id = 1)${range('i.issue_date')}
    GROUP BY ii.service_id
  `).all(...params);
  return {
    ordered: new Map(ordered.map((r) => [r.service_id, r])),
    invoiced: new Map(invoiced.map((r) => [r.service_id, r]))
  };
}

router.get('/', requirePermission('servicios', 'consultar'), asyncHandler(async (req, res) => {
  const range = parseCountRange(req.query);
  const services = await db.prepare(`
    SELECT s.*,
      EXISTS (SELECT 1 FROM sales_order_items i WHERE i.service_id = s.id)
        OR EXISTS (SELECT 1 FROM proforma_items i WHERE i.service_id = s.id)
        OR EXISTS (SELECT 1 FROM invoice_items i WHERE i.service_id = s.id) AS used
    FROM services s ORDER BY s.is_active DESC, s.name
  `).all();
  const counts = await serviceCounts(range);
  services.forEach((s) => {
    s.rate_label = ivaRate(s.iva_rate_code)?.label || s.iva_rate_code;
    s.ordered = counts.ordered.get(s.id) || { quantity: 0, orders: 0, amount: 0 };
    s.invoiced = counts.invoiced.get(s.id) || { quantity: 0, invoices: 0, amount: 0 };
  });
  const environment = (await db.prepare('SELECT sri_environment FROM company_settings WHERE id = 1').get())?.sri_environment;
  res.render('services/list', {
    services, range, environment,
    q: String(req.query.q || '').trim().slice(0, 100),
    estado: ['activos', 'inactivos'].includes(req.query.estado) ? req.query.estado : '',
    canAdd: hasPermission(req.user, 'servicios', 'agregar'),
    canModify: hasPermission(req.user, 'servicios', 'modificar'),
    canDelete: hasPermission(req.user, 'servicios', 'eliminar')
  });
}));

async function renderForm(res, service, { error = null, status = 200 } = {}) {
  res.status(status).render('services/form', {
    service, error, rates: LINE_RATES, categories: await categoryOptions(), defaultRateCode: await companyCode()
  });
}

router.get('/new', requirePermission('servicios', 'agregar'), asyncHandler(async (req, res) => {
  await renderForm(res, { sku: await suggestedCode(), is_active: true, iva_rate_code: await companyCode() });
}));

// Un código repetido se rechaza (sin importar mayúsculas).
async function codeTaken(sku, exceptId = 0) {
  return Boolean(await db.prepare('SELECT 1 FROM services WHERE upper(sku) = upper(?) AND id <> ?').get(sku, exceptId));
}

router.post('/', requirePermission('servicios', 'agregar'), asyncHandler(async (req, res) => {
  const { service, error } = parseService(req.body, { defaultRateCode: await companyCode() });
  if (error) return renderForm(res, { ...req.body, is_active: req.body.is_active !== '0' }, { error, status: 400 });
  if (await codeTaken(service.sku)) {
    return renderForm(res, { ...req.body, is_active: service.is_active }, { error: `El código «${service.sku}» ya lo usa otro servicio. El siguiente libre es ${await suggestedCode()}.`, status: 409 });
  }
  let created;
  try {
    created = await db.prepare(`
      INSERT INTO services (sku, name, category, price, iva_rate_code, is_active, description, internal_note, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id
    `).get(service.sku, service.name, service.category, service.price, service.iva_rate_code, service.is_active, service.description, service.internal_note, req.user.id);
  } catch (err) {
    if (err.code !== '23505') throw err;
    return renderForm(res, { ...req.body, is_active: service.is_active }, { error: `Otro usuario acaba de usar el código «${service.sku}». Vuelve a intentarlo.`, status: 409 });
  }
  await logActivity(req, `Creó el servicio "${service.sku} — ${service.name}"`);
  res.redirect(`${BASE}?ok=${encodeURIComponent(`Servicio ${service.sku} creado.`)}&nuevo=${created.id}`);
}));

router.get('/:id(\\d+)/edit', requirePermission('servicios', 'modificar'), asyncHandler(async (req, res) => {
  const service = await db.prepare('SELECT * FROM services WHERE id = ?').get(req.params.id);
  if (!service) return back(res, BASE, 'El servicio no existe.');
  await renderForm(res, service);
}));

router.post('/:id(\\d+)', requirePermission('servicios', 'modificar'), asyncHandler(async (req, res) => {
  const current = await db.prepare('SELECT * FROM services WHERE id = ?').get(req.params.id);
  if (!current) return back(res, BASE, 'El servicio no existe.');
  const { service, error } = parseService(req.body, { defaultRateCode: await companyCode() });
  if (error) return renderForm(res, { ...req.body, id: current.id, is_active: req.body.is_active !== '0' }, { error, status: 400 });
  if (await codeTaken(service.sku, current.id)) {
    return renderForm(res, { ...req.body, id: current.id, is_active: service.is_active }, { error: `El código «${service.sku}» ya lo usa otro servicio.`, status: 409 });
  }
  // Las ventas ya hechas conservan el código, el nombre, el precio y el IVA que tenían sus líneas.
  try {
    await db.prepare(`
      UPDATE services SET sku = ?, name = ?, category = ?, price = ?, iva_rate_code = ?, is_active = ?, description = ?, internal_note = ?,
        updated_at = to_char(now() AT TIME ZONE 'America/Guayaquil', 'YYYY-MM-DD HH24:MI:SS')
      WHERE id = ?
    `).run(service.sku, service.name, service.category, service.price, service.iva_rate_code, service.is_active, service.description, service.internal_note, current.id);
  } catch (err) {
    if (err.code !== '23505') throw err;
    return renderForm(res, { ...req.body, id: current.id, is_active: service.is_active }, { error: `El código «${service.sku}» ya lo usa otro servicio.`, status: 409 });
  }
  await logActivity(req, `Editó el servicio "${service.sku} — ${service.name}"`);
  res.redirect(`${BASE}?ok=${encodeURIComponent(`Servicio ${service.sku} actualizado.`)}`);
}));

// Inactivo: ya no se ofrece en proformas, pedidos ni facturas, pero conserva su historial.
router.post('/:id(\\d+)/estado', requirePermission('servicios', 'modificar'), asyncHandler(async (req, res) => {
  const service = await db.prepare('SELECT id, sku, name, is_active FROM services WHERE id = ?').get(req.params.id);
  if (!service) return back(res, BASE, 'El servicio no existe.');
  const active = req.body.activo === '1';
  await db.prepare('UPDATE services SET is_active = ? WHERE id = ?').run(active, service.id);
  await logActivity(req, `${active ? 'Activó' : 'Desactivó'} el servicio "${service.sku} — ${service.name}"`);
  res.redirect(`${BASE}?ok=${encodeURIComponent(`Servicio ${service.sku} ${active ? 'activado' : 'desactivado'}.`)}`);
}));

// Solo se elimina un servicio que nunca se usó; uno usado se desactiva.
router.post('/:id(\\d+)/delete', requirePermission('servicios', 'eliminar'), asyncHandler(async (req, res) => {
  const service = await db.prepare('SELECT id, sku, name FROM services WHERE id = ?').get(req.params.id);
  if (!service) return back(res, BASE, 'El servicio no existe.');
  const used = await db.prepare(`
    SELECT EXISTS (SELECT 1 FROM sales_order_items WHERE service_id = ?) OR EXISTS (SELECT 1 FROM proforma_items WHERE service_id = ?)
      OR EXISTS (SELECT 1 FROM invoice_items WHERE service_id = ?) AS used
  `).get(service.id, service.id, service.id);
  if (used.used) return back(res, BASE, `El servicio ${service.sku} ya se usó en ventas: no se elimina, desactívalo.`);
  try {
    await db.prepare('DELETE FROM services WHERE id = ?').run(service.id);
  } catch (err) {
    if (err.code !== '23503') throw err;
    return back(res, BASE, `El servicio ${service.sku} ya se usó en ventas: no se elimina, desactívalo.`);
  }
  await logActivity(req, `Eliminó el servicio "${service.sku} — ${service.name}"`);
  res.redirect(`${BASE}?ok=${encodeURIComponent(`Servicio ${service.sku} eliminado.`)}`);
}));

export default router;
