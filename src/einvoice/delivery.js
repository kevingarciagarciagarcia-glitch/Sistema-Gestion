// Entrega de la factura al cliente: correo con el XML autorizado y el RIDE.
import db from '../db/index.js';
import { isEmail, mailConfigured, parseRecipients, sendMail } from '../mailer.js';
import { getInvoice, logEvent } from './invoiceStore.js';
import { notifyInvoice } from '../notifications.js';
import { renderRide } from './ridePdf.js';

export const SRI_LOOKUP_URL = 'https://srienlinea.sri.gob.ec/comprobantes-electronicos-internet/publico/validezComprobantes.jsf';

const escapeHtml = (t) => String(t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const dmy = (date) => String(date).split('-').reverse().join('/');
const getCompany = () => db.prepare('SELECT * FROM company_settings WHERE id = 1').get();

export const fileName = (invoice) => `FAC-${invoice.number}`;
export const invoiceSubject = (invoice) => (invoice.status === 'anulada'
  ? `Factura electrónica ${invoice.number} anulada – ${invoice.issuer.business_name}`
  : `Factura electrónica ${invoice.number} – ${invoice.issuer.business_name}`);

export function invoiceMessage(invoice) {
  const intro = invoice.status === 'anulada'
    ? `le informamos que la factura electrónica ${invoice.number}, emitida el ${dmy(invoice.issue_date)}, fue ANULADA el ${dmy(invoice.void_date)} y ya no tiene validez tributaria.`
    : `adjuntamos su factura electrónica ${invoice.number}, emitida el ${dmy(invoice.issue_date)}, en PDF (RIDE) y XML autorizado por el SRI.`;
  return [
    `Estimado(a) ${invoice.buyer_name}:`, '',
    intro.charAt(0).toUpperCase() + intro.slice(1), '',
    `Valor total: $${(invoice.totals.total / 100).toFixed(2)}`,
    `Clave de acceso: ${invoice.access_key}`, '',
    `Puede comprobar su validez en la página del SRI: ${SRI_LOOKUP_URL}`, '',
    invoice.issuer.trade_name || invoice.issuer.business_name
  ].join('\n');
}

// Envía el correo y deja constancia en el historial. Devuelve { ok } o { error }.
export async function sendInvoiceMail(invoice, { to, cc = [], bcc = [], subject, message, userId = null }) {
  const company = await getCompany();
  const recipients = [...to, ...cc].join(', ');
  const text = message || invoiceMessage(invoice);
  const name = fileName(invoice);
  try {
    await sendMail({
      to, cc: cc.length ? cc : undefined, bcc: bcc.length ? bcc : undefined,
      subject: subject || invoiceSubject(invoice),
      text,
      html: `<div style="font-family:Arial,sans-serif;font-size:14px;color:#1f2933">${escapeHtml(text).replace(/\n/g, '<br>')}</div>`,
      attachments: [
        { filename: `${name}.pdf`, content: await renderRide({ invoice, company }), contentType: 'application/pdf' },
        { filename: `${name}.xml`, content: invoice.authorized_xml, contentType: 'application/xml' }
      ],
      replyTo: company.company_email || undefined,
      fromName: company.trade_name || company.business_name || undefined
    });
  } catch (err) {
    const error = String(err.message || err).slice(0, 300);
    await logEvent(db, invoice.id, { kind: 'correo', status: 'ERROR', detail: `${recipients}: ${error}`, userId });
    await notifyInvoice(db, invoice.id, 'factura_correo_fallido', { error }, userId ? { id: userId } : null);
    return { error };
  }
  await logEvent(db, invoice.id, { kind: 'correo', status: 'ENVIADO', detail: recipients, userId });
  await db.prepare("UPDATE invoices SET emailed_at = to_char(now() AT TIME ZONE 'America/Guayaquil', 'YYYY-MM-DD HH24:MI:SS') WHERE id = ?").run(invoice.id);
  return { ok: true };
}

const bccList = (company) => parseRecipients(company.einvoice_email_bcc).filter(isEmail);

// Correo automático al autorizar. email_pending se toma una sola vez, así la emisión y la cola no lo
// envían dos veces. Si falla queda en el historial y se reenvía con el botón «Enviar por correo».
export async function deliverInvoice(id, userId = null) {
  const claimed = await db.prepare('UPDATE invoices SET email_pending = false WHERE id = ? AND email_pending RETURNING id').get(id);
  if (!claimed) return null;
  const invoice = await getInvoice(id);
  const bcc = bccList(await getCompany());
  const customer = invoice.environment === 2 ? parseRecipients(invoice.buyer_email).filter(isEmail) : [];
  const to = customer.length ? customer : bcc;
  if (!to.length) return null;
  if (!mailConfigured()) {
    const error = 'El correo no está configurado en el servidor (variables SMTP_*).';
    await logEvent(db, id, { kind: 'correo', status: 'ERROR', detail: error, userId });
    await notifyInvoice(db, id, 'factura_correo_fallido', { error }, userId ? { id: userId } : null);
    return { error };
  }
  return sendInvoiceMail(invoice, { to, bcc: customer.length ? bcc : [], userId });
}

// Aviso de anulación, solo a quien ya recibió la factura.
export async function notifyVoided(id, userId) {
  const invoice = await getInvoice(id);
  const to = parseRecipients(invoice.buyer_email).filter(isEmail);
  if (!invoice.emailed_at || !to.length || invoice.environment !== 2) return null;
  if (!mailConfigured()) return { error: 'El correo no está configurado en el servidor.' };
  return sendInvoiceMail(invoice, { to, bcc: bccList(await getCompany()), userId });
}
