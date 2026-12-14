// Consultas de la Mensajería: conversaciones directas (1 a 1) y grupos.
import { directKey, displayName, formatMessageTime, previewText } from './messaging.js';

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

const withName = (u) => (u ? { ...u, name: displayName(u) } : null);

export async function listChatUsers(db, meId) {
  const rows = await db.prepare(`${CHAT_USERS_SQL} AND u.id <> ? ORDER BY COALESCE(NULLIF(u.full_name, ''), u.username)`).all(meId);
  return rows.map(withName);
}

// El usuario existe, está activo y puede usar la Mensajería.
export async function findChatUser(db, userId) {
  return withName(await db.prepare(`${CHAT_USERS_SQL} AND u.id = ?`).get(userId));
}

export async function filterChatUsers(db, ids) {
  if (ids.length === 0) return [];
  const rows = await db.prepare(`${CHAT_USERS_SQL} AND u.id = ANY(?::int[])`).all(ids);
  return rows.map(withName);
}

// Conversación de la que el usuario es miembro (o null), con su marca de administrador.
export async function findMembership(db, conversationId, meId) {
  return db.prepare(`
    SELECT c.*, m.is_admin, m.last_read_message_id
    FROM conversations c
    JOIN conversation_members m ON m.conversation_id = c.id AND m.user_id = ?
    WHERE c.id = ?
  `).get(meId, conversationId);
}

export async function listMembers(db, conversationId) {
  const rows = await db.prepare(`
    SELECT u.id, u.username, u.full_name, u.is_active, m.is_admin
    FROM conversation_members m JOIN users u ON u.id = m.user_id
    WHERE m.conversation_id = ?
    ORDER BY m.is_admin DESC, COALESCE(NULLIF(u.full_name, ''), u.username)
  `).all(conversationId);
  return rows.map(withName);
}

// Conversación directa entre dos usuarios: la busca o la crea.
export async function openDirect(db, meId, otherId) {
  const key = directKey(meId, otherId);
  if (!key) return null;
  const tx = await db.beginTransaction();
  try {
    await tx.prepare(`
      INSERT INTO conversations (kind, direct_key, created_by) VALUES ('directa', ?, ?)
      ON CONFLICT (direct_key) DO NOTHING
    `).run(key, meId);
    const conversation = await tx.prepare('SELECT * FROM conversations WHERE direct_key = ?').get(key);
    for (const uid of [meId, otherId]) {
      await tx.prepare('INSERT INTO conversation_members (conversation_id, user_id) VALUES (?, ?) ON CONFLICT DO NOTHING')
        .run(conversation.id, uid);
    }
    await tx.commit();
    return conversation;
  } catch (err) {
    await tx.rollback();
    throw err;
  }
}

// Crea un grupo: quien lo crea queda como administrador.
export async function createGroup(db, meId, name, memberIds) {
  const tx = await db.beginTransaction();
  try {
    const { id } = await tx.prepare(`
      INSERT INTO conversations (kind, name, created_by) VALUES ('grupo', ?, ?) RETURNING id
    `).get(name, meId);
    await tx.prepare('INSERT INTO conversation_members (conversation_id, user_id, is_admin) VALUES (?, ?, true)').run(id, meId);
    for (const uid of memberIds) {
      await tx.prepare('INSERT INTO conversation_members (conversation_id, user_id) VALUES (?, ?) ON CONFLICT DO NOTHING').run(id, uid);
    }
    await tx.commit();
    return id;
  } catch (err) {
    await tx.rollback();
    throw err;
  }
}

export async function renameGroup(db, conversationId, name) {
  await db.prepare("UPDATE conversations SET name = ? WHERE id = ? AND kind = 'grupo'").run(name, conversationId);
}

// Los nuevos miembros no ven como «no leídos» los mensajes anteriores a su llegada.
export async function addMembers(db, conversationId, memberIds) {
  const { last } = await db.prepare('SELECT COALESCE(MAX(id), 0)::int AS last FROM messages WHERE conversation_id = ?').get(conversationId);
  for (const uid of memberIds) {
    await db.prepare(`
      INSERT INTO conversation_members (conversation_id, user_id, last_read_message_id) VALUES (?, ?, ?)
      ON CONFLICT DO NOTHING
    `).run(conversationId, uid, last);
  }
}

// Quita a un miembro. Si el grupo queda sin administrador, pasa a serlo el miembro más
// antiguo; si queda vacío, se elimina con sus mensajes.
export async function removeMember(db, conversationId, userId) {
  const tx = await db.beginTransaction();
  try {
    await tx.prepare('DELETE FROM conversation_members WHERE conversation_id = ? AND user_id = ?').run(conversationId, userId);
    const { total, admins } = await tx.prepare(`
      SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE is_admin)::int AS admins
      FROM conversation_members WHERE conversation_id = ?
    `).get(conversationId);
    if (total === 0) {
      await tx.prepare('DELETE FROM conversations WHERE id = ?').run(conversationId);
    } else if (admins === 0) {
      await tx.prepare(`
        UPDATE conversation_members SET is_admin = true
        WHERE conversation_id = ? AND user_id = (
          SELECT user_id FROM conversation_members WHERE conversation_id = ? ORDER BY joined_at, user_id LIMIT 1
        )
      `).run(conversationId, conversationId);
    }
    await tx.commit();
  } catch (err) {
    await tx.rollback();
    throw err;
  }
}

