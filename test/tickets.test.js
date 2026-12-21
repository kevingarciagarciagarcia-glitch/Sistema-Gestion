import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ANONYMOUS, DESCRIPTION_MAX, TITLE_MAX, addDays, average, checkCanRate, checkCloseWithoutRating, checkStatusChange, cleanSourceUrl,
  currentPeriod, displayAuthor, distribution, isOverdue, locateUrl, parseDueDate, parseTicketCode, periodFor, periodLabel,
  periodReminderDue, ratingReminderDue, resolveFrequency, scheduleFrequencyChange, searchWords, suggestedPriority, ticketCode,
  validateComment, validateRating, validateTicket, validateTicketEdit, variation
} from '../src/tickets.js';
import { defaultScope, describeNotification, isLockedType, normalizeScope, notificationModule } from '../src/notificationTypes.js';

const valid = { kind: 'error', title: 'El total no se recalcula', description: 'Qué hice…', module_key: 'pedidos', window_key: 'ordenes', impact: 'retrasa' };

test('a valid ticket passes and keeps its fields', () => {
  const { value, errors } = validateTicket({ ...valid, title: '  El total   no se recalcula ' });
  assert.deepEqual(errors, {});
  assert.equal(value.title, 'El total no se recalcula');
  assert.equal(value.window_key, 'ordenes');
});

test('title must have 5 to 120 characters and description up to 5000', () => {
  assert.ok(validateTicket({ ...valid, title: 'abcd' }).errors.title);
  assert.equal(validateTicket({ ...valid, title: 'abcde' }).errors.title, undefined);
  assert.equal(validateTicket({ ...valid, title: 'a'.repeat(TITLE_MAX) }).errors.title, undefined);
  assert.ok(validateTicket({ ...valid, title: 'a'.repeat(TITLE_MAX + 1) }).errors.title);
  assert.ok(validateTicket({ ...valid, description: '   ' }).errors.description);
  assert.equal(validateTicket({ ...valid, description: 'x'.repeat(DESCRIPTION_MAX) }).errors.description, undefined);
  assert.ok(validateTicket({ ...valid, description: 'x'.repeat(DESCRIPTION_MAX + 1) }).errors.description);
});

test('kind, impact, module and window must be valid', () => {
  const { errors } = validateTicket({ ...valid, kind: 'otro', impact: 'mucho', module_key: 'nada' });
  assert.ok(errors.kind && errors.impact && errors.module_key);
  assert.ok(validateTicket({ ...valid, window_key: 'kardex' }).errors.window_key, 'kardex is not a window of Ventas');
  assert.deepEqual(validateTicket({ ...valid, module_key: 'general', window_key: '' }).errors, {});
});

test('editing only checks title and description', () => {
  assert.deepEqual(validateTicketEdit({ title: 'Nuevo título', description: 'Algo' }).errors, {});
  assert.ok(validateTicketEdit({ title: 'abc', description: '' }).errors.title);
});

test('comments are required and limited', () => {
  assert.ok(validateComment('  ').error);
  assert.equal(validateComment(' hola \r\n mundo ').body, 'hola \n mundo');
  assert.ok(validateComment('x'.repeat(5001)).error);
});

test('source url only accepts internal paths', () => {
  assert.equal(cleanSourceUrl('/pedidos/31/editar?x=1'), '/pedidos/31/editar?x=1');
  assert.equal(cleanSourceUrl('https://malo.com'), null);
  assert.equal(cleanSourceUrl('//malo.com'), null);
  assert.equal(cleanSourceUrl('/a"><script>'), null);
});

test('suggested priority follows the impact', () => {
  assert.equal(suggestedPriority('impide'), 'alta');
  assert.equal(suggestedPriority('retrasa'), 'media');
  assert.equal(suggestedPriority('molesta'), 'baja');
});

test('ticket code is TK-0001 and parses back', () => {
  assert.equal(ticketCode(1), 'TK-0001');
  assert.equal(ticketCode(12345), 'TK-12345');
  assert.equal(parseTicketCode('TK-0015'), 15);
  assert.equal(parseTicketCode('tk-15'), 15);
  assert.equal(parseTicketCode('15'), 15);
  assert.equal(parseTicketCode('TK-0'), null);
  assert.equal(parseTicketCode('PF-1'), null);
});

test('status transitions: no jump to Cerrado, rejected needs a reason, duplicate needs another ticket', () => {
  const t = { id: 7, status: 'nuevo' };
  assert.ok(checkStatusChange(t, 'cerrado'));
  assert.ok(checkStatusChange(t, 'resuelto'), 'Nuevo cannot jump to Resuelto');
  assert.equal(checkStatusChange(t, 'revision'), null);
  assert.ok(checkStatusChange(t, 'rechazado', { reason: '  ' }));
  assert.equal(checkStatusChange(t, 'rechazado', { reason: 'No aplica' }), null);
  assert.ok(checkStatusChange(t, 'duplicado'));
  assert.ok(checkStatusChange(t, 'duplicado', { duplicateOfId: 7 }));
  assert.equal(checkStatusChange(t, 'duplicado', { duplicateOfId: 3 }), null);
  assert.equal(checkStatusChange({ id: 1, status: 'desarrollo' }, 'resuelto'), null);
  assert.ok(checkStatusChange({ id: 1, status: 'nuevo' }, 'inventado'));
});

