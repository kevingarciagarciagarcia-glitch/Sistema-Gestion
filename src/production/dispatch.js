// Planificar producción · reglas del Modelo de Despacho por Máquina (sin acceso a la base).
//
// Cada máquina tiene una ranura activa (posición 0, OP «en_proceso») y debajo una cola
// ordenada 1, 2, 3… con las OP «planificado». Los estados son los de production_orders.status.

export const STATUSES = ['pendiente', 'planificado', 'en_proceso', 'terminada'];
export const STATUS_LABELS = { pendiente: 'Pendiente', planificado: 'Planificado', en_proceso: 'En proceso', terminada: 'Terminada' };
export const STATUS_COLORS = { pendiente: '#64748b', planificado: '#0891b2', en_proceso: '#2563eb', terminada: '#16a34a' };

// Un ítem «empezó» su producción cuando alguna OP está en proceso o terminada.
// Pendiente y Planificado todavía se pueden reversar (RP).
export const STARTED_STATUSES = ['en_proceso', 'terminada'];
export const hasStarted = (status) => STARTED_STATUSES.includes(status);

// Proceso de la OP que atiende cada tipo de máquina (Conf. de Máquinas).
export const PROCESS_BY_MACHINE_TYPE = { extrusora: 'extrusion', impresora: 'impresion', selladora: 'sellado', troquel: null, sliter: null };
export const AREA_BY_MACHINE_TYPE = { extrusora: 'Extrusión', impresora: 'Impresión', selladora: 'Sellado', troquel: 'Troquelado', sliter: 'Sliter' };

export function machineAcceptsProcess(machineType, process) {
  return Boolean(process) && PROCESS_BY_MACHINE_TYPE[machineType] === process;
}

export const OPERATIONAL_STATUSES = [
  { key: 'en_marcha', label: 'En marcha', color: '#16a34a' },
  { key: 'en_preparacion', label: 'En preparación', color: '#2563eb' },
  { key: 'detenida', label: 'Detenida', color: '#64748b' },
  { key: 'mantenimiento', label: 'Mantenimiento', color: '#64748b' }
];
export const OPERATIONAL_KEYS = OPERATIONAL_STATUSES.map((s) => s.key);

// Motivo de una máquina detenida (machines.stop_reason).
export const STOP_REASONS = { sin_ordenes: 'sin órdenes', inicio_semana: 'inicio de semana', manual: null };

// «⏸ Detenida · sin órdenes», «🔧 Mantenimiento», «En marcha»…
export function operationalBadge(status, stopReason) {
  if (status === 'detenida') {
    const reason = STOP_REASONS[stopReason];
    return reason ? `⏸ Detenida · ${reason}` : '⏸ Detenida';
  }
  if (status === 'mantenimiento') return '🔧 Mantenimiento';
  return OPERATIONAL_STATUSES.find((s) => s.key === status)?.label || status;
}

// ---------------------------------------------------------------- Inicio de semana

// Hora de planta: America/Guayaquil (UTC-5, sin horario de verano).
const PLANT_OFFSET_MS = -5 * 3600 * 1000;
const WEEK_MS = 7 * 24 * 3600 * 1000;

// Último lunes 07:00 (hora de planta) que ya pasó, en milisegundos UTC.
export function lastWeekStart(nowMs = Date.now()) {
  const local = new Date(nowMs + PLANT_OFFSET_MS);
  const daysSinceMonday = (local.getUTCDay() + 6) % 7;
  let start = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() - daysSinceMonday, 7) - PLANT_OFFSET_MS;
  if (start > nowMs) start -= WEEK_MS;
  return start;
}

// Una máquina que trabaja (en marcha o en preparación) y no cambió de estado desde el último
// lunes 07:00 se detiene por inicio de semana.
export function needsWeeklyStop(status, statusChangedAt, nowMs = Date.now()) {
  if (!canAdvance(status)) return false;
  const changed = statusChangedAt instanceof Date ? statusChangedAt.getTime() : statusChangedAt ? Date.parse(statusChangedAt) : NaN;
  return !Number.isFinite(changed) || changed < lastWeekStart(nowMs);
}

// ---------------------------------------------------------------- Secuencia de procesos

export const DEFAULT_UNLOCK_PCT = 50;
const pctText = (n) => Number(n.toFixed(1)).toLocaleString('es-EC', { maximumFractionDigits: 1 });
const kgText = (n) => Number(n).toLocaleString('es-EC', { maximumFractionDigits: 2 });

