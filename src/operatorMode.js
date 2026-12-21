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

export const isAdmin = (user) => Boolean(user?.profile?.is_fixed);

// Puede entrar al Modo operador: el Administrador, o un usuario con el permiso y enlazado a un empleado.
export function canEnterOperatorMode(user) {
  if (!user) return false;
  if (isAdmin(user)) return true;
  return hasPermission(user, OPERATOR_WINDOW, 'consultar') && Boolean(user.person_id);
}

// Usuario que solo tiene el Modo operador (ninguna otra ventana): al entrar al sistema va directo a su pantalla.
export function isOperatorOnly(user) {
  if (!user || isAdmin(user)) return false;
  if (!hasPermission(user, OPERATOR_WINDOW, 'consultar')) return false;
  return !MODULES.some((mod) => mod.windows.some((w) => w.key !== OPERATOR_WINDOW && hasPermission(user, w.key, 'consultar')));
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
