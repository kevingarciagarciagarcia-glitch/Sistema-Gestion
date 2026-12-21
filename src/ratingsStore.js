// Valoración por módulo: configuración (frecuencia, mostrar autor, recordatorio), valoraciones de
// cada usuario por periodo y la tabla de valoración. Las reglas de periodos están en tickets.js.
import db from './db/index.js';
import { MODULES } from './permissions.js';
import { inTransaction } from './einvoice/invoiceStore.js';
import {
  OPEN_STATUSES, average, currentPeriod, displayAuthor, distribution, periodReminderDue, resolveFrequency, storedPeriod, variation
} from './tickets.js';

const NAME = (alias) => `COALESCE(NULLIF(TRIM(${alias}.full_name), ''), ${alias}.username)`;

// ---------------------------------------------------------------- Configuración

const SETTINGS_SQL = `
  SELECT rating_frequency, to_char(frequency_since, 'YYYY-MM-DD') AS frequency_since,
    pending_frequency, to_char(pending_from, 'YYYY-MM-DD') AS pending_from,
    show_rating_author, period_reminder, to_char(period_reminded_start, 'YYYY-MM-DD') AS period_reminded_start,
    updated_at, ${NAME('u')} AS updated_by_name
  FROM ticket_settings s LEFT JOIN users u ON u.id = s.updated_by WHERE s.id = 1
`;

// Configuración vigente hoy. Si el cambio de frecuencia pendiente ya empezó, se guarda como vigente.
export async function getSettings(today) {
  const row = await db.prepare(SETTINGS_SQL).get();
  const resolved = resolveFrequency(row, today);
  if (resolved.promoted) {
    await db.prepare(`
      UPDATE ticket_settings SET rating_frequency = ?, frequency_since = ?::date, pending_frequency = NULL, pending_from = NULL
      WHERE id = 1 AND pending_frequency IS NOT NULL
    `).run(resolved.rating_frequency, resolved.frequency_since);
  }
  return resolved;
}

export async function saveSettings({ pending_frequency, pending_from, show_rating_author, period_reminder }, userId) {
  await db.prepare(`
    UPDATE ticket_settings SET pending_frequency = ?, pending_from = ?::date, show_rating_author = ?, period_reminder = ?,
      updated_by = ?, updated_at = now()
    WHERE id = 1
  `).run(pending_frequency, pending_from, show_rating_author, period_reminder, userId);
}

// ---------------------------------------------------------------- Valoraciones del usuario

export async function userRatings(userId, periodStart) {
  const rows = await db.prepare('SELECT module_key, score, comment FROM module_ratings WHERE user_id = ? AND period_start = ?::date')
    .all(userId, periodStart);
  return Object.fromEntries(rows.map((r) => [r.module_key, r]));
}

// entries: [{ module_key, score, comment }] ya validadas. Una por usuario, módulo y periodo: se actualiza.
export async function saveRatings(userId, period, entries) {
  return inTransaction(async (tx) => {
    for (const e of entries) {
      await tx.prepare(`
        INSERT INTO module_ratings (user_id, module_key, period_start, period_end, score, comment)
        VALUES (?, ?, ?::date, ?::date, ?, ?)
        ON CONFLICT (user_id, module_key, period_start)
        DO UPDATE SET score = EXCLUDED.score, comment = EXCLUDED.comment, period_end = EXCLUDED.period_end, updated_at = now()
      `).run(userId, e.module_key, period.start, period.end, e.score, e.comment);
    }
    return entries.length;
  });
}

// ---------------------------------------------------------------- Tabla de valoración

// Periodos con valoraciones guardadas, del más reciente al más antiguo (más el actual).
export async function ratingPeriods(current) {
  const rows = await db.prepare(`
    SELECT DISTINCT to_char(period_start, 'YYYY-MM-DD') AS start, to_char(period_end, 'YYYY-MM-DD') AS "end"
    FROM module_ratings ORDER BY 1 DESC
  `).all();
  const list = rows.map((r) => storedPeriod(r.start, r.end));
  if (!list.some((p) => p.start === current.start)) list.unshift(current);
  return list.sort((a, b) => (a.start < b.start ? 1 : -1));
}

async function previousPeriodStart(start) {
  const row = await db.prepare("SELECT to_char(MAX(period_start), 'YYYY-MM-DD') AS start FROM module_ratings WHERE period_start < ?::date").get(start);
  return row?.start || null;
}

