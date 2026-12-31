// Ventas › Proformas: cotizaciones al cliente con las mismas líneas que la orden de pedido.
// Se crean, se editan, se generan en PDF, se envían por correo o WhatsApp y se convierten en orden de pedido.
import { Router } from 'express';
import crypto from 'node:crypto';
import db from '../db/index.js';
import { hasPermission, requirePermission } from '../auth.js';
import { asyncHandler } from '../asyncHandler.js';
import { logActivity } from '../activityLog.js';
import { recordOrderCreated } from '../orderEvents.js';
import { actorOf, emitNotification } from '../notifications.js';
import { getColorHexMap } from '../colorPalette.js';
import { addBusinessDays, parseOrderDetails, todayInEcuador, deliveryMethodLabel, transportPaymentLabel } from '../orderDetails.js';
import { isEmail, mailConfigured, parseRecipients, sendMail } from '../mailer.js';
import { money, renderProformaPdf, unitPrice } from '../proformaPdf.js';
import { documentLogo, documentTheme } from '../pdfTheme.js';
import {
  APPROVABLE_STATUSES, MANUAL_STATUSES, PROFORMA_STATUSES, EXPIRED_STATUS, addDays, approvalCheck, clientAcceptCheck, computeTotals, isApprover, parseClientAcceptance, displayStatus, formatProformaCode,
  annotateRates, bundleCount, colorSwatch, isGenericPrinted, itemSpecs, itemTitle, lineDiscount, parseProformaConditions, shareMessage, taxBreakdown, whatsappNumber
} from '../proformas.js';
import { buildCharacteristicsDetail, checkServiceLines, formOptions, getInventoryItemsFormData, parseOrderItems, saveOrderItems, serviceLineOptions } from './orders.js';
import { invoiceLock } from '../einvoice/invoiceStore.js';
import { icon } from '../uiIcons.js';

const router = Router();
const BASE = '/pedidos/proformas';

const ITEMS_SQL = `
  SELECT pi.*, img.filename AS printing_image_name, lbl.name AS label_name,
         COALESCE(un.name, CASE WHEN pi.type = 'servicio' THEN 'Unidad' END) AS unit_name,
         col.hex AS color_hex,
         ARRAY_REMOVE(ARRAY[c1.name, c2.name, c3.name, c4.name], NULL) AS category_path
  FROM proforma_items pi
  LEFT JOIN sales_item_images img ON img.id = pi.printing_image_id
  LEFT JOIN product_labels lbl ON lbl.id = pi.label_id
  LEFT JOIN products prod ON prod.id = pi.product_id
  LEFT JOIN units un ON un.id = prod.unit_id
  LEFT JOIN categories c1 ON c1.id = prod.category_id
  LEFT JOIN categories c2 ON c2.id = c1.parent_id
  LEFT JOIN categories c3 ON c3.id = c2.parent_id
  LEFT JOIN categories c4 ON c4.id = c3.parent_id
  LEFT JOIN colors col ON LOWER(col.name) = LOWER(TRIM(pi.color))
  WHERE pi.proforma_id = ? ORDER BY pi.item_number
`;

const back = (res, url, error) => res.redirect(`${url}${url.includes('?') ? '&' : '?'}error=${encodeURIComponent(error)}`);

async function getCompany() {
  return (await db.prepare('SELECT * FROM company_settings WHERE id = 1').get()) || {};
}

// Vendedor con su firma de presentación (imagen, cargo y contacto) para el PDF.
async function sellerForPdf(sellerId) {
  if (!sellerId) return null;
  return db.prepare('SELECT name, title, phone, email, signature_data, signature_mime FROM sellers WHERE id = ?').get(sellerId);
}

async function getProforma(id) {
  const proforma = await db.prepare(`
    SELECT p.*, s.name AS seller_name, s.user_id AS seller_user_id, o.id AS order_id, o.code AS order_code,
      COALESCE(au.full_name, au.username) AS approved_by_name
    FROM proformas p
    LEFT JOIN sellers s ON s.id = p.seller_id
    LEFT JOIN sales_orders o ON o.id = p.sales_order_id
    LEFT JOIN users au ON au.id = p.approved_by
    WHERE p.id = ?
  `).get(id);
  if (!proforma) return null;
  proforma.items = annotateRates(await db.prepare(ITEMS_SQL).all(proforma.id), proforma.iva_pct);
  return proforma;
}

// URL pública del PDF (para WhatsApp y el correo). APP_URL fija el dominio si la app está detrás de un proxy.
function publicLink(req, proforma) {
  const base = (process.env.APP_URL || `${req.protocol}://${req.get('host')}`).replace(/\/+$/, '');
  return `${base}/documentos/proforma/${proforma.share_token}`;
}

const proformaDefaults = (company) => ({
  validityDays: Number(company.proforma_validity_days) || 15,
  ivaRate: company.iva_rate ?? 15,
  warranty: company.default_warranty || '',
  paymentTerms: company.default_payment_terms || ''
});

