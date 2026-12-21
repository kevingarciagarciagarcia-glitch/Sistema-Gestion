// Tickets: consultas (lista, detalle, crear, editar, votar, comentar, gestionar, valorar, adjuntos,
// parecidos) y avisos. Las reglas sin base están en tickets.js.
import db from './db/index.js';
import { inTransaction } from './einvoice/invoiceStore.js';
import {
  FINAL_STATUSES, OPEN_STATUSES, PRIORITIES, impactOf, kindOf, moduleOf, searchWords, statusOf, suggestedPriority, ticketCode
} from './tickets.js';

export { inTransaction };

const NAME = (alias) => `COALESCE(NULLIF(TRIM(${alias}.full_name), ''), ${alias}.username)`;

// Columnas de un ticket con las fechas como texto (AAAA-MM-DD) y los nombres de autor y responsable.
const TICKET_COLUMNS = `
  t.id, t.code, t.kind, t.title, t.description, t.module_key, t.window_key, t.source_url, t.impact, t.priority,
  t.status, t.status_reason, t.closed_without_rating, t.duplicate_of, t.assignee_id, t.created_by, t.vote_count,
  to_char(t.due_date, 'YYYY-MM-DD') AS due_date,
  t.created_at, t.updated_at, t.resolved_at, t.closed_at, t.rated_at, t.rating_score, t.rating_comment,
  to_char(t.resolved_at AT TIME ZONE 'America/Guayaquil', 'YYYY-MM-DD') AS resolved_on,
  to_char(t.rating_reminded_on, 'YYYY-MM-DD') AS rating_reminded_on,
  ${NAME('a')} AS author_name, (a.is_active = 1) AS author_active,
  ${NAME('g')} AS assignee_name,
  d.code AS duplicate_code
`;
const TICKET_FROM = `
  FROM tickets t
  LEFT JOIN users a ON a.id = t.created_by
  LEFT JOIN users g ON g.id = t.assignee_id
  LEFT JOIN tickets d ON d.id = t.duplicate_of
`;

export async function findTicket(id, executor = db) {
  if (!id) return null;
  return executor.prepare(`SELECT ${TICKET_COLUMNS} ${TICKET_FROM} WHERE t.id = ?`).get(id) || null;
}

// Para cambios: bloquea la fila hasta el fin de la transacción.
export async function lockTicket(tx, id) {
  const row = await tx.prepare('SELECT id FROM tickets WHERE id = ? FOR UPDATE').get(id);
  return row ? findTicket(id, tx) : null;
}

// ---------------------------------------------------------------- Lista

const ORDER_SQL = {
  votos: 't.vote_count DESC, t.created_at DESC',
  recientes: 't.created_at DESC',
  prioridad: `CASE t.priority ${PRIORITIES.map((p) => `WHEN '${p.key}' THEN ${p.rank}`).join(' ')} END DESC, t.vote_count DESC, t.created_at DESC`,
  fecha: 't.due_date ASC NULLS LAST, t.created_at DESC'
};

