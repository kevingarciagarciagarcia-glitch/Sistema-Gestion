// Factura electrónica en la base: borradores, emisión, respuesta del SRI, asiento y anulación.
import crypto from 'node:crypto';
import db from '../db/index.js';
import { todayInEcuador } from '../orderDetails.js';
import { postFromSource, reverseFromSource } from '../accounting/journalStore.js';
import { buildAccessKey, formatNumber } from './accessKey.js';
import { EDITABLE_STATUSES, ENVIRONMENTS, FINAL_CONSUMER, FINAL_CONSUMER_MAX_CENTS, PENDING_STATUSES } from './catalogs.js';
import { loadCertificate } from './certificateStore.js';
import { checkBuyerId } from './identification.js';
import { buildInvoiceXml } from './xmlBuilder.js';
import { signWithCertificate } from './signer.js';
import { SriUnavailableError, receptionAction } from './sriClient.js';
import { centsText, computeInvoice } from './totals.js';
import { notifyInvoice } from '../notifications.js';

// Quien hizo el cambio no recibe su propio aviso; la cola automática no tiene usuario.
const actorFor = (userId) => (userId ? { id: userId } : null);

const LOCAL = "AT TIME ZONE 'America/Guayaquil', 'YYYY-MM-DD HH24:MI:SS')";
const NOW = `to_char(now() ${LOCAL}`;
const PENDING_SQL = PENDING_STATUSES.map((s) => `'${s}'`).join(', ');
export const toCents = (value) => Math.round(Number(value) * 100);
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

// Regla de negocio incumplida: la ruta muestra el mensaje al usuario.
export class InvoiceError extends Error {}

export async function inTransaction(fn) {
  const tx = await db.beginTransaction();
  let result;
  try {
    result = await fn(tx);
  } catch (err) {
    await tx.rollback().catch(() => {});
    throw err;
  }
  await tx.commit();
  return result;
}

export async function logEvent(executor, invoiceId, { kind, status = null, detail = null, messages = null, userId = null }) {
  await executor.prepare('INSERT INTO invoice_events (invoice_id, kind, status, detail, messages, created_by) VALUES (?, ?, ?, ?, ?, ?)')
    .run(invoiceId, kind, status, detail ? String(detail).slice(0, 1000) : null, messages?.length ? JSON.stringify(messages) : null, userId);
}

// ---------------------------------------------------------------- Lectura
// Importes en centavos; cantidades y precios como texto decimal exacto.
export async function getInvoice(id, executor = db) {
  if (!/^\d{1,9}$/.test(String(id))) return null;
  const invoice = await executor.prepare(`
    SELECT i.*, ep.establishment, ep.point, ep.establishment_address, ep.description AS point_description,
      COALESCE(u.full_name, u.username) AS created_by_name,
      -- Vendedor que rige: el elegido en la factura o el de su orden de pedido.
      COALESCE(i.seller_id, so.seller_id) AS effective_seller_id, sl.name AS seller_name, so.code AS sales_order_code
    FROM invoices i JOIN emission_points ep ON ep.id = i.emission_point_id LEFT JOIN users u ON u.id = i.created_by
    LEFT JOIN sales_orders so ON so.id = i.sales_order_id
    LEFT JOIN sellers sl ON sl.id = COALESCE(i.seller_id, so.seller_id)
    WHERE i.id = ?
  `).get(Number(id));
  if (!invoice) return null;
  const items = await executor.prepare(`
    SELECT it.*, t.rate_code FROM invoice_items it JOIN invoice_item_taxes t ON t.invoice_item_id = it.id AND t.tax_code = 2
    WHERE it.invoice_id = ? ORDER BY it.line_number
  `).all(invoice.id);
  const totals = computeInvoice(items);
  invoice.items = items.map((it, i) => ({ ...it, ...totals.lines[i] }));
  invoice.totals = totals;
  invoice.payments = (await executor.prepare('SELECT * FROM invoice_payments WHERE invoice_id = ? ORDER BY id').all(invoice.id))
    .map((p) => ({ ...p, amount: toCents(p.amount) }));
  invoice.info = await executor.prepare('SELECT * FROM invoice_additional_info WHERE invoice_id = ? ORDER BY id').all(invoice.id);
  return invoice;
}

export const getEvents = (id, executor = db) => executor.prepare(`
  SELECT e.*, COALESCE(u.full_name, u.username) AS user_name
  FROM invoice_events e LEFT JOIN users u ON u.id = e.created_by WHERE e.invoice_id = ? ORDER BY e.id DESC LIMIT 100
`).all(id);

// Mensajes de la última respuesta del SRI.
export async function lastMessages(id, executor = db) {
  const row = await executor.prepare(`
    SELECT messages FROM invoice_events WHERE invoice_id = ? AND kind IN ('recepcion', 'autorizacion') ORDER BY id DESC LIMIT 1
  `).get(id);
  return row?.messages || [];
}

