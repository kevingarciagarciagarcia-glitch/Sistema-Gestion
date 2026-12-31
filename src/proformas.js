// Ventas › Proformas: reglas sin acceso a la base (totales, condiciones, estados, textos de envío).
import { ivaCodeForRate, ivaRate } from './einvoice/catalogs.js';
import { lineRateCode, rateRows, rateTotals, usesSeveralRates } from './services.js';

export const PROFORMA_STATUSES = [
  { value: 'borrador', label: 'Borrador', color: '#64748b' },
  { value: 'enviada', label: 'Enviada', color: '#2563eb' },
  { value: 'aceptada', label: 'Aceptada por el cliente', color: '#16a34a' },
  { value: 'aprobada', label: 'Aprobada', color: '#0d9488' },
  { value: 'rechazada', label: 'Rechazada', color: '#dc2626' },
  { value: 'convertida', label: 'Convertida en pedido', color: '#7c3aed' }
];
export const EXPIRED_STATUS = { value: 'vencida', label: 'Vencida', color: '#d97706' };
// Estados que la persona puede marcar a mano (convertida la pone «Convertir en orden de pedido»).
// «Aprobada» la ponen solo los usuarios aprobadores (Administración › Datos de la empresa) con «Aprobar».
export const MANUAL_STATUSES = ['borrador', 'enviada', 'aceptada', 'rechazada'];
// Estados desde los que se puede aprobar.
export const APPROVABLE_STATUSES = ['borrador', 'enviada', 'aceptada'];

// Solo los usuarios aprobadores elegidos en Administración › Datos de la empresa aprueban una
// proforma (o le quitan la aprobación). approverIds: ids de esos usuarios; userId: quien intenta
// aprobar; today: YYYY-MM-DD.
export const isApprover = (approverIds, userId) => (approverIds || []).some((id) => Number(id) === Number(userId));

export function approvalCheck(proforma, approverIds, userId, today) {
  if (!(approverIds || []).length) return { error: 'No hay usuarios aprobadores de proformas. Elígelos en Administración › Datos de la empresa.' };
  if (!isApprover(approverIds, userId)) return { error: 'Solo los usuarios aprobadores de proformas pueden aprobarla.' };
  if (!APPROVABLE_STATUSES.includes(proforma.status)) {
    const label = PROFORMA_STATUSES.find((s) => s.value === proforma.status)?.label || proforma.status;
    return { error: `No se puede aprobar una proforma en estado «${label}».` };
  }
  if (proforma.valid_until && today && proforma.valid_until < today) {
    return { error: 'La proforma está vencida. Edítala y amplía la validez antes de aprobarla.' };
  }
  return { ok: true };
}

// El cliente acepta y firma desde el enlace que se le envía: si la proforma fue enviada (o sigue
// en borrador), no está vencida y aún no la firmó. También puede firmar una que el personal marcó
// «Aceptada» a mano, para que quede su firma.
export function clientAcceptCheck(proforma, today) {
  if (proforma.client_accepted_at) return { error: 'La proforma ya fue aceptada y firmada.' };
  if (!['borrador', 'enviada', 'aceptada'].includes(proforma.status)) {
    const label = PROFORMA_STATUSES.find((s) => s.value === proforma.status)?.label || proforma.status;
    return { error: `La proforma está «${label}» y ya no se puede aceptar desde aquí.` };
  }
  if (proforma.valid_until && today && proforma.valid_until < today) {
    return { error: 'La proforma está vencida. Pide a tu asesor una proforma actualizada.' };
  }
  return { ok: true };
}

// Datos de la aceptación del cliente: nombre obligatorio, cédula/RUC opcional y la firma dibujada
// (imagen PNG en data URL). Devuelve { name, doc, signature: Buffer } o { error }.
// El formulario llega por urlencoded (límite de 100 KB), así que la firma se guarda pequeña.
export const SIGNATURE_MAX_BYTES = 60 * 1024;
export function parseClientAcceptance(body) {
  const name = String(body?.name ?? '').trim().replace(/\s+/g, ' ');
  const doc = String(body?.doc ?? '').trim().replace(/\s+/g, '');
  if (name.length < 3) return { error: 'Escribe tu nombre completo.' };
  if (name.length > 120) return { error: 'El nombre admite hasta 120 caracteres.' };
  if (doc && !/^[0-9A-Za-z-]{5,20}$/.test(doc)) return { error: 'La cédula o RUC no es válida.' };
  const match = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(String(body?.signature ?? ''));
  if (!match) return { error: 'Dibuja tu firma en el recuadro.' };
  const signature = Buffer.from(match[1], 'base64');
  const isPng = signature.length > 8 && signature.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  if (!isPng) return { error: 'La firma no es válida. Vuelve a dibujarla.' };
  if (signature.length > SIGNATURE_MAX_BYTES) return { error: 'La firma es demasiado grande. Bórrala y vuelve a dibujarla.' };
  return { name, doc: doc || null, signature };
}

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const text = (value) => String(value ?? '').trim();