// filters: { estado, tipo, modulo, responsable, mios, votados, q, orden }. isManager: ve las notas internas.
function listQuery(userId, filters, isManager) {
  const where = [];
  const params = [userId, isManager];
  const estado = filters.estado || 'abiertos';
  if (estado === 'abiertos') {
    where.push('t.status = ANY(?::text[])');
    params.push(OPEN_STATUSES);
  } else if (estado === 'por_valorar') {
    where.push("t.status = 'resuelto'");
  } else if (statusOf(estado)) {
    where.push('t.status = ?');
    params.push(estado);
  }
  if (kindOf(filters.tipo)) { where.push('t.kind = ?'); params.push(filters.tipo); }
  if (moduleOf(filters.modulo)) { where.push('t.module_key = ?'); params.push(filters.modulo); }
  if (filters.responsable === 'ninguno') where.push('t.assignee_id IS NULL');
  else if (/^\d{1,9}$/.test(String(filters.responsable || ''))) { where.push('t.assignee_id = ?'); params.push(Number(filters.responsable)); }
  if (filters.mios) { where.push('t.created_by = ?'); params.push(userId); }
  if (filters.votados) { where.push('EXISTS (SELECT 1 FROM ticket_votes v WHERE v.ticket_id = t.id AND v.user_id = ?)'); params.push(userId); }
  const q = String(filters.q || '').trim().slice(0, 100);
  if (q) {
    const idFromCode = /^(?:tk-?)?0*(\d{1,9})$/i.exec(q);
    where.push(`(${idFromCode ? 't.id = ? OR ' : ''}t.title ILIKE ? OR t.description ILIKE ?)`);
    if (idFromCode) params.push(Number(idFromCode[1]));
    const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    params.push(like, like);
  }
  const order = ORDER_SQL[filters.orden] || ORDER_SQL.votos;
  const sql = `
    SELECT ${TICKET_COLUMNS},
      EXISTS (SELECT 1 FROM ticket_votes v WHERE v.ticket_id = t.id AND v.user_id = ?) AS voted,
      (SELECT COUNT(*)::int FROM ticket_comments c WHERE c.ticket_id = t.id AND (NOT c.is_internal OR ?::boolean)) AS comment_count
    ${TICKET_FROM}
    ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
    ORDER BY ${order}
  `;
  return { sql, params };
}

export async function listTickets(userId, filters, isManager, limit = 300) {
  const { sql, params } = listQuery(userId, filters, isManager);
  return db.prepare(`${sql} LIMIT ${Number(limit) | 0}`).all(...params);
}

// Cuántos tickets hay por estado (para las pestañas de la lista).
export async function statusCounts() {
  const rows = await db.prepare('SELECT status, COUNT(*)::int AS n FROM tickets GROUP BY status').all();
  return Object.fromEntries(rows.map((r) => [r.status, r.n]));
}

// Resueltos que el usuario todavía debe valorar.
export async function pendingRatingsOf(userId) {
  const row = await db.prepare("SELECT COUNT(*)::int AS n FROM tickets WHERE created_by = ? AND status = 'resuelto' AND rating_score IS NULL").get(userId);
  return row.n;
}

// Usuarios activos que pueden gestionar tickets (responsables posibles).
export async function ticketManagers() {
  return db.prepare(`
    SELECT u.id, ${NAME('u')} AS name FROM users u
    WHERE u.is_active = 1 AND user_can(u.id, 'tickets_gestionar', 'modificar')
    ORDER BY 2
  `).all();
}

// ---------------------------------------------------------------- Detalle

export async function ticketDetail(ticket, userId, isManager) {
  const [comments, events, attachments, voters, myVote] = await Promise.all([
    db.prepare(`
      SELECT c.id, c.body, c.is_internal, c.created_at, c.user_id, ${NAME('u')} AS author_name
      FROM ticket_comments c LEFT JOIN users u ON u.id = c.user_id
      WHERE c.ticket_id = ? AND (NOT c.is_internal OR ?::boolean)
      ORDER BY c.id
    `).all(ticket.id, isManager),
    db.prepare(`
      SELECT e.id, e.field, e.old_value, e.new_value, e.created_at, ${NAME('u')} AS user_name
      FROM ticket_events e LEFT JOIN users u ON u.id = e.user_id
      WHERE e.ticket_id = ? ORDER BY e.id
    `).all(ticket.id),
    // Adjuntos del ticket y de los comentarios que el usuario puede ver.
    db.prepare(`
      SELECT a.id, a.comment_id, a.filename, a.mime, a.size
      FROM ticket_attachments a LEFT JOIN ticket_comments c ON c.id = a.comment_id
      WHERE a.ticket_id = ? AND (a.comment_id IS NULL OR NOT c.is_internal OR ?::boolean)
      ORDER BY a.id
    `).all(ticket.id, isManager),
    db.prepare(`
      SELECT u.id, ${NAME('u')} AS name FROM ticket_votes v JOIN users u ON u.id = v.user_id
      WHERE v.ticket_id = ? ORDER BY v.created_at
    `).all(ticket.id),
    db.prepare('SELECT 1 AS x FROM ticket_votes WHERE ticket_id = ? AND user_id = ?').get(ticket.id, userId)
  ]);
  return { comments, events, attachments, voters, voted: Boolean(myVote) };
}

