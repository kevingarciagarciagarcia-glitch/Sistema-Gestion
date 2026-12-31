// Ventas › Factura electrónica (SRI Ecuador, esquema offline).
import { fileURLToPath } from 'node:url';
import { Router } from 'express';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import multer from 'multer';
import db from '../db/index.js';
import { hasPermission, requirePermission } from '../auth.js';
import { asyncHandler } from '../asyncHandler.js';
import { logActivity } from '../activityLog.js';
import { todayInEcuador } from '../orderDetails.js';
import { isEmail, mailConfigured, parseRecipients } from '../mailer.js';
import { documentTheme } from '../pdfTheme.js';
import { code128CSymbols, code128Svg } from '../production/records.js';
import { whatsappNumber } from '../proformas.js';
import { invoiceDetails, splitInvoiceDetails } from '../services.js';
import { isValidDate } from '../accounting/journalRules.js';
import {
  BUYER_ID_TYPES, EDITABLE_STATUSES, ENVIRONMENTS, FINAL_CONSUMER, FINAL_CONSUMER_MAX_CENTS, INVOICE_STATUSES, PAYMENT_METHODS, PENDING_STATUSES,
  RIMPE_LEGENDS, buyerTypeLabel, ivaCodeForRate, ivaRate, paymentLabel, selectableRates, statusInfo
} from '../einvoice/catalogs.js';
import { buyerFromPerson, checkBuyerId } from '../einvoice/identification.js';
import { certificateInfo, encryptionKey, keyConfigured, saveCertificate } from '../einvoice/certificateStore.js';
import { SRI_LOOKUP_URL, deliverInvoice, fileName, invoiceMessage, invoiceSubject, notifyVoided, sendInvoiceMail } from '../einvoice/delivery.js';
import { MAX_INFO, MAX_ITEMS, parseInvoiceForm } from '../einvoice/invoiceForm.js';
import {
  InvoiceError, deleteDraft, discardInvoice, getEvents, getInvoice, inTransaction, issueInvoice, orderBalance,
  processInvoice, retryAccounting, saveInvoice, voidCheck, voidDeadline, voidInvoice
} from '../einvoice/invoiceStore.js';
import { renderRide } from '../einvoice/ridePdf.js';
import { CertificateError, readP12 } from '../einvoice/signer.js';
import { adviceFor } from '../einvoice/sriClient.js';
import { sriClient, wakeWorker } from '../einvoice/worker.js';

const router = Router();
const BASE = '/pedidos/facturas';
const SETTINGS = `${BASE}/configuracion`;
const PAGE_SIZE = 100;
const ID = '/:id(\\d{1,9})';

const withMessage = (url, key, msg) => `${url}${url.includes('?') ? '&' : '?'}${key}=${encodeURIComponent(msg)}`;
const isRuleError = (err) => err instanceof InvoiceError || err instanceof CertificateError;
const getCompany = async () => (await db.prepare('SELECT * FROM company_settings WHERE id = 1').get()) || {};
const name = (invoice) => invoice.number || `borrador #${invoice.id}`;

// Ejecuta la acción; si se incumple una regla vuelve a «url» con el mensaje. Devuelve false si falló.
async function attempt(res, url, action) {
  try {
    await action();
    return true;
  } catch (err) {
    if (!isRuleError(err)) throw err;
    res.redirect(withMessage(url, 'error', err.message));
    return false;
  }
}

// ---------------------------------------------------------------- Lista
const STATUS_GROUPS = { pendientes: PENDING_STATUSES, por_corregir: ['devuelta', 'no_autorizada'] };

function readFilters(query) {
  const text = (v) => (typeof v === 'string' ? v.trim().slice(0, 100) : '');
  const estado = text(query.estado);
  return {
    desde: isValidDate(query.desde) ? query.desde : '',
    hasta: isValidDate(query.hasta) ? query.hasta : '',
    estado: STATUS_GROUPS[estado] || INVOICE_STATUSES.some((s) => s.value === estado) ? estado : '',
    punto: /^\d{1,9}$/.test(query.punto || '') ? Number(query.punto) : '',
    ambiente: ['1', '2'].includes(query.ambiente) ? query.ambiente : '',
    q: text(query.q)
  };
}

function filterSql(f) {
  const where = ['true'];
  const params = [];
  const add = (sql, ...values) => { where.push(sql); params.push(...values); };
  if (f.desde) add('i.issue_date >= ?', f.desde);
  if (f.hasta) add('i.issue_date <= ?', f.hasta);
  if (f.estado) add('i.status = ANY(?)', STATUS_GROUPS[f.estado] || [f.estado]);
  if (f.punto) add('i.emission_point_id = ?', f.punto);
  if (f.ambiente) add('i.environment = ?', Number(f.ambiente));
  if (f.q) {
    const like = `%${f.q.replace(/[\\%_]/g, '\\$&')}%`;
    add('(i.number ILIKE ? OR i.buyer_name ILIKE ? OR i.buyer_id ILIKE ? OR i.access_key = ? OR i.sales_order_id::text = ?'
      + ' OR i.sales_order_id IN (SELECT so.id FROM sales_orders so WHERE so.code ILIKE ?))', like, like, like, f.q, f.q, like);
  }
  return { where: where.join(' AND '), params };
}

