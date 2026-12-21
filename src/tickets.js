// Tickets y valoración: reglas sin acceso a la base (catálogos, validaciones, estados,
// código TK-0001, módulo y ventana a partir de una URL, periodos de la valoración por módulo).
// Las consultas están en ticketsStore.js y ratingsStore.js.
import { MODULES } from './permissions.js';

// ---------------------------------------------------------------- Catálogos

export const KINDS = [
  { key: 'requerimiento', label: 'Requerimiento', icon: '✨', hint: 'Algo que el sistema no hace y debería hacer.' },
  { key: 'observacion', label: 'Observación', icon: '💡', hint: 'Funciona, pero se puede ajustar o mejorar (uso, textos, orden, velocidad).' },
  { key: 'error', label: 'Error', icon: '🐞', hint: 'Algo que no funciona como debería.' }
];

export const STATUSES = [
  { key: 'nuevo', label: 'Nuevo', color: '#64748b' },
  { key: 'revision', label: 'En revisión', color: '#d97706' },
  { key: 'planificado', label: 'Planificado', color: '#2563eb' },
  { key: 'desarrollo', label: 'En desarrollo', color: '#7c3aed' },
  { key: 'resuelto', label: 'Resuelto', color: '#16a34a' },
  { key: 'cerrado', label: 'Cerrado', color: '#166534' },
  { key: 'rechazado', label: 'Rechazado', color: '#dc2626' },
  { key: 'duplicado', label: 'Duplicado', color: '#94a3b8' }
];

// «Abiertos»: todo menos Cerrado, Rechazado y Duplicado.
export const FINAL_STATUSES = ['cerrado', 'rechazado', 'duplicado'];
export const OPEN_STATUSES = STATUSES.map((s) => s.key).filter((k) => !FINAL_STATUSES.includes(k));

export const IMPACTS = [
  { key: 'molesta', label: 'Me molesta', priority: 'baja' },
  { key: 'retrasa', label: 'Me retrasa', priority: 'media' },
  { key: 'impide', label: 'Me impide trabajar', priority: 'alta' }
];

export const PRIORITIES = [
  { key: 'baja', label: 'Baja', color: '#64748b', rank: 1 },
  { key: 'media', label: 'Media', color: '#2563eb', rank: 2 },
  { key: 'alta', label: 'Alta', color: '#ea580c', rank: 3 },
  { key: 'critica', label: 'Crítica', color: '#dc2626', rank: 4 }
];

export const ORDERS = [
  { key: 'votos', label: 'Más votados' },
  { key: 'recientes', label: 'Recientes' },
  { key: 'prioridad', label: 'Prioridad' },
  { key: 'fecha', label: 'Fecha objetivo' }
];

export const GENERAL_MODULE = { key: 'general', label: 'General / Todo el sistema', icon: '🧩', windows: [] };

export const TITLE_MIN = 5;
export const TITLE_MAX = 120;
export const DESCRIPTION_MAX = 5000;
export const COMMENT_MAX = 5000;
export const REASON_MAX = 1000;
export const RATING_COMMENT_MAX = 1000;
export const MAX_ATTACHMENTS = 3;

const byKey = (list) => new Map(list.map((x) => [x.key, x]));
const KIND_BY_KEY = byKey(KINDS);
const STATUS_BY_KEY = byKey(STATUSES);
const IMPACT_BY_KEY = byKey(IMPACTS);
const PRIORITY_BY_KEY = byKey(PRIORITIES);

export const kindOf = (key) => KIND_BY_KEY.get(key) || null;
export const statusOf = (key) => STATUS_BY_KEY.get(key) || null;
export const impactOf = (key) => IMPACT_BY_KEY.get(key) || null;
export const priorityOf = (key) => PRIORITY_BY_KEY.get(key) || null;

// Módulos que se pueden elegir en un ticket: los del sistema y «General».
export function ticketModules() {
  return [...MODULES.map((m) => ({ key: m.key, label: m.label, icon: m.icon, windows: m.windows.map((w) => ({ key: w.key, label: w.label })) })), GENERAL_MODULE];
}

export function moduleOf(key) {
  return ticketModules().find((m) => m.key === key) || null;
}

export function windowOf(moduleKey, windowKey) {
  return moduleOf(moduleKey)?.windows.find((w) => w.key === windowKey) || null;
}

// Prioridad que se propone al crear, según el impacto que marcó quien reporta.
export function suggestedPriority(impact) {
  return impactOf(impact)?.priority || 'media';
}