// ---------------------------------------------------------------- Saldo por facturar de una orden
// Por línea: pedido, despachado (en la unidad base), facturado y saldo. Cuentan las facturas emitidas en el
// ambiente actual que no estén anuladas. dispatchId limita el saldo a lo entregado en ese despacho.
export async function orderBalance(orderId, { executor = db, environment, exceptInvoiceId = 0, dispatchId = null } = {}) {
  const env = environment || (await executor.prepare('SELECT sri_environment FROM company_settings WHERE id = 1').get()).sri_environment;
  const rows = await executor.prepare(`
    WITH delivered AS (
      SELECT di.order_item_id, di.dispatch_id, SUM(di.quantity * COALESCE(
        (SELECT c.base_quantity / c.target_quantity FROM product_unit_conversions c
         WHERE c.product_id = p.id AND c.target_unit_id = di.input_unit_id AND di.input_unit_id <> p.unit_id ORDER BY c.id LIMIT 1), 1)) AS quantity
      FROM order_dispatch_items di JOIN sales_order_items si ON si.id = di.order_item_id LEFT JOIN products p ON p.id = si.product_id
      WHERE si.order_id = ? GROUP BY di.order_item_id, di.dispatch_id
    ), billed AS (
      SELECT ii.sales_order_item_id, i.dispatch_id, SUM(ii.quantity)::float8 AS quantity
      FROM invoice_items ii JOIN invoices i ON i.id = ii.invoice_id
      WHERE i.sales_order_id = ? AND i.environment = ? AND i.status NOT IN ('borrador', 'anulada') AND i.id <> ?
      GROUP BY ii.sales_order_item_id, i.dispatch_id
    )
    SELECT s.id, s.item_number, s.product, s.type, s.quantity AS ordered,
      COALESCE((SELECT SUM(d.quantity) FROM delivered d WHERE d.order_item_id = s.id), 0) AS dispatched,
      COALESCE((SELECT SUM(b.quantity) FROM billed b WHERE b.sales_order_item_id = s.id), 0) AS invoiced,
      COALESCE((SELECT SUM(d.quantity) FROM delivered d WHERE d.order_item_id = s.id AND d.dispatch_id = ?), 0) AS in_dispatch,
      COALESCE((SELECT SUM(b.quantity) FROM billed b WHERE b.sales_order_item_id = s.id AND b.dispatch_id = ?), 0) AS dispatch_invoiced
    FROM sales_order_items s WHERE s.order_id = ? ORDER BY s.item_number
  `).all(orderId, orderId, env, exceptInvoiceId, dispatchId, dispatchId, orderId);
  const clean = (n) => Math.max(0, Math.round(n * 1e6) / 1e6);
  // Un servicio no se despacha: al facturar un despacho se trae todo su saldo pendiente.
  return rows.map((r) => {
    const pending = Math.max(r.ordered, r.dispatched) - r.invoiced;
    const limited = dispatchId && r.type !== 'servicio';
    return { ...r, pending: clean(limited ? Math.min(pending, r.in_dispatch - r.dispatch_invoiced) : pending) };
  });
}

export const orderInvoices = (orderId, executor = db) => executor.prepare(`
  SELECT id, number, issue_date, status, environment, total, dispatch_id FROM invoices WHERE sales_order_id = ? ORDER BY id DESC
`).all(orderId);

// Facturas y saldo para el recuadro «Facturación» de la orden de pedido y de Logística.
export async function orderBilling(orderId) {
  const balance = await orderBalance(orderId);
  return { invoices: await orderInvoices(orderId), balance, pending: balance.some((b) => b.pending > 0) };
}

// Motivo por el que una orden (o un despacho) no se puede editar ni eliminar porque la sostiene una factura.
// Las emitidas en pruebas no cuentan, para no bloquear pedidos reales.
export async function invoiceLock({ orderId = null, dispatchId = null }, executor = db) {
  const row = await executor.prepare(`
    SELECT id, number, status FROM invoices
    WHERE ${orderId ? 'sales_order_id' : 'dispatch_id'} = ? AND (status = 'borrador' OR (environment = 2 AND status <> 'anulada'))
    ORDER BY (status = 'borrador'), id LIMIT 1
  `).get(orderId || dispatchId);
  if (!row) return null;
  return row.status === 'borrador' ? `tiene una factura en borrador (#${row.id}); elimínala primero` : `ya tiene la factura ${row.number}`;
}