test('a closed ticket is reopened by a manager only after a 1 or 2 star rating', () => {
  assert.ok(checkStatusChange({ id: 1, status: 'cerrado', rating_score: 4 }, 'revision'));
  assert.equal(checkStatusChange({ id: 1, status: 'cerrado', rating_score: 2 }, 'revision'), null);
});

test('rating: integer 1 to 5, comment required with 1 or 2', () => {
  assert.deepEqual(validateRating('5', ''), { score: 5, comment: null });
  assert.deepEqual(validateRating(3, ' bien '), { score: 3, comment: 'bien' });
  assert.ok(validateRating('0', 'x').error);
  assert.ok(validateRating('6', 'x').error);
  assert.ok(validateRating('2.5', 'x').error);
  assert.ok(validateRating('', 'x').error);
  assert.ok(validateRating('2', '  ').error);
  assert.deepEqual(validateRating('1', 'No funciona'), { score: 1, comment: 'No funciona' });
  assert.ok(validateRating('4', 'x'.repeat(1001)).error);
});

test('only the author rates, once, and only a resolved ticket', () => {
  assert.equal(checkCanRate({ status: 'resuelto', created_by: 5 }, 5), null);
  assert.ok(checkCanRate({ status: 'resuelto', created_by: 5 }, 6));
  assert.ok(checkCanRate({ status: 'resuelto', created_by: 5, rating_score: 4 }, 5));
  assert.ok(checkCanRate({ status: 'desarrollo', created_by: 5 }, 5));
});

test('close without rating: resolved ticket, inactive author and a reason', () => {
  const t = { status: 'resuelto' };
  assert.equal(checkCloseWithoutRating(t, { authorActive: false, reason: 'Ya no trabaja aquí' }), null);
  assert.ok(checkCloseWithoutRating(t, { authorActive: true, reason: 'x' }), 'active author must rate');
  assert.ok(checkCloseWithoutRating(t, { authorActive: false, reason: ' ' }));
  assert.ok(checkCloseWithoutRating({ status: 'desarrollo' }, { authorActive: false, reason: 'x' }));
});

test('module and window from a url', () => {
  assert.deepEqual(locateUrl('/pedidos/31/editar'), { moduleKey: 'pedidos', windowKey: 'ordenes' });
  assert.deepEqual(locateUrl('/pedidos/proformas/5?x=1'), { moduleKey: 'pedidos', windowKey: 'proformas' });
  assert.deepEqual(locateUrl('/inventario/kardex'), { moduleKey: 'inventario', windowKey: 'kardex' });
  assert.deepEqual(locateUrl('/produccion/registro/realizada'), { moduleKey: 'produccion', windowKey: 'produccion_realizada' });
  assert.deepEqual(locateUrl('/pedidosx'), { moduleKey: 'general', windowKey: null });
  assert.deepEqual(locateUrl('/'), { moduleKey: 'general', windowKey: null });
});

test('search words drop short words and accents', () => {
  assert.deepEqual(searchWords('El Total Kg no se recalcula en la línea'), ['total', 'recalcula', 'linea']);
});

test('due date and overdue', () => {
  assert.deepEqual(parseDueDate(''), { date: null });
  assert.deepEqual(parseDueDate('2026-12-31'), { date: '2026-12-31' });
  assert.ok(parseDueDate('31/12/2026').error);
  assert.equal(isOverdue({ status: 'planificado', due_date: '2026-12-20' }, '2026-12-21'), true);
  assert.equal(isOverdue({ status: 'resuelto', due_date: '2026-12-20' }, '2026-12-21'), false);
  assert.equal(isOverdue({ status: 'desarrollo', due_date: '2026-12-21' }, '2026-12-21'), false);
});

test('period for each frequency', () => {
  assert.deepEqual(periodFor('2026-12-21', 'mensual'), { start: '2026-12-01', end: '2026-12-31', frequency: 'mensual', label: 'Diciembre 2026' });
  assert.equal(periodFor('2026-02-10', 'mensual').end, '2026-02-28');
  assert.equal(periodFor('2028-02-10', 'mensual').end, '2028-02-29');
  assert.deepEqual(periodFor('2026-04-15', 'bimestral'), { start: '2026-03-01', end: '2026-04-30', frequency: 'bimestral', label: '2.º bimestre 2026' });
  assert.deepEqual(periodFor('2026-12-21', 'trimestral'), { start: '2026-10-01', end: '2026-12-31', frequency: 'trimestral', label: '4.º trimestre 2026' });
  assert.deepEqual(periodFor('2026-06-30', 'semestral'), { start: '2026-01-01', end: '2026-06-30', frequency: 'semestral', label: '1.º semestre 2026' });
  assert.deepEqual(periodFor('2026-07-01', 'semestral').label, '2.º semestre 2026');
  assert.deepEqual(periodFor('2026-03-03', 'anual'), { start: '2026-01-01', end: '2026-12-31', frequency: 'anual', label: 'Año 2026' });
});