export function formatProformaCode(prefix, number) {
  const n = String(number);
  return `${prefix ?? 'PF-'}${n.padStart(Math.max(5, n.length), '0')}`;
}

// Fecha YYYY-MM-DD más n días (sin zona horaria).
export function addDays(date, days) {
  const [y, m, d] = String(date).split('-').map(Number);
  const out = new Date(Date.UTC(y, m - 1, d + Number(days || 0)));
  return out.toISOString().slice(0, 10);
}

// Totales: subtotal (cantidad × precio, sin descuento), descuento (suma de los descuentos por
// producto), base imponible (suma de los totales de línea), IVA y total. Cada línea lleva su tarifa
// (iva_rate_code); las que no tienen usan la de la empresa (ivaPct). El IVA se suma por tarifa y se
// redondea como en la factura, así la proforma da el mismo total que la factura.
export function computeTotals(items, ivaPct = 0) {
  const subtotal = round2(items.reduce((sum, it) => sum + round2((Number(it.quantity) || 0) * (Number(it.unit_price) || 0)), 0));
  const taxable = round2(items.reduce((sum, it) => sum + (Number(it.line_total) || 0), 0));
  const discount = round2(Math.max(0, subtotal - taxable));
  const fallback = ivaCodeForRate(ivaPct);
  const iva = fallback
    ? round2(rateTotals(items, fallback).reduce((sum, g) => sum + g.iva, 0))
    : round2(taxable * (Number(ivaPct) || 0) / 100);
  return { subtotal, discount, taxable, iva, total: round2(taxable + iva) };
}

// Descuento en dólares de una línea (para el literal junto a «Desc. %»).
export function lineDiscount(item) {
  return round2(Math.max(0, round2((Number(item.quantity) || 0) * (Number(item.unit_price) || 0)) - (Number(item.line_total) || 0)));
}

// Tarifas que se muestran como en la factura: la de la empresa más 5 % y 0 %.
export function taxRates(ivaPct) {
  return [...new Set([Number(ivaPct) || 0, 5, 0])].sort((a, b) => b - a);
}

// Filas «Subtotal …» e «IVA …». Con las líneas (items), por la tarifa de cada una; sin ellas o con
// una sola tarifa, los importes guardados de la proforma (así las anteriores muestran lo mismo de siempre).
export function taxBreakdown({ taxable = 0, iva = 0, iva_pct: ivaPct = 0, items = null } = {}) {
  const rate = Number(ivaPct) || 0;
  const fallback = ivaCodeForRate(rate);
  if (items && items.length && fallback && usesSeveralRates(items, fallback)) return rateRows(items, fallback);
  const own = items && items.length && fallback ? lineRateCode(items[0].iva_rate_code, fallback) : fallback;
  if (own && own !== fallback) {
    const rows = rateRows(items, fallback);
    return {
      subtotals: rows.subtotals.map((r) => ({ ...r, amount: r.code === own ? round2(taxable) : 0 })),
      taxes: rows.taxes.map((r) => ({ ...r, amount: r.code === own ? round2(iva) : 0 }))
    };
  }
  const rates = taxRates(rate);
  return {
    subtotals: rates.map((r) => ({ rate: r, label: `${r} %`, amount: r === rate ? round2(taxable) : 0 })),
    taxes: rates.filter((r) => r > 0).map((r) => ({ rate: r, label: `${r} %`, amount: r === rate ? round2(iva) : 0 }))
  };
}

// Con varias tarifas en la proforma, cada línea dice cuál lleva (item.rate_label, sale en sus especificaciones).
export function annotateRates(items, ivaPct) {
  const fallback = ivaCodeForRate(ivaPct);
  const several = Boolean(fallback) && usesSeveralRates(items, fallback);
  items.forEach((it) => { it.rate_label = several ? ivaRate(lineRateCode(it.iva_rate_code, fallback))?.label || null : null; });
  return items;
}

// Saldo: lo que queda por pagar después del anticipo.
export function balanceDue(total, advancePct = 0) {
  return round2((Number(total) || 0) * (1 - (Number(advancePct) || 0) / 100));
}

