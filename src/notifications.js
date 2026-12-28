// Avisos por usuario (campana): emitir, listar, marcar como leídos y la configuración de
// Administración › Conf. Notificaciones. Quién recibe cada aviso lo decide la base
// (emit_notification en db/notificationsSchema.js); los textos salen de notificationTypes.js.
import db from './db/index.js';
import { NOTIFICATION_TYPES, TOAST_SECONDS, normalizeScope, presentNotification } from './notificationTypes.js';

// Guarda un aviso. executor: la transacción en curso, para que el aviso y el cambio se confirmen juntos.
// sellerId: vendedor del documento. ownerUserId: a quién avisar si no hay vendedor.
// actor: { id, name } de quien hizo el cambio; no recibe su propio aviso.
export async function emitNotification(executor, { type, data = {}, link = null, sellerId = null, orderId = null, ownerUserId = null, actor = null }) {
  const row = await executor.prepare('SELECT emit_notification(?, ?::jsonb, ?, ?, ?, ?, ?, ?) AS id').get(
    type, JSON.stringify(data), link, sellerId || null, orderId || null, ownerUserId || null, actor?.id || null, actor?.name || null
  );
  return row?.id || null;
}

// Quién hizo el cambio, a partir del usuario de la petición.
export const actorOf = (user) => (user ? { id: user.id, name: user.full_name || user.username } : null);

// ---------------------------------------------------------------- Avisos de facturas

// Vendedor de la factura (el elegido o el de su orden) y quién la creó, para avisar.
export async function notifyInvoice(executor, invoiceId, type, extra = {}, actor = null) {
  const inv = await executor.prepare(`
    SELECT i.id, i.number, i.buyer_name, i.sales_order_id, i.created_by, COALESCE(i.seller_id, o.seller_id) AS seller_id
    FROM invoices i LEFT JOIN sales_orders o ON o.id = i.sales_order_id WHERE i.id = ?
  `).get(invoiceId);
  if (!inv) return null;
  return emitNotification(executor, {
    type,
    data: { invoice_id: inv.id, number: inv.number, buyer: inv.buyer_name, order_id: inv.sales_order_id, no_seller: !inv.seller_id, ...extra },
    link: `/pedidos/facturas/${inv.id}`,
    sellerId: inv.seller_id,
    orderId: inv.sales_order_id,
    ownerUserId: inv.created_by,
    actor
  });
}

// ---------------------------------------------------------------- Campana y lista

const LIST_SQL = `
  SELECT n.*, r.read_at, COALESCE(NULLIF(TRIM(u.full_name), ''), u.username, n.actor_name) AS actor_display,
    so.code AS order_code
  FROM notification_recipients r
  JOIN notifications n ON n.id = r.notification_id
  LEFT JOIN users u ON u.id = n.actor_id
  -- Código de la orden de pedido (OP-00001) para el texto del aviso, si la orden sigue existiendo.
  LEFT JOIN sales_orders so ON so.id = COALESCE(n.order_id, CASE WHEN n.data->>'order_id' ~ '^[0-9]+$' THEN (n.data->>'order_id')::int END)
  LEFT JOIN notification_types t ON t.key = n.type
  WHERE r.user_id = ?
    AND (?::INTEGER IS NULL OR n.id < ?::INTEGER)
    AND (?::TEXT IS NULL OR t.module = ?::TEXT)
    AND (NOT ?::BOOLEAN OR r.read_at IS NULL)
  ORDER BY n.id DESC
  LIMIT ?
`;

export async function unreadCount(userId) {
  const row = await db.prepare('SELECT COUNT(*)::int AS n FROM notification_recipients WHERE user_id = ? AND read_at IS NULL').get(userId);
  return row.n;
}

// Segundos de la ventana flotante (Administración › Conf. Notificaciones).
export async function getToastSeconds() {
  const row = await db.prepare('SELECT notification_toast_seconds AS s FROM company_settings WHERE id = 1').get();
  return row ? Number(row.s) : TOAST_SECONDS.default;
}

export async function setToastSeconds(seconds) {
  await db.prepare('UPDATE company_settings SET notification_toast_seconds = ? WHERE id = 1').run(seconds);
}