const LIST_COLUMNS = `i.id, i.number, i.environment, i.issue_date, i.buyer_name, i.buyer_id, i.status, i.sales_order_id, i.dispatch_id,
  (SELECT so.code FROM sales_orders so WHERE so.id = i.sales_order_id) AS sales_order_code,
  i.subtotal_without_taxes, i.total_discount, i.total_tax, i.total, i.access_key, i.authorization_date, i.emailed_at, i.accounting_error, i.void_date, i.void_reason`;

router.get('/', requirePermission('facturas', 'consultar'), asyncHandler(async (req, res) => {
  const filters = readFilters(req.query);
  const { where, params } = filterSql(filters);
  const summary = await db.prepare(`
    SELECT COUNT(*)::int AS n,
      COALESCE(SUM(i.subtotal_without_taxes) FILTER (WHERE i.status = 'autorizada' AND i.environment = 2), 0) AS subtotal,
      COALESCE(SUM(i.total_tax) FILTER (WHERE i.status = 'autorizada' AND i.environment = 2), 0) AS tax,
      COALESCE(SUM(i.total) FILTER (WHERE i.status = 'autorizada' AND i.environment = 2), 0) AS total
    FROM invoices i WHERE ${where}
  `).get(...params);
  const pages = Math.max(1, Math.ceil(summary.n / PAGE_SIZE));
  const page = Math.min(pages, Math.max(1, Number.parseInt(req.query.pagina, 10) || 1));
  const invoices = await db.prepare(`SELECT ${LIST_COLUMNS} FROM invoices i WHERE ${where} ORDER BY i.id DESC LIMIT ${PAGE_SIZE} OFFSET ${(page - 1) * PAGE_SIZE}`).all(...params);
  const company = await getCompany();
  const queryString = new URLSearchParams(Object.entries(filters).filter(([, v]) => v !== '')).toString();
  res.render('invoices/list', {
    invoices, filters, summary, page, pages, queryString, statusInfo, statuses: INVOICE_STATUSES, editable: EDITABLE_STATUSES,
    points: await db.prepare('SELECT id, establishment, point FROM emission_points ORDER BY establishment, point').all(),
    environment: company.sri_environment, month: (filters.hasta || todayInEcuador()).slice(0, 7)
  });
}));

