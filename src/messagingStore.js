// Consultas de la Mensajería.
import { displayName, formatMessageTime, orderedPair, previewText } from './messaging.js';

// Usuarios activos que pueden usar la Mensajería: perfil Administrador (fijo) o con
// permiso «Mensajes › Consultar».
const CHAT_USERS_SQL = `
  SELECT u.id, u.username, u.full_name
  FROM users u
  LEFT JOIN profiles p ON p.id = u.profile_id
  WHERE u.is_active = 1
    AND (p.is_fixed = 1 OR EXISTS (
      SELECT 1 FROM profile_permissions pp
      WHERE pp.profile_id = u.profile_id AND pp.window_key = 'mensajes' AND pp.action = 'consultar'
    ))
`;

export async function listChatUsers(db, meId) {
  const rows = await db.prepare(`${CHAT_USERS_SQL} AND u.id <> ? ORDER BY COALESCE(NULLIF(u.full_name, ''), u.username)`).all(meId);
  return rows.map((u) => ({ ...u, name: displayName(u) }));
}

// El destinatario existe, está activo y puede usar la Mensajería.
export async function findChatUser(db, userId) {
  const user = await db.prepare(`${CHAT_USERS_SQL} AND u.id = ?`).get(userId);
  return user ? { ...user, name: displayName(user) } : null;
}

// Cualquier usuario (aunque esté inactivo), para mostrar el historial con él.
export async function findAnyUser(db, userId) {
  const user = await db.prepare('SELECT id, username, full_name, is_active FROM users WHERE id = ?').get(userId);
  return user ? { ...user, name: displayName(user) } : null;
}

export async function findConversation(db, meId, otherId) {
  const pair = orderedPair(meId, otherId);
  if (!pair) return null;
  return db.prepare('SELECT * FROM conversations WHERE user_a = ? AND user_b = ?').get(...pair);
}

async function findOrCreateConversation(tx, meId, otherId) {
  const pair = orderedPair(meId, otherId);
  await tx.prepare('INSERT INTO conversations (user_a, user_b) VALUES (?, ?) ON CONFLICT (user_a, user_b) DO NOTHING').run(...pair);
  return tx.prepare('SELECT * FROM conversations WHERE user_a = ? AND user_b = ?').get(...pair);
}

function toClientMessage(row, meId, now = new Date()) {
  return {
    id: row.id,
    body: row.body,
    mine: row.sender_id === meId,
    time: formatMessageTime(row.created_at, now),
    at: new Date(row.created_at).toISOString()
  };
}

// Guarda el mensaje y lo marca como leído por quien lo envía.
export async function sendMessage(db, meId, otherId, body) {
  const tx = await db.beginTransaction();
  try {
    const conversation = await findOrCreateConversation(tx, meId, otherId);
    const row = await tx.prepare(`
      INSERT INTO messages (conversation_id, sender_id, body) VALUES (?, ?, ?)
      RETURNING id, sender_id, body, created_at
    `).get(conversation.id, meId, body);
    await tx.prepare('UPDATE conversations SET last_message_at = ? WHERE id = ?').run(row.created_at, conversation.id);
    await markRead(tx, conversation.id, meId, row.id);
    await tx.commit();
    return toClientMessage(row, meId);
  } catch (err) {
    await tx.rollback();
    throw err;
  }
}

// Mensajes de la conversación posteriores a afterId (todos si es 0), los últimos `limit`.
export async function listMessages(db, conversationId, meId, afterId = 0, limit = 200) {
  const rows = await db.prepare(`
    SELECT * FROM (
      SELECT id, sender_id, body, created_at FROM messages
      WHERE conversation_id = ? AND id > ?
      ORDER BY id DESC LIMIT ?
    ) m ORDER BY id
  `).all(conversationId, afterId, limit);
  const now = new Date();
  return rows.map((r) => toClientMessage(r, meId, now));
}

export async function markRead(db, conversationId, userId, messageId) {
  if (!messageId) return;
  await db.prepare(`
    INSERT INTO conversation_reads (conversation_id, user_id, last_read_message_id) VALUES (?, ?, ?)
    ON CONFLICT (conversation_id, user_id)
    DO UPDATE SET last_read_message_id = GREATEST(conversation_reads.last_read_message_id, EXCLUDED.last_read_message_id)
  `).run(conversationId, userId, messageId);
}

// Conversaciones del usuario, la más reciente primero, con el último mensaje y sus no leídos.
export async function listConversations(db, meId) {
  const rows = await db.prepare(`
    SELECT c.id, c.last_message_at,
           o.id AS other_id, o.username, o.full_name, o.is_active,
           lm.body AS last_body, lm.sender_id AS last_sender_id,
           (SELECT COUNT(*)::int FROM messages m
             WHERE m.conversation_id = c.id AND m.sender_id IS DISTINCT FROM ?
               AND m.id > COALESCE(r.last_read_message_id, 0)) AS unread
    FROM conversations c
    JOIN users o ON o.id = CASE WHEN c.user_a = ? THEN c.user_b ELSE c.user_a END
    LEFT JOIN conversation_reads r ON r.conversation_id = c.id AND r.user_id = ?
    LEFT JOIN LATERAL (
      SELECT body, sender_id FROM messages WHERE conversation_id = c.id ORDER BY id DESC LIMIT 1
    ) lm ON true
    WHERE (c.user_a = ? OR c.user_b = ?) AND c.last_message_at IS NOT NULL
    ORDER BY c.last_message_at DESC
  `).all(meId, meId, meId, meId, meId);
  const now = new Date();
  return rows.map((r) => ({
    id: r.id,
    otherId: r.other_id,
    name: displayName(r),
    active: r.is_active === 1,
    preview: `${r.last_sender_id === meId ? 'Tú: ' : ''}${previewText(r.last_body)}`,
    time: formatMessageTime(r.last_message_at, now),
    unread: r.unread
  }));
}

export async function unreadTotal(db, meId) {
  const row = await db.prepare(`
    SELECT COUNT(*)::int AS n
    FROM messages m
    JOIN conversations c ON c.id = m.conversation_id
    LEFT JOIN conversation_reads r ON r.conversation_id = c.id AND r.user_id = ?
    WHERE (c.user_a = ? OR c.user_b = ?)
      AND m.sender_id IS DISTINCT FROM ?
      AND m.id > COALESCE(r.last_read_message_id, 0)
  `).get(meId, meId, meId, meId);
  return row.n;
}
