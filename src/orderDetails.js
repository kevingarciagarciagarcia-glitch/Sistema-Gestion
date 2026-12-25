// Orden de pedido: fecha automática y «Detalles adicionales» (sin acceso a la base).

import { ivaRate } from './einvoice/catalogs.js';

export const DELIVERY_METHODS = [
  { value: 'encomienda', label: 'Encomienda', needsTransport: true },
  { value: 'carga_pesada', label: 'Transporte de carga pesada', needsTransport: true },
  { value: 'interno', label: 'Transporte interno', needsTransport: false }
];

export const TRANSPORT_PAYMENTS = [
  { value: 'flete_al_cobro', label: 'Flete al cobro' },
  { value: 'flete_pagado', label: 'Flete pagado' }
];

const text = (value) => String(value ?? '').trim();
const labelOf = (list, value) => list.find((o) => o.value === value)?.label || '';

export const deliveryMethodLabel = (value) => labelOf(DELIVERY_METHODS, value);
export const transportPaymentLabel = (value) => labelOf(TRANSPORT_PAYMENTS, value);

// Fecha de hoy en Ecuador (YYYY-MM-DD), sin depender de la zona horaria del servidor.
export function todayInEcuador(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Guayaquil', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

// Opciones de sucursal de un cliente: la matriz (dirección de entrega o general) y sus sucursales.
export function branchOptions(person, branches = []) {
  const options = [];
  const main = text(person?.delivery_address) || text(person?.address);
  options.push(main ? `Matriz — ${main}` : 'Matriz');
  if (person?.has_branches) {
    branches.forEach((b, i) => options.push(`Sucursal ${i + 1} — ${text(b.address)}`));
  }
  return options;
}

// Valida los detalles adicionales. transportIds: ids de transportes existentes.
export function parseOrderDetails(body, { transportIds = [] } = {}) {
  const details = {
    general_observation: text(body.general_observation) || null,
    delivery_method: text(body.delivery_method),
    transport_id: null,
    transport_payment: null
  };

  const method = DELIVERY_METHODS.find((m) => m.value === details.delivery_method);
  if (!method) return { error: 'Selecciona la forma de entrega' };

  if (method.needsTransport) {
    const transportId = Number(body.transport_id);
    if (!Number.isInteger(transportId) || !transportIds.includes(transportId)) {
      return { error: `Selecciona el transporte de la lista (forma de entrega: ${method.label})` };
    }
    const payment = text(body.transport_payment);
    if (!TRANSPORT_PAYMENTS.some((p) => p.value === payment)) {
      return { error: 'Selecciona la forma de pago del transporte (Flete al cobro o Flete pagado)' };
    }
    details.transport_id = transportId;
    details.transport_payment = payment;
  }

  return { details };
}

// Total de una línea de producto: cantidad × precio, menos su descuento (%), redondeado a centavos.
export function lineTotal(quantity, unitPrice, discountPct = 0) {
  const gross = (Number(quantity) || 0) * (Number(unitPrice) || 0);
  return Math.round(gross * (1 - (Number(discountPct) || 0) / 100) * 100) / 100;
}

// Número de pedido escrito como se muestra: «OP5», «OP5-1» (pedido e ítem) o «#5» → '5'; si no es así, null.
export function orderNumberFrom(text) {
  return String(text ?? '').trim().match(/^(?:#|op\s*-?)\s*(\d+)(?:-\d+)?$/i)?.[1] ?? null;
}

// Gran total de una orden, con IVA. Como en la factura: la tarifa es la del producto (o la de la
// empresa si no tiene) y el IVA se redondea una vez por tarifa sobre la suma de sus líneas.
export function orderGrandTotal(items, companyRateCode) {
  const bases = new Map();
  for (const item of items) {
    const rate = (ivaRate(item.iva_rate_code) || ivaRate(companyRateCode))?.rate || 0;
    bases.set(rate, (bases.get(rate) || 0) + Math.round((Number(item.line_total) || 0) * 100));
  }
  let cents = 0;
  for (const [rate, base] of bases) cents += base + Math.round((base * rate) / 100);
  return cents / 100;
}
