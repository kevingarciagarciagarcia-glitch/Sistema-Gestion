import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  allocationPct, canAuthorizeFinish, captureTime, cleanClientId, canEnterOperatorMode, cleanNote, isOperatorOnly, isSupervisor, personWorksOnMachine, roleInSlot, slotsOfPerson
} from '../src/operatorMode.js';

const admin = { id: 1, profile: { is_fixed: 1 }, permissions: null, person_id: null };
const operator = (perms, extra = {}) => ({ id: 2, profile: { is_fixed: 0 }, permissions: new Set(perms), person_id: 7, ...extra });

test('canEnterOperatorMode: administrador siempre; operador con permiso y empleado enlazado', () => {
  assert.equal(canEnterOperatorMode(admin), true);
  assert.equal(canEnterOperatorMode(operator(['modo_operador:consultar'])), true);
  assert.equal(canEnterOperatorMode(operator(['modo_operador:consultar'], { person_id: null })), false);
  assert.equal(canEnterOperatorMode(operator(['registrar_produccion:consultar'])), false);
  assert.equal(canEnterOperatorMode(null), false);
});

test('isOperatorOnly: solo el Modo operador lleva directo a su pantalla', () => {
  assert.equal(isOperatorOnly(operator(['modo_operador:consultar', 'modo_operador:agregar'])), true);
  assert.equal(isOperatorOnly(operator(['modo_operador:consultar', 'ordenes:consultar'])), false);
  assert.equal(isOperatorOnly(operator(['ordenes:consultar'])), false);
  assert.equal(isOperatorOnly(admin), false);
});

test('slotsOfPerson y personWorksOnMachine: operador o ayudante del turno', () => {
  const slots = [
    { id: 1, machine_id: 10, operator_id: 7, helper_id: null },
    { id: 2, machine_id: 11, operator_id: 8, helper_id: 7 },
    { id: 3, machine_id: 12, operator_id: 8, helper_id: null }
  ];
  assert.deepEqual(slotsOfPerson(slots, 7).map((s) => s.id), [1, 2]);
  assert.deepEqual(slotsOfPerson(slots, null), []);
  assert.equal(personWorksOnMachine(slots, 7, 11), true);
  assert.equal(personWorksOnMachine(slots, 7, 12), false);
  assert.equal(roleInSlot(slots[0], 7), 'operador');
  assert.equal(roleInSlot(slots[1], 7), 'ayudante');
  assert.equal(roleInSlot(slots[2], 7), null);
});

test('allocationPct: avance de lo programado', () => {
  assert.equal(allocationPct(200, 50), 25);
  assert.equal(allocationPct(0, 50), 0);
  assert.equal(allocationPct(100, 130), 130);
});

test('supervisor: entra sin empleado enlazado, ve todo y autoriza con «modificar»', () => {
  const sup = operator(['modo_operador:consultar', 'modo_operador:agregar', 'supervisor_operador:consultar', 'supervisor_operador:modificar'], { person_id: null });
  assert.equal(canEnterOperatorMode(sup), true);
  assert.equal(isSupervisor(sup), true);
  assert.equal(canAuthorizeFinish(sup), true);
  assert.equal(isOperatorOnly(sup), true);
  const viewer = operator(['supervisor_operador:consultar'], { person_id: null });
  assert.equal(canAuthorizeFinish(viewer), false);
  assert.equal(isSupervisor(operator(['modo_operador:consultar'])), false);
  assert.equal(isSupervisor(admin), true);
  assert.equal(canAuthorizeFinish(admin), true);
});

test('cleanNote: motivo obligatorio y de hasta 300 caracteres', () => {
  assert.deepEqual(cleanNote('  falta   material '), { text: 'falta material' });
  assert.ok(cleanNote('   ').error);
  assert.ok(cleanNote('x'.repeat(301)).error);
});

test('captureTime: hora de una pieza pesada sin internet', () => {
  const now = Date.parse('2026-12-21T12:00:00Z');
  assert.deepEqual(captureTime(null, now), { ms: now, offline: false });
  assert.deepEqual(captureTime('2026-12-21T10:30:00Z', now), { ms: Date.parse('2026-12-21T10:30:00Z'), offline: true });
  assert.equal(captureTime('2026-12-21T12:03:00Z', now).ms, now);
  assert.ok(captureTime('2026-12-21T13:00:00Z', now).error);
  assert.ok(captureTime('2026-12-18T12:00:00Z', now).error);
  assert.deepEqual(captureTime('no es fecha', now), { ms: now, offline: false });
});

test('cleanClientId: identificador del equipo', () => {
  assert.equal(cleanClientId('3f2b9c1e-aa44-4c1b-9e0d-1234567890ab'), '3f2b9c1e-aa44-4c1b-9e0d-1234567890ab');
  assert.equal(cleanClientId('corto'), null);
  assert.equal(cleanClientId("x'; DROP TABLE users;--"), null);
  assert.equal(cleanClientId(undefined), null);
});