// ---------------------------------------------------------------- Borrador
// Guarda el formulario validado por parseInvoiceForm y devuelve el id.
export async function saveInvoice(tx, form, { id = null, userId = null } = {}) {
  const { items, payments, info, totals } = form;
  const header = { ...form.header };
  let invoiceId = id;
  let numbered = false;
  if (id) {
    const current = await tx.prepare('SELECT status, emission_point_id, sequential, sales_order_id, dispatch_id FROM invoices WHERE id = ? FOR UPDATE').get(id);
    if (!current) throw new InvoiceError('La factura no existe.');
    if (!EDITABLE_STATUSES.includes(current.status)) throw new InvoiceError('La factura ya se emitió y no se puede modificar.');
    // La orden de origen no cambia; con número asignado tampoco cambia el punto de emisión.
    header.sales_order_id = current.sales_order_id;
    header.dispatch_id = current.dispatch_id;
    numbered = Boolean(current.sequential);
    if (numbered) header.emission_point_id = current.emission_point_id;
  }
  const point = await tx.prepare('SELECT active FROM emission_points WHERE id = ?').get(header.emission_point_id);
  if (!point || (!point.active && !numbered)) throw new InvoiceError('El punto de emisión no existe o está inactivo.');
  if (header.client_id && !(await tx.prepare('SELECT id FROM people WHERE id = ?').get(header.client_id))) header.client_id = null;
  if (header.seller_id && !(await tx.prepare('SELECT id FROM sellers WHERE id = ?').get(header.seller_id))) header.seller_id = null;
  if (header.sales_order_id) {
    // Con la orden bloqueada nadie la edita ni la elimina mientras se guarda el borrador.
    if (!(await tx.prepare('SELECT id FROM sales_orders WHERE id = ? FOR UPDATE').get(header.sales_order_id))) throw new InvoiceError('La orden de pedido ya no existe.');
    if (header.dispatch_id && !(await tx.prepare('SELECT id FROM order_dispatches WHERE id = ? AND order_id = ?').get(header.dispatch_id, header.sales_order_id))) {
      throw new InvoiceError('El despacho no pertenece a la orden de pedido.');
    }
  } else {
    header.dispatch_id = null;
  }
  const idSet = (list) => new Set(list.map((r) => r.id));
  const orderItems = idSet(header.sales_order_id ? await tx.prepare('SELECT id FROM sales_order_items WHERE order_id = ?').all(header.sales_order_id) : []);
  const products = idSet(await tx.prepare('SELECT id FROM products WHERE id = ANY(?::int[])').all(items.map((it) => it.product_id).filter(Boolean)));
  const services = idSet(await tx.prepare('SELECT id FROM services WHERE id = ANY(?::int[])').all(items.map((it) => it.service_id).filter(Boolean)));

  const values = [header.emission_point_id, header.client_id, header.buyer_id_type, header.buyer_id, header.buyer_name, header.buyer_address,
    header.buyer_email, header.buyer_phone, header.remission_guide, ...[totals.subtotal, totals.discount, totals.tax, totals.total].map(centsText),
    header.seller_id || null];
  if (id) {
    await tx.prepare(`
      UPDATE invoices SET emission_point_id = ?, client_id = ?, buyer_id_type = ?, buyer_id = ?, buyer_name = ?, buyer_address = ?, buyer_email = ?,
        buyer_phone = ?, remission_guide = ?, subtotal_without_taxes = ?, total_discount = ?, total_tax = ?, total = ?, seller_id = ?, updated_at = ${NOW}
      WHERE id = ?
    `).run(...values, id);
    for (const table of ['invoice_items', 'invoice_payments', 'invoice_additional_info']) {
      await tx.prepare(`DELETE FROM ${table} WHERE invoice_id = ?`).run(id);
    }
  } else {
    const row = await tx.prepare(`
      INSERT INTO invoices (emission_point_id, client_id, buyer_id_type, buyer_id, buyer_name, buyer_address, buyer_email, buyer_phone, remission_guide,
        subtotal_without_taxes, total_discount, total_tax, total, seller_id, issue_date, sales_order_id, dispatch_id, share_token, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id
    `).run(...values, todayInEcuador(), header.sales_order_id, header.dispatch_id, crypto.randomBytes(24).toString('base64url'), userId);
    invoiceId = row.lastInsertRowid;
  }

  for (const [i, item] of items.entries()) {
    const line = totals.lines[i];
    const row = await tx.prepare(`
      INSERT INTO invoice_items (invoice_id, line_number, sales_order_item_id, product_id, main_code, aux_code, description, quantity, unit_price, discount_pct, discount, subtotal, details, service_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id
    `).run(invoiceId, i + 1, orderItems.has(item.sales_order_item_id) ? item.sales_order_item_id : null, products.has(item.product_id) ? item.product_id : null,
      item.main_code, item.aux_code, item.description, line.quantity, line.unit_price, item.discount_pct, centsText(line.discount), centsText(line.subtotal), JSON.stringify(item.details),
      services.has(item.service_id) ? item.service_id : null);
    await tx.prepare('INSERT INTO invoice_item_taxes (invoice_item_id, tax_code, rate_code, rate, base, amount) VALUES (?, ?, ?, ?, ?, ?)')
      .run(row.lastInsertRowid, line.tax.tax_code, line.tax.rate_code, line.tax.rate, centsText(line.tax.base), centsText(line.tax.amount));
  }
  for (const p of payments) {
    await tx.prepare('INSERT INTO invoice_payments (invoice_id, method, amount, term, time_unit) VALUES (?, ?, ?, ?, ?)')
      .run(invoiceId, p.method, centsText(p.amount), p.term, p.time_unit);
  }
  for (const row of info) {
    await tx.prepare('INSERT INTO invoice_additional_info (invoice_id, name, value) VALUES (?, ?, ?)').run(invoiceId, row.name, row.value);
  }
  return invoiceId;
}

