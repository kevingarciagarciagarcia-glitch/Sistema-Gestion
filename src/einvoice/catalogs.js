// Catálogos del SRI (ficha técnica de comprobantes electrónicos, esquema offline v2.34).

export const ENVIRONMENTS = { 1: 'PRUEBAS', 2: 'PRODUCCIÓN' };

// Tabla 17: tarifas de IVA (codigoPorcentaje). «current» = se puede elegir en una factura nueva.
export const IVA_RATES = [
  { code: '4', rate: 15, label: '15 %', current: true },
  { code: '5', rate: 5, label: '5 %', current: true },
  { code: '0', rate: 0, label: '0 %', current: true },
  { code: '6', rate: 0, label: 'No objeto de IVA', current: true },
  { code: '7', rate: 0, label: 'Exento de IVA', current: true },
  { code: '8', rate: 8, label: '8 % (diferenciado)', current: false },
  { code: '10', rate: 13, label: '13 %', current: false },
  { code: '2', rate: 12, label: '12 %', current: false },
  { code: '3', rate: 14, label: '14 %', current: false }
];
export const ivaRate = (code) => IVA_RATES.find((r) => r.code === String(code)) || null;

// Tarifa de Config. Empresa (número) → código de la Tabla 17; null si el SRI no tiene ese porcentaje.
export function ivaCodeForRate(rate) {
  if (rate === null || rate === undefined || String(rate).trim() === '') return null;
  return IVA_RATES.find((r) => r.rate === Number(rate))?.code ?? null;
}

// Tarifas que ofrece el formulario: las vigentes y la de la empresa, si fuera otra.
export function selectableRates(companyRate) {
  const own = ivaCodeForRate(companyRate);
  return IVA_RATES.filter((r) => r.current || r.code === own);
}

// Tabla 24: formas de pago.
export const PAYMENT_METHODS = [
  { code: '20', label: 'Otros con utilización del sistema financiero' },
  { code: '01', label: 'Sin utilización del sistema financiero' },
  { code: '15', label: 'Compensación de deudas' },
  { code: '16', label: 'Tarjeta de débito' },
  { code: '17', label: 'Dinero electrónico' },
  { code: '18', label: 'Tarjeta prepago' },
  { code: '19', label: 'Tarjeta de crédito' },
  { code: '21', label: 'Endoso de títulos' }
];
export const paymentLabel = (code) => PAYMENT_METHODS.find((m) => m.code === code)?.label || code;

// Tabla 6: tipo de identificación del comprador.
export const BUYER_ID_TYPES = [
  { code: '04', label: 'RUC' },
  { code: '05', label: 'Cédula' },
  { code: '06', label: 'Pasaporte' },
  { code: '08', label: 'Identificación del exterior' },
  { code: '07', label: 'Consumidor final' }
];
export const buyerTypeLabel = (code) => BUYER_ID_TYPES.find((t) => t.code === code)?.label || code;

export const FINAL_CONSUMER = { type: '07', id: '9999999999999', name: 'CONSUMIDOR FINAL' };
// Por encima de este valor (USD 50) hay que identificar al comprador (ficha, 9.10).
export const FINAL_CONSUMER_MAX_CENTS = 5000;

export const RIMPE_LEGENDS = {
  emprendedor: 'CONTRIBUYENTE RÉGIMEN RIMPE',
  negocio_popular: 'CONTRIBUYENTE NEGOCIO POPULAR - RÉGIMEN RIMPE'
};

export const INVOICE_STATUSES = [
  { value: 'borrador', label: 'Borrador', color: '#64748b' },
  { value: 'firmada', label: 'Pendiente de envío', color: '#d97706' },
  { value: 'recibida', label: 'Recibida por el SRI', color: '#0284c7' },
  { value: 'en_proceso', label: 'En proceso en el SRI', color: '#0284c7' },
  { value: 'autorizada', label: 'Autorizada', color: '#16a34a' },
  { value: 'devuelta', label: 'Devuelta', color: '#dc2626' },
  { value: 'no_autorizada', label: 'No autorizada', color: '#dc2626' },
  { value: 'anulada', label: 'Anulada', color: '#475569' }
];
export const statusInfo = (value) => INVOICE_STATUSES.find((s) => s.value === value) || INVOICE_STATUSES[0];
// Firmadas que esperan una respuesta del SRI: las atiende la cola de reintentos.
export const PENDING_STATUSES = ['firmada', 'recibida', 'en_proceso'];
// Se pueden corregir. Una devuelta o no autorizada conserva su número y su clave (ficha, 5.10 y nota 1 de la tabla de errores).
export const EDITABLE_STATUSES = ['borrador', 'devuelta', 'no_autorizada'];
