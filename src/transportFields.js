import { WEEKDAYS } from './personFields.js';

// Transportes (módulo Personas): validación del formulario (sin acceso a la base).

export const MAX_RATES = 20;
export const MAX_DESTINATIONS = 50;
export const MAX_DEPARTURE_TIMES = 12;

const text = (value) => String(value ?? '').trim();
const list = (value) => {
  if (Array.isArray(value)) return value;
  if (value && typeof value === 'object') return Object.values(value);
  return value === undefined || value === null || value === '' ? [] : [value];
};
const isTime = (value) => /^([01]\d|2[0-3]):[0-5]\d$/.test(value);

export function isLocationUrl(value) {
  try {
    const url = new URL(value);
    return (url.protocol === 'https:' || url.protocol === 'http:') && url.hostname.includes('.');
  } catch {
    return false;
  }
}

export function formatTransportCode(id) {
  return `TR-${String(id).padStart(5, '0')}`;
}

// Días guardados ("lun,mar") → «Lunes, Martes» o «Todos los días».
export function describeDays(csv) {
  const keys = String(csv || '').split(',').filter(Boolean);
  if (keys.length === WEEKDAYS.length) return 'Todos los días';
  return WEEKDAYS.filter((w) => keys.includes(w.key)).map((w) => w.label).join(', ');
}

// Valida y normaliza el formulario. Devuelve { transport, destinations, rates } o { error }.
export function parseTransportForm(body) {
  const transport = {
    id_number: text(body.id_number) || null,
    name: text(body.name),
    contact_name: text(body.contact_name),
    contact_phone: text(body.contact_phone),
    location_url: text(body.location_url),
    service_from: text(body.service_from),
    service_to: text(body.service_to),
    departure_days: '',
    reception_from: text(body.reception_from),
    reception_to: text(body.reception_to),
    departure_times: '',
    insured: body.insured === '1' || body.insured === 'on' ? 1 : 0
  };

  if (transport.id_number && !/^[0-9A-Za-z-]{5,20}$/.test(transport.id_number)) {
    return { error: 'El RUC o cédula solo puede tener números (y letras o guiones si es extranjero), de 5 a 20 caracteres' };
  }
  if (!transport.name) return { error: 'El nombre del transporte es obligatorio' };
  if (!transport.contact_name) return { error: 'El nombre de contacto es obligatorio' };
  if (!transport.contact_phone) return { error: 'El teléfono de contacto es obligatorio' };
  if (!transport.location_url) return { error: 'La dirección (enlace de la ubicación) es obligatoria' };
  if (!isLocationUrl(transport.location_url)) {
    return { error: 'La dirección debe ser un enlace que empiece con https:// (por ejemplo, el enlace de Google Maps de la ubicación)' };
  }
  if (!isTime(transport.service_from) || !isTime(transport.service_to)) return { error: 'Horario de atención: indica la hora desde y hasta' };
  if (transport.service_from >= transport.service_to) return { error: 'Horario de atención: la hora «desde» debe ser anterior a la hora «hasta»' };

  const days = list(body.departure_days).map(text);
  transport.departure_days = WEEKDAYS.map((w) => w.key).filter((key) => days.includes(key)).join(',');
  if (!transport.departure_days) return { error: 'Frecuencia de salidas: selecciona al menos un día' };
  if (!isTime(transport.reception_from) || !isTime(transport.reception_to)) return { error: 'Frecuencia de salidas: indica las horas de recepción desde y hasta' };
  if (transport.reception_from >= transport.reception_to) return { error: 'Frecuencia de salidas: la hora de recepción «desde» debe ser anterior a la hora «hasta»' };

  const times = [...new Set(list(body.departure_times).map(text).filter(Boolean))];
  if (times.length === 0) return { error: 'Frecuencia de salidas: indica al menos una hora de salida' };
  if (times.length > MAX_DEPARTURE_TIMES) return { error: `Frecuencia de salidas: máximo ${MAX_DEPARTURE_TIMES} horas de salida` };
  if (times.some((t) => !isTime(t))) return { error: 'Frecuencia de salidas: las horas de salida deben tener el formato HH:MM' };
  transport.departure_times = times.sort().join(',');

  const destinations = [];
  for (const raw of list(body.destinations).map(text).filter(Boolean)) {
    if (!destinations.some((d) => d.toLowerCase() === raw.toLowerCase())) destinations.push(raw);
  }
  if (destinations.length === 0) return { error: 'Destinos: agrega al menos un destino (ruta)' };
  if (destinations.length > MAX_DESTINATIONS) return { error: `Destinos: máximo ${MAX_DESTINATIONS}` };

  const rateCount = Number(body.rate_count);
  if (!Number.isInteger(rateCount) || rateCount < 1 || rateCount > MAX_RATES) {
    return { error: `Precios: la cantidad de tipos de cobro debe estar entre 1 y ${MAX_RATES}` };
  }
  const rawRates = list(body.rates).slice(0, rateCount);
  if (rawRates.length !== rateCount) return { error: 'Precios: completa la unidad de medida y el valor de cada tipo de cobro' };
  const rates = [];
  for (let i = 0; i < rawRates.length; i += 1) {
    const unit = text(rawRates[i]?.unit);
    const priceText = text(rawRates[i]?.price).replace(',', '.');
    const price = Number(priceText);
    if (!unit) return { error: `Precios: la unidad de medida del cobro ${i + 1} es obligatoria` };
    if (!priceText || !Number.isFinite(price) || price <= 0) return { error: `Precios: el valor del cobro ${i + 1} debe ser mayor que 0` };
    if (rates.some((r) => r.unit.toLowerCase() === unit.toLowerCase())) return { error: `Precios: la unidad «${unit}» está repetida` };
    rates.push({ unit, price: Math.round(price * 100) / 100 });
  }

  return { transport, destinations, rates };
}