export async function deleteDraft(id) {
  const { changes } = await db.prepare("DELETE FROM invoices WHERE id = ? AND status = 'borrador'").run(id);
  if (!changes) throw new InvoiceError('Solo se eliminan facturas en borrador.');
}

// ---------------------------------------------------------------- Emisión
// Foto de los datos del emisor. Lanza InvoiceError si falta algo que el SRI exige.
export function issuerSnapshot(company, point) {
  if (!/^\d{13}$/.test(company.ruc || '')) throw new InvoiceError('Falta el RUC de la empresa (13 dígitos) en Administración › Config. Empresa.');
  if (!company.business_name?.trim()) throw new InvoiceError('Falta la razón social en Administración › Config. Empresa.');
  if (!company.address?.trim()) throw new InvoiceError('Falta la dirección matriz en Administración › Config. Empresa.');
  const need = (flag, value, label) => {
    if (flag && !value) throw new InvoiceError(`La empresa está marcada como ${label}. Completa ese dato en Factura electrónica › Configuración.`);
    return flag ? value : null;
  };
  return {
    ruc: company.ruc,
    business_name: company.business_name,
    trade_name: company.trade_name || null,
    address: company.address,
    establishment_address: point.establishment_address,
    keeps_accounting: Boolean(company.keeps_accounting),
    special_taxpayer_number: need(company.special_taxpayer, company.special_taxpayer_number, 'contribuyente especial, pero falta el número de resolución'),
    withholding_agent_number: need(company.withholding_agent, company.withholding_agent_number, 'agente de retención, pero falta el número de resolución'),
    large_taxpayer_number: need(company.large_taxpayer, company.large_taxpayer_number, 'gran contribuyente, pero falta el número de resolución'),
    rimpe_type: need(company.rimpe, company.rimpe_type, 'RIMPE, pero falta el tipo de régimen'),
    provider_ruc: company.provider_ruc || null
  };
}

// Campos que el sistema agrega a la información adicional.
const systemInfo = (invoice, issuer) => [
  ['Email', invoice.buyer_email],
  ['Teléfono', invoice.buyer_phone],
  ['Gran Contribuyente', issuer.large_taxpayer_number],
  ['RUC Proveedor', issuer.provider_ruc]
].filter(([, value]) => value).map(([name, value]) => ({ name, value }));

async function assertOrderBalance(tx, invoice, environment) {
  const balance = await orderBalance(invoice.sales_order_id, { executor: tx, environment, exceptInvoiceId: invoice.id, dispatchId: invoice.dispatch_id });
  for (const b of balance) {
    const quantity = invoice.items.filter((it) => it.sales_order_item_id === b.id).reduce((sum, it) => sum + Number(it.quantity), 0);
    if (quantity > b.pending + 1e-6) {
      throw new InvoiceError(`«${b.product}» (ítem ${b.item_number}): se quieren facturar ${quantity} y quedan ${b.pending} por facturar${invoice.dispatch_id ? ' de ese despacho' : ''}.`);
    }
  }
}