// ---------------------------------------------------------------- Código TK-0001

export function ticketCode(id) {
  return `TK-${String(id).padStart(4, '0')}`;
}

// «TK-0015», «tk-15» o «15» → 15. Cualquier otra cosa → null.
export function parseTicketCode(value) {
  const m = /^(?:TK-)?(\d{1,9})$/i.exec(String(value ?? '').trim());
  if (!m) return null;
  const id = Number(m[1]);
  return id > 0 ? id : null;
}

// ---------------------------------------------------------------- Validaciones

const clean = (value) => String(value ?? '').replace(/\r\n?/g, '\n').trim();
const oneLine = (value) => clean(value).replace(/\s+/g, ' ');

// Datos del formulario de ticket. Devuelve { value, errors } (errors: { campo: mensaje }).
export function validateTicket(input = {}) {
  const errors = {};
  const value = {
    kind: String(input.kind ?? ''),
    title: oneLine(input.title),
    description: clean(input.description),
    module_key: String(input.module_key ?? ''),
    window_key: String(input.window_key ?? '').trim() || null,
    impact: String(input.impact ?? ''),
    source_url: cleanSourceUrl(input.source_url)
  };
  if (!kindOf(value.kind)) errors.kind = 'Elige el tipo: Requerimiento, Observación o Error.';
  if (value.title.length < TITLE_MIN || value.title.length > TITLE_MAX) {
    errors.title = `El título debe tener entre ${TITLE_MIN} y ${TITLE_MAX} caracteres.`;
  }
  if (!value.description) errors.description = 'Escribe la descripción.';
  else if (value.description.length > DESCRIPTION_MAX) errors.description = `La descripción admite hasta ${DESCRIPTION_MAX} caracteres.`;
  const mod = moduleOf(value.module_key);
  if (!mod) errors.module_key = 'Elige el módulo.';
  if (value.window_key && (!mod || !windowOf(value.module_key, value.window_key))) {
    errors.window_key = 'La ventana no pertenece al módulo elegido.';
  }
  if (!impactOf(value.impact)) errors.impact = 'Marca el impacto.';
  return { value, errors };
}

// Título y descripción al editar un ticket en estado Nuevo.
export function validateTicketEdit(input = {}) {
  const { value, errors } = validateTicket({ ...input, kind: 'error', module_key: 'general', impact: 'molesta', window_key: '' });
  const only = {};
  if (errors.title) only.title = errors.title;
  if (errors.description) only.description = errors.description;
  return { value: { title: value.title, description: value.description }, errors: only };
}

export function validateComment(body) {
  const text = clean(body);
  if (!text) return { error: 'Escribe el comentario.' };
  if (text.length > COMMENT_MAX) return { error: `El comentario admite hasta ${COMMENT_MAX} caracteres.` };
  return { body: text };
}