// Un adjunto, solo si quien lo pide puede ver el ticket (y la nota interna, si es de una).
export async function findAttachment(id, isManager) {
  return db.prepare(`
    SELECT a.data, a.mime, a.filename FROM ticket_attachments a LEFT JOIN ticket_comments c ON c.id = a.comment_id
    WHERE a.id = ? AND (a.comment_id IS NULL OR NOT c.is_internal OR ?::boolean)
  `).get(id, isManager) || null;
}

// ---------------------------------------------------------------- Avisos

// Autor, votantes y responsable del ticket (para «solo los míos»).
async function involvedUsers(executor, ticket, { author = true, voters = true, assignee = true } = {}) {
  const ids = new Set();
  if (author && ticket.created_by) ids.add(Number(ticket.created_by));
  if (assignee && ticket.assignee_id) ids.add(Number(ticket.assignee_id));
  if (voters) {
    const rows = await executor.prepare('SELECT user_id FROM ticket_votes WHERE ticket_id = ?').all(ticket.id);
    rows.forEach((r) => ids.add(Number(r.user_id)));
  }
  return [...ids];
}

// Guarda un aviso de ticket; quién lo recibe lo decide emit_ticket_notification (notificationsSchema.js).
export async function notifyTicket(executor, type, ticket, { related = [], gestoresOnly = false, actor = null, extra = {}, window = 'tickets', action = 'consultar' } = {}) {
  const data = { ticket_id: ticket.id, code: ticket.code, title: ticket.title, ...extra };
  const row = await executor.prepare('SELECT emit_ticket_notification(?, ?::jsonb, ?, ?::int[], ?, ?, ?, ?, ?) AS id').get(
    type, JSON.stringify(data), `/tickets/${ticket.code}`, related, gestoresOnly, actor?.id || null, actor?.name || null, window, action
  );
  return row?.id || null;
}

async function addEvent(executor, ticketId, userId, field, oldValue, newValue) {
  await executor.prepare('INSERT INTO ticket_events (ticket_id, user_id, field, old_value, new_value) VALUES (?, ?, ?, ?, ?)')
    .run(ticketId, userId || null, field, oldValue ?? null, newValue ?? null);
}