test('previous period is the day before the start', () => {
  const p = periodFor('2026-01-15', 'trimestral');
  assert.deepEqual(periodFor(addDays(p.start, -1), 'trimestral'), { start: '2025-10-01', end: '2025-12-31', frequency: 'trimestral', label: '4.º trimestre 2025' });
});

test('a frequency change applies from the next period', () => {
  const settings = { rating_frequency: 'mensual', frequency_since: null, pending_frequency: null, pending_from: null };
  const change = scheduleFrequencyChange(settings, 'trimestral', '2026-02-15');
  assert.deepEqual(change, { pending_frequency: 'trimestral', pending_from: '2026-03-01' });
  const s = { ...settings, ...change };
  // Antes del cambio rige la mensual; desde el 1 de marzo, la trimestral (primer periodo más corto: marzo).
  assert.deepEqual(currentPeriod(s, '2026-02-28').label, 'Febrero 2026');
  const march = currentPeriod(s, '2026-03-10');
  assert.equal(march.start, '2026-03-01');
  assert.equal(march.end, '2026-03-31');
  assert.equal(currentPeriod(s, '2026-04-02').label, '2.º trimestre 2026');
  const resolved = resolveFrequency(s, '2026-03-01');
  assert.equal(resolved.promoted, true);
  assert.equal(resolved.rating_frequency, 'trimestral');
  assert.equal(resolved.frequency_since, '2026-03-01');
  // Volver a elegir la vigente anula lo pendiente.
  assert.deepEqual(scheduleFrequencyChange(s, 'mensual', '2026-02-20'), { pending_frequency: null, pending_from: null });
  assert.ok(scheduleFrequencyChange(s, 'semanal', '2026-02-20').error);
});

test('period labels for uneven ranges', () => {
  assert.equal(periodLabel('2026-03-01', '2026-06-30'), 'mar–jun 2026');
});

test('"to rate" reminder: not the same day, then once a day until rated', () => {
  const t = { status: 'resuelto', rating_score: null, resolvedOn: '2026-12-20', remindedOn: null };
  assert.equal(ratingReminderDue(t, '2026-12-20'), false);
  assert.equal(ratingReminderDue(t, '2026-12-21'), true);
  assert.equal(ratingReminderDue({ ...t, remindedOn: '2026-12-21' }, '2026-12-21'), false);
  assert.equal(ratingReminderDue({ ...t, remindedOn: '2026-12-21' }, '2026-12-22'), true);
  assert.equal(ratingReminderDue({ ...t, rating_score: 4 }, '2026-12-22'), false);
  assert.equal(ratingReminderDue({ ...t, status: 'cerrado' }, '2026-12-22'), false);
});

test('period reminder: first days of the period, once', () => {
  const p = periodFor('2026-12-01', 'mensual');
  assert.equal(periodReminderDue(p, '2026-12-01', null), true);
  assert.equal(periodReminderDue(p, '2026-12-01', '2026-12-01'), false);
  assert.equal(periodReminderDue(p, '2026-12-03', '2026-11-01'), true);
  assert.equal(periodReminderDue(p, '2026-12-21', '2026-11-01'), false);
});

test('author is shown as "Anónimo" when hidden', () => {
  assert.equal(displayAuthor('Ana', true), 'Ana');
  assert.equal(displayAuthor('Ana', false), ANONYMOUS);
  assert.equal(ANONYMOUS, 'Anónimo');
});

test('average with one decimal, variation and distribution', () => {
  assert.equal(average([4, 5, 5]), 4.7);
  assert.equal(average([]), null);
  assert.equal(variation(4.7, 4.2), 0.5);
  assert.equal(variation(3.1, 3.6), -0.5);
  assert.equal(variation(4, null), null);
  assert.deepEqual(distribution([1, 5, 5, 3]), [1, 0, 1, 0, 2]);
});

test('ticket notices: module, defaults and locked reminder', () => {
  assert.equal(notificationModule('tickets').color, '#0891b2');
  assert.equal(defaultScope('ticket_creado', { isTicketManager: true }), 'all');
  assert.equal(defaultScope('ticket_creado', { isAdmin: true }), 'all');
  assert.equal(defaultScope('ticket_creado', {}), 'none');
  assert.equal(defaultScope('ticket_estado', { isAdmin: true }), 'mine');
  assert.equal(defaultScope('ticket_comentario', {}), 'mine');
  assert.equal(isLockedType('ticket_valorar_pendiente'), true);
  assert.equal(normalizeScope('ticket_valorar_pendiente', 'none'), 'mine');
  assert.equal(normalizeScope('ticket_asignado', 'all'), 'mine');
  assert.match(describeNotification('ticket_valorar_pendiente', { code: 'TK-0015', title: 'X' }).text, /TK-0015/);
  assert.equal(describeNotification('ticket_valoracion_baja', { code: 'TK-0001', score: 1 }).tone, 'warning');
});
