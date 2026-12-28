// Orden de pedido: fecha automática y «Detalles adicionales» (sin acceso a la base).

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

// Fecha YYYY-MM-DD más n días hábiles (lunes a viernes). Si cae en fin de semana con n = 0, pasa al lunes.
// La usa la fecha de entrega de la orden que viene de una proforma («Entrega: N días hábiles»).
export function addBusinessDays(date, days) {
  const [y, m, d] = String(date || '').split('-').map(Number);
  const n = Number(days);
  if (!y || !m || !d || !Number.isInteger(n) || n < 0) return null;
  const current = new Date(Date.UTC(y, m - 1, d));
  const isWeekend = () => current.getUTCDay() === 0 || current.getUTCDay() === 6;
  if (n === 0) while (isWeekend()) current.setUTCDate(current.getUTCDate() + 1);
  for (let left = n; left > 0;) {
    current.setUTCDate(current.getUTCDate() + 1);
    if (!isWeekend()) left -= 1;
  }
  return current.toISOString().slice(0, 10);
}