// Cabecera: cliente, vendedor y forma de entrega (opcional en la proforma) + condiciones comerciales.
async function parseHeader(body, company) {
  if (!body.client?.trim() || !body.seller_id) return { error: 'Cliente y vendedor son obligatorios' };
  if (!(await db.prepare('SELECT 1 FROM sellers WHERE id = ?').get(Number(body.seller_id) || 0))) return { error: 'El vendedor elegido ya no existe' };
  let details = { general_observation: String(body.general_observation || '').trim() || null, delivery_method: null, transport_id: null, transport_payment: null };
  if (String(body.delivery_method || '').trim()) {
    const transportIds = (await db.prepare('SELECT id FROM transports').all()).map((t) => t.id);
    const parsed = parseOrderDetails(body, { transportIds });
    if (parsed.error) return { error: parsed.error };
    details = parsed.details;
  }
  const { conditions, error } = parseProformaConditions(body, proformaDefaults(company));
  if (error) return { error };
  const transport = details.transport_id ? await db.prepare('SELECT code, name FROM transports WHERE id = ?').get(details.transport_id) : null;
  const clientId = Number(body.client_id) || null;
  const person = clientId ? await db.prepare('SELECT id, ruc, cedula, passport, address, delivery_address FROM people WHERE id = ?').get(clientId) : null;
  return {
    header: {
      client: body.client.trim(),
      client_id: person ? person.id : null,
      client_ruc: person ? (person.ruc || person.cedula || person.passport || null) : null,
      client_address: person ? (person.address || person.delivery_address || null) : null,
      city: String(body.city || '').trim() || null,
      branch: String(body.branch || '').trim() || null,
      seller_id: Number(body.seller_id),
      ...details,
      transport_name: transport ? `${transport.code} · ${transport.name}` : null,
      ...conditions,
      // El IVA no se escribe en la proforma: es la tarifa de Administración › Datos de la empresa.
      // El descuento es la suma de los descuentos por producto (no hay descuento general).
      iva_pct: Number(company.iva_rate ?? 15),
      discount_pct: 0
    }
  };
}

const HEADER_COLUMNS = [
  'client', 'client_id', 'client_ruc', 'client_address', 'contact_name', 'contact_email', 'contact_phone', 'city', 'branch', 'seller_id',
  'validity_days', 'valid_until', 'delivery_days', 'payment_terms', 'advance_pct', 'warranty', 'quantity_tolerance',
  'general_observation', 'delivery_method', 'transport_id', 'transport_name', 'transport_payment',
  'discount_pct', 'iva_pct', 'subtotal', 'discount', 'taxable', 'iva', 'total'
];

// Una proforma aprobada o convertida ya no se edita ni se elimina.
function lockedReason(proforma, action) {
  if (proforma.status === 'convertida') return `La proforma ya se convirtió en orden de pedido; no se puede ${action}.`;
  if (proforma.status === 'aprobada') return `La proforma está aprobada; para ${action}la, un usuario aprobador debe quitar la aprobación.`;
  return null;
}

// Usuarios aprobadores de proformas (activos), elegidos en Administración › Datos de la empresa.
async function getApprovers() {
  return db.prepare(`
    SELECT u.id, COALESCE(u.full_name, u.username) AS name
    FROM proforma_approvers a JOIN users u ON u.id = a.user_id
    WHERE u.is_active = 1 ORDER BY 2
  `).all();
}

// Vendedor vinculado al usuario que inició sesión (si lo hay).
async function sellerOfUser(userId) {
  return userId ? db.prepare('SELECT id, name FROM sellers WHERE user_id = ?').get(userId) : null;
}

async function renderForm(res, proforma, company, { defaultSellerId = null } = {}) {
  const { items: inventoryItems, colors, categories, nextCodeByCategory, units, labels, productTypes, compositionOptions } = await getInventoryItemsFormData();
  const colorHexByName = await getColorHexMap();
  (proforma?.items || []).forEach((it) => { it.characteristicsDetail = buildCharacteristicsDetail(it, colorHexByName); });
  res.render('orders/form', {
    docType: 'proforma', order: proforma, defaultSellerId, proformaDefaults: proformaDefaults(company), pfTheme: documentTheme(company), ...(await formOptions()), ...(await serviceLineOptions()),
    inventoryItems, colors, categories, nextCodeByCategory, units, labels, productTypes, compositionOptions, colorHexByName
  });
}

// Aviso al vendedor de la proforma (y a quien lo configure en Administración › Conf. Notificaciones).
async function notifyProforma(proforma, type, { req = null, executor = db, link = null, ...extra } = {}) {
  await emitNotification(executor, {
    type,
    data: { proforma_id: proforma.id, code: proforma.code, client: proforma.client, ...extra },
    link: link || `${BASE}/${proforma.id}`,
    sellerId: proforma.seller_id,
    ownerUserId: proforma.created_by,
    actor: actorOf(req?.user)
  });
}

async function logSend(proformaId, channel, recipient, userId, ok = true, error = null) {
  await db.prepare('INSERT INTO proforma_sends (proforma_id, channel, recipient, ok, error, created_by) VALUES (?, ?, ?, ?, ?, ?)')
    .run(proformaId, channel, recipient, ok, error, userId);
}

// Al enviarla, un borrador pasa a «Enviada».
async function markSent(proforma) {
  if (proforma.status === 'borrador') await db.prepare("UPDATE proformas SET status = 'enviada' WHERE id = ?").run(proforma.id);
}