// Página desde donde se reportó: solo rutas internas («/pedidos/31/editar»), sin dominio.
export function cleanSourceUrl(value) {
  const text = String(value ?? '').trim();
  if (!text.startsWith('/') || text.startsWith('//') || text.length > 500 || /[\s<>"]/.test(text)) return null;
  return text;
}

// Valoración de 1 a 5. La observación es obligatoria con 1 o 2 estrellas.
export function validateRating(score, comment, { max = RATING_COMMENT_MAX } = {}) {
  const text = clean(comment);
  const n = Number(String(score ?? '').trim());
  if (!Number.isInteger(n) || n < 1 || n > 5 || String(score ?? '').trim() === '') return { error: 'Elige de 1 a 5 estrellas.' };
  if (n <= 2 && !text) return { error: 'Con 1 o 2 estrellas, cuéntanos en la observación qué no quedó bien.' };
  if (text.length > max) return { error: `La observación admite hasta ${max} caracteres.` };
  return { score: n, comment: text || null };
}

// ---------------------------------------------------------------- Estados

// Cambios de estado que puede hacer un gestor. A Cerrado solo se llega valorando (o, con el
// autor inactivo, con «Cerrar sin valoración»); desde Cerrado solo se reabre si la nota fue 1 o 2.
const TRANSITIONS = {
  nuevo: ['revision', 'planificado', 'desarrollo', 'rechazado', 'duplicado'],
  revision: ['nuevo', 'planificado', 'desarrollo', 'resuelto', 'rechazado', 'duplicado'],
  planificado: ['revision', 'desarrollo', 'resuelto', 'rechazado', 'duplicado'],
  desarrollo: ['revision', 'planificado', 'resuelto', 'rechazado'],
  resuelto: ['revision', 'desarrollo'],
  cerrado: ['revision'],
  rechazado: ['revision'],
  duplicado: ['revision']
};

export function allowedTransitions(from) {
  return TRANSITIONS[from] || [];
}

// Comprueba un cambio de estado del gestor. ticket: { id, status, rating_score, closed_without_rating }.
// Devuelve un mensaje de error o null.
export function checkStatusChange(ticket, to, { reason = '', duplicateOfId = null } = {}) {
  const from = ticket.status;
  if (!statusOf(to)) return 'Estado desconocido.';
  if (to === from) return null;
  if (to === 'cerrado') return 'Un ticket solo se cierra cuando quien lo creó lo valora.';
  if (!allowedTransitions(from).includes(to)) {
    return `No se puede pasar de «${statusOf(from)?.label || from}» a «${statusOf(to).label}».`;
  }
  if (from === 'cerrado' && !(ticket.rating_score && ticket.rating_score <= 2)) {
    return 'Solo se reabre un ticket cerrado si su valoración fue de 1 o 2 estrellas.';
  }
  if (to === 'rechazado' && !clean(reason)) return 'Para rechazar un ticket escribe el motivo.';
  if (clean(reason).length > REASON_MAX) return `El motivo admite hasta ${REASON_MAX} caracteres.`;
  if (to === 'duplicado') {
    if (!duplicateOfId) return 'Indica el ticket original (por ejemplo, TK-0012).';
    if (Number(duplicateOfId) === Number(ticket.id)) return 'Un ticket no puede ser duplicado de sí mismo.';
  }
  return null;
}

// Cerrar sin valoración: solo un ticket Resuelto cuyo autor está inactivo, con motivo.
export function checkCloseWithoutRating(ticket, { authorActive, reason }) {
  if (ticket.status !== 'resuelto') return 'Solo se cierra sin valoración un ticket Resuelto.';
  if (authorActive) return 'Quien creó el ticket está activo: debe valorarlo para cerrarlo.';
  if (!clean(reason)) return 'Escribe el motivo del cierre sin valoración.';
  if (clean(reason).length > REASON_MAX) return `El motivo admite hasta ${REASON_MAX} caracteres.`;
  return null;
}

// Valorar un ticket: solo quien lo creó, solo en Resuelto y una sola vez.
export function checkCanRate(ticket, userId) {
  if (!ticket.created_by || Number(ticket.created_by) !== Number(userId)) return 'Solo quien creó el ticket puede valorarlo.';
  if (ticket.rating_score) return 'Este ticket ya fue valorado.';
  if (ticket.status !== 'resuelto') return 'Solo se valora un ticket Resuelto.';
  return null;
}

// Fecha objetivo: AAAA-MM-DD válida o vacía.
export function parseDueDate(value) {
  const text = String(value ?? '').trim();
  if (!text) return { date: null };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text) || Number.isNaN(Date.parse(`${text}T12:00:00Z`))) return { error: 'La fecha objetivo no es válida.' };
  return { date: text };
}

export function isOverdue(ticket, today) {
  return Boolean(ticket.due_date) && ['planificado', 'desarrollo'].includes(ticket.status) && ticket.due_date < today;
}

// Texto del historial: «cambió el estado a En desarrollo».
export function describeEvent(event) {
  const v = (x) => x ?? '';
  switch (event.field) {
    case 'status':
      return `cambió el estado de «${statusOf(event.old_value)?.label || v(event.old_value)}» a «${statusOf(event.new_value)?.label || v(event.new_value)}»`;
    case 'priority':
      return `cambió la prioridad a ${priorityOf(event.new_value)?.label || v(event.new_value)}`;
    case 'assignee':
      return event.new_value ? `asignó el ticket a ${event.new_value}` : 'quitó el responsable';
    case 'due_date':
      return event.new_value ? `puso la fecha objetivo ${formatDate(event.new_value)}` : 'quitó la fecha objetivo';
    case 'reason':
      return `indicó el motivo: ${v(event.new_value)}`;
    case 'duplicate_of':
      return `lo marcó como duplicado de ${v(event.new_value)}`;
    case 'rating':
      return `valoró el ticket con ${'★'.repeat(Number(event.new_value) || 0)} (${v(event.new_value)} de 5)`;
    case 'rating_cleared':
      return `reabrió el ticket; se quitó su valoración anterior (${v(event.old_value)} de 5)`;
    case 'closed_without_rating':
      return `lo cerró sin valoración (usuario inactivo): ${v(event.new_value)}`;
    case 'reopened':
      return 'lo reabrió: no quedó resuelto';
    case 'edited':
      return 'editó el título o la descripción';
    default:
      return `cambió ${event.field}`;
  }
}