// Estado que se muestra: una proforma sin respuesta pasada su validez se ve «Vencida».
export function displayStatus(proforma, today) {
  if (['borrador', 'enviada'].includes(proforma.status) && proforma.valid_until && proforma.valid_until < today) return EXPIRED_STATUS;
  return PROFORMA_STATUSES.find((s) => s.value === proforma.status) || PROFORMA_STATUSES[0];
}

function numberIn(value, { min, max, integer = false, fallback = null }) {
  if (value === undefined || value === null || String(value).trim() === '') return { value: fallback };
  const n = Number(String(value).replace(',', '.'));
  if (!Number.isFinite(n) || n < min || n > max || (integer && !Number.isInteger(n))) return { error: true };
  return { value: integer ? n : round2(n) };
}

// Condiciones comerciales y datos de contacto del formulario. defaults: datos de la empresa.
export function parseProformaConditions(body, defaults = {}) {
  const fields = {
    validity_days: [body.validity_days, { min: 1, max: 365, integer: true, fallback: defaults.validityDays ?? 15 }, 'La validez debe ser de 1 a 365 días.'],
    delivery_days: [body.delivery_days, { min: 0, max: 365, integer: true }, 'El tiempo de entrega debe ser de 0 a 365 días.'],
    advance_pct: [body.advance_pct, { min: 0, max: 100, fallback: 0 }, 'El anticipo debe estar entre 0 y 100 %.'],
    quantity_tolerance: [body.quantity_tolerance, { min: 0, max: 50, fallback: 0 }, 'La tolerancia de cantidad debe estar entre 0 y 50 %.']
  };
  const out = {};
  for (const [key, [raw, opts, message]] of Object.entries(fields)) {
    const parsed = numberIn(raw, opts);
    if (parsed.error) return { error: message };
    out[key] = parsed.value;
  }
  const email = text(body.contact_email);
  if (email && !/^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(email)) return { error: 'El correo de contacto no es válido.' };
  const phone = text(body.contact_phone);
  if (phone && phone.replace(/\D/g, '').length < 7) return { error: 'El teléfono / WhatsApp de contacto no es válido.' };
  return {
    conditions: {
      ...out,
      payment_terms: text(body.payment_terms) || null,
      warranty: text(body.warranty) || null,
      contact_name: text(body.contact_name) || null,
      contact_email: email || null,
      contact_phone: phone || null
    }
  };
}

// Número para wa.me: solo dígitos con código de país (Ecuador 593 por defecto).
// Si vienen varios teléfonos («099..., 098...») se usa el primero.
export function whatsappNumber(phone, countryCode = '593') {
  const first = String(phone || '').split(/[,;/]+/).map((t) => t.trim()).find(Boolean) || '';
  let digits = first.replace(/\D/g, '');
  if (!digits) return null;
  if (digits.startsWith('00')) digits = digits.slice(2);
  if (digits.startsWith(countryCode)) return digits.length >= countryCode.length + 8 ? digits : null;
  if (digits.startsWith('0')) digits = digits.slice(1);
  if (digits.length < 8 || digits.length > 10) return null;
  return countryCode + digits;
}

const FUELLE_LABELS = { lateral: 'Fuelle lateral', fondo: 'Fuelle de fondo', superior_fondo: 'Fuelle superior y fondo' };
const PRINTING_TYPE_LABELS = { serigrafia: 'Serigrafía', flexografia: 'Flexografía' };
const PRINTING_SIDE_LABELS = { anverso: 'anverso', reverso: 'reverso', anverso_reverso: 'anverso y reverso' };
const TYPE_LABELS = { funda: 'Funda', rollo: 'Rollo', lamina: 'Lámina' };
const isService = (item) => item?.type === 'servicio';
// Descripción libre de la línea y, con varias tarifas, el IVA de la línea (van al final de las especificaciones).
const lineExtras = (item) => [item.custom_description ? String(item.custom_description) : null, item.rate_label ? `IVA ${item.rate_label}` : null].filter(Boolean);
const num = (v) => (v === null || v === undefined || v === '' ? null : Number(v));