// ---------------------------------------------------------------- Lista
router.get('/', requirePermission('proformas', 'consultar'), asyncHandler(async (req, res) => {
  const today = todayInEcuador();
  const q = String(req.query.q || '').trim();
  const estado = String(req.query.estado || '');
  const desde = /^\d{4}-\d{2}-\d{2}$/.test(req.query.desde || '') ? req.query.desde : '';
  const hasta = /^\d{4}-\d{2}-\d{2}$/.test(req.query.hasta || '') ? req.query.hasta : '';
  // Se envían todas las proformas y la búsqueda por referencia se hace en la pantalla mientras se
  // escribe; q / vendedor / estado / desde / hasta de la dirección rellenan los buscadores.
  const vendedor = String(req.query.vendedor || '').trim().slice(0, 100);
  const rows = await db.prepare(`
    SELECT p.id, p.code, p.client, p.issue_date, p.valid_until, p.total, p.status, p.contact_email, p.contact_phone,
      p.sales_order_id, p.seller_id, s.name AS seller_name, s.user_id AS seller_user_id,
      (SELECT so.code FROM sales_orders so WHERE so.id = p.sales_order_id) AS sales_order_code,
      (SELECT COUNT(*)::int FROM proforma_items i WHERE i.proforma_id = p.id) AS item_count,
      (SELECT string_agg(concat_ws(' ', i.product_code, i.product), ' ') FROM proforma_items i WHERE i.proforma_id = p.id) AS products,
      (SELECT MAX(created_at) FROM proforma_sends ps WHERE ps.proforma_id = p.id AND ps.ok AND ps.channel <> 'enlace') AS last_sent
    FROM proformas p LEFT JOIN sellers s ON s.id = p.seller_id
    ORDER BY p.id DESC
  `).all();
  const approverIds = (await getApprovers()).map((a) => a.id);
  rows.forEach((r) => {
    r.state = displayStatus(r, today);
    // Pendiente de la aprobación de quien inició sesión (es uno de los usuarios aprobadores).
    r.mineToApprove = Boolean(approvalCheck(r, approverIds, req.user.id, today).ok);
  });
  const counts = Object.fromEntries([...PROFORMA_STATUSES, EXPIRED_STATUS].map((s) => [s.value, rows.filter((r) => r.state.value === s.value).length]));
  const toApprove = rows.filter((r) => r.mineToApprove).length;
  const sellerOptions = [...new Set(rows.map((r) => r.seller_name).filter(Boolean))].sort((x, y) => x.localeCompare(y, 'es'));
  res.render('proformas/list', {
    proformas: rows, counts, toApprove, total: rows.length, statuses: [...PROFORMA_STATUSES, EXPIRED_STATUS], sellerOptions, icon,
    canConvert: hasPermission(req.user, 'proformas_pasar_pedido', 'agregar'),
    mySeller: await sellerOfUser(req.user?.id),
    filters: { q: q.slice(0, 100), estado, vendedor, desde, hasta }, money
  });
}));

// ---------------------------------------------------------------- Crear / editar
router.get('/new', requirePermission('proformas', 'agregar'), asyncHandler(async (req, res) => {
  const mySeller = await sellerOfUser(req.user?.id);
  await renderForm(res, null, await getCompany(), { defaultSellerId: mySeller?.id || null });
}));

// Nueva proforma con las líneas y condiciones de otra (para cotizar de nuevo o con cambios).
router.get('/:id(\\d+)/duplicar', requirePermission('proformas', 'agregar'), asyncHandler(async (req, res) => {
  const source = await getProforma(req.params.id);
  if (!source) return res.redirect(BASE);
  const copy = { ...source, id: null, code: null, issue_date: null, status: 'borrador' };
  await renderForm(res, copy, await getCompany());
}));

router.post('/', requirePermission('proformas', 'agregar'), asyncHandler(async (req, res) => {
  const company = await getCompany();
  const { header, error } = await parseHeader(req.body, company);
  if (error) return back(res, `${BASE}/new`, error);
  const parsed = parseOrderItems(req.body);
  if (parsed.error) return back(res, `${BASE}/new`, parsed.error);
  const serviceError = await checkServiceLines(parsed.items);
  if (serviceError) return back(res, `${BASE}/new`, serviceError);

  const issueDate = todayInEcuador();
  const totals = computeTotals(parsed.items, header.iva_pct);
  const data = { ...header, ...totals, valid_until: addDays(issueDate, header.validity_days) };
  const tx = await db.beginTransaction();
  let created;
  try {
    const { n } = await tx.prepare("SELECT nextval('proforma_number_seq')::int AS n").get();
    const code = formatProformaCode(company.proforma_prefix, n);
    created = await tx.prepare(`
      INSERT INTO proformas (number, code, issue_date, share_token, created_by, ${HEADER_COLUMNS.join(', ')})
      VALUES (?, ?, ?, ?, ?, ${HEADER_COLUMNS.map(() => '?').join(', ')})
      RETURNING id, code
    `).get(n, code, issueDate, crypto.randomBytes(24).toString('base64url'), req.user.id, ...HEADER_COLUMNS.map((c) => data[c] ?? null));
    await saveOrderItems(created.id, parsed.items, { executor: tx, table: 'proforma_items', fk: 'proforma_id' });
    await tx.commit();
  } catch (err) {
    await tx.rollback();
    throw err;
  }
  await logActivity(req, `Creó la proforma ${created.code} para "${header.client}"`);
  res.redirect(`${BASE}/${created.id}?ok=${encodeURIComponent(`Proforma ${created.code} creada. Ya puedes descargarla o enviarla al cliente.`)}`);
}));