// Filas de la tabla (una por módulo y «Sistema completo») y observaciones del periodo.
export async function ratingTable(period, showAuthor) {
  const prevStart = await previousPeriodStart(period.start);
  const [ratings, prevRows, openRows, satisfactionRows, ticketRatings] = await Promise.all([
    db.prepare(`
      SELECT r.user_id, r.module_key, r.score, r.comment, r.updated_at, ${NAME('u')} AS author
      FROM module_ratings r LEFT JOIN users u ON u.id = r.user_id
      WHERE r.period_start = ?::date ORDER BY r.updated_at DESC
    `).all(period.start),
    prevStart ? db.prepare('SELECT module_key, score FROM module_ratings WHERE period_start = ?::date').all(prevStart) : [],
    db.prepare('SELECT module_key, COUNT(*)::int AS n FROM tickets WHERE status = ANY(?::text[]) GROUP BY module_key').all(OPEN_STATUSES),
    db.prepare(`
      SELECT module_key, rating_score FROM tickets
      WHERE status = 'cerrado' AND NOT closed_without_rating AND rating_score IS NOT NULL
        AND (rated_at AT TIME ZONE 'America/Guayaquil')::date BETWEEN ?::date AND ?::date
    `).all(period.start, period.end),
    db.prepare(`
      SELECT t.code, t.title, t.module_key, t.rating_score AS score, t.rating_comment AS comment, t.rated_at, ${NAME('u')} AS author
      FROM tickets t LEFT JOIN users u ON u.id = t.created_by
      WHERE t.status = 'cerrado' AND NOT t.closed_without_rating AND t.rating_score IS NOT NULL
        AND (t.rated_at AT TIME ZONE 'America/Guayaquil')::date BETWEEN ?::date AND ?::date
      ORDER BY t.rated_at DESC
    `).all(period.start, period.end)
  ]);
  const openBy = Object.fromEntries(openRows.map((r) => [r.module_key, r.n]));
  const pick = (list, key) => (key ? list.filter((r) => r.module_key === key) : list);
  const build = (key, label, icon) => {
    const mine = pick(ratings, key);
    const scores = mine.map((r) => r.score);
    const avg = average(scores);
    const prevAvg = prevStart ? average(pick(prevRows, key).map((r) => r.score)) : null;
    const last = mine.find((r) => r.comment);
    return {
      key, label, icon,
      average: avg,
      percent: avg === null ? 0 : Math.round((avg / 5) * 100),
      // Opiniones: cuántos usuarios valoraron (en «Sistema completo», sin repetir a quien valoró varios módulos).
      count: key ? scores.length : new Set(mine.map((r) => r.user_id)).size,
      variation: variation(avg, prevAvg),
      previous: prevAvg,
      distribution: distribution(scores),
      lastComment: last ? { text: last.comment, author: displayAuthor(last.author, showAuthor), at: last.updated_at } : null,
      openTickets: key ? (openBy[key] || 0) : Object.values(openBy).reduce((a, b) => a + b, 0),
      satisfaction: average(pick(satisfactionRows, key).map((r) => r.rating_score)),
      satisfactionCount: pick(satisfactionRows, key).length
    };
  };
  const rows = MODULES.map((m) => build(m.key, m.label, m.icon));
  const total = build(null, 'Sistema completo', '🧩');
  const observations = ratings.filter((r) => r.comment).map((r) => ({
    module_key: r.module_key, score: r.score, comment: r.comment, at: r.updated_at, author: displayAuthor(r.author, showAuthor)
  }));
  const ticketObservations = ticketRatings.map((r) => ({ ...r, author: displayAuthor(r.author, showAuthor) }));
  return { rows, total, observations, ticketObservations, previous: prevStart };
}

// ---------------------------------------------------------------- Recordatorio de inicio de periodo

// Una vez por periodo, los primeros días: avisa a quien puede valorar y todavía no valoró nada.
export async function remindPeriodStart(today) {
  const settings = await getSettings(today);
  if (!settings.period_reminder) return 0;
  const period = currentPeriod(settings, today);
  if (!periodReminderDue(period, today, settings.period_reminded_start)) return 0;
  return inTransaction(async (tx) => {
    const claimed = await tx.prepare(`
      UPDATE ticket_settings SET period_reminded_start = ?::date
      WHERE id = 1 AND period_reminded_start IS DISTINCT FROM ?::date RETURNING id
    `).get(period.start, period.start);
    if (!claimed) return 0;
    const users = await tx.prepare(`
      SELECT u.id FROM users u
      WHERE u.is_active = 1 AND user_can(u.id, 'valoracion', 'agregar')
        AND NOT EXISTS (SELECT 1 FROM module_ratings r WHERE r.user_id = u.id AND r.period_start = ?::date)
    `).all(period.start);
    if (!users.length) return 0;
    await tx.prepare('SELECT emit_ticket_notification(?, ?::jsonb, ?, ?::int[], false, NULL, NULL, ?, ?)').get(
      'ticket_valorar_modulos', JSON.stringify({ period: period.label }), '/tickets/valoracion/valorar',
      users.map((u) => u.id), 'valoracion', 'agregar'
    );
    return users.length;
  });
}