const fold = (v) => String(v ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
// Bultos de la línea: cantidad × 1000 / unidades por bulto. Texto con hasta 2 decimales; null si no hay empaque.
export function bundleCount(item) {
  const perBundle = num(item.qty_per_bundle);
  const quantity = num(item.quantity);
  if (!perBundle || perBundle <= 0 || quantity === null || !Number.isFinite(quantity)) return null;
  return ((quantity * 1000) / perBundle).toLocaleString('en-US', { maximumFractionDigits: 2 });
}

const packing = (item) => (num(item.qty_per_bundle)
  ? `Empaque: ${num(item.qty_per_bundle)} por bulto${num(item.qty_per_package) ? `, ${num(item.qty_per_package)} por paquete` : ''}`
  : null);

// «Funda 12 × 14 × 1.6» (o solo el tipo si no hay medidas).
function measureText(item) {
  const measures = [num(item.width), num(item.length), num(item.thickness)];
  if (measures.some((m) => m !== null)) {
    return `${TYPE_LABELS[item.type] || 'Medidas'} ${measures.map((m) => (m === null ? '—' : m)).join(' × ')}`;
  }
  return TYPE_LABELS[item.type] || null;
}

// Productos de la categoría «Impreso Genérico» (o de una subcategoría suya): la proforma
// muestra de ellos solo medidas, la muestra del color y el empaque.
// item.category_path: nombres de la categoría y sus madres.
export function isGenericPrinted(item) {
  return (item?.category_path || []).some((name) => /^impresos? genericos?$/.test(fold(name)));
}

// Título de la línea: «Nombre, Color». El código ya va en su propia columna.
export function itemTitle(item) {
  let name = String(item.product_name || item.product || '').trim();
  const code = String(item.product_code || '').trim();
  if (!item.product_name && code && name.startsWith(code)) name = name.slice(code.length).replace(/^\s*[—–-]\s*/, '');
  const color = String(item.color || '').trim();
  return color ? `${name}, ${color}` : name;
}

// Muestra del color: { hex } si el color está en el catálogo, { mixed: true } para «Surtido»
// y similares, o null si no hay color o no se puede dibujar.
export function colorSwatch(item) {
  if (!item?.color) return null;
  if (item.color_hex && /^#[0-9a-f]{6}$/i.test(item.color_hex)) return { hex: item.color_hex };
  if (/surtid|variad|vario|multi/.test(fold(item.color))) return { mixed: true };
  return null;
}

// Especificaciones de una línea en texto (para el PDF y la vista): medidas, fuelle, color, impresión.
// Para Impreso Genérico: solo medidas (la muestra del color se dibuja a su lado) y empaque;
// si el color no se puede dibujar, va su nombre junto a la medida.
export function itemSpecs(item) {
  if (isService(item)) return [...lineExtras(item), item.observation ? `Obs.: ${item.observation}` : null].filter(Boolean);
  if (isGenericPrinted(item)) {
    const measure = measureText(item);
    const first = colorSwatch(item) ? (measure || 'Color') : [measure, item.color].filter(Boolean).join(' · ');
    return [first, packing(item), ...lineExtras(item)].filter(Boolean);
  }
  const specs = [];
  const measure = measureText(item);
  if (measure) specs.push(measure);
  if (item.has_fuelle && item.fuelle_type) {
    const m1 = num(item.fuelle_measure_1);
    const m2 = num(item.fuelle_measure_2);
    specs.push(item.fuelle_type === 'superior_fondo'
      ? `${FUELLE_LABELS.superior_fondo}: ${m1 ?? '—'} / ${m2 ?? '—'}`
      : `${FUELLE_LABELS[item.fuelle_type]}: ${m1 ?? '—'}`);
  }
  if (item.has_printing) {
    const bits = [PRINTING_TYPE_LABELS[item.printing_type], item.printing_side ? `a ${PRINTING_SIDE_LABELS[item.printing_side]}` : null]
      .filter(Boolean).join(' ');
    const colors = item.printing_colors_text || (item.printing_colors ? `${item.printing_colors} color(es)` : null);
    specs.push(['Impresión', bits, colors ? `(${colors})` : null].filter(Boolean).join(' '));
  }
  if (packing(item)) specs.push(packing(item));
  specs.push(...lineExtras(item));
  if (item.observation) specs.push(`Obs.: ${item.observation}`);
  return specs;
}

// Mensaje para WhatsApp o el cuerpo del correo.
export function shareMessage(proforma, { companyName = '', link = '', money = (n) => `$${Number(n).toFixed(2)}` } = {}) {
  const greeting = proforma.contact_name ? `Estimado/a ${proforma.contact_name}` : `Estimado cliente ${proforma.client}`;
  const lines = [
    `${greeting}:`,
    '',
    `Le enviamos la proforma ${proforma.code}${companyName ? ` de ${companyName}` : ''} por un total de ${money(proforma.total)}, válida hasta el ${String(proforma.valid_until || '').split('-').reverse().join('/')}.`
  ];
  if (link) lines.push('', `Puede descargarla aquí: ${link}`);
  lines.push('', 'Quedamos atentos a sus comentarios.');
  return lines.join('\n');
}