router.get('/:id(\\d+)/edit', requirePermission('proformas', 'modificar'), asyncHandler(async (req, res) => {
  const proforma = await getProforma(req.params.id);
  if (!proforma) return res.redirect(BASE);
  const locked = lockedReason(proforma, 'editar');
  if (locked) return back(res, `${BASE}/${proforma.id}`, locked);
  await renderForm(res, proforma, await getCompany());
}));

router.post('/:id(\\d+)', requirePermission('proformas', 'modificar'), asyncHandler(async (req, res) => {
  const current = await db.prepare('SELECT * FROM proformas WHERE id = ?').get(req.params.id);
  if (!current) return res.redirect(BASE);
  const url = `${BASE}/${current.id}`;
  const locked = lockedReason(current, 'editar');
  if (locked) return back(res, url, locked);
  const { header, error } = await parseHeader(req.body, await getCompany());
  if (error) return back(res, `${url}/edit`, error);
  const parsed = parseOrderItems(req.body);
  if (parsed.error) return back(res, `${url}/edit`, parsed.error);
  const serviceError = await checkServiceLines(parsed.items);
  if (serviceError) return back(res, `${url}/edit`, serviceError);

  const totals = computeTotals(parsed.items, header.iva_pct);
  const data = { ...header, ...totals, valid_until: addDays(current.issue_date, header.validity_days) };
  const tx = await db.beginTransaction();
  try {
    await tx.prepare(`
      UPDATE proformas SET ${HEADER_COLUMNS.map((c) => `${c} = ?`).join(', ')},
        updated_at = to_char(now() AT TIME ZONE 'America/Guayaquil', 'YYYY-MM-DD HH24:MI:SS')
      WHERE id = ?
    `).run(...HEADER_COLUMNS.map((c) => data[c] ?? null), current.id);
    // Si el cliente ya la había firmado, su firma era sobre la versión anterior: se borra y
    // vuelve a «Enviada» para que la acepte de nuevo desde el mismo enlace.
    if (current.client_accepted_at) {
      await tx.prepare(`
        UPDATE proformas SET client_accepted_name = NULL, client_accepted_doc = NULL, client_signature_data = NULL,
          client_accepted_at = NULL, client_accepted_ip = NULL,
          status = CASE WHEN status = 'aceptada' THEN 'enviada' ELSE status END
        WHERE id = ?
      `).run(current.id);
    }
    await saveOrderItems(current.id, parsed.items, { executor: tx, table: 'proforma_items', fk: 'proforma_id' });
    await tx.commit();
  } catch (err) {
    await tx.rollback();
    throw err;
  }
  await logActivity(req, `Editó la proforma ${current.code} de "${header.client}"`);
  res.redirect(`${url}?ok=${encodeURIComponent('Proforma actualizada.')}`);
}));

router.post('/:id(\\d+)/delete', requirePermission('proformas', 'eliminar'), asyncHandler(async (req, res) => {
  const proforma = await db.prepare('SELECT * FROM proformas WHERE id = ?').get(req.params.id);
  if (!proforma) return res.redirect(BASE);
  const locked = lockedReason(proforma, 'eliminar');
  if (locked) return back(res, BASE, `${proforma.code}: ${locked}`);
  await db.prepare('DELETE FROM proformas WHERE id = ?').run(proforma.id);
  await logActivity(req, `Eliminó la proforma ${proforma.code} de "${proforma.client}"`);
  res.redirect(`${BASE}?ok=${encodeURIComponent(`Proforma ${proforma.code} eliminada.`)}`);
}));

// ---------------------------------------------------------------- Ver, PDF y estado
router.get('/:id(\\d+)', requirePermission('proformas', 'consultar'), asyncHandler(async (req, res) => {
  const proforma = await getProforma(req.params.id);
  if (!proforma) return res.redirect(BASE);
  const today = todayInEcuador();
  const sends = await db.prepare(`
    SELECT ps.*, COALESCE(u.full_name, u.username) AS user_name
    FROM proforma_sends ps LEFT JOIN users u ON u.id = ps.created_by
    WHERE ps.proforma_id = ? ORDER BY ps.id DESC LIMIT 30
  `).all(proforma.id);
  proforma.items.forEach((it) => { it.specs = itemSpecs(it); it.title = itemTitle(it); it.bundles = bundleCount(it); it.swatch = colorSwatch(it); it.generic = isGenericPrinted(it); });
  const company = await getCompany();
  const link = publicLink(req, proforma);
  const approvers = await getApprovers();
  const approverIds = approvers.map((a) => a.id);
  res.render('proformas/view', {
    approvers, isApprover: isApprover(approverIds, req.user.id),
    proforma, sends, link, money, unitPrice, lineDiscount,
    tax: taxBreakdown(proforma),
    state: displayStatus(proforma, today),
    statuses: PROFORMA_STATUSES.filter((s) => MANUAL_STATUSES.includes(s.value)),
    deliveryLabel: [deliveryMethodLabel(proforma.delivery_method), proforma.transport_name, transportPaymentLabel(proforma.transport_payment)].filter(Boolean).join(' · '),
    mailReady: mailConfigured(),
    whatsapp: whatsappNumber(proforma.contact_phone),
    shareText: shareMessage(proforma, { companyName: company.trade_name || company.business_name || '', link, money }),
    canModify: hasPermission(req.user, 'proformas', 'modificar'),
    canDelete: hasPermission(req.user, 'proformas', 'eliminar'),
    canAdd: hasPermission(req.user, 'proformas', 'agregar'),
    canConvert: hasPermission(req.user, 'proformas_pasar_pedido', 'agregar'),
    approval: approvalCheck(proforma, approverIds, req.user.id, today),
    approvable: APPROVABLE_STATUSES.includes(proforma.status)
  });
}));

