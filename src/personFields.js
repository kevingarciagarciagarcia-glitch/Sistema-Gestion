import { CITIES_BY_PROVINCE } from './ecuadorCities.js';

export const PERSON_TYPES = ['natural', 'juridico', 'sin_ruc', 'extranjero'];
export const PERSON_TYPE_LABELS = { natural: 'Natural', juridico: 'Jurídico', sin_ruc: 'Sin RUC/CI', extranjero: 'Extranjero' };

export const CLIENT_CATEGORIES = [
  'Mayorista', 'Industrial', 'Distribuidor 1', 'Distribuidor 2', 'Distribuidor 3',
  'Serigrafía', 'Intermediario', 'Emprendedor', 'Supermercados', 'Otros'
];

export const WEEKDAYS = [
  { key: 'lun', label: 'Lunes' }, { key: 'mar', label: 'Martes' }, { key: 'mie', label: 'Miércoles' },
  { key: 'jue', label: 'Jueves' }, { key: 'vie', label: 'Viernes' }, { key: 'sab', label: 'Sábado' },
  { key: 'dom', label: 'Domingo' }
];

export const MAX_BRANCHES = 30;
export const MAX_EMAILS = 10;
export const MAX_PHONES = 10;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Una persona puede tener varios correos: llegan como lista (varios campos del
// formulario) o como texto separado por coma, punto y coma o espacios. Se
// guardan juntos en la columna email, separados por «, ».
export function splitEmails(value) {
  const parts = (Array.isArray(value) ? value : [value])
    .flatMap((v) => String(v ?? '').split(/[,;\s]+/))
    .map((v) => v.trim())
    .filter(Boolean);
  const seen = new Set();
  return parts.filter((email) => {
    const key = email.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// Devuelve { emails } o { error } con el primer correo inválido.
export function validateEmails(value) {
  const emails = splitEmails(value);
  if (emails.length === 0) return { error: 'El correo es obligatorio' };
  if (emails.length > MAX_EMAILS) return { error: `Puedes registrar hasta ${MAX_EMAILS} correos` };
  const invalid = emails.find((email) => !EMAIL_RE.test(email));
  if (invalid) return { error: `El correo «${invalid}» no es válido` };
  return { emails };
}

// Una persona puede tener varios teléfonos: llegan como lista (varios campos del
// formulario) o como texto separado por coma, punto y coma o «/». Los espacios no
// separan porque un número puede escribirse «099 123 4567». Se guardan juntos en la
// columna phone, separados por «, »; el primero es el principal.
export function splitPhones(value) {
  const parts = (Array.isArray(value) ? value : [value])
    .flatMap((v) => String(v ?? '').split(/[,;/]+/))
    .map((v) => v.trim().replace(/\s+/g, ' '))
    .filter(Boolean);
  const seen = new Set();
  return parts.filter((phone) => {
    const key = phone.replace(/\D/g, '') || phone;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// Primer teléfono de los guardados (para WhatsApp o el contacto de una orden).
export function firstPhone(value) {
  return splitPhones(value)[0] || '';
}

const text = (value) => String(value ?? '').trim();
const list = (value) => (Array.isArray(value) ? value : (value ? [value] : []));
const isTime = (value) => /^([01]\d|2[0-3]):[0-5]\d$/.test(value);

// Valida y normaliza los datos del formulario de Personas.
// `isClient` indica si la persona tiene el rol Cliente: solo entonces se exigen
// los datos comerciales y de entrega. `sellerIds` son los vendedores válidos.
export function parsePersonForm(body, { isClient, sellerIds = [] }) {
  const type = text(body.type);
  const name = text(body.name);
  const general = {
    type,
    ruc: null,
    cedula: null,
    passport: null,
    name,
    // Si no se escribe, el nombre comercial es el mismo nombre.
    commercial_name: text(body.commercial_name) || name,
    phone: splitPhones(body.phones ?? body.phone).join(', '),
    email: '',
    province: text(body.province),
    city: text(body.city),
    address: text(body.address)
  };

  if (!PERSON_TYPES.includes(type)) return { error: 'Selecciona un tipo de persona válido' };
  if (type === 'natural') general.cedula = text(body.cedula);
  if (type === 'juridico') general.ruc = text(body.ruc);
  if (type === 'extranjero') general.passport = text(body.passport);

  if (type === 'natural' && !general.cedula) return { error: 'La cédula es obligatoria para una persona natural' };
  if (type === 'juridico' && !general.ruc) return { error: 'El RUC es obligatorio para una persona jurídica' };
  if (type === 'extranjero' && !general.passport) return { error: 'El pasaporte o identificación es obligatorio para un extranjero' };
  if (!name) return { error: 'El nombre es obligatorio' };
  if (!general.phone) return { error: 'El teléfono es obligatorio' };
  if (splitPhones(general.phone).length > MAX_PHONES) return { error: `Puedes registrar hasta ${MAX_PHONES} teléfonos` };
  const emailCheck = validateEmails(body.emails ?? body.email);
  if (emailCheck.error) return { error: emailCheck.error };
  general.email = emailCheck.emails.join(', ');
  if (!CITIES_BY_PROVINCE[general.province]) return { error: 'Selecciona la provincia' };
  if (!CITIES_BY_PROVINCE[general.province].includes(general.city)) return { error: 'Selecciona una ciudad de la provincia elegida' };
  if (!general.address) return { error: 'La dirección matriz es obligatoria' };

  if (!isClient) return { general, client: null, branches: null };

  const paymentDays = text(body.payment_days) === '' ? 0 : Number(body.payment_days);
  const creditAmount = text(body.credit_amount) === '' ? 0 : Number(body.credit_amount);
  const cutoffDay = Number(body.invoice_cutoff_day);
  const sellerId = Number(body.seller_id);
  const deliveryDays = list(body.delivery_days).filter((day) => WEEKDAYS.some((w) => w.key === day));
  const client = {
    payment_days: paymentDays,
    credit_amount: creditAmount,
    client_category: text(body.client_category),
    seller_id: sellerId,
    invoice_cutoff_day: cutoffDay,
    delivery_contact: text(body.delivery_contact),
    delivery_phone: text(body.delivery_phone),
    delivery_days: WEEKDAYS.map((w) => w.key).filter((key) => deliveryDays.includes(key)).join(','),
    delivery_time_from: text(body.delivery_time_from),
    delivery_time_to: text(body.delivery_time_to),
    delivery_address: text(body.delivery_address),
    has_branches: body.has_branches === '1' || body.has_branches === 'on' ? 1 : 0
  };

  if (!Number.isInteger(paymentDays) || paymentDays < 0) return { error: 'Días plazo debe ser un número entero igual o mayor que 0' };
  if (!Number.isFinite(creditAmount) || creditAmount < 0) return { error: 'El monto de crédito debe ser un valor igual o mayor que 0' };
  if (!CLIENT_CATEGORIES.includes(client.client_category)) return { error: 'Selecciona la categoría de cliente' };
  if (!sellerIds.includes(sellerId)) return { error: 'Selecciona el vendedor' };
  if (!Number.isInteger(cutoffDay) || cutoffDay < 1 || cutoffDay > 31) return { error: 'La fecha límite de factura debe ser un día del mes entre 1 y 31' };
  if (!client.delivery_contact) return { error: 'Detalles de entrega: el contacto es obligatorio' };
  if (!client.delivery_phone) return { error: 'Detalles de entrega: el teléfono es obligatorio' };
  if (!client.delivery_days) return { error: 'Detalles de entrega: selecciona al menos un día de entrega' };
  if (!isTime(client.delivery_time_from) || !isTime(client.delivery_time_to)) return { error: 'Detalles de entrega: indica la hora de entrega desde y hasta' };
  if (client.delivery_time_from >= client.delivery_time_to) return { error: 'Detalles de entrega: la hora «desde» debe ser anterior a la hora «hasta»' };
  if (!client.delivery_address) return { error: 'Detalles de entrega: la dirección de entrega principal es obligatoria' };

  let branches = [];
  if (client.has_branches) {
    const count = Number(body.branch_count);
    if (!Number.isInteger(count) || count < 1 || count > MAX_BRANCHES) {
      return { error: `Sucursales: la cantidad debe estar entre 1 y ${MAX_BRANCHES}` };
    }
    const raw = body.branches ? Object.values(body.branches) : [];
    branches = raw.slice(0, count).map((branch) => ({
      address: text(branch?.address),
      manager_name: text(branch?.manager_name),
      manager_phone: text(branch?.manager_phone)
    }));
    if (branches.length !== count) return { error: 'Sucursales: completa los datos de cada sucursal' };
    for (let i = 0; i < branches.length; i += 1) {
      const branch = branches[i];
      if (!branch.address || !branch.manager_name || !branch.manager_phone) {
        return { error: `Sucursal ${i + 1}: la dirección, el nombre del encargado y su teléfono son obligatorios` };
      }
    }
  }

  return { general, client, branches };
}