// Número, clave de acceso, XML y firma, en una sola transacción. El envío al SRI va después, fuera de ella.
export async function issueInvoice(id, { userId = null, finalConsumerConfirmed = false, now = new Date() } = {}) {
  return inTransaction(async (tx) => {
    const head = await tx.prepare('SELECT status, sales_order_id FROM invoices WHERE id = ? FOR UPDATE').get(id);
    if (!head) throw new InvoiceError('La factura no existe.');
    if (!EDITABLE_STATUSES.includes(head.status)) throw new InvoiceError('La factura ya se emitió.');
    // Con la orden bloqueada, dos facturas no pueden tomar el mismo saldo a la vez.
    if (head.sales_order_id) await tx.prepare('SELECT id FROM sales_orders WHERE id = ? FOR UPDATE').get(head.sales_order_id);
    const invoice = await getInvoice(id, tx);
    const company = await tx.prepare('SELECT * FROM company_settings WHERE id = 1').get();
    const point = await tx.prepare('SELECT * FROM emission_points WHERE id = ? FOR UPDATE').get(invoice.emission_point_id);
    const environment = invoice.environment || company.sri_environment;

    if (!point.active && !invoice.sequential) throw new InvoiceError('El punto de emisión está inactivo.');
    const check = checkBuyerId(invoice.buyer_id_type, invoice.buyer_id);
    if (check.error) throw new InvoiceError(check.error);
    if (invoice.buyer_id_type === FINAL_CONSUMER.type) {
      if (invoice.totals.total > FINAL_CONSUMER_MAX_CENTS) throw new InvoiceError('Una factura de más de USD 50 debe identificar al cliente: no se emite a consumidor final.');
      if (!finalConsumerConfirmed) throw new InvoiceError('Confirma la emisión a consumidor final: esa factura no se puede anular.');
    }
    if (invoice.payments.reduce((sum, p) => sum + p.amount, 0) !== invoice.totals.total) throw new InvoiceError('Las formas de pago no suman el total de la factura.');
    if (invoice.sales_order_id) await assertOrderBalance(tx, invoice, environment);

    const issuer = issuerSnapshot(company, point);
    const certificate = await loadCertificate(tx);

    // El número y la clave se asignan una sola vez. Se cambian solo si el SRI lo exige:
    // 45 = el secuencial ya está registrado; 65 y 67 = la fecha de emisión ya no se acepta.
    const codes = head.status === 'borrador' ? [] : (await lastMessages(id, tx)).map((m) => m.identificador);
    let { sequential, issue_date: issueDate, numeric_code: numericCode, access_key: accessKey } = invoice;
    if (!sequential || codes.includes('45')) {
      const column = environment === 2 ? 'next_invoice_seq' : 'next_invoice_seq_test';
      sequential = point[column];
      if (sequential > 999999999) throw new InvoiceError('El punto de emisión agotó sus números. Crea otro.');
      await tx.prepare(`UPDATE emission_points SET ${column} = ${column} + 1 WHERE id = ?`).run(point.id);
      accessKey = null;
    }
    if (!accessKey || codes.includes('65') || codes.includes('67')) {
      issueDate = todayInEcuador(now);
      numericCode = String(crypto.randomInt(0, 100000000)).padStart(8, '0');
      accessKey = buildAccessKey({ date: issueDate, ruc: issuer.ruc, environment, establishment: point.establishment, point: point.point, sequential, numericCode });
    }

    const extra = systemInfo(invoice, issuer);
    const signed = signWithCertificate(buildInvoiceXml({
      accessKey, environment, issuer, establishment: point.establishment, point: point.point, sequential, issueDate,
      buyer: { type: invoice.buyer_id_type, id: invoice.buyer_id, name: invoice.buyer_name, address: invoice.buyer_address },
      remissionGuide: invoice.remission_guide, totals: invoice.totals, items: invoice.items, payments: invoice.payments,
      additionalInfo: [...invoice.info.filter((r) => !r.system), ...extra]
    }), certificate, { now });

    await tx.prepare('DELETE FROM invoice_additional_info WHERE invoice_id = ? AND system').run(id);
    for (const row of extra) {
      await tx.prepare('INSERT INTO invoice_additional_info (invoice_id, name, value, system) VALUES (?, ?, ?, true)').run(id, row.name, row.value);
    }
    const number = formatNumber(point.establishment, point.point, sequential);
    await tx.prepare(`
      UPDATE invoices SET sequential = ?, number = ?, access_key = ?, numeric_code = ?, environment = ?, issue_date = ?, issuer = ?, signed_xml = ?,
        status = 'firmada', received_at = NULL, retry_count = 0, next_retry_at = now() + interval '90 seconds', locked_until = NULL, updated_at = ${NOW}
      WHERE id = ?
    `).run(sequential, number, accessKey, numericCode, environment, issueDate, JSON.stringify(issuer), signed, id);
    await logEvent(tx, id, { kind: 'firma', status: 'FIRMADA', detail: `Factura ${number} firmada en el ambiente de ${ENVIRONMENTS[environment].toLowerCase()}.`, userId });
    return { number, accessKey };
  });
}

// ---------------------------------------------------------------- Conversación con el SRI
// Espera entre intentos, en segundos. Después del último valor se repite cada 30 minutos.
const BACKOFF = [10, 30, 120, 600, 600, 600, 600, 600, 1800];
export const retryDelay = (count) => BACKOFF[Math.min(count, BACKOFF.length - 1)];
const DENIED = ['NO AUTORIZADO', 'RECHAZADO', 'RECHAZADA'];

