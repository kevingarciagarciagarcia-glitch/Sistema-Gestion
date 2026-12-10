// Planificar producción › Por turno: reglas puras (sin acceso a la base).
//
// Un «turno de máquina» es máquina + fecha + turno. Cada uno recibe partes de las OP que ya
// están en la cola de esa máquina (Por máquina), con cantidad y minutos estimados.
// Horario de planta: America/Guayaquil (UTC−5, sin horario de verano).

export const PLANT_UTC_OFFSET_MINUTES = -5 * 60;
export const DAY = 1440;

export const WEEKDAYS = [
  { n: 1, short: 'Lun', label: 'Lunes' }, { n: 2, short: 'Mar', label: 'Martes' }, { n: 3, short: 'Mié', label: 'Miércoles' },
  { n: 4, short: 'Jue', label: 'Jueves' }, { n: 5, short: 'Vie', label: 'Viernes' }, { n: 6, short: 'Sáb', label: 'Sábado' },
  { n: 7, short: 'Dom', label: 'Domingo' }
];

// Turnos iniciales (decisión: 2 turnos de 12 h, lunes a sábado).
export const DEFAULT_SHIFTS = [
  { name: 'Día', code: 'D', start_time: '07:00', end_time: '19:00', break_minutes: 60, weekdays: [1, 2, 3, 4, 5, 6], color: '#f59e0b', sort_order: 1 },
  { name: 'Noche', code: 'N', start_time: '19:00', end_time: '07:00', break_minutes: 60, weekdays: [1, 2, 3, 4, 5, 6], color: '#6366f1', sort_order: 2 }
];

export const SLOT_STATUSES = { abierto: 'Abierto', en_curso: 'En curso', cerrado: 'Cerrado' };

export const DOWNTIME_REASONS = [
  { key: 'falla_mecanica', label: 'Falla mecánica' },
  { key: 'falta_material', label: 'Falta de material' },
  { key: 'cambio_medida', label: 'Cambio de medida' },
  { key: 'otro', label: 'Otro' }
];

// Unidad en la que se planifica cada proceso. La cantidad de los pedidos está en Millar
// (src/unitDisplay.js) y la extrusión e impresión se miden en kg.
export const UNIT_BY_PROCESS = { extrusion: 'kg', impresion: 'kg', sellado: 'millar' };
export const UNIT_LABELS = { kg: 'kg', millar: 'millar' };

// Preparación (min) y eficiencia (%) por tipo de máquina; densidad y caras para la impresora.
export const DEFAULT_PARAMS = {
  extrusora: { setup_minutes: 30, efficiency: 85 },
  impresora: { setup_minutes: 45, efficiency: 85, density: 920, faces: 2 },
  selladora: { setup_minutes: 15, efficiency: 85 },
  troquel: { setup_minutes: 15, efficiency: 85 },
  sliter: { setup_minutes: 15, efficiency: 85 }
};

const num = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const round2 = (n) => Math.round(n * 100) / 100;

export function mergeParams(stored) {
  const out = {};
  for (const [type, defaults] of Object.entries(DEFAULT_PARAMS)) {
    const s = (stored && typeof stored === 'object' && stored[type]) || {};
    out[type] = { ...defaults };
    for (const key of Object.keys(defaults)) {
      const v = num(s[key]);
      if (v !== null) out[type][key] = v;
    }
  }
  return out;
}

// Valida el formulario de parámetros: { tipo: { setup_minutes, efficiency, density?, faces? } }.
export function parseParamsForm(body) {
  const out = {};
  for (const [type, defaults] of Object.entries(DEFAULT_PARAMS)) {
    out[type] = {};
    for (const key of Object.keys(defaults)) {
      const raw = body?.[`${type}_${key}`];
      const v = num(raw);
      if (v === null) return { error: 'Completa todos los parámetros de los turnos con números.' };
      if (key === 'setup_minutes' && (v < 0 || v > 600)) return { error: 'Los minutos de preparación deben estar entre 0 y 600.' };
      if (key === 'efficiency' && (v <= 0 || v > 100)) return { error: 'La eficiencia debe estar entre 1 y 100 %.' };
      if (key === 'density' && (v < 100 || v > 3000)) return { error: 'La densidad debe estar entre 100 y 3000 kg/m³.' };
      if (key === 'faces' && ![1, 2].includes(v)) return { error: 'Las caras de la película deben ser 1 o 2.' };
      out[type][key] = v;
    }
  }
  return { params: out };
}