function toClientMessage(row, meId, now = new Date()) {
  return {
    id: row.id,
    body: row.body,
    mine: row.sender_id === meId,
    sender: row.sender_id === meId ? 'Tú' : displayName(row.sender_username ? { full_name: row.sender_full_name, username: row.sender_username } : null),
    time: formatMessageTime(row.created_at, now),
    at: new Date(row.created_at).toISOString()
  };
}

// Guarda el mensaje y lo marca como leído por quien lo envía.
export async function sendMessage(db, conversationId, meId, body) {
  const tx = await db.beginTransaction();
  try {
    const row = await tx.prepare(`
      INSERT INTO messages (conversation_id, sender_id, body) VALUES (?, ?, ?)
      RETURNING id, sender_id, body, created_at
    `).get(conversationId, meId, body);
    await tx.prepare('UPDATE conversations SET last_message_at = ? WHERE id = ?').run(row.created_at, conversationId);
    await markRead(tx, conversationId, meId, row.id);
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
      SELECT m.id, m.sender_id, m.body, m.created_at, u.username AS sender_username, u.full_name AS sender_full_name
      FROM messages m LEFT JOIN users u ON u.id = m.sender_id
      WHERE m.conversation_id = ? AND m.id > ?
      ORDER BY m.id DESC LIMIT ?
    ) x ORDER BY id
  `).all(conversationId, afterId, limit);
  const now = new Date();
  return rows.map((r) => toClientMessage(r, meId, now));
}

export async function markRead(db, conversationId, userId, messageId) {
  if (!messageId) return;
  await db.prepare(`
    UPDATE conversation_members SET last_read_message_id = GREATEST(last_read_message_id, ?)
    WHERE conversation_id = ? AND user_id = ?
  `).run(messageId, conversationId, userId);
}

// Conversaciones del usuario, la más reciente primero, con el último mensaje y sus no leídos.
// Las directas aparecen desde su primer mensaje; los grupos, desde que se crean.
export async function listConversations(db, meId) {
  const rows = await db.prepare(`
    SELECT c.id, c.kind, c.name, COALESCE(c.last_message_at, c.created_at) AS sort_at, c.last_message_at,
           o.id AS other_id, o.username, o.full_name, o.is_active,
           lm.body AS last_body, lm.sender_id AS last_sender_id,
           ls.username AS last_username, ls.full_name AS last_full_name,
           (SELECT COUNT(*)::int FROM messages x
             WHERE x.conversation_id = c.id AND x.sender_id IS DISTINCT FROM ?
               AND x.id > me.last_read_message_id) AS unread
    FROM conversation_members me
    JOIN conversations c ON c.id = me.conversation_id
    LEFT JOIN LATERAL (
      SELECT u.* FROM conversation_members om JOIN users u ON u.id = om.user_id
      WHERE c.kind = 'directa' AND om.conversation_id = c.id AND om.user_id <> ?
      LIMIT 1
    ) o ON true
    LEFT JOIN LATERAL (
      SELECT body, sender_id FROM messages WHERE conversation_id = c.id ORDER BY id DESC LIMIT 1
    ) lm ON true
    LEFT JOIN users ls ON ls.id = lm.sender_id
    WHERE me.user_id = ? AND (c.kind = 'grupo' OR c.last_message_at IS NOT NULL)
    ORDER BY sort_at DESC, c.id DESC
  `).all(meId, meId, meId);
  const now = new Date();
  return rows.map((r) => {
    const isGroup = r.kind === 'grupo';
    let who = '';
    if (r.last_body !== null && r.last_body !== undefined) {
      if (r.last_sender_id === meId) who = 'Tú: ';
      else if (isGroup) who = `${displayName({ full_name: r.last_full_name, username: r.last_username })}: `;
    }
    return {
      id: r.id,
      kind: r.kind,
      isGroup,
      otherId: isGroup ? null : r.other_id,
      name: isGroup ? r.name : (r.other_id ? displayName(r) : 'Usuario eliminado'),
      preview: r.last_body === null || r.last_body === undefined ? 'Grupo creado' : `${who}${previewText(r.last_body)}`,
      time: formatMessageTime(r.sort_at, now),
      unread: r.unread
    };
  });
}

export async function unreadTotal(db, meId) {
  const row = await db.prepare(`
    SELECT COUNT(*)::int AS n
    FROM conversation_members me
    JOIN messages x ON x.conversation_id = me.conversation_id
    WHERE me.user_id = ? AND x.sender_id IS DISTINCT FROM ? AND x.id > me.last_read_message_id
  `).get(meId, meId);
  return row.n;
}

// Datos de la conversación para la vista: nombre, miembros, si se puede escribir y si
// el usuario la administra. canSendPermission: el usuario tiene «Mensajes › Agregar».
export async function conversationView(db, membership, meId, canSendPermission) {
  const members = await listMembers(db, membership.id);
  const isGroup = membership.kind === 'grupo';
  let name = membership.name;
  let subtitle = '';
  let canSend = canSendPermission;
  if (isGroup) {
    subtitle = `${members.length} miembro${members.length === 1 ? '' : 's'}`;
  } else {
    const other = members.find((m) => m.id !== meId);
    name = other ? other.name : 'Usuario eliminado';
    subtitle = other ? `@${other.username}${other.is_active ? '' : ' · inactivo'}` : '';
    canSend = canSend && Boolean(other && await findChatUser(db, other.id));
  }
  return {
    id: membership.id,
    kind: membership.kind,
    isGroup,
    name,
    subtitle,
    canSend,
    isAdmin: isGroup && membership.is_admin,
    members
  };
}