router.get('/exportar', requirePermission('facturas', 'consultar'), asyncHandler(async (req, res) => {
  const { where, params } = filterSql(readFilters(req.query));
  const rows = await db.prepare(`SELECT ${LIST_COLUMNS} FROM invoices i WHERE ${where} ORDER BY i.issue_date, i.id`).all(...params);
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Facturas', { views: [{ state: 'frozen', ySplit: 1 }] });
  sheet.columns = [
    { header: 'Fecha', key: 'issue_date', width: 12 }, { header: 'Número', key: 'number', width: 20 }, { header: 'Ambiente', key: 'environment', width: 13 },
    { header: 'Estado', key: 'status', width: 18 }, { header: 'Identificación', key: 'buyer_id', width: 16 }, { header: 'Cliente', key: 'buyer_name', width: 40 },
    { header: 'Orden', key: 'sales_order_code', width: 12 }, { header: 'Subtotal', key: 'subtotal', width: 13 }, { header: 'Descuento', key: 'discount', width: 12 },
    { header: 'IVA', key: 'tax', width: 12 }, { header: 'Total', key: 'amount', width: 13 }, { header: 'Autorización', key: 'authorization_date', width: 20 },
    { header: 'Clave de acceso', key: 'access_key', width: 54 }, { header: 'Anulación', key: 'void_date', width: 12 }, { header: 'Motivo', key: 'void_reason', width: 30 }
  ];
  sheet.getRow(1).font = { bold: true };
  for (const r of rows) {
    sheet.addRow({
      ...r, environment: ENVIRONMENTS[r.environment] || '', status: statusInfo(r.status).label, number: r.number || `Borrador #${r.id}`,
      sales_order_code: r.sales_order_code || (r.sales_order_id ? `#${r.sales_order_id}` : ''),
      subtotal: Number(r.subtotal_without_taxes), discount: Number(r.total_discount), tax: Number(r.total_tax), amount: Number(r.total)
    });
  }
  for (const key of ['subtotal', 'discount', 'tax', 'amount']) sheet.getColumn(key).numFmt = '#,##0.00';
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="facturas-${todayInEcuador()}.xlsx"`);
  await workbook.xlsx.write(res);
  res.end();
}));

// Respaldo mensual: todos los XML autorizados del mes en un ZIP.
router.get('/xml-mes', requirePermission('facturas', 'consultar'), asyncHandler(async (req, res) => {
  const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(req.query.mes || '') ? req.query.mes : todayInEcuador().slice(0, 7);
  const rows = await db.prepare(`
    SELECT number, environment, status, authorized_xml FROM invoices
    WHERE issue_date BETWEEN ? AND ? AND authorized_xml IS NOT NULL ORDER BY environment DESC, number
  `).all(`${month}-01`, `${month}-31`);
  if (!rows.length) return res.redirect(withMessage(BASE, 'error', `No hay facturas autorizadas en ${month.split('-').reverse().join('/')}.`));
  const zip = new JSZip();
  for (const r of rows) {
    zip.file(`${r.environment === 2 ? 'produccion' : 'pruebas'}/${fileName(r)}${r.status === 'anulada' ? '-ANULADA' : ''}.xml`, r.authorized_xml);
  }
  await logActivity(req, `Descargó ${rows.length} XML de facturas de ${month}`);
  res.set({ 'Content-Type': 'application/zip', 'Content-Disposition': `attachment; filename="facturas-xml-${month}.zip"`, 'Cache-Control': 'private, no-store' });
  zip.generateNodeStream({ streamFiles: true, compression: 'DEFLATE' }).pipe(res);
}));

// ---------------------------------------------------------------- Formulario
const decimalText = (n) => Number(n || 0).toFixed(6).replace(/\.?0+$/, '') || '0';

// Datos de facturación de una persona registrada.
function personBuyer(person) {
  const id = buyerFromPerson(person);
  return {
    client_id: person.id, buyer_id_type: id.type, buyer_id: id.id,
    buyer_name: id.type === FINAL_CONSUMER.type ? FINAL_CONSUMER.name : person.name,
    buyer_address: person.address || '', buyer_email: person.email || '', buyer_phone: person.phone || '', payment_days: person.payment_days || 0
  };
}

// El formulario calcula los totales en el navegador con el mismo módulo del servidor.
const EINVOICE_DIR = fileURLToPath(new URL('../einvoice/', import.meta.url));
router.get('/js/:file(totals|catalogs).js', (req, res) => res.sendFile(`${req.params.file}.js`, { root: EINVOICE_DIR }));

router.get('/clientes/:id(\\d{1,9})', requirePermission('facturas', 'consultar'), asyncHandler(async (req, res) => {
  const person = await db.prepare('SELECT * FROM people WHERE id = ?').get(req.params.id);
  if (!person) return res.status(404).json({ error: 'No se encontró el cliente.' });
  res.json(personBuyer(person));
}));

// Factura precargada con el saldo por facturar de una orden (o de uno de sus despachos).
async function stateFromOrder(orderId, dispatchId, companyRate) {
  const order = await db.prepare(`
    SELECT o.*, s.name AS seller_name FROM sales_orders o LEFT JOIN sellers s ON s.id = o.seller_id WHERE o.id = ?
  `).get(orderId);
  if (!order) throw new InvoiceError('La orden de pedido no existe.');
  // El IVA de cada línea: el elegido en la proforma u orden; si no tiene (pedidos anteriores), el del producto o el de la empresa.
  const items = await db.prepare(`
    SELECT si.*, p.sku, p.iva_rate_code AS product_rate_code, COALESCE(un.name, CASE WHEN si.type = 'servicio' THEN 'Unidad' END) AS unit_name
    FROM sales_order_items si LEFT JOIN products p ON p.id = si.product_id LEFT JOIN units un ON un.id = p.unit_id
    WHERE si.order_id = ? ORDER BY si.item_number
  `).all(order.id);
  const pending = new Map((await orderBalance(order.id, { dispatchId })).map((b) => [b.id, b.pending]));
  const person = order.client_id ? await db.prepare('SELECT * FROM people WHERE id = ?').get(order.client_id) : null;
  const buyer = person ? personBuyer(person) : { buyer_id_type: '', buyer_id: '', buyer_name: order.client };
  const state = {
    header: { ...buyer, sales_order_id: order.id, sales_order_code: order.code, dispatch_id: dispatchId, seller_id: order.seller_id },
    items: items.filter((it) => pending.get(it.id) > 0).slice(0, MAX_ITEMS).map((it) => {
      const size = [it.width, it.length, it.thickness].filter((v) => v !== null && v !== undefined);
      const code = it.sku || it.product_code || `OP${order.id}-${it.item_number}`;
      const details = [['Unidad', it.unit_name], ['Color', it.color], ['Medida', size.join(' x ')]].filter(([, v]) => v).map(([n, v]) => ({ name: n, value: String(v) }));
      return {
        sales_order_item_id: it.id, product_id: it.product_id, service_id: it.service_id, main_code: code, aux_code: it.product_code && it.product_code !== code ? it.product_code : '',
        description: it.product, quantity: decimalText(pending.get(it.id)), unit_price: decimalText(it.unit_price), discount_pct: decimalText(it.discount_pct),
        rate_code: it.iva_rate_code || it.product_rate_code || companyRate,
        // La descripción libre de la línea va como detalle adicional (el SRI admite tres por línea).
        custom_description: it.custom_description || '',
        details: it.custom_description ? invoiceDetails(details, it.custom_description).slice(1) : details
      };
    }),
    payments: [{ method: '20', term: buyer.payment_days || '' }],
    info: [['Orden de pedido', String(order.id)], ['Vendedor', order.seller_name]].filter(([, v]) => v).map(([n, v]) => ({ name: n, value: v }))
  };
  if (!state.items.length) throw new InvoiceError(dispatchId ? 'Ese despacho no tiene productos por facturar.' : 'La orden ya está facturada por completo.');
  return state;
}

const stateFromInvoice = (invoice) => ({
  header: { ...invoice, seller_id: invoice.effective_seller_id },
  items: invoice.items.map((it) => {
    const { customDescription, details } = splitInvoiceDetails(it.details);
    return { ...it, details, custom_description: customDescription, quantity: decimalText(it.quantity), unit_price: decimalText(it.unit_price), discount_pct: decimalText(it.discount_pct) };
  }),
  payments: invoice.payments.map((p) => ({ ...p, amount: (p.amount / 100).toFixed(2) })),
  info: invoice.info.filter((r) => !r.system)
});

// Lo que el usuario escribió, para no perderlo si hay un error.
function stateFromBody(body) {
  const rows = (v) => (v && typeof v === 'object' ? Object.values(v) : []);
  const details = (v) => { try { const list = JSON.parse(v); return Array.isArray(list) ? list : []; } catch { return []; } };
  return {
    header: body, payments: rows(body.payments), info: rows(body.info),
    items: rows(body.items).map((it) => ({ ...it, details: details(it?.details) }))
  };
}

async function renderForm(req, res, { state, invoice = null, error = null, status = 200 }) {
  const company = await getCompany();
  const points = await db.prepare('SELECT id, establishment, point, description FROM emission_points WHERE active OR id = ? ORDER BY establishment, point').all(invoice?.emission_point_id || 0);
  const rates = selectableRates(company.iva_rate);
  // Una factura por corregir puede traer una tarifa que ya no se ofrece.
  for (const it of state.items) {
    const own = ivaRate(it.rate_code);
    if (own && !rates.includes(own)) rates.push(own);
  }
  res.status(status).render('invoices/form', {
    state, invoice, error, points, rates, defaultRate: ivaCodeForRate(company.iva_rate) || '4',
    people: await db.prepare('SELECT id, name, COALESCE(ruc, cedula, passport) AS doc FROM people ORDER BY name').all(),
    products: await db.prepare('SELECT p.id, p.sku, p.name, p.iva_rate_code, u.name AS unit_name FROM products p LEFT JOIN units u ON u.id = p.unit_id ORDER BY p.name').all(),
    // Servicios activos para la factura directa (no mueven el inventario).
    services: await db.prepare('SELECT id, sku, name, price, iva_rate_code, description FROM services WHERE is_active ORDER BY name').all(),
    buyerTypes: BUYER_ID_TYPES, paymentMethods: PAYMENT_METHODS, finalConsumer: { ...FINAL_CONSUMER, max: FINAL_CONSUMER_MAX_CENTS },
    maxItems: MAX_ITEMS, maxInfo: MAX_INFO, today: todayInEcuador(), environment: invoice?.environment || company.sri_environment,
    canIssue: hasPermission(req.user, 'facturas', 'agregar'),
    sellers: await db.prepare('SELECT id, name FROM sellers ORDER BY name').all()
  });
}

router.get('/new', requirePermission('facturas', 'agregar'), asyncHandler(async (req, res) => {
  const companyRate = ivaCodeForRate((await getCompany()).iva_rate) || '4';
  const number = (v) => (/^\d{1,9}$/.test(v || '') ? Number(v) : null);
  const dispatchId = number(req.query.dispatch);
  let orderId = number(req.query.order);
  let state = { header: { buyer_id_type: '04' }, items: [], payments: [{ method: '20' }], info: [] };
  if (dispatchId) orderId = (await db.prepare('SELECT order_id FROM order_dispatches WHERE id = ?').get(dispatchId))?.order_id;
  if (orderId || dispatchId) {
    const ok = await attempt(res, orderId ? `/pedidos/${orderId}` : BASE, async () => { state = await stateFromOrder(orderId, dispatchId, companyRate); });
    if (!ok) return;
  }
  await renderForm(req, res, { state });
}));

// Envía una factura firmada, espera la respuesta y, si se autorizó, escribe al cliente.
async function sendAndDeliver(id, userId) {
  const result = await processInvoice(id, { client: sriClient, userId });
  if (PENDING_STATUSES.includes(result.status)) wakeWorker();
  const mail = await deliverInvoice(id, userId);
  return { ...result, mail };
}

function resultMessage({ status, busy, mail }) {
  if (busy && PENDING_STATUSES.includes(status)) return ['ok', 'La factura ya se está enviando al SRI. Actualiza la página en unos segundos.'];
  if (status === 'autorizada') {
    const sent = mail?.ok ? ' Se envió por correo.' : (mail?.error ? ` El correo no se pudo enviar: ${mail.error}` : '');
    return ['ok', `Factura AUTORIZADA por el SRI.${sent}`];
  }
  if (status === 'devuelta' || status === 'no_autorizada') return ['error', 'El SRI no aceptó la factura. Revisa los mensajes, corrígela y vuelve a emitirla.'];
  return ['ok', 'La factura quedó firmada, pero el SRI todavía no la autoriza. El sistema volverá a intentarlo solo.'];
}

async function issueAndRespond(req, res, id) {
  const url = `${BASE}/${id}`;
  let issued;
  const ok = await attempt(res, url, async () => {
    issued = await issueInvoice(id, { userId: req.user.id, finalConsumerConfirmed: req.body.confirm_final === '1' });
  });
  if (!ok) return;
  await logActivity(req, `Emitió la factura electrónica ${issued.number}`);
  const [key, message] = resultMessage(await sendAndDeliver(id, req.user.id));
  res.redirect(withMessage(url, key, message));
}

async function saveFromForm(req, res, id) {
  const invoice = id ? await getInvoice(id) : null;
  if (id && !invoice) return res.redirect(BASE);
  const form = parseInvoiceForm(req.body);
  const fail = (error) => renderForm(req, res, { state: stateFromBody(req.body), invoice, error, status: 400 });
  if (form.error) return fail(form.error);
  let savedId;
  try {
    savedId = await inTransaction((tx) => saveInvoice(tx, form, { id, userId: req.user.id }));
  } catch (err) {
    if (!isRuleError(err)) throw err;
    return fail(err.message);
  }
  await logActivity(req, `${id ? 'Editó' : 'Creó'} la factura ${invoice ? name(invoice) : `borrador #${savedId}`} de "${form.header.buyer_name}"`);
  if (req.body.action === 'emitir' && hasPermission(req.user, 'facturas', 'agregar')) return issueAndRespond(req, res, savedId);
  res.redirect(withMessage(`${BASE}/${savedId}`, 'ok', `Factura guardada.${form.warning ? ` Atención: ${form.warning}` : ''}`));
}

router.post('/', requirePermission('facturas', 'agregar'), asyncHandler((req, res) => saveFromForm(req, res, null)));

// ---------------------------------------------------------------- Configuración
router.get('/configuracion', requirePermission('config_factura_electronica', 'consultar'), asyncHandler(async (req, res) => {
  const company = await getCompany();
  const certificate = await certificateInfo();
  res.render('invoices/settings', {
    company, certificate, keyReady: keyConfigured(), mailReady: mailConfigured(), ENVIRONMENTS, RIMPE_LEGENDS,
    points: await db.prepare('SELECT * FROM emission_points ORDER BY establishment, point').all(),
    accounts: await db.prepare('SELECT id, code, name FROM accounts WHERE active = 1 AND is_movement = 1 ORDER BY code').all(),
    establishments: String(company.establishments || '').split(',').filter(Boolean),
    canModify: hasPermission(req.user, 'config_factura_electronica', 'modificar')
  });
}));

const canConfigure = requirePermission('config_factura_electronica', 'modificar');

router.post('/configuracion', canConfigure, asyncHandler(async (req, res) => {
  const text = (v) => String(v ?? '').trim();
  const back = (msg) => res.redirect(withMessage(SETTINGS, 'error', msg));
  const company = await getCompany();
  const values = {
    special: text(req.body.special_taxpayer_number) || null,
    large: text(req.body.large_taxpayer_number) || null,
    withholding: text(req.body.withholding_agent_number).replace(/^0+(?=\d)/, '') || null,
    rimpe: RIMPE_LEGENDS[req.body.rimpe_type] ? req.body.rimpe_type : null,
    provider: text(req.body.provider_ruc) || null,
    bcc: parseRecipients(req.body.einvoice_email_bcc)
  };
  if (values.special && !/^[0-9A-Za-z]{3,13}$/.test(values.special)) return back('El número de contribuyente especial debe tener de 3 a 13 letras o números.');
  if (values.large && values.large.length > 100) return back('La resolución de gran contribuyente admite hasta 100 caracteres.');
  if (values.withholding && !/^\d{1,8}$/.test(values.withholding)) return back('El número de resolución de agente de retención admite hasta 8 dígitos, sin ceros a la izquierda.');
  if (values.provider && !/^\d{13}$/.test(values.provider)) return back('El RUC del proveedor del sistema debe tener 13 dígitos.');
  if (values.bcc.some((e) => !isEmail(e))) return back('Revisa los correos de la copia oculta.');
  if (company.rimpe && !values.rimpe) return back('Elige el tipo de régimen RIMPE.');
  const accounts = {};
  for (const key of ['receivable', 'sales', 'iva']) {
    const id = Number(req.body[`${key}_account_id`]) || null;
    if (id && !(await db.prepare('SELECT id FROM accounts WHERE id = ? AND active = 1 AND is_movement = 1').get(id))) return back('Elige cuentas activas y de movimiento.');
    accounts[key] = id;
  }
  await db.prepare(`
    UPDATE company_settings SET special_taxpayer_number = ?, large_taxpayer_number = ?, withholding_agent_number = ?, rimpe_type = ?, provider_ruc = ?,
      einvoice_email_bcc = ?, einvoice_receivable_account_id = ?, einvoice_sales_account_id = ?, einvoice_iva_account_id = ? WHERE id = 1
  `).run(values.special, values.large, values.withholding, values.rimpe, values.provider, values.bcc.join(', ') || null, accounts.receivable, accounts.sales, accounts.iva);
  await logActivity(req, 'Editó la configuración de factura electrónica');
  res.redirect(withMessage(SETTINGS, 'ok', 'Configuración guardada.'));
}));

router.post('/configuracion/ambiente', canConfigure, asyncHandler(async (req, res) => {
  const environment = Number(req.body.environment);
  if (!ENVIRONMENTS[environment]) return res.redirect(SETTINGS);
  if (environment === 2 && req.body.confirm_production !== '1') {
    return res.redirect(withMessage(SETTINGS, 'error', 'Confirma que el SRI ya aprobó el ambiente de producción para la empresa.'));
  }
  const { changes } = await db.prepare('UPDATE company_settings SET sri_environment = ? WHERE id = 1 AND sri_environment <> ?').run(environment, environment);
  if (changes) await logActivity(req, `Cambió la facturación electrónica al ambiente de ${ENVIRONMENTS[environment]}`);
  res.redirect(withMessage(SETTINGS, 'ok', `Ambiente actual: ${ENVIRONMENTS[environment]}.`));
}));

const uploadP12 = multer({ storage: multer.memoryStorage(), limits: { fileSize: 1024 * 1024 } }).single('certificate');
const receiveP12 = (req, res, next) => uploadP12(req, res, (err) => (
  err ? res.redirect(withMessage(SETTINGS, 'error', 'El archivo del certificado es demasiado grande (máximo 1 MB).')) : next()
));

router.post('/configuracion/certificado', canConfigure, receiveP12, asyncHandler(async (req, res) => {
  if (!req.file) return res.redirect(withMessage(SETTINGS, 'error', 'Elige el archivo .p12 del certificado.'));
  const password = String(req.body.password || '');
  let certificate;
  const ok = await attempt(res, SETTINGS, async () => {
    encryptionKey();
    certificate = readP12(req.file.buffer, password);
    const now = new Date();
    if (now > certificate.validTo) throw new CertificateError(`El certificado venció el ${certificate.validTo.toISOString().slice(0, 10).split('-').reverse().join('/')}.`);
    const { ruc } = await getCompany();
    if (certificate.rucs.length && !certificate.rucs.includes(ruc) && req.body.accept_ruc !== '1') {
      throw new CertificateError(`El certificado es del RUC ${certificate.rucs.join(', ')} y la empresa tiene ${ruc || 'el RUC sin configurar'}. Si es correcto, marca «Usar aunque el RUC sea distinto» y vuelve a subirlo.`);
    }
    await inTransaction((tx) => saveCertificate(tx, { buffer: req.file.buffer, password, certificate, userId: req.user.id }));
  });
  if (!ok) return;
  await logActivity(req, `Subió el certificado de firma electrónica de "${certificate.subject}"`);
  res.redirect(withMessage(SETTINGS, 'ok', 'Certificado guardado y cifrado.'));
}));

// Crea o edita un punto de emisión.
async function savePoint(req, res, id) {
  const back = (msg) => res.redirect(withMessage(SETTINGS, 'error', msg));
  const text = (v) => String(v ?? '').trim();
  const current = id ? await db.prepare('SELECT * FROM emission_points WHERE id = ?').get(id) : null;
  if (id && !current) return back('El punto de emisión no existe.');
  const establishment = current?.establishment || text(req.body.establishment);
  const point = current?.point || text(req.body.point);
  if (!/^\d{3}$/.test(establishment) || !/^\d{3}$/.test(point) || establishment === '000' || point === '000') return back('El establecimiento y el punto de emisión son de 3 dígitos, por ejemplo 001.');
  const allowed = String((await getCompany()).establishments || '').split(',').filter(Boolean);
  if (!current && !allowed.includes(establishment)) return back(`El establecimiento ${establishment} no está en Administración › Config. Empresa.`);
  const address = text(req.body.establishment_address).slice(0, 300);
  if (!address) return back('Escribe la dirección del establecimiento.');
  const seqs = { 2: Number(req.body.next_invoice_seq), 1: Number(req.body.next_invoice_seq_test || 1) };
  if (Object.values(seqs).some((n) => !Number.isInteger(n) || n < 1 || n > 999999999)) return back('El próximo número debe estar entre 1 y 999999999.');
  for (const environment of [1, 2]) {
    const { used } = id ? await db.prepare('SELECT COALESCE(MAX(sequential), 0) AS used FROM invoices WHERE emission_point_id = ? AND environment = ?').get(id, environment) : { used: 0 };
    if (seqs[environment] <= used) return back(`El próximo número de ${ENVIRONMENTS[environment].toLowerCase()} debe ser mayor que ${used}: ese ya se usó.`);
  }
  const values = [address, text(req.body.description).slice(0, 100) || null, seqs[2], seqs[1]];
  if (current) {
    await db.prepare('UPDATE emission_points SET establishment_address = ?, description = ?, next_invoice_seq = ?, next_invoice_seq_test = ?, active = ? WHERE id = ?')
      .run(...values, req.body.active === '1', id);
  } else {
    const { changes } = await db.prepare(`
      INSERT INTO emission_points (establishment_address, description, next_invoice_seq, next_invoice_seq_test, establishment, point)
      VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (establishment, point) DO NOTHING
    `).run(...values, establishment, point);
    if (!changes) return back(`El punto ${establishment}-${point} ya existe.`);
  }
  const before = current && current.next_invoice_seq !== seqs[2] ? ` (próximo número: ${current.next_invoice_seq} → ${seqs[2]})` : '';
  await logActivity(req, `${current ? 'Editó' : 'Creó'} el punto de emisión ${establishment}-${point}${before}`);
  res.redirect(withMessage(SETTINGS, 'ok', `Punto de emisión ${establishment}-${point} guardado.`));
}
router.post('/configuracion/puntos', canConfigure, asyncHandler((req, res) => savePoint(req, res, null)));
router.post('/configuracion/puntos/:id(\\d{1,9})', canConfigure, asyncHandler((req, res) => savePoint(req, res, Number(req.params.id))));

// ---------------------------------------------------------------- Una factura
// Carga la factura de la URL o vuelve a la lista.
const loadInvoice = asyncHandler(async (req, res, next) => {
  req.invoice = await getInvoice(req.params.id);
  if (!req.invoice) return res.redirect(withMessage(BASE, 'error', 'La factura no existe.'));
  next();
});

const publicLink = (req, invoice) => {
  const base = (process.env.APP_URL || `${req.protocol}://${req.get('host')}`).replace(/\/+$/, '');
  return `${base}/documentos/factura/${invoice.share_token}`;
};

router.get(ID, requirePermission('facturas', 'consultar'), loadInvoice, asyncHandler(async (req, res) => {
  const { invoice } = req;
  const events = await getEvents(invoice.id);
  const entry = hasPermission(req.user, 'libro_diario', 'consultar') ? await db.prepare(`
    SELECT id, number FROM journal_entries WHERE source_type = 'factura' AND source_id = ? AND reversal_of_id IS NULL ORDER BY id DESC LIMIT 1
  `).get(invoice.id) : null;
  const can = (action) => hasPermission(req.user, 'facturas', action);
  const link = publicLink(req, invoice);
  const whatsapp = whatsappNumber(invoice.buyer_phone);
  const company = await getCompany();
  res.render('invoices/view', {
    invoice, events, entry, link, SRI_LOOKUP_URL, ENVIRONMENTS, RIMPE_LEGENDS, adviceFor, paymentLabel, buyerTypeLabel, ivaRate,
    state: statusInfo(invoice.status),
    environment: invoice.environment || company.sri_environment,
    messages: events.find((e) => ['recepcion', 'autorizacion'].includes(e.kind))?.messages || [],
    barcode: invoice.access_key ? code128Svg(invoice.access_key, { symbols: code128CSymbols(invoice.access_key) }) : null,
    idCheck: checkBuyerId(invoice.buyer_id_type, invoice.buyer_id),
    isEditable: EDITABLE_STATUSES.includes(invoice.status), isPending: PENDING_STATUSES.includes(invoice.status),
    isFinal: ['autorizada', 'anulada'].includes(invoice.status) && Boolean(invoice.authorized_xml),
    finalConsumer: invoice.buyer_id_type === FINAL_CONSUMER.type,
    mailReady: mailConfigured(), subject: invoice.issuer ? invoiceSubject(invoice) : '', mailText: invoice.issuer ? invoiceMessage(invoice) : '',
    whatsappUrl: whatsapp && invoice.issuer ? `https://wa.me/${whatsapp}?text=${encodeURIComponent(`Factura electrónica ${invoice.number} de ${invoice.issuer.business_name}: ${link}`)}` : null,
    voidRule: voidCheck(invoice), voidDeadline: voidDeadline(invoice.issue_date), today: todayInEcuador(),
    canAdd: can('agregar'), canModify: can('modificar'), canDelete: can('eliminar'), canVoid: hasPermission(req.user, 'facturas_anular', 'modificar')
  });
}));

router.get(`${ID}/edit`, requirePermission('facturas', 'modificar'), loadInvoice, asyncHandler(async (req, res) => {
  const { invoice } = req;
  if (!EDITABLE_STATUSES.includes(invoice.status)) return res.redirect(withMessage(`${BASE}/${invoice.id}`, 'error', 'La factura ya se emitió y no se puede modificar.'));
  await renderForm(req, res, { state: stateFromInvoice(invoice), invoice });
}));

router.post(ID, requirePermission('facturas', 'modificar'), asyncHandler((req, res) => saveFromForm(req, res, Number(req.params.id))));

router.post(`${ID}/emitir`, requirePermission('facturas', 'agregar'), asyncHandler((req, res) => issueAndRespond(req, res, Number(req.params.id))));

router.post(`${ID}/reintentar`, requirePermission('facturas', 'modificar'), loadInvoice, asyncHandler(async (req, res) => {
  const { invoice } = req;
  const url = `${BASE}/${invoice.id}`;
  if (!PENDING_STATUSES.includes(invoice.status)) return res.redirect(withMessage(url, 'error', 'La factura no está pendiente de respuesta del SRI.'));
  await logActivity(req, `Reintentó el envío al SRI de la factura ${invoice.number}`);
  const [key, message] = resultMessage(await sendAndDeliver(invoice.id, req.user.id));
  res.redirect(withMessage(url, key, message));
}));

router.post(`${ID}/contabilizar`, requirePermission('facturas', 'modificar'), loadInvoice, asyncHandler(async (req, res) => {
  const url = `${BASE}/${req.invoice.id}`;
  let error;
  if (!await attempt(res, url, async () => { error = await retryAccounting(req.invoice.id, req.user.id); })) return;
  if (error) return res.redirect(withMessage(url, 'error', `El asiento sigue pendiente: ${error}`));
  await logActivity(req, `Contabilizó la factura ${req.invoice.number}`);
  res.redirect(withMessage(url, 'ok', 'Asiento contable creado.'));
}));

router.post(`${ID}/delete`, requirePermission('facturas', 'eliminar'), loadInvoice, asyncHandler(async (req, res) => {
  if (!await attempt(res, `${BASE}/${req.invoice.id}`, () => deleteDraft(req.invoice.id))) return;
  await logActivity(req, `Eliminó la factura en borrador #${req.invoice.id} de "${req.invoice.buyer_name}"`);
  res.redirect(withMessage(BASE, 'ok', 'Borrador eliminado.'));
}));

const reasonOf = (req) => String(req.body.reason || '').trim().slice(0, 300);

router.post(`${ID}/anular`, requirePermission('facturas_anular', 'modificar'), loadInvoice, asyncHandler(async (req, res) => {
  const url = `${BASE}/${req.invoice.id}`;
  let result;
  const ok = await attempt(res, url, async () => {
    result = await voidInvoice(req.invoice.id, { date: req.body.date, reason: reasonOf(req), client: sriClient, userId: req.user.id });
  });
  if (!ok) return;
  await logActivity(req, `Registró la anulación de la factura ${req.invoice.number}: ${reasonOf(req)}`);
  const mail = await notifyVoided(req.invoice.id, req.user.id);
  res.redirect(withMessage(url, 'ok', [
    'Anulación registrada.',
    result.verified ? 'El SRI confirma que está anulada.' : 'No se pudo verificar en el SRI: comprueba allí que conste como anulada.',
    mail?.ok ? 'Se avisó al cliente por correo.' : (mail?.error ? `No se pudo avisar al cliente: ${mail.error}` : '')
  ].filter(Boolean).join(' ')));
}));

router.post(`${ID}/descartar`, requirePermission('facturas_anular', 'modificar'), loadInvoice, asyncHandler(async (req, res) => {
  const url = `${BASE}/${req.invoice.id}`;
  if (!await attempt(res, url, () => discardInvoice(req.invoice.id, { reason: reasonOf(req), userId: req.user.id }))) return;
  await logActivity(req, `Descartó la factura ${req.invoice.number}: ${reasonOf(req)}`);
  res.redirect(withMessage(url, 'ok', 'Factura descartada. Su número no se vuelve a usar.'));
}));

// ---------------------------------------------------------------- Documentos
async function sendRide(res, invoice, download) {
  const pdf = await renderRide({ invoice, company: await getCompany() });
  res.set({
    'Content-Type': 'application/pdf', 'Content-Disposition': `${download ? 'attachment' : 'inline'}; filename="${fileName(invoice)}.pdf"`,
    'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff'
  });
  res.send(pdf);
}
function sendXml(res, invoice) {
  res.set({
    'Content-Type': 'application/xml; charset=utf-8', 'Content-Disposition': `attachment; filename="${fileName(invoice)}.xml"`,
    'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff'
  });
  res.send(invoice.authorized_xml || invoice.signed_xml);
}

router.get(`${ID}/ride`, requirePermission('facturas', 'consultar'), loadInvoice, asyncHandler(async (req, res) => {
  if (!req.invoice.authorized_xml) return res.redirect(withMessage(`${BASE}/${req.invoice.id}`, 'error', 'El RIDE está disponible cuando el SRI autoriza la factura.'));
  await sendRide(res, req.invoice, req.query.descargar === '1');
}));

router.get(`${ID}/xml`, requirePermission('facturas', 'consultar'), loadInvoice, asyncHandler(async (req, res) => {
  if (!req.invoice.signed_xml) return res.redirect(withMessage(`${BASE}/${req.invoice.id}`, 'error', 'La factura todavía no tiene XML.'));
  sendXml(res, req.invoice);
}));

router.post(`${ID}/correo`, requirePermission('facturas', 'modificar'), loadInvoice, asyncHandler(async (req, res) => {
  const { invoice } = req;
  const url = `${BASE}/${invoice.id}`;
  const fail = (msg) => res.redirect(withMessage(url, 'error', msg));
  if (!invoice.authorized_xml) return fail('Solo se envían facturas autorizadas por el SRI.');
  if (!mailConfigured()) return fail('El envío de correos no está configurado en el servidor (variables SMTP_*).');
  const to = parseRecipients(req.body.to);
  const cc = parseRecipients(req.body.cc);
  const invalid = [...to, ...cc].find((e) => !isEmail(e));
  if (!to.length) return fail('Escribe al menos un correo de destino.');
  if (invalid) return fail(`El correo «${invalid}» no es válido.`);
  if (to.length + cc.length > 10) return fail('Máximo 10 destinatarios.');
  const result = await sendInvoiceMail(invoice, {
    to, cc, subject: String(req.body.subject || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 200), message: String(req.body.message || '').trim().slice(0, 5000), userId: req.user.id
  });
  if (result.error) return fail(`No se pudo enviar el correo: ${result.error}`);
  await logActivity(req, `Envió por correo la factura ${invoice.number} a ${[...to, ...cc].join(', ')}`);
  res.redirect(withMessage(url, 'ok', `Factura enviada a ${[...to, ...cc].join(', ')}.`));
}));

export default router;

// ---------------------------------------------------------------- Enlace público (sin sesión)
// El cliente descarga el RIDE y el XML. El token es aleatorio y largo; solo funciona con facturas autorizadas.
export const publicInvoiceRouter = Router();
const TOKEN = '/:token([A-Za-z0-9_-]{20,64})';

const loadPublic = asyncHandler(async (req, res, next) => {
  const row = await db.prepare('SELECT id FROM invoices WHERE share_token = ? AND authorized_xml IS NOT NULL').get(req.params.token);
  if (!row) return res.status(404).send('Documento no encontrado o ya no está disponible.');
  req.invoice = await getInvoice(row.id);
  next();
});

publicInvoiceRouter.get(TOKEN, loadPublic, asyncHandler(async (req, res) => {
  res.set({ 'Cache-Control': 'private, no-store', 'X-Robots-Tag': 'noindex' });
  res.render('invoices/public', { invoice: req.invoice, theme: documentTheme(await getCompany()), base: `/documentos/factura/${req.params.token}`, SRI_LOOKUP_URL });
}));
publicInvoiceRouter.get(`${TOKEN}/ride`, loadPublic, asyncHandler((req, res) => sendRide(res, req.invoice, req.query.descargar === '1')));
publicInvoiceRouter.get(`${TOKEN}/xml`, loadPublic, (req, res) => sendXml(res, req.invoice));