// ---------------------------------------------------------------- Horarios

export function toMinutes(hhmm) {
  const m = /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(String(hhmm || '').trim());
  if (!m) return null;
  const h = Number(m[1]), min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return h * 60 + min;
}
export const hhmm = (minutes) => `${String(Math.floor(minutes / 60) % 24).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

// Duración total: si la hora de fin es menor o igual a la de inicio, termina al día siguiente.
export function shiftDuration(shift) {
  const s = toMinutes(shift.start_time), e = toMinutes(shift.end_time);
  if (s === null || e === null) return 0;
  return e > s ? e - s : e + DAY - s;
}
export const crossesMidnight = (shift) => toMinutes(shift.end_time) <= toMinutes(shift.start_time);
export const shiftCapacity = (shift) => Math.max(0, shiftDuration(shift) - (Number(shift.break_minutes) || 0));

// Días desde 1970-01-01 para 'YYYY-MM-DD'.
export function dayNumber(date) {
  const t = Date.parse(`${date}T00:00:00Z`);
  return Number.isFinite(t) ? Math.floor(t / 86400000) : null;
}
export const dateFromDay = (n) => new Date(n * 86400000).toISOString().slice(0, 10);
export const addDays = (date, n) => dateFromDay(dayNumber(date) + n);
export const isoWeekday = (date) => new Date(`${date}T00:00:00Z`).getUTCDay() || 7;
export const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) && dayNumber(v) !== null;

// «Ahora» en minutos locales de planta (desde 1970-01-01 00:00 hora de planta).
export function plantNow(nowMs = Date.now()) {
  return Math.floor(nowMs / 60000) + PLANT_UTC_OFFSET_MINUTES;
}
export const plantToday = (nowMs = Date.now()) => dateFromDay(Math.floor(plantNow(nowMs) / DAY));

// Ventana de un turno en una fecha (minutos locales absolutos).
export function slotWindow(shift, date) {
  const start = dayNumber(date) * DAY + toMinutes(shift.start_time);
  return { start, end: start + shiftDuration(shift) };
}

export const worksOn = (shift, date) => (shift.weekdays || []).map(Number).includes(isoWeekday(date));

// Turnos de un rango de fechas, ordenados por hora de inicio.
export function shiftOccurrences(shifts, fromDate, days) {
  const out = [];
  for (let i = 0; i < days; i += 1) {
    const date = addDays(fromDate, i);
    for (const shift of shifts) {
      if (!shift.active || !worksOn(shift, date)) continue;
      const w = slotWindow(shift, date);
      out.push({ shift_id: shift.id, date, start: w.start, end: w.end, capacity: shiftCapacity(shift) });
    }
  }
  return out.sort((a, b) => a.start - b.start || a.shift_id - b.shift_id);
}

// El turno (fecha y turno) que está en curso ahora, o null.
export function currentOccurrence(shifts, nowMs = Date.now()) {
  const now = plantNow(nowMs);
  const today = plantToday(nowMs);
  return shiftOccurrences(shifts, addDays(today, -1), 2).find((o) => o.start <= now && now < o.end) || null;
}

// Solapes entre turnos activos en el mismo día de la semana. Devuelve textos de aviso.
export function shiftOverlaps(shifts) {
  const WEEK = 7 * DAY;
  const intervals = (shift) => {
    const list = [];
    for (const d of (shift.weekdays || []).map(Number)) {
      const start = (d - 1) * DAY + toMinutes(shift.start_time);
      const end = start + shiftDuration(shift);
      if (end <= WEEK) list.push([start, end, d]);
      else { list.push([start, WEEK, d]); list.push([0, end - WEEK, d]); }
    }
    return list;
  };
  const active = shifts.filter((s) => s.active);
  const warnings = [];
  for (let i = 0; i < active.length; i += 1) {
    for (let j = i + 1; j < active.length; j += 1) {
      const a = intervals(active[i]), b = intervals(active[j]);
      const days = new Set();
      for (const [as, ae, ad] of a) for (const [bs, be] of b) if (as < be && bs < ae) days.add(ad);
      if (days.size) {
        const names = [...days].sort().map((d) => WEEKDAYS[d - 1].label.toLowerCase());
        warnings.push(`Los turnos «${active[i].name}» y «${active[j].name}» se solapan (${names.join(', ')}).`);
      }
    }
  }
  return warnings;
}

const HEX = /^#[0-9a-fA-F]{6}$/;
export function parseShiftForm(body) {
  const name = String(body?.name || '').trim().replace(/\s+/g, ' ');
  const code = String(body?.code || '').trim().toUpperCase();
  const start = toMinutes(body?.start_time);
  const end = toMinutes(body?.end_time);
  const breakMinutes = num(body?.break_minutes) ?? 0;
  const raw = Array.isArray(body?.weekdays) ? body.weekdays : body?.weekdays ? [body.weekdays] : [];
  const weekdays = [...new Set(raw.map(Number).filter((n) => Number.isInteger(n) && n >= 1 && n <= 7))].sort();
  const color = HEX.test(String(body?.color || '')) ? String(body.color).toLowerCase() : '#0ea5e9';
  if (!name || name.length > 40) return { error: 'Escribe el nombre del turno (hasta 40 caracteres).' };
  if (!/^[A-ZÑ0-9]{1,3}$/.test(code)) return { error: 'El código corto debe tener de 1 a 3 letras o números.' };
  if (start === null || end === null) return { error: 'Indica la hora de inicio y de fin (HH:MM).' };
  if (start === end) return { error: 'La hora de inicio y la de fin no pueden ser iguales.' };
  const shift = { name, code, start_time: hhmm(start), end_time: hhmm(end), break_minutes: breakMinutes, weekdays, color };
  if (!Number.isInteger(breakMinutes) || breakMinutes < 0 || breakMinutes >= shiftDuration(shift)) {
    return { error: 'Los minutos de descanso deben ser un entero menor que la duración del turno.' };
  }
  if (!weekdays.length) return { error: 'Marca al menos un día de trabajo.' };
  const active = body?.active;
  shift.active = active === undefined ? true : (Array.isArray(active) ? active : [active]).some((v) => ['1', 'on', 'true', true, 1].includes(v));
  return { shift };
}

// ---------------------------------------------------------------- Capacidad y estimación

function specValue(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'object') {
    const min = num(value.min), max = num(value.max);
    if (min !== null && max !== null) return (min + max) / 2;
    return max ?? min;
  }
  return num(value);
}

// Peso por metro lineal de la película (kg/m). El sistema mide ancho y fuelle en pulgadas y el
// espesor en milésimas de pulgada (la misma base de la fórmula del Millar: A × L × E / 33).
export function filmKgPerMeter({ width, lateral = 0, thickness }, params = DEFAULT_PARAMS.impresora) {
  const w = num(width), e = num(thickness), fl = num(lateral) || 0;
  if (!w || w <= 0 || !e || e <= 0) return null;
  const widthM = (w + 2 * fl) * 0.0254;
  const thicknessM = e * 0.0000254;
  return widthM * thicknessM * (num(params.faces) || 2) * (num(params.density) || 920);
}

// Ritmo de producción de una OP en una máquina: cantidad por minuto (ya con la eficiencia).
// order: { process, width, lateral, thickness }. Devuelve { unit, perMinute, missing }.
export function productionRate(machine, order, allParams) {
  const params = mergeParams(allParams)[machine.type] || { efficiency: 100 };
  const eff = (num(params.efficiency) || 100) / 100;
  const unit = UNIT_BY_PROCESS[order?.process] || 'kg';
  const specs = machine.specs || {};
  if (machine.type === 'extrusora') {
    const kgh = specValue(specs.output);
    return kgh ? { unit, perMinute: (kgh / 60) * eff, missing: null } : { unit, perMinute: null, missing: 'sin capacidad configurada' };
  }
  if (machine.type === 'impresora') {
    const speed = specValue(specs.velocidad);
    if (!speed) return { unit, perMinute: null, missing: 'sin capacidad configurada' };
    const kgm = filmKgPerMeter(order || {}, params);
    if (!kgm) return { unit, perMinute: null, missing: 'faltan datos (ancho o espesor)' };
    return { unit, perMinute: speed * eff * kgm, missing: null };
  }
  if (machine.type === 'selladora') {
    const strokes = specValue(specs.velocidad); // golpes/min = fundas/min
    return strokes ? { unit, perMinute: (strokes * eff) / 1000, missing: null } : { unit, perMinute: null, missing: 'sin capacidad configurada' };
  }
  return { unit, perMinute: null, missing: 'sin capacidad configurada' };
}

export function setupMinutes(machineType, allParams) {
  return Math.max(0, Math.round(num(mergeParams(allParams)[machineType]?.setup_minutes) || 0));
}

// Minutos para producir `qty` (más la preparación si la OP empieza en este turno).
export function estimateMinutes(qty, rate, setup = 0) {
  if (!rate?.perMinute || !(qty > 0)) return null;
  return Math.ceil(qty / rate.perMinute) + setup;
}

// Nivel de carga del turno: ok ≤ 90 %, warn ≤ 100 %, over > 100 %; none sin capacidad.
export function capacityLevel(load, capacity) {
  if (!(capacity > 0)) return load > 0 ? 'over' : 'none';
  const pct = (load / capacity) * 100;
  if (pct <= 90) return 'ok';
  if (pct <= 100) return 'warn';
  return 'over';
}

// ---------------------------------------------------------------- Distribuir

// Reparte la cola en los turnos libres, en orden.
//   orders: [{ id, remaining, perMinute, started }]  (started = ya empezó: sin preparación)
//   slots:  [{ key, free }]  (minutos libres; en orden cronológico)
// Devuelve { allocations: [{ key, id, qty, minutes }], leftovers: [{ id, qty, reason }] }.
export function distribute(orders, slots, setup = 0, { minChunk = 15 } = {}) {
  const free = slots.map((s) => ({ key: s.key, free: Math.max(0, Math.floor(s.free)) }));
  const allocations = [];
  const leftovers = [];
  let cursor = 0;
  for (const order of orders) {
    let remaining = round2(Number(order.remaining) || 0);
    if (remaining <= 0) continue;
    if (!order.perMinute) { leftovers.push({ id: order.id, qty: remaining, reason: 'sin capacidad' }); continue; }
    let first = !order.started;
    while (remaining > 0 && cursor < free.length) {
      const slot = free[cursor];
      const prep = first ? setup : 0;
      const usable = slot.free - prep;
      if (usable < Math.min(minChunk, Math.ceil(remaining / order.perMinute))) { cursor += 1; continue; }
      const need = Math.ceil(remaining / order.perMinute);
      if (need <= usable) {
        allocations.push({ key: slot.key, id: order.id, qty: remaining, minutes: need + prep });
        slot.free -= need + prep;
        remaining = 0;
      } else {
        const qty = round2(Math.min(remaining, usable * order.perMinute));
        if (qty <= 0) { cursor += 1; continue; }
        allocations.push({ key: slot.key, id: order.id, qty, minutes: usable + prep });
        slot.free = 0;
        remaining = round2(remaining - qty);
        cursor += 1;
      }
      first = false;
    }
    if (remaining > 0) leftovers.push({ id: order.id, qty: remaining, reason: 'no alcanza el rango de fechas' });
  }
  return { allocations, leftovers };
}

// Orden de la cola que resulta de los turnos: primero las OP según su primer turno y secuencia;
// las que no tienen turno conservan su orden relativo al final.
// queueIds: cola actual (1..n). firstSlot: { [id]: [inicio, secuencia] }.
export function queueOrderFromShifts(queueIds, firstSlot) {
  const withSlot = queueIds.filter((id) => firstSlot[id]);
  const without = queueIds.filter((id) => !firstSlot[id]);
  withSlot.sort((a, b) => firstSlot[a][0] - firstSlot[b][0] || firstSlot[a][1] - firstSlot[b][1] || queueIds.indexOf(a) - queueIds.indexOf(b));
  return [...withSlot, ...without];
}

// «12/12 D»
export function slotShortLabel(date, code) {
  if (!date) return '';
  const [, m, d] = String(date).split('-');
  return `${d}/${m}${code ? ` ${code}` : ''}`;
}

export function formatQty(qty, unit) {
  if (qty === null || qty === undefined) return '—';
  return `${Number(qty).toLocaleString('es-EC', { maximumFractionDigits: 2 })} ${UNIT_LABELS[unit] || unit}`;
}