async function saveAttachments(executor, ticketId, commentId, files, userId) {
  for (const f of files) {
    await executor.prepare(`
      INSERT INTO ticket_attachments (ticket_id, comment_id, filename, mime, size, data, uploaded_by) VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(ticketId, commentId, f.filename, f.mime, f.size, f.data, userId);
  }
}

// ---------------------------------------------------------------- Crear, editar, eliminar

// value: datos validados con validateTicket. El autor vota su propio ticket al crearlo.
export async function createTicket(value, user, files, actor) {
  return inTransaction(async (tx) => {
    const row = await tx.prepare(`
      WITH n AS (SELECT nextval(pg_get_serial_sequence('tickets', 'id')) AS id)
      INSERT INTO tickets (id, code, kind, title, description, module_key, window_key, source_url, impact, priority, created_by, vote_count)
      SELECT n.id, 'TK-' || lpad(n.id::text, 4, '0'), ?, ?, ?, ?, ?, ?, ?, ?, ?, 1 FROM n
      RETURNING id
    `).get(value.kind, value.title, value.description, value.module_key, value.window_key, value.source_url, value.impact,
      suggestedPriority(value.impact), user.id);
    await tx.prepare('INSERT INTO ticket_votes (ticket_id, user_id) VALUES (?, ?)').run(row.id, user.id);
    await saveAttachments(tx, row.id, null, files, user.id);
    const ticket = await findTicket(row.id, tx);
    await notifyTicket(tx, 'ticket_creado', ticket, {
      actor,
      extra: { kind_label: kindOf(ticket.kind)?.label, module_label: moduleOf(ticket.module_key)?.label, impact_label: impactOf(ticket.impact)?.label }
    });
    return ticket;
  });
}

export async function updateTicketText(ticketId, value, userId) {
  return inTransaction(async (tx) => {
    await tx.prepare('UPDATE tickets SET title = ?, description = ?, updated_at = now() WHERE id = ?').run(value.title, value.description, ticketId);
    await addEvent(tx, ticketId, userId, 'edited', null, null);
  });
}

export async function deleteTicket(ticketId) {
  await db.prepare('DELETE FROM tickets WHERE id = ?').run(ticketId);
}

// ---------------------------------------------------------------- Votos

// Vota o quita el voto. Devuelve { voted, votes }.
export async function toggleVote(ticketId, userId) {
  return inTransaction(async (tx) => {
    await tx.prepare('SELECT id FROM tickets WHERE id = ? FOR UPDATE').get(ticketId);
    const removed = await tx.prepare('DELETE FROM ticket_votes WHERE ticket_id = ? AND user_id = ?').run(ticketId, userId);
    if (!removed.changes) await tx.prepare('INSERT INTO ticket_votes (ticket_id, user_id) VALUES (?, ?)').run(ticketId, userId);
    const row = await tx.prepare(`
      UPDATE tickets SET vote_count = (SELECT COUNT(*) FROM ticket_votes WHERE ticket_id = ?) WHERE id = ? RETURNING vote_count
    `).get(ticketId, ticketId);
    return { voted: !removed.changes, votes: row.vote_count };
  });
}

// ---------------------------------------------------------------- Comentarios

export async function addComment(ticket, user, body, internal, files, actor) {
  return inTransaction(async (tx) => {
    const row = await tx.prepare('INSERT INTO ticket_comments (ticket_id, user_id, body, is_internal) VALUES (?, ?, ?, ?) RETURNING id')
      .get(ticket.id, user.id, body, internal);
    await saveAttachments(tx, ticket.id, row.id, files, user.id);
    await tx.prepare('UPDATE tickets SET updated_at = now() WHERE id = ?').run(ticket.id);
    await notifyTicket(tx, 'ticket_comentario', ticket, {
      related: await involvedUsers(tx, ticket), gestoresOnly: internal, actor, extra: { internal }
    });
    return row.id;
  });
}

// ---------------------------------------------------------------- Gestión (estado, prioridad, responsable, fecha)

// changes: { status, reason, duplicateOf (ticket), priority, assigneeId, assigneeName, dueDate }; solo lo que cambia.
// Devuelve la lista de cambios para el Log de Actividades.
export async function manageTicket(ticketId, changes, user, actor) {
  return inTransaction(async (tx) => {
    const t = await lockTicket(tx, ticketId);
    const log = [];
    const sets = [];
    const params = [];
    const set = (sql, ...values) => { sets.push(sql); params.push(...values); };

    if (changes.status && changes.status !== t.status) {
      const to = changes.status;
      set('status = ?', to);
      if (to === 'resuelto') set('resolved_at = now(), rating_reminded_on = NULL');
      if (to === 'rechazado') set('status_reason = ?', changes.reason);
      if (['revision', 'nuevo', 'planificado', 'desarrollo'].includes(to)) set('resolved_at = NULL, closed_at = NULL, rating_reminded_on = NULL');
      if (to === 'duplicado') set('duplicate_of = ?', changes.duplicateOf.id);
      else set('duplicate_of = NULL');
      if (t.status === 'cerrado') {
        // Reabrir un cerrado con nota baja: se quita la valoración para que pueda valorarlo de nuevo.
        set('rating_score = NULL, rating_comment = NULL, rated_at = NULL, closed_without_rating = false');
        await addEvent(tx, t.id, user.id, 'rating_cleared', String(t.rating_score ?? ''), null);
      }
      await addEvent(tx, t.id, user.id, 'status', t.status, to);
      if (to === 'rechazado') await addEvent(tx, t.id, user.id, 'reason', null, changes.reason);
      if (to === 'duplicado') await addEvent(tx, t.id, user.id, 'duplicate_of', null, changes.duplicateOf.code);
      log.push(`estado ${statusOf(t.status).label} → ${statusOf(to).label}`);
    }
    if (changes.priority && changes.priority !== t.priority) {
      set('priority = ?', changes.priority);
      await addEvent(tx, t.id, user.id, 'priority', t.priority, changes.priority);
      log.push(`prioridad ${changes.priority}`);
    }
    const assigneeChanged = changes.assigneeId !== undefined && (changes.assigneeId || null) !== (t.assignee_id || null);
    if (assigneeChanged) {
      set('assignee_id = ?', changes.assigneeId || null);
      await addEvent(tx, t.id, user.id, 'assignee', t.assignee_name, changes.assigneeName || null);
      log.push(`responsable ${changes.assigneeName || 'ninguno'}`);
    }
    if (changes.dueDate !== undefined && (changes.dueDate || null) !== (t.due_date || null)) {
      set('due_date = ?', changes.dueDate || null);
      await addEvent(tx, t.id, user.id, 'due_date', t.due_date, changes.dueDate || null);
      log.push(`fecha objetivo ${changes.dueDate || 'ninguna'}`);
    }
    if (!sets.length) return { ticket: t, log };

    await tx.prepare(`UPDATE tickets SET ${sets.join(', ')}, updated_at = now() WHERE id = ?`).run(...params, t.id);

    // Duplicado: los votos pasan al ticket original.
    if (changes.status === 'duplicado' && t.status !== 'duplicado') {
      await tx.prepare(`
        INSERT INTO ticket_votes (ticket_id, user_id, created_at)
        SELECT ?, user_id, created_at FROM ticket_votes WHERE ticket_id = ? ON CONFLICT DO NOTHING
      `).run(changes.duplicateOf.id, t.id);
      await tx.prepare('UPDATE tickets SET vote_count = (SELECT COUNT(*) FROM ticket_votes WHERE ticket_id = ?) WHERE id = ?')
        .run(changes.duplicateOf.id, changes.duplicateOf.id);
    }

    const updated = await findTicket(t.id, tx);
    if (changes.status && changes.status !== t.status) {
      await notifyTicket(tx, 'ticket_estado', updated, {
        related: await involvedUsers(tx, updated, { assignee: false }), actor,
        extra: { status: updated.status, status_label: statusOf(updated.status).label, ask_rating: updated.status === 'resuelto' }
      });
    }
    if (assigneeChanged && updated.assignee_id) {
      await notifyTicket(tx, 'ticket_asignado', updated, { related: [Number(updated.assignee_id)], actor });
    }
    return { ticket: updated, log };
  });
}

// El autor lo reabre desde Resuelto con un comentario: vuelve a En revisión.
export async function reopenByAuthor(ticket, user, body, actor) {
  return inTransaction(async (tx) => {
    const t = await lockTicket(tx, ticket.id);
    if (t.status !== 'resuelto') return { error: 'Solo se reabre un ticket Resuelto.' };
    await tx.prepare(`
      UPDATE tickets SET status = 'revision', resolved_at = NULL, rating_reminded_on = NULL, updated_at = now() WHERE id = ?
    `).run(t.id);
    await tx.prepare('INSERT INTO ticket_comments (ticket_id, user_id, body) VALUES (?, ?, ?)').run(t.id, user.id, body);
    await addEvent(tx, t.id, user.id, 'reopened', null, null);
    await addEvent(tx, t.id, user.id, 'status', 'resuelto', 'revision');
    const updated = await findTicket(t.id, tx);
    await notifyTicket(tx, 'ticket_estado', updated, {
      related: await involvedUsers(tx, updated), actor, extra: { status: 'revision', status_label: statusOf('revision').label }
    });
    return { ticket: updated };
  });
}

// ---------------------------------------------------------------- Valoración del ticket

// Lo valora su autor: pasa a Cerrado. Con 1 o 2 estrellas avisa a los gestores.
export async function rateTicket(ticket, user, score, comment, actor) {
  return inTransaction(async (tx) => {
    const t = await lockTicket(tx, ticket.id);
    if (t.status !== 'resuelto' || t.rating_score) return { error: 'Este ticket ya no está por valorar.' };
    await tx.prepare(`
      UPDATE tickets SET rating_score = ?, rating_comment = ?, rated_at = now(), status = 'cerrado', closed_at = now(), updated_at = now()
      WHERE id = ?
    `).run(score, comment, t.id);
    await addEvent(tx, t.id, user.id, 'rating', null, String(score));
    await addEvent(tx, t.id, user.id, 'status', 'resuelto', 'cerrado');
    const updated = await findTicket(t.id, tx);
    if (score <= 2) {
      await notifyTicket(tx, 'ticket_valoracion_baja', updated, {
        related: updated.assignee_id ? [Number(updated.assignee_id)] : [], actor, extra: { score, comment }
      });
    }
    return { ticket: updated };
  });
}

// El autor está inactivo: un gestor lo cierra con motivo; no cuenta en la satisfacción.
export async function closeWithoutRating(ticket, user, reason) {
  return inTransaction(async (tx) => {
    const t = await lockTicket(tx, ticket.id);
    if (t.status !== 'resuelto') return { error: 'Solo se cierra sin valoración un ticket Resuelto.' };
    await tx.prepare(`
      UPDATE tickets SET status = 'cerrado', closed_without_rating = true, status_reason = ?, closed_at = now(), updated_at = now()
      WHERE id = ?
    `).run(reason, t.id);
    await addEvent(tx, t.id, user.id, 'closed_without_rating', null, reason);
    await addEvent(tx, t.id, user.id, 'status', 'resuelto', 'cerrado');
    return { ticket: await findTicket(t.id, tx) };
  });
}

// ---------------------------------------------------------------- Parecidos

// Tickets abiertos con palabras del título en común (del mismo módulo si se indica).
export async function similarTickets(title, moduleKey, excludeId = null, limit = 5) {
  const words = searchWords(title);
  if (!words.length) return [];
  const norm = "translate(lower(t.title), 'áéíóúüñ', 'aeiouun')";
  const score = words.map(() => `(CASE WHEN ${norm} LIKE ? THEN 1 ELSE 0 END)`).join(' + ');
  const rows = await db.prepare(`
    SELECT t.id, t.code, t.title, t.status, t.vote_count, t.module_key, ${score} AS score
    FROM tickets t
    WHERE t.status = ANY(?::text[]) AND (?::text IS NULL OR t.module_key = ?::text) AND (?::int IS NULL OR t.id <> ?::int)
    ORDER BY score DESC, t.vote_count DESC
    LIMIT 20
  `).all(...words.map((w) => `%${w}%`), OPEN_STATUSES, moduleKey || null, moduleKey || null, excludeId, excludeId);
  return rows.filter((r) => r.score > 0).slice(0, limit).map((r) => ({ ...r, url: `/tickets/${r.code}` }));
}

// ---------------------------------------------------------------- Recordatorios

// Resueltos sin valorar: un aviso al autor por día, desde el día siguiente al Resuelto.
// Marca y avisa en la misma transacción para no repetir si dos procesos revisan a la vez.
export async function remindPendingRatings(today) {
  return inTransaction(async (tx) => {
    const rows = await tx.prepare(`
      UPDATE tickets SET rating_reminded_on = ?::date
      WHERE status = 'resuelto' AND rating_score IS NULL AND created_by IS NOT NULL AND resolved_at IS NOT NULL
        AND (resolved_at AT TIME ZONE 'America/Guayaquil')::date < ?::date
        AND (rating_reminded_on IS NULL OR rating_reminded_on < ?::date)
      RETURNING id
    `).all(today, today, today);
    for (const r of rows) {
      const t = await findTicket(r.id, tx);
      await notifyTicket(tx, 'ticket_valorar_pendiente', t, { related: [Number(t.created_by)] });
    }
    return rows.length;
  });
}

export const isFinal = (status) => FINAL_STATUSES.includes(status);
export { ticketCode };