// ¿La OP puede entrar a una máquina? previous = OP anterior del mismo ítem (o null):
//   { process, status, code, kgDone, kgTarget }.
// Extrusión y Sellado manual no tienen anterior: siempre habilitadas. La OP que sigue a una
// Extrusión se habilita cuando esta termina o llega a `unlockPct` % de sus kg a producir; la que
// sigue a una Impresión, solo cuando la Impresión termina.
export function orderGate(previous, unlockPct = DEFAULT_UNLOCK_PCT) {
  if (!previous || previous.status === 'terminada') return { enabled: true, reason: null };
  const code = previous.code || 'la orden anterior';
  if (previous.process === 'extrusion') {
    const target = Number(previous.kgTarget) || 0;
    const done = Number(previous.kgDone) || 0;
    const pct = target > 0 ? (done / target) * 100 : 0;
    if (target > 0 && pct + 1e-9 >= Number(unlockPct)) return { enabled: true, reason: null };
    return {
      enabled: false,
      reason: `Esperando ${code} · ${pctText(pct)} % (${kgText(done)} de ${kgText(target)} kg; necesita ${pctText(Number(unlockPct))} %)`
    };
  }
  return { enabled: false, reason: `Esperando ${code} (${STATUS_LABELS[previous.status]?.toLowerCase() || previous.status}; debe terminar)` };
}

// La primera OP habilitada de la cola entra; las apagadas que estaban antes esperan en su lugar.
// Devuelve { active, queue, skipped }.
export function nextEnabled(queueIds, isEnabled = () => true) {
  const index = queueIds.findIndex((id) => isEnabled(id));
  if (index < 0) return { active: null, queue: [...queueIds], skipped: [...queueIds] };
  return { active: queueIds[index], queue: queueIds.filter((_, i) => i !== index), skipped: queueIds.slice(0, index) };
}

// Detenida o en Mantenimiento la cola no avanza: la posición 1 espera hasta reanudar.
export function canAdvance(operationalStatus) {
  return operationalStatus === 'en_marcha' || operationalStatus === 'en_preparacion';
}

// Ids enteros positivos sin repetir, en el orden recibido.
export function cleanIds(values) {
  const list = Array.isArray(values) ? values : values === undefined || values === null ? [] : [values];
  const ids = [];
  list.forEach((v) => {
    const n = Number(v);
    if (Number.isInteger(n) && n > 0 && !ids.includes(n)) ids.push(n);
  });
  return ids;
}

// Mueve `id` a `position` (1 = primera) dentro de la cola; recorta posiciones fuera de rango.
export function moveInQueue(queueIds, id, position) {
  const rest = queueIds.filter((x) => x !== id);
  const index = Math.min(Math.max(1, Math.floor(Number(position) || 1)), rest.length + 1) - 1;
  rest.splice(index, 0, id);
  return rest;
}

// Nuevo orden completo de la cola: debe contener exactamente las mismas OP.
export function validReorder(queueIds, newIds) {
  if (newIds.length !== queueIds.length) return false;
  const set = new Set(queueIds);
  return newIds.every((id) => set.has(id));
}

// Avance de secuencia al completar la activa: la primera de la cola entra a la máquina
// (si la máquina puede avanzar) y el resto baja una posición.
// Devuelve { active, queue, skipped } con ids; queue sin huecos.
// Las OP apagadas (isEnabled = false) se saltan: entra la primera habilitada.
export function advance(queueIds, operationalStatus, isEnabled = () => true) {
  if (!canAdvance(operationalStatus) || queueIds.length === 0) return { active: null, queue: [...queueIds], skipped: [] };
  return nextEnabled(queueIds, isEnabled);
}

// Estados que la ficha de la OP puede elegir a mano según dónde está la OP:
//   sin máquina        → Pendiente / Terminada (y el actual)
//   en cola (pos ≥ 1)   → Planificado (actual) / Pendiente (la quita) / Terminada (la quita)
//   activa (pos 0)      → En proceso (actual) / Terminada (completa y avanza la cola) / Pendiente (la saca)
// «Planificado» y «En proceso» solo los asigna el tablero de Planificar producción.
export function allowedManualStatuses(status, position) {
  let allowed;
  if (position === null || position === undefined) allowed = ['pendiente', 'terminada'];
  else if (position === 0) allowed = ['en_proceso', 'terminada', 'pendiente'];
  else allowed = ['planificado', 'pendiente', 'terminada'];
  if (!allowed.includes(status)) allowed.unshift(status);
  return STATUSES.filter((s) => allowed.includes(s));
}

// «EXT-01 · #2» / «EXT-01 · en máquina»
export function machineSlotLabel(machineCode, position) {
  if (!machineCode || position === null || position === undefined) return null;
  return position === 0 ? `${machineCode} · en máquina` : `${machineCode} · #${position}`;
}
