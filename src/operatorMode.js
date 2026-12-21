// Modo operador: reglas puras (sin acceso a la base).
//
// Un operador es un usuario enlazado a una persona (empleado) cuyo perfil incluye la ventana «Modo operador».
// Ve solo las máquinas donde es operador o ayudante en el turno en curso y registra la producción de esas máquinas.
// El Administrador (perfil fijo) entra también y puede ver la pantalla de cualquier operador.

import { MODULES } from './permissions.js';

// Igual que hasPermission de auth.js, sin importar la base (este módulo se prueba sin PostgreSQL).
function hasPermission(user, windowKey, action) {
  if (!user) return false;
  if (user.profile?.is_fixed) return true;
  return Boolean(user.permissions?.has(`${windowKey}:${action}`));
}

export const OPERATOR_WINDOW = 'modo_operador';
export const SUPERVISOR_WINDOW = 'supervisor_operador';
const OWN_WINDOWS = [OPERATOR_WINDOW, SUPERVISOR_WINDOW];

export const isAdmin = (user) => Boolean(user?.profile?.is_fixed);

// Supervisor: ve todas las máquinas y registra en cualquiera (el Administrador también lo es).
export const isSupervisor = (user) => hasPermission(user, SUPERVISOR_WINDOW, 'consultar');

// Autoriza o rechaza el fin de una producción.
export const canAuthorizeFinish = (user) => hasPermission(user, SUPERVISOR_WINDOW, 'modificar');

// Puede entrar al Modo operador: Administrador, supervisor, o un usuario con el permiso y enlazado a un empleado.
export function canEnterOperatorMode(user) {
  if (!user) return false;
  if (isSupervisor(user)) return true;
  return hasPermission(user, OPERATOR_WINDOW, 'consultar') && Boolean(user.person_id);
}

// Usuario que solo tiene el Modo operador o el de supervisor (ninguna otra ventana): al entrar al sistema va directo a su pantalla.
export function isOperatorOnly(user) {
  if (!user || isAdmin(user)) return false;
  if (!OWN_WINDOWS.some((w) => hasPermission(user, w, 'consultar'))) return false;
  return !MODULES.some((mod) => mod.windows.some((w) => !OWN_WINDOWS.includes(w.key) && hasPermission(user, w.key, 'consultar')));
}

// Turnos de máquina de la persona (operador o ayudante) dentro de una lista de turnos.
export function slotsOfPerson(slots, personId) {
  const id = Number(personId) || 0;
  if (!id) return [];
  return slots.filter((s) => Number(s.operator_id) === id || Number(s.helper_id) === id);
}

// ¿La persona trabaja en esa máquina en alguno de esos turnos?
export function personWorksOnMachine(slots, personId, machineId) {
  return slotsOfPerson(slots, personId).some((s) => Number(s.machine_id) === Number(machineId));
}

// Papel de la persona en el turno.
export function roleInSlot(slot, personId) {
  const id = Number(personId) || 0;
  if (Number(slot.operator_id) === id) return 'operador';
  if (Number(slot.helper_id) === id) return 'ayudante';
  return null;
}

// Avance de una parte del turno (lo registrado frente a lo planificado), en %.
export function allocationPct(planned, done) {
  const p = Number(planned) || 0;
  if (p <= 0) return 0;
  return Math.max(0, Math.round((Number(done) || 0) / p * 100));
}

// Motivo de una solicitud o de un rechazo: obligatorio, sin espacios de más, hasta 300 caracteres.
export function cleanNote(value, what = 'el motivo') {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  if (!text) return { error: `Escribe ${what}.` };
  if (text.length > 300) return { error: `${what[0].toUpperCase()}${what.slice(1)} no puede pasar de 300 caracteres.` };
  return { text };
}

// Registros hechos sin internet: se aceptan hasta 48 h atrás (y 5 min adelante por relojes desfasados).
export const OFFLINE_MAX_AGE_MS = 48 * 3600 * 1000;

// Hora de la pieza: la que trae el equipo si es válida y reciente; si no, la del servidor.
export function captureTime(value, nowMs = Date.now()) {
  if (value === undefined || value === null || value === '') return { ms: nowMs, offline: false };
  const ms = typeof value === 'number' ? value : Date.parse(String(value));
  if (!Number.isFinite(ms)) return { ms: nowMs, offline: false };
  if (ms > nowMs + 5 * 60000 || ms < nowMs - OFFLINE_MAX_AGE_MS) return { error: 'La hora de la pieza guardada sin internet no es válida (más de 48 horas o en el futuro).' };
  return { ms: Math.min(ms, nowMs), offline: true };
}

// Identificador que pone el equipo a cada registro guardado sin internet.
export function cleanClientId(value) {
  const id = String(value ?? '').trim();
  return /^[A-Za-z0-9_-]{8,64}$/.test(id) ? id : null;
}