export async function getNotifications(user, { limit = 15, beforeId = null, module = null, unreadOnly = false } = {}) {
  const rows = await db.prepare(LIST_SQL).all(user.id, beforeId, beforeId, module, module, Boolean(unreadOnly), limit);
  return { unread: await unreadCount(user.id), items: rows.map(presentNotification) };
}

// Sin ids: todos los avisos del usuario.
export async function markRead(user, ids = null) {
  if (Array.isArray(ids)) {
    const list = ids.map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, 200);
    if (!list.length) return;
    await db.prepare('UPDATE notification_recipients SET read_at = now() WHERE user_id = ? AND read_at IS NULL AND notification_id = ANY(?::int[])').run(user.id, list);
    return;
  }
  await db.prepare('UPDATE notification_recipients SET read_at = now() WHERE user_id = ? AND read_at IS NULL').run(user.id);
}

// ---------------------------------------------------------------- Configuración por usuario

// Usuarios activos con su perfil y su vendedor enlazado.
export async function configUsers() {
  return db.prepare(`
    SELECT u.id, u.username, COALESCE(NULLIF(TRIM(u.full_name), ''), u.username) AS name,
      (p.is_fixed = 1) AS is_admin, p.name AS profile_name, s.id AS seller_id, s.name AS seller_name
    FROM users u
    LEFT JOIN profiles p ON p.id = u.profile_id
    LEFT JOIN sellers s ON s.user_id = u.id
    WHERE u.is_active = 1
    ORDER BY 3
  `).all();
}

// Alcance de cada tipo para un usuario: { type: { scope, isDefault, defaultScope } }.
export async function userScopes(userId) {
  const rows = await db.prepare(`
    SELECT t.key, notification_scope(?, t.key) AS scope, notification_default_scope(?, t.key) AS default_scope,
      EXISTS (SELECT 1 FROM notification_settings s WHERE s.user_id = ? AND s.type = t.key) AS custom
    FROM notification_types t
  `).all(userId, userId, userId);
  return Object.fromEntries(rows.map((r) => [r.key, { scope: r.scope, defaultScope: r.default_scope, custom: r.custom }]));
}

// Guarda el alcance elegido para cada tipo. Lo que coincide con el valor inicial no se guarda,
// así el usuario sigue los valores iniciales (por ejemplo, si después lo enlazan a un vendedor).
// Devuelve la lista de cambios [{ type, from, to }].
export async function saveUserScopes(userId, chosen) {
  const current = await userScopes(userId);
  const changes = [];
  const tx = await db.beginTransaction();
  try {
    for (const type of NOTIFICATION_TYPES) {
      const scope = normalizeScope(type.key, chosen[type.key]);
      if (!scope) continue;
      const before = current[type.key];
      if (scope === before.defaultScope) {
        await tx.prepare('DELETE FROM notification_settings WHERE user_id = ? AND type = ?').run(userId, type.key);
      } else {
        await tx.prepare(`
          INSERT INTO notification_settings (user_id, type, scope) VALUES (?, ?, ?)
          ON CONFLICT (user_id, type) DO UPDATE SET scope = EXCLUDED.scope
        `).run(userId, type.key, scope);
      }
      if (scope !== before.scope) changes.push({ type: type.key, from: before.scope, to: scope });
    }
    await tx.commit();
  } catch (err) {
    await tx.rollback();
    throw err;
  }
  return changes;
}

// Quién recibe cada tipo de aviso: { type: { all: [nombres], mine: [nombres] } }.
export async function recipientsSummary() {
  const rows = await db.prepare(`
    SELECT t.key, notification_scope(u.id, t.key) AS scope, COALESCE(NULLIF(TRIM(u.full_name), ''), u.username) AS name
    FROM notification_types t CROSS JOIN users u
    WHERE u.is_active = 1
    ORDER BY 3
  `).all();
  const summary = Object.fromEntries(NOTIFICATION_TYPES.map((t) => [t.key, { all: [], mine: [] }]));
  rows.forEach((r) => { if (summary[r.key] && (r.scope === 'all' || r.scope === 'mine')) summary[r.key][r.scope].push(r.name); });
  return summary;
}

// Vendedores sin usuario enlazado: sus avisos no llegan a nadie.
export async function sellersWithoutUser() {
  return db.prepare('SELECT id, name FROM sellers WHERE user_id IS NULL ORDER BY name').all();
}