export function formatDate(value) {
  const text = String(value ?? '').slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text.split('-').reverse().join('/') : '';
}

// ---------------------------------------------------------------- Módulo y ventana desde una URL

const pathOnly = (url) => String(url ?? '').split(/[?#]/)[0].replace(/\/+$/, '') || '/';
const underPrefix = (path, prefix) => path === prefix || path.startsWith(`${prefix}/`);

// «/pedidos/31/editar» → { moduleKey: 'pedidos', windowKey: 'ordenes' }. Gana el prefijo más largo.
export function locateUrl(url) {
  const path = pathOnly(url);
  let best = null;
  for (const mod of MODULES) {
    for (const win of mod.windows) {
      const prefix = pathOnly(win.url);
      if (prefix !== '/' && underPrefix(path, prefix) && (!best || prefix.length > best.length)) {
        best = { moduleKey: mod.key, windowKey: win.key, length: prefix.length };
      }
    }
    const home = pathOnly(mod.homeUrl);
    if (home !== '/' && underPrefix(path, home) && (!best || home.length > best.length)) {
      best = { moduleKey: mod.key, windowKey: null, length: home.length };
    }
  }
  return best ? { moduleKey: best.moduleKey, windowKey: best.windowKey } : { moduleKey: 'general', windowKey: null };
}

// ---------------------------------------------------------------- Búsqueda de parecidos

const STOP_WORDS = new Set(['para', 'como', 'cuando', 'desde', 'hasta', 'sobre', 'entre', 'este', 'esta', 'estos', 'estas', 'pero', 'porque', 'que', 'los', 'las', 'del', 'con', 'sin', 'una', 'uno', 'unos', 'unas', 'muy', 'mas', 'más', 'por', 'cuando', 'donde', 'todo', 'toda', 'todos', 'todas', 'hay', 'tiene', 'debe', 'deberia', 'debería', 'puede', 'pueda']);

// Palabras útiles del título para buscar tickets parecidos (4 letras o más, sin repetir, hasta 6).
export function searchWords(title) {
  const words = String(title ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .split(/[^a-z0-9ñ]+/).filter((w) => w.length >= 4 && !STOP_WORDS.has(w));
  return [...new Set(words)].slice(0, 6);
}

// ---------------------------------------------------------------- Periodos de la valoración

export const FREQUENCIES = [
  { key: 'mensual', label: 'Mensual', months: 1 },
  { key: 'bimestral', label: 'Bimestral', months: 2 },
  { key: 'trimestral', label: 'Trimestral', months: 3 },
  { key: 'semestral', label: 'Semestral', months: 6 },
  { key: 'anual', label: 'Anual', months: 12 }
];
const FREQUENCY_BY_KEY = byKey(FREQUENCIES);
export const frequencyOf = (key) => FREQUENCY_BY_KEY.get(key) || null;

const MONTHS = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
const PART_NAMES = { 2: 'bimestre', 3: 'trimestre', 6: 'semestre' };
const pad = (n) => String(n).padStart(2, '0');
const ymd = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;
const lastDay = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();

export function isIsoDate(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(value ?? '')) && !Number.isNaN(Date.parse(`${value}T12:00:00Z`));
}

export function addDays(date, days) {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

// Nombre de un periodo a partir de su inicio y fin: «Diciembre 2026», «4.º trimestre 2026», «Año 2026».
export function periodLabel(start, end) {
  const [sy, sm] = start.split('-').map(Number);
  const [ey, em] = end.split('-').map(Number);
  const months = (ey * 12 + em) - (sy * 12 + sm) + 1;
  if (months === 1) return `${MONTHS[sm - 1]} ${sy}`;
  if (months === 12 && sm === 1) return `Año ${sy}`;
  if (PART_NAMES[months] && (sm - 1) % months === 0 && sy === ey) return `${(sm - 1) / months + 1}.º ${PART_NAMES[months]} ${sy}`;
  const short = (m) => MONTHS[m - 1].slice(0, 3).toLowerCase();
  return sy === ey ? `${short(sm)}–${short(em)} ${sy}` : `${short(sm)} ${sy}–${short(em)} ${ey}`;
}

// Periodo que contiene la fecha. Los periodos empiezan el 1 de enero y se dividen en partes iguales.
// since: desde cuándo rige la frecuencia; si cae dentro del periodo, el periodo empieza ahí
// (el primer periodo tras un cambio de frecuencia puede ser más corto).
export function periodFor(date, frequency, since = null) {
  const freq = frequencyOf(frequency) || FREQUENCIES[0];
  const [y, m] = date.split('-').map(Number);
  const startMonth = Math.floor((m - 1) / freq.months) * freq.months + 1;
  const endMonth = startMonth + freq.months - 1;
  let start = ymd(y, startMonth, 1);
  const end = ymd(y, endMonth, lastDay(y, endMonth));
  if (since && since > start && since <= end) start = since;
  return { start, end, frequency: freq.key, label: periodLabel(start, end) };
}

// Periodo de un registro guardado (inicio y fin ya conocidos).
export function storedPeriod(start, end) {
  return { start, end, label: periodLabel(start, end) };
}

// Configuración que rige hoy: si el cambio de frecuencia pendiente ya empezó, pasa a ser la vigente.
// settings: { rating_frequency, frequency_since, pending_frequency, pending_from }.
export function resolveFrequency(settings, today) {
  const s = { ...settings };
  if (s.pending_frequency && s.pending_from && today >= s.pending_from) {
    return { ...s, rating_frequency: s.pending_frequency, frequency_since: s.pending_from, pending_frequency: null, pending_from: null, promoted: true };
  }
  return { ...s, promoted: false };
}

export function currentPeriod(settings, today) {
  const s = resolveFrequency(settings, today);
  return periodFor(today, s.rating_frequency, s.frequency_since);
}

// Cambio de frecuencia: rige desde el inicio del próximo periodo. Volver a la vigente anula lo pendiente.
export function scheduleFrequencyChange(settings, frequency, today) {
  if (!frequencyOf(frequency)) return { error: 'Elige una frecuencia válida.' };
  const s = resolveFrequency(settings, today);
  if (frequency === s.rating_frequency) return { pending_frequency: null, pending_from: null };
  const period = periodFor(today, s.rating_frequency, s.frequency_since);
  return { pending_frequency: frequency, pending_from: addDays(period.end, 1) };
}

// ---------------------------------------------------------------- Avisos «por valorar»

// ¿Toca avisar hoy al autor? Desde el día siguiente al Resuelto y una vez al día hasta que valore.
// resolvedOn y remindedOn: fechas AAAA-MM-DD en la zona horaria de Ecuador.
export function ratingReminderDue({ status, rating_score, resolvedOn, remindedOn }, today) {
  if (status !== 'resuelto' || rating_score || !resolvedOn) return false;
  if (today <= resolvedOn) return false;
  return !remindedOn || remindedOn < today;
}

// Recordatorio de inicio de periodo: los primeros días del periodo (por si el sistema estuvo apagado
// justo el día 1) y una sola vez por periodo.
export const PERIOD_REMINDER_DAYS = 3;
export function periodReminderDue(period, today, lastRemindedStart) {
  if (lastRemindedStart === period.start) return false;
  return today >= period.start && today < addDays(period.start, PERIOD_REMINDER_DAYS);
}

// ---------------------------------------------------------------- Tabla de valoración

export const ANONYMOUS = 'Anónimo';
export const displayAuthor = (name, showAuthor) => (showAuthor ? (name || '—') : ANONYMOUS);

// Promedio con un decimal (null sin datos).
export function average(scores) {
  const list = scores.map(Number).filter((n) => Number.isFinite(n));
  if (!list.length) return null;
  return Math.round((list.reduce((a, b) => a + b, 0) / list.length) * 10) / 10;
}

// Diferencia con el periodo anterior, con un decimal (null si falta alguno).
export function variation(current, previous) {
  if (current === null || current === undefined || previous === null || previous === undefined) return null;
  return Math.round((Number(current) - Number(previous)) * 10) / 10;
}

// Cantidad de 1, 2, 3, 4 y 5 estrellas: [n1, n2, n3, n4, n5].
export function distribution(scores) {
  const out = [0, 0, 0, 0, 0];
  scores.forEach((s) => { const n = Number(s); if (n >= 1 && n <= 5) out[n - 1] += 1; });
  return out;
}

export const formatScore = (n) => (n === null || n === undefined ? '—' : Number(n).toFixed(1).replace('.', ','));
