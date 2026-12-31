// Lee y valida el formulario de la factura. Función pura, sin base de datos.
import { BUYER_ID_TYPES, FINAL_CONSUMER, PAYMENT_METHODS, ivaRate } from './catalogs.js';
import { checkBuyerId } from './identification.js';
import { computeInvoice, toScaled } from './totals.js';
import { cleanText } from './xmlBuilder.js';
import { invoiceDetails } from '../services.js';

export const MAX_ITEMS = 80;
export const MAX_INFO = 8; // el SRI admite 15; el resto queda para los datos que agrega el sistema
const MAX_TOTAL_CENTS = 99999999999;

const rows = (value) => (value && typeof value === 'object' ? Object.values(value).filter((r) => r && typeof r === 'object') : []);
const positiveInt = (value) => (/^\d{1,9}$/.test(String(value ?? '')) && Number(value) > 0 ? Number(value) : null);
const text = (value, max) => cleanText(typeof value === 'string' ? value : '', max);

function parseDetails(value) {
  try {
    const list = JSON.parse(typeof value === 'string' && value ? value : '[]');
    return (Array.isArray(list) ? list : [])
      .map((d) => ({ name: text(d?.name), value: text(d?.value) }))
      .filter((d) => d.name && d.value).slice(0, 3);
  } catch {
    return [];
  }
}

// Devuelve { error } o { header, items, payments, info, totals, warning } con importes en centavos.
export function parseInvoiceForm(body) {
  const header = {
    emission_point_id: positiveInt(body.emission_point_id),
    sales_order_id: positiveInt(body.sales_order_id),
    dispatch_id: positiveInt(body.dispatch_id),
    client_id: positiveInt(body.client_id),
    buyer_id_type: text(body.buyer_id_type, 2),
    buyer_id: text(body.buyer_id, 20).replace(/\s/g, ''),
    buyer_name: text(body.buyer_name),
    buyer_address: text(body.buyer_address) || null,
    buyer_email: text(body.buyer_email) || null,
    buyer_phone: text(body.buyer_phone, 50) || null,
    remission_guide: text(body.remission_guide, 17) || null,
    seller_id: positiveInt(body.seller_id)
  };
  if (!header.emission_point_id) return { error: 'Elige el punto de emisión.' };
  if (!BUYER_ID_TYPES.some((t) => t.code === header.buyer_id_type)) return { error: 'Elige el tipo de identificación del cliente.' };
  if (header.buyer_id_type === FINAL_CONSUMER.type) {
    header.buyer_id = FINAL_CONSUMER.id;
    header.buyer_name = FINAL_CONSUMER.name;
  }
  if (!header.buyer_name) return { error: 'Escribe la razón social o el nombre del cliente.' };
  const check = checkBuyerId(header.buyer_id_type, header.buyer_id);
  if (check.error) return { error: check.error };
  const emails = header.buyer_email ? header.buyer_email.split(/[,;\s]+/).filter(Boolean) : [];
  const badEmail = emails.find((e) => !/^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(e));
  if (badEmail) return { error: `El correo «${badEmail}» no es válido.` };
  header.buyer_email = emails.join(', ') || null;
  if (header.remission_guide && !/^\d{3}-\d{3}-\d{9}$/.test(header.remission_guide)) {
    return { error: 'La guía de remisión debe tener el formato 001-001-000000001.' };
  }

  const items = [];
  for (const row of rows(body.items)) {
    const item = {
      sales_order_item_id: positiveInt(row.sales_order_item_id),
      product_id: positiveInt(row.product_id),
      service_id: positiveInt(row.service_id),
      main_code: text(row.main_code, 25),
      aux_code: text(row.aux_code, 25) || null,
      description: text(row.description),
      quantity: text(row.quantity),
      unit_price: text(row.unit_price),
      discount_pct: text(row.discount_pct).replace(',', '.') || '0',
      rate_code: text(row.rate_code, 4),
      // Descripción libre: primer detalle adicional; los demás detalles se juntan en dos (el SRI admite tres).
      details: invoiceDetails(parseDetails(row.details), text(row.custom_description))
    };
    // Un servicio no apunta a un producto.
    if (item.service_id) item.product_id = null;
    if (!item.description && !item.main_code && !item.quantity && !item.unit_price) continue;
    const n = items.length + 1;
    if (!item.main_code) return { error: `Línea ${n}: escribe el código del producto.` };
    if (!item.description) return { error: `Línea ${n}: escribe la descripción.` };
    if (!toScaled(item.quantity)) return { error: `Línea ${n}: la cantidad debe ser mayor que cero.` };
    if (toScaled(item.unit_price) === null) return { error: `Línea ${n}: el precio unitario no es válido.` };
    const discount = toScaled(item.discount_pct, 4);
    if (discount === null || discount > 1000000n) return { error: `Línea ${n}: el descuento debe estar entre 0 y 100 %.` };
    if (!ivaRate(item.rate_code)) return { error: `Línea ${n}: elige la tarifa de IVA.` };
    items.push(item);
  }
  if (!items.length) return { error: 'Agrega al menos un producto.' };
  if (items.length > MAX_ITEMS) return { error: `Una factura admite hasta ${MAX_ITEMS} líneas; pasa el resto a otra factura.` };

  const totals = computeInvoice(items);
  if (totals.total <= 0) return { error: 'El total de la factura debe ser mayor que cero.' };
  if (totals.total > MAX_TOTAL_CENTS) return { error: 'El total de la factura es demasiado grande.' };

  const payments = [];
  const paymentRows = rows(body.payments);
  for (const row of paymentRows) {
    const method = text(row.method, 2);
    if (!PAYMENT_METHODS.some((m) => m.code === method)) return { error: 'Elige una forma de pago válida.' };
    // Con una sola forma de pago, su valor es el total de la factura.
    const scaled = paymentRows.length === 1 ? BigInt(totals.total) : toScaled(row.amount, 2);
    if (!scaled) return { error: 'Escribe el valor de cada forma de pago.' };
    const term = text(row.term);
    if (term && !/^\d{1,4}$/.test(term)) return { error: 'El plazo de pago debe ser un número de días.' };
    payments.push({ method, amount: Number(scaled), term: Number(term) || null, time_unit: Number(term) ? 'dias' : null });
  }
  if (!payments.length) return { error: 'Agrega la forma de pago.' };
  const paid = payments.reduce((sum, p) => sum + p.amount, 0);
  if (paid !== totals.total) {
    return { error: `Las formas de pago suman $${(paid / 100).toFixed(2)} y el total es $${(totals.total / 100).toFixed(2)}.` };
  }

  const info = rows(body.info).map((r) => ({ name: text(r.name), value: text(r.value) })).filter((r) => r.name && r.value);
  if (info.length > MAX_INFO) return { error: `La información adicional admite hasta ${MAX_INFO} campos.` };

  return { header, items, payments, info, totals, warning: check.warning || null };
}