// El <autorizacion> completo: es el archivo que se entrega al cliente.
export function buildAuthorizedXml(result, signedXml) {
  const esc = (t) => String(t ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const messages = result.messages.map((m) => `<mensaje><identificador>${esc(m.identificador)}</identificador><mensaje>${esc(m.mensaje)}</mensaje>`
    + `${m.informacionAdicional ? `<informacionAdicional>${esc(m.informacionAdicional)}</informacionAdicional>` : ''}<tipo>${esc(m.tipo)}</tipo></mensaje>`).join('');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<autorizacion><estado>AUTORIZADO</estado><numeroAutorizacion>${esc(result.number)}</numeroAutorizacion>`
    + `<fechaAutorizacion>${esc(result.date)}</fechaAutorizacion><ambiente>${esc(result.environment)}</ambiente>`
    + `<comprobante><![CDATA[${(result.document || signedXml).replace(/]]>/g, ']]]]><![CDATA[>')}]]></comprobante><mensajes>${messages}</mensajes></autorizacion>`;
}

// Fecha del SRI (ISO con o sin zona, o «dd/mm/aaaa hh:mm:ss») → hora de Ecuador.
export function localDateTime(value, now = new Date()) {
  const dmy = /^(\d{2})\/(\d{2})\/(\d{4}) (\d{2}:\d{2}:\d{2})/.exec(value || '');
  if (dmy) return `${dmy[3]}-${dmy[2]}-${dmy[1]} ${dmy[4]}`;
  const plain = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}:\d{2})(?:\.\d+)?$/.exec(value || '');
  if (plain) return `${plain[1]} ${plain[2]}`;
  const time = Date.parse(value || '');
  return new Date((Number.isNaN(time) ? now.getTime() : time) - 5 * 3600000).toISOString().slice(0, 19).replace('T', ' ');
}

// Asiento de la factura; solo en producción. Si no se puede crear (sin cuentas, período cerrado)
// devuelve el motivo: la autorización del SRI sigue firme.
async function postAccounting(tx, invoice, userId) {
  if (invoice.environment !== 2) return null;
  await tx.prepare('SAVEPOINT einvoice_entry').run();
  try {
    const c = await tx.prepare(`
      SELECT einvoice_receivable_account_id AS receivable, einvoice_sales_account_id AS sales, einvoice_iva_account_id AS iva FROM company_settings WHERE id = 1
    `).get();
    const tax = toCents(invoice.total_tax);
    if (!c.receivable || !c.sales || (tax && !c.iva)) throw new InvoiceError('Faltan las cuentas contables en Factura electrónica › Configuración.');
    const entry = await postFromSource(tx, 'factura', invoice.id, {
      date: invoice.issue_date,
      description: `Factura ${invoice.number} · ${invoice.buyer_name}`.slice(0, 300),
      lines: [
        { account_id: c.receivable, debit: toCents(invoice.total), person_id: invoice.client_id },
        { account_id: c.sales, credit: toCents(invoice.subtotal_without_taxes) },
        { account_id: c.iva, credit: tax }
      ].filter((l) => l.debit || l.credit),
      userId
    });
    await tx.prepare('RELEASE SAVEPOINT einvoice_entry').run();
    await logEvent(tx, invoice.id, { kind: 'asiento', status: 'CONTABILIZADO', detail: `Asiento N° ${entry.number}`, userId });
    return null;
  } catch (err) {
    await tx.prepare('ROLLBACK TO SAVEPOINT einvoice_entry').run();
    if (err.messages || err instanceof InvoiceError) return err.message;
    console.error(err);
    return 'Error interno al crear el asiento.';
  }
}

async function authorizeInvoice(id, result, userId) {
  return inTransaction(async (tx) => {
    const invoice = await tx.prepare('SELECT * FROM invoices WHERE id = ? FOR UPDATE').get(id);
    if (!PENDING_STATUSES.includes(invoice.status)) return;
    const company = await tx.prepare('SELECT einvoice_email_bcc FROM company_settings WHERE id = 1').get();
    // En pruebas no se escribe al cliente: solo a la copia interna, si existe.
    const notify = Boolean(company.einvoice_email_bcc || (invoice.environment === 2 && invoice.buyer_email));
    const number = result.number || invoice.access_key;
    await tx.prepare(`
      UPDATE invoices SET status = 'autorizada', authorization_number = ?, authorization_date = ?, authorized_xml = ?, email_pending = ?,
        next_retry_at = NULL, updated_at = ${NOW} WHERE id = ?
    `).run(number, localDateTime(result.date), buildAuthorizedXml({ ...result, number }, invoice.signed_xml), notify, id);
    await logEvent(tx, id, { kind: 'autorizacion', status: 'AUTORIZADO', messages: result.messages, userId });
    await notifyInvoice(tx, id, 'factura_autorizada', {}, actorFor(userId));
    const error = await postAccounting(tx, invoice, userId);
    if (error) {
      await tx.prepare('UPDATE invoices SET accounting_error = ? WHERE id = ?').run(error, id);
      await logEvent(tx, id, { kind: 'asiento', status: 'PENDIENTE', detail: error, userId });
    }
  });
}

// Avanza una factura firmada: la envía, espera y consulta la autorización. Lo usan la emisión, el botón
// «Reintentar» y la cola; la reserva (locked_until) impide que dos procesos lo hagan a la vez.
// Devuelve { status, busy }: el estado en que quedó y si otro proceso la estaba atendiendo.
export async function processInvoice(id, { client, userId = null, maxWaitMs = 20000, firstWaitMs = 3000 } = {}) {
  const invoice = await db.prepare(`
    UPDATE invoices SET locked_until = now() + interval '3 minutes'
    WHERE id = ? AND status IN (${PENDING_SQL}) AND (locked_until IS NULL OR locked_until < now()) RETURNING *
  `).get(id);
  let finished = false;
  if (invoice) {
    try {
      finished = await converse(invoice, { client, userId, maxWaitMs, firstWaitMs });
    } catch (err) {
      if (!(err instanceof SriUnavailableError)) throw err;
      await logEvent(db, id, { kind: 'error', status: 'SIN CONEXIÓN', detail: err.message, userId });
    } finally {
      if (finished) await db.prepare('UPDATE invoices SET locked_until = NULL WHERE id = ?').run(id);
      else {
        await db.prepare('UPDATE invoices SET locked_until = NULL, retry_count = retry_count + 1, next_retry_at = now() + make_interval(secs => ?) WHERE id = ?')
          .run(retryDelay(invoice.retry_count), id);
      }
    }
  }
  const current = await db.prepare('SELECT status FROM invoices WHERE id = ?').get(id);
  return { status: current?.status, busy: !invoice };
}

// true = el SRI dio una respuesta definitiva; false = hay que volver a intentar.
async function converse(invoice, { client, userId, maxWaitMs, firstWaitMs }) {
  const { id, environment, access_key: key } = invoice;
  const set = (status, extra = '') => db.prepare(`UPDATE invoices SET status = ?, updated_at = ${NOW}${extra} WHERE id = ? AND status IN (${PENDING_SQL})`).run(status, id);
  const started = Date.now();

  if (invoice.status === 'firmada') {
    const reception = await client.send(environment, invoice.signed_xml);
    const action = reception.status === 'RECIBIDA' ? 'consultar' : receptionAction(reception.messages);
    await logEvent(db, id, { kind: 'recepcion', status: reception.status, messages: reception.messages, userId });
    if (action === 'reintentar') return false;
    if (action === 'corregir') {
      const { changes } = await set('devuelta', ', next_retry_at = NULL');
      if (changes) await notifyInvoice(db, id, 'factura_rechazada', { status: 'devuelta' }, actorFor(userId));
      return true;
    }
    await set('recibida', `, received_at = ${NOW}`);
    await sleep(firstWaitMs);
  }

  for (let wait = firstWaitMs; ; wait *= 2) {
    const result = await client.authorize(environment, key);
    if (result.status === 'AUTORIZADO') {
      await authorizeInvoice(id, result, userId);
      return true;
    }
    if (DENIED.includes(result.status)) {
      await logEvent(db, id, { kind: 'autorizacion', status: result.status, messages: result.messages, userId });
      const { changes } = await set('no_autorizada', ', next_retry_at = NULL');
      if (changes) await notifyInvoice(db, id, 'factura_rechazada', { status: 'no_autorizada' }, actorFor(userId));
      return true;
    }
    if (Date.now() - started + wait > maxWaitMs) {
      // Recibida hace más de un día y el SRI no la tiene: se vuelve a enviar con la misma clave.
      const lost = result.status === 'SIN RESPUESTA' && await db.prepare(`
        SELECT 1 FROM invoices WHERE id = ? AND received_at < to_char((now() - interval '1 day') ${LOCAL}
      `).get(id);
      await set(lost ? 'firmada' : 'en_proceso');
      await logEvent(db, id, { kind: 'autorizacion', status: result.status, messages: result.messages, detail: lost ? 'El SRI no tiene el comprobante: se volverá a enviar.' : null, userId });
      return false;
    }
    await sleep(wait);
  }
}

// Contabiliza una factura autorizada cuyo asiento quedó pendiente. Devuelve el motivo si vuelve a fallar.
export async function retryAccounting(id, userId) {
  return inTransaction(async (tx) => {
    const invoice = await tx.prepare('SELECT * FROM invoices WHERE id = ? FOR UPDATE').get(id);
    if (invoice?.status !== 'autorizada' || !invoice.accounting_error) throw new InvoiceError('La factura no tiene un asiento pendiente.');
    const error = await postAccounting(tx, invoice, userId);
    await tx.prepare('UPDATE invoices SET accounting_error = ? WHERE id = ?').run(error, id);
    return error;
  });
}

// ---------------------------------------------------------------- Anulación
// Último día para anular en SRI en Línea: el 7 del mes siguiente a la emisión.
export function voidDeadline(issueDate) {
  const [y, m] = issueDate.split('-').map(Number);
  return m === 12 ? `${y + 1}-01-07` : `${y}-${String(m + 1).padStart(2, '0')}-07`;
}

export function voidCheck(invoice) {
  if (invoice.status !== 'autorizada') return { error: 'Solo se anulan facturas autorizadas.' };
  if (invoice.buyer_id_type === FINAL_CONSUMER.type) return { error: 'Las facturas a consumidor final no se pueden anular.' };
  return {};
}

// Registra la anulación que el usuario ya hizo en SRI en Línea y reversa el asiento.
export async function voidInvoice(id, { date, reason, client, userId, today = todayInEcuador() }) {
  const invoice = await db.prepare('SELECT * FROM invoices WHERE id = ?').get(id);
  if (!invoice) throw new InvoiceError('La factura no existe.');
  const check = voidCheck(invoice);
  if (check.error) throw new InvoiceError(check.error);
  if (!reason) throw new InvoiceError('Escribe el motivo de la anulación.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '') || date < invoice.issue_date || date > today) {
    throw new InvoiceError('La fecha de anulación debe estar entre la fecha de emisión y hoy.');
  }
  const deadline = voidDeadline(invoice.issue_date);
  if (date > deadline) throw new InvoiceError(`El plazo para anular en línea venció el ${deadline.split('-').reverse().join('/')}: corresponde una nota de crédito.`);

  let verified = false;
  try {
    const { status } = await client.validity(invoice.environment, invoice.access_key);
    if (['AUTORIZADO', 'PENDIENTE DE ANULAR'].includes(status)) {
      throw new InvoiceError(`En el SRI la factura sigue como «${status}». Anúlala primero en SRI en Línea y vuelve a registrar la anulación.`);
    }
    verified = status === 'ANULADO';
  } catch (err) {
    if (!(err instanceof SriUnavailableError)) throw err;
  }

  await inTransaction(async (tx) => {
    const locked = await tx.prepare('SELECT status FROM invoices WHERE id = ? FOR UPDATE').get(id);
    if (locked.status !== 'autorizada') throw new InvoiceError('La factura cambió de estado. Vuelve a abrirla.');
    await reverseFromSource(tx, 'factura', id, userId, 'factura anulada');
    await tx.prepare(`
      UPDATE invoices SET status = 'anulada', voided_at = ${NOW}, void_date = ?, void_reason = ?, accounting_error = NULL, email_pending = false, updated_at = ${NOW} WHERE id = ?
    `).run(date, reason, id);
    await logEvent(tx, id, { kind: 'anulacion', status: 'ANULADA', detail: `${reason} · ${verified ? 'Verificada en el SRI.' : 'No se pudo verificar en el SRI.'}`, userId });
    await notifyInvoice(tx, id, 'factura_anulada', { reason }, actorFor(userId));
  });
  return { invoice, verified };
}

// Da por perdida una factura devuelta o no autorizada: su número no se reutiliza y la orden recupera el saldo.
export async function discardInvoice(id, { reason, userId }) {
  if (!reason) throw new InvoiceError('Escribe el motivo.');
  await inTransaction(async (tx) => {
    const { changes } = await tx.prepare(`
      UPDATE invoices SET status = 'anulada', voided_at = ${NOW}, void_reason = ?, updated_at = ${NOW} WHERE id = ? AND status IN ('devuelta', 'no_autorizada')
    `).run(reason, id);
    if (!changes) throw new InvoiceError('Solo se descartan facturas devueltas o no autorizadas.');
    await logEvent(tx, id, { kind: 'anulacion', status: 'DESCARTADA', detail: reason, userId });
    await notifyInvoice(tx, id, 'factura_anulada', { reason, discarded: true }, actorFor(userId));
  });
}

// ---------------------------------------------------------------- Avisos del menú de Ventas
// pending: firmadas hace más de una hora sin respuesta definitiva · rejected: por corregir.
export const invoiceAlerts = (executor = db) => executor.prepare(`
  SELECT
    (SELECT COUNT(*)::int FROM invoices i WHERE i.status IN (${PENDING_SQL}) AND NOT EXISTS (
      SELECT 1 FROM invoice_events e WHERE e.invoice_id = i.id AND e.kind = 'firma' AND e.created_at > to_char((now() - interval '1 hour') ${LOCAL})) AS pending,
    (SELECT COUNT(*)::int FROM invoices WHERE status IN ('devuelta', 'no_autorizada')) AS rejected,
    (SELECT valid_to FROM sri_certificates WHERE active) AS valid_to
`).get();