async function sendPdf(res, proforma, { download = false } = {}) {
  const company = await getCompany();
  const seller = await sellerForPdf(proforma.seller_id);
  const pdf = await renderProformaPdf({ proforma, items: proforma.items, company, seller });
  res.set({
    'Content-Type': 'application/pdf',
    'Content-Disposition': `${download ? 'attachment' : 'inline'}; filename="Proforma-${proforma.code}.pdf"`,
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  res.send(pdf);
}

router.get('/:id(\\d+)/pdf', requirePermission('proformas', 'consultar'), asyncHandler(async (req, res) => {
  const proforma = await getProforma(req.params.id);
  if (!proforma) return res.redirect(BASE);
  await sendPdf(res, proforma, { download: req.query.descargar === '1' });
}));

// Firma que dibujó el cliente al aceptar la proforma desde el enlace.
router.get('/:id(\\d+)/firma-cliente', requirePermission('proformas', 'consultar'), asyncHandler(async (req, res) => {
  const row = await db.prepare('SELECT client_signature_data FROM proformas WHERE id = ?').get(req.params.id);
  if (!row?.client_signature_data) return res.status(404).end();
  res.set({ 'Content-Type': 'image/png', 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' });
  res.send(row.client_signature_data);
}));

router.post('/:id(\\d+)/estado', requirePermission('proformas', 'modificar'), asyncHandler(async (req, res) => {
  const proforma = await db.prepare('SELECT * FROM proformas WHERE id = ?').get(req.params.id);
  if (!proforma) return res.redirect(BASE);
  const url = `${BASE}/${proforma.id}`;
  const status = String(req.body.status || '');
  if (proforma.status === 'convertida') return back(res, url, 'La proforma ya se convirtió en orden de pedido.');
  if (proforma.status === 'aprobada') return back(res, url, 'La proforma está aprobada; solo un usuario aprobador puede quitar la aprobación.');
  if (!MANUAL_STATUSES.includes(status)) return back(res, url, 'Estado no válido.');
  const note = String(req.body.note || '').trim().slice(0, 500) || null;
  await db.prepare('UPDATE proformas SET status = ?, status_note = ? WHERE id = ?').run(status, note, proforma.id);
  const label = PROFORMA_STATUSES.find((s) => s.value === status).label;
  await logActivity(req, `Marcó la proforma ${proforma.code} como «${label}»${note ? `: ${note}` : ''}`);
  res.redirect(`${url}?ok=${encodeURIComponent(`Proforma marcada como «${label}».`)}`);
}));

// ---------------------------------------------------------------- Aprobación
// Solo los usuarios aprobadores la aprueban; después la asistente de ventas la pasa a pedido.
router.post('/:id(\\d+)/aprobar', requirePermission('proformas', 'consultar'), asyncHandler(async (req, res) => {
  const proforma = await getProforma(req.params.id);
  if (!proforma) return res.redirect(BASE);
  const url = `${BASE}/${proforma.id}`;
  const check = approvalCheck(proforma, (await getApprovers()).map((a) => a.id), req.user.id, todayInEcuador());
  if (check.error) return back(res, url, check.error);
  const note = String(req.body.note || '').trim().slice(0, 500) || null;
  const result = await db.prepare(`
    UPDATE proformas SET status = 'aprobada', approved_by = ?, status_note = COALESCE(?, status_note),
      approved_at = to_char(now() AT TIME ZONE 'America/Guayaquil', 'YYYY-MM-DD HH24:MI:SS')
    WHERE id = ? AND status = ?
  `).run(req.user.id, note, proforma.id, proforma.status);
  if (!result.changes) return back(res, url, 'La proforma cambió mientras la revisabas. Vuelve a intentarlo.');
  await notifyProforma(proforma, 'pf_aprobada', { req });
  await logActivity(req, `Aprobó la proforma ${proforma.code} de "${proforma.client}"`);
  res.redirect(`${url}?ok=${encodeURIComponent('Proforma aprobada. La asistente de ventas ya puede pasarla a orden de pedido.')}`);
}));

router.post('/:id(\\d+)/quitar-aprobacion', requirePermission('proformas', 'consultar'), asyncHandler(async (req, res) => {
  const proforma = await getProforma(req.params.id);
  if (!proforma) return res.redirect(BASE);
  const url = `${BASE}/${proforma.id}`;
  if (proforma.status !== 'aprobada') return back(res, url, 'La proforma no está aprobada.');
  if (!isApprover((await getApprovers()).map((a) => a.id), req.user.id)) return back(res, url, 'Solo los usuarios aprobadores de proformas pueden quitar la aprobación.');
  const removed = await db.prepare("UPDATE proformas SET status = 'aceptada', approved_by = NULL, approved_at = NULL WHERE id = ? AND status = 'aprobada'").run(proforma.id);
  if (removed.changes) await notifyProforma(proforma, 'pf_aprobacion_quitada', { req });
  await logActivity(req, `Quitó la aprobación de la proforma ${proforma.code}`);
  res.redirect(`${url}?ok=${encodeURIComponent('Se quitó la aprobación. La proforma volvió a «Aceptada por el cliente» y ya se puede editar.')}`);
}));

// ---------------------------------------------------------------- Enviar al cliente
router.post('/:id(\\d+)/correo', requirePermission('proformas', 'consultar'), asyncHandler(async (req, res) => {
  const proforma = await getProforma(req.params.id);
  if (!proforma) return res.status(404).json({ error: 'No se encontró la proforma.' });
  if (!mailConfigured()) return res.status(400).json({ error: 'El envío de correos no está configurado en el servidor. Usa «Abrir en mi correo» o WhatsApp.' });
  const to = parseRecipients(req.body.to);
  const cc = parseRecipients(req.body.cc);
  if (!to.length) return res.status(400).json({ error: 'Escribe al menos un correo de destino.' });
  const invalid = [...to, ...cc].find((e) => !isEmail(e));
  if (invalid) return res.status(400).json({ error: `El correo «${invalid}» no es válido.` });
  if (to.length + cc.length > 10) return res.status(400).json({ error: 'Máximo 10 destinatarios.' });
  const subject = String(req.body.subject || '').trim().slice(0, 200) || `Proforma ${proforma.code}`;
  const message = String(req.body.message || '').trim().slice(0, 5000);

  const company = await getCompany();
  const seller = await sellerForPdf(proforma.seller_id);
  const pdf = await renderProformaPdf({ proforma, items: proforma.items, company, seller });
  const esc = (t) => String(t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const recipients = [...to, ...cc].join(', ');
  try {
    await sendMail({
      to, cc: cc.length ? cc : undefined, subject,
      text: message,
      html: `<div style="font-family:Arial,sans-serif;font-size:14px;color:#1f2933">${esc(message).replace(/\n/g, '<br>')}</div>`,
      attachments: [{ filename: `Proforma-${proforma.code}.pdf`, content: pdf, contentType: 'application/pdf' }],
      replyTo: company.company_email || undefined,
      fromName: company.trade_name || company.business_name || undefined
    });
  } catch (err) {
    await logSend(proforma.id, 'correo', recipients, req.user.id, false, String(err.message || err).slice(0, 300));
    return res.status(502).json({ error: `No se pudo enviar el correo: ${err.message || err}` });
  }
  await logSend(proforma.id, 'correo', recipients, req.user.id);
  await markSent(proforma);
  await logActivity(req, `Envió por correo la proforma ${proforma.code} a ${recipients}`);
  res.json({ ok: true, message: `Proforma enviada a ${recipients}.` });
}));

// WhatsApp no permite adjuntar desde un enlace: se abre el chat con el mensaje y el enlace al PDF.
router.post('/:id(\\d+)/whatsapp', requirePermission('proformas', 'consultar'), asyncHandler(async (req, res) => {
  const proforma = await db.prepare('SELECT * FROM proformas WHERE id = ?').get(req.params.id);
  if (!proforma) return res.status(404).json({ error: 'No se encontró la proforma.' });
  const number = whatsappNumber(req.body.phone);
  if (!number) return res.status(400).json({ error: 'Escribe un número de WhatsApp válido (por ejemplo 0991234567).' });
  const message = String(req.body.message || '').trim().slice(0, 3000);
  if (!message) return res.status(400).json({ error: 'Escribe el mensaje.' });
  await logSend(proforma.id, 'whatsapp', `+${number}`, req.user.id);
  await markSent(proforma);
  await logActivity(req, `Envió por WhatsApp la proforma ${proforma.code} a +${number}`);
  res.json({ ok: true, url: `https://wa.me/${number}?text=${encodeURIComponent(message)}` });
}));

// Registro de «Abrir en mi correo» (mailto): no se puede confirmar el envío, solo que se preparó.
router.post('/:id(\\d+)/correo-manual', requirePermission('proformas', 'consultar'), asyncHandler(async (req, res) => {
  const proforma = await db.prepare('SELECT * FROM proformas WHERE id = ?').get(req.params.id);
  if (!proforma) return res.status(404).json({ error: 'No se encontró la proforma.' });
  const to = parseRecipients(req.body.to).filter(isEmail).join(', ');
  await logSend(proforma.id, 'correo', `${to || 'sin destinatario'} (desde el correo del usuario)`, req.user.id);
  await markSent(proforma);
  res.json({ ok: true });
}));

// ---------------------------------------------------------------- Convertir en orden de pedido
// Lo hace la asistente de ventas (permiso «Proformas › Pasar aprobadas a orden de pedido»), solo con proformas aprobadas.
router.post('/:id(\\d+)/convertir', requirePermission('proformas_pasar_pedido', 'agregar'), asyncHandler(async (req, res) => {
  const proforma = await getProforma(req.params.id);
  if (!proforma) return res.redirect(BASE);
  const url = `${BASE}/${proforma.id}`;
  if (proforma.status === 'convertida') return back(res, url, 'La proforma ya se convirtió en orden de pedido.');
  if (proforma.status !== 'aprobada') return back(res, url, 'Solo se pasan a orden de pedido las proformas aprobadas por su vendedor.');
  if (!proforma.items.length) return back(res, url, 'La proforma no tiene productos.');

  const today = todayInEcuador();
  const deliveryDate = proforma.delivery_days != null ? addBusinessDays(today, proforma.delivery_days) : null;
  const tx = await db.beginTransaction();
  let orderId;
  let orderCode;
  try {
    const locked = await tx.prepare('SELECT status FROM proformas WHERE id = ? FOR UPDATE').get(proforma.id);
    if (locked.status !== 'aprobada') {
      await tx.rollback();
      return back(res, url, locked.status === 'convertida'
        ? 'La proforma ya se convirtió en orden de pedido.'
        : 'La proforma ya no está aprobada.');
    }
    const order = await tx.prepare(`
      INSERT INTO sales_orders (
        client, client_id, proforma_number, order_date, delivery_date, city, branch, seller_id,
        general_observation, delivery_method, transport_id, transport_name, transport_payment
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      RETURNING id, code
    `).get(
      // Fecha de entrega: la de hoy más los días hábiles de entrega de la proforma.
      proforma.client, proforma.client_id, proforma.code, today, deliveryDate, proforma.city, proforma.branch, proforma.seller_id,
      proforma.general_observation, proforma.delivery_method, proforma.transport_id, proforma.transport_name, proforma.transport_payment
    );
    orderId = order.id;
    orderCode = order.code || `#${order.id}`;
    await saveOrderItems(orderId, proforma.items, { executor: tx });
    await recordOrderCreated(req, orderId, tx, { proformaCode: proforma.code });
    await tx.prepare("UPDATE proformas SET status = 'convertida', sales_order_id = ? WHERE id = ?").run(orderId, proforma.id);
    await notifyProforma(proforma, 'pf_convertida', { req, executor: tx, order_id: orderId, order_code: orderCode, link: `/pedidos/${orderId}` });
    await tx.commit();
  } catch (err) {
    await tx.rollback();
    throw err;
  }
  await logActivity(req, `Convirtió la proforma ${proforma.code} en la orden de pedido ${orderCode}`);
  const canEditOrder = hasPermission(req.user, 'ordenes', 'modificar');
  const dmy = (date) => date.split('-').reverse().join('/');
  const missing = [!deliveryDate && 'la fecha de entrega', !proforma.delivery_method && 'la forma de entrega'].filter(Boolean);
  const message = `Orden de pedido ${orderCode} creada desde la proforma ${proforma.code}.`
    + (deliveryDate ? ` Entrega: ${dmy(deliveryDate)} (${proforma.delivery_days} días hábiles de la proforma).` : '')
    + (canEditOrder && missing.length ? ` Completa ${missing.join(' y ')}.` : '');
  const target = canEditOrder ? `/pedidos/${orderId}/edit` : `/pedidos/${orderId}`;
  res.redirect(`${target}?ok=${encodeURIComponent(message)}`);
}));

// Algo ya se hizo con la orden de pedido (planificación, órdenes de producción o despachos).
async function orderProgress(orderId, executor = db) {
  const row = await executor.prepare(`
    SELECT
      (SELECT COUNT(*) FROM production_item_plans pl JOIN sales_order_items i ON i.id = pl.sales_order_item_id WHERE i.order_id = ?) AS plans,
      (SELECT COUNT(*) FROM production_orders po JOIN sales_order_items i ON i.id = po.sales_order_item_id WHERE i.order_id = ?) AS production,
      (SELECT COUNT(*) FROM order_dispatches d WHERE d.order_id = ?) AS dispatches
  `).get(orderId, orderId, orderId);
  const invoiced = await invoiceLock({ orderId }, executor);
  if (invoiced) return invoiced;
  if (Number(row.dispatches) > 0) return 'ya tiene despachos registrados';
  if (Number(row.production) > 0) return 'ya tiene órdenes de producción';
  if (Number(row.plans) > 0) return 'ya tiene procesos de producción definidos';
  return null;
}

// ---------------------------------------------------------------- Reversar la orden de pedido
// La asistente de ventas deshace el paso a pedido: se elimina la orden (si aún no avanzó) y la proforma vuelve a «Aprobada».
router.post('/:id(\\d+)/reversar-pedido', requirePermission('proformas_pasar_pedido', 'agregar'), asyncHandler(async (req, res) => {
  const proforma = await db.prepare('SELECT * FROM proformas WHERE id = ?').get(req.params.id);
  if (!proforma) return res.redirect(BASE);
  const url = `${BASE}/${proforma.id}`;
  if (proforma.status !== 'convertida') return back(res, url, 'La proforma no está pasada a orden de pedido.');

  const tx = await db.beginTransaction();
  let orderId;
  let orderCode;
  try {
    const locked = await tx.prepare('SELECT status, sales_order_id FROM proformas WHERE id = ? FOR UPDATE').get(proforma.id);
    if (locked.status !== 'convertida') {
      await tx.rollback();
      return back(res, url, 'La proforma ya no está pasada a orden de pedido.');
    }
    orderId = locked.sales_order_id;
    if (orderId) {
      const lockedOrder = await tx.prepare('SELECT code FROM sales_orders WHERE id = ? FOR UPDATE').get(orderId);
      orderCode = lockedOrder?.code || `#${orderId}`;
      const progress = await orderProgress(orderId, tx);
      if (progress) {
        await tx.rollback();
        return back(res, url, `No se puede reversar: la orden de pedido ${orderCode} ${progress}.`);
      }
      await tx.prepare('DELETE FROM sales_orders WHERE id = ?').run(orderId);
    }
    await tx.prepare("UPDATE proformas SET status = 'aprobada', sales_order_id = NULL WHERE id = ?").run(proforma.id);
    await notifyProforma(proforma, 'pf_reversada', { req, executor: tx, order_id: orderId, order_code: orderCode });
    await tx.commit();
  } catch (err) {
    await tx.rollback();
    throw err;
  }
  await logActivity(req, `Reversó el paso a pedido de la proforma ${proforma.code}${orderId ? `: eliminó la orden de pedido ${orderCode}` : ''}`);
  res.redirect(`${url}?ok=${encodeURIComponent(`Se reversó el paso a pedido${orderId ? ` y se eliminó la orden de pedido ${orderCode}` : ''}. La proforma volvió a «Aprobada».`)}`);
}));

export default router;

// ---------------------------------------------------------------- Enlace público del PDF (sin sesión)
// Lo abre el cliente desde WhatsApp o el correo. El token es aleatorio y largo; no expone otros datos.
export const publicProformaRouter = Router();
const TOKEN = ':token([A-Za-z0-9_-]{20,64})';

async function proformaByToken(token) {
  const row = await db.prepare('SELECT id FROM proformas WHERE share_token = ?').get(token);
  return row ? getProforma(row.id) : null;
}

// Página que abre el cliente: el PDF, el botón para descargarlo y «Aceptar proforma» con su firma.
publicProformaRouter.get(`/${TOKEN}`, asyncHandler(async (req, res) => {
  const proforma = await proformaByToken(req.params.token);
  if (!proforma) return res.status(404).send('Documento no encontrado o ya no está disponible.');
  // Enlaces antiguos con ?descargar=1 siguen bajando el PDF.
  if (req.query.descargar === '1') return sendPdf(res, proforma, { download: true });
  // Se registra la apertura (como máximo una vez por hora) para saber que el cliente la vio.
  // Si la abre alguien con sesión en el sistema (por ejemplo, el vendedor), no cuenta.
  const recent = req.user ? true : await db.prepare(`
    SELECT 1 FROM proforma_sends WHERE proforma_id = ? AND channel = 'enlace'
      AND created_at > to_char((now() - interval '1 hour') AT TIME ZONE 'America/Guayaquil', 'YYYY-MM-DD HH24:MI:SS')
  `).get(proforma.id);
  if (!recent) {
    await logSend(proforma.id, 'enlace', 'El cliente abrió el enlace', null);
    await notifyProforma(proforma, 'pf_enlace_abierto');
  }
  const company = await getCompany();
  const logoImage = documentLogo(company);
  const logo = logoImage && ['image/png', 'image/jpeg', 'image/jpg'].includes(String(logoImage.mime).toLowerCase())
    ? `data:${logoImage.mime};base64,${Buffer.from(logoImage.data).toString('base64')}` : null;
  proforma.items.forEach((it) => { it.specs = itemSpecs(it); it.title = itemTitle(it); it.bundles = bundleCount(it); });
  res.set({ 'Cache-Control': 'private, no-store', 'X-Robots-Tag': 'noindex' });
  res.render('proformas/public', {
    proforma, company, logo, money, token: req.params.token, theme: documentTheme(company),
    accept: clientAcceptCheck(proforma, todayInEcuador()),
    accepted: req.query.aceptada === '1',
    error: typeof req.query.error === 'string' ? req.query.error.slice(0, 200) : null
  });
}));

publicProformaRouter.get(`/${TOKEN}/pdf`, asyncHandler(async (req, res) => {
  const proforma = await proformaByToken(req.params.token);
  if (!proforma) return res.status(404).send('Documento no encontrado o ya no está disponible.');
  await sendPdf(res, proforma, { download: req.query.descargar === '1' });
}));

// El cliente acepta la proforma con su nombre y la firma que dibujó en la ventana emergente.
publicProformaRouter.post(`/${TOKEN}/aceptar`, asyncHandler(async (req, res) => {
  const proforma = await proformaByToken(req.params.token);
  if (!proforma) return res.status(404).send('Documento no encontrado o ya no está disponible.');
  const page = `/documentos/proforma/${req.params.token}`;
  const check = clientAcceptCheck(proforma, todayInEcuador());
  if (check.error) return res.redirect(`${page}?error=${encodeURIComponent(check.error)}`);
  const parsed = parseClientAcceptance(req.body);
  if (parsed.error) return res.redirect(`${page}?error=${encodeURIComponent(parsed.error)}`);
  const result = await db.prepare(`
    UPDATE proformas SET status = 'aceptada', client_accepted_name = ?, client_accepted_doc = ?, client_signature_data = ?,
      client_accepted_at = to_char(now() AT TIME ZONE 'America/Guayaquil', 'YYYY-MM-DD HH24:MI:SS'), client_accepted_ip = ?
    WHERE id = ? AND client_accepted_at IS NULL AND status IN ('borrador', 'enviada', 'aceptada')
  `).run(parsed.name, parsed.doc, parsed.signature, String(req.ip || '').slice(0, 60), proforma.id);
  if (!result.changes) return res.redirect(`${page}?error=${encodeURIComponent('La proforma cambió mientras la revisabas. Vuelve a abrir el enlace.')}`);
  await logSend(proforma.id, 'enlace', `El cliente aceptó y firmó la proforma: ${parsed.name}${parsed.doc ? ` (${parsed.doc})` : ''}`, null);
  await notifyProforma(proforma, 'pf_aceptada_cliente', { signer: parsed.name });
  res.redirect(`${page}?aceptada=1`);
}));
