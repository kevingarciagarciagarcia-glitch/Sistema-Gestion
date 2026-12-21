// Administración › Conf. Notificaciones: qué avisos recibe cada usuario y con qué alcance.
import { Router } from 'express';
import db from '../db/index.js';
import { hasPermission, requirePermission } from '../auth.js';
import { asyncHandler } from '../asyncHandler.js';
import { logActivity } from '../activityLog.js';
import { configUsers, getToastSeconds, recipientsSummary, saveUserScopes, sellersWithoutUser, setToastSeconds, userScopes } from '../notifications.js';
import { NOTIFICATION_TYPES, SCOPES, TOAST_SECONDS, notificationType, parseToastSeconds, typesByModule } from '../notificationTypes.js';

const router = Router();
const BASE = '/administracion/notificaciones';

// Ventana que abre el aviso de cada módulo: sin ese permiso, el aviso lleva a «Acceso denegado».
const MODULE_WINDOW = { proformas: 'proformas', pedidos: 'ordenes', produccion: 'ordenes', despachos: 'ordenes', facturacion: 'facturas', tickets: 'tickets' };

// Permisos de otro usuario (mismo cálculo que attachUser en auth.js).
async function permissionsOf(userId) {
  const user = await db.prepare('SELECT u.id, u.profile_id, p.is_fixed FROM users u LEFT JOIN profiles p ON p.id = u.profile_id WHERE u.id = ?').get(userId);
  if (!user) return null;
  if (user.is_fixed) return { profile: { is_fixed: 1 }, permissions: null };
  const rows = user.profile_id ? await db.prepare('SELECT window_key, action FROM profile_permissions WHERE profile_id = ?').all(user.profile_id) : [];
  return { profile: { is_fixed: 0 }, permissions: new Set(rows.map((r) => `${r.window_key}:${r.action}`)) };
}

const scopeLabel = (value) => SCOPES.find((s) => s.value === value)?.label || value;
const back = (userId, key, message) => `${BASE}${userId ? `?usuario=${userId}` : ''}${userId ? '&' : '?'}${key}=${encodeURIComponent(message)}`;

router.get('/', requirePermission('config_notificaciones', 'consultar'), asyncHandler(async (req, res) => {
  const users = await configUsers();
  const tab = req.query.vista === 'resumen' ? 'resumen' : 'usuario';
  const selected = users.find((u) => String(u.id) === String(req.query.usuario)) || users[0] || null;
  let scopes = {};
  let blocked = [];
  if (selected) {
    scopes = await userScopes(selected.id);
    const access = await permissionsOf(selected.id);
    blocked = NOTIFICATION_TYPES
      .filter((t) => scopes[t.key]?.scope !== 'none' && !hasPermission(access, MODULE_WINDOW[t.module], 'consultar'))
      .map((t) => t.key);
  }
  res.render('admin/notifications', {
    currentPage: 'config_notificaciones',
    users, selected, scopes, blocked, tab,
    modules: typesByModule(),
    scopeOptions: SCOPES,
    summary: tab === 'resumen' ? await recipientsSummary() : null,
    orphanSellers: await sellersWithoutUser(),
    canEdit: hasPermission(req.user, 'config_notificaciones', 'modificar'),
    toastSeconds: await getToastSeconds(),
    toastLimits: TOAST_SECONDS,
    query: req.query
  });
}));

// Cuántos segundos se ve la ventana flotante de cada aviso nuevo (para todos los usuarios).
router.post('/ventana', requirePermission('config_notificaciones', 'modificar'), asyncHandler(async (req, res) => {
  const userId = Number(req.body.usuario) || null;
  const seconds = parseToastSeconds(req.body.toast_seconds);
  if (seconds === null) return res.redirect(back(userId, 'error', `Escribe un número entero de segundos entre ${TOAST_SECONDS.min} y ${TOAST_SECONDS.max}.`));
  const before = await getToastSeconds();
  if (seconds !== before) {
    await setToastSeconds(seconds);
    await logActivity(req, `Cambió la ventana flotante de avisos: ${before ? `${before} s` : 'apagada'} a ${seconds ? `${seconds} s` : 'apagada'}`);
  }
  res.redirect(back(userId, 'ok', seconds ? `La ventana flotante de avisos se verá ${seconds} segundos.` : 'La ventana flotante de avisos quedó apagada.'));
}));

router.post('/:userId(\\d{1,9})', requirePermission('config_notificaciones', 'modificar'), asyncHandler(async (req, res) => {
  const userId = Number(req.params.userId);
  const users = await configUsers();
  const user = users.find((u) => u.id === userId);
  if (!user) return res.redirect(back(null, 'error', 'El usuario no existe o está inactivo.'));
  const chosen = Object.fromEntries(NOTIFICATION_TYPES.map((t) => [t.key, String(req.body[`scope_${t.key}`] || '')]));
  const changes = await saveUserScopes(userId, chosen);
  if (changes.length) {
    const detail = changes.map((c) => `${notificationType(c.type).label}: ${scopeLabel(c.from)} a ${scopeLabel(c.to)}`).join('; ');
    await logActivity(req, `Cambió los avisos de ${user.name}: ${detail}`.slice(0, 2000));
  }
  res.redirect(back(userId, 'ok', changes.length ? `Avisos de ${user.name} guardados (${changes.length} cambio${changes.length === 1 ? '' : 's'}).` : 'No había cambios.'));
}));

// Copia en el usuario los alcances que rigen para otro.
router.post('/:userId(\\d{1,9})/copiar', requirePermission('config_notificaciones', 'modificar'), asyncHandler(async (req, res) => {
  const userId = Number(req.params.userId);
  const fromId = Number(req.body.from);
  const users = await configUsers();
  const user = users.find((u) => u.id === userId);
  const source = users.find((u) => u.id === fromId);
  if (!user || !source || user.id === source.id) return res.redirect(back(userId, 'error', 'Elige otro usuario para copiar su configuración.'));
  const sourceScopes = await userScopes(source.id);
  const changes = await saveUserScopes(userId, Object.fromEntries(Object.entries(sourceScopes).map(([k, v]) => [k, v.scope])));
  await logActivity(req, `Copió en ${user.name} los avisos de ${source.name} (${changes.length} cambio${changes.length === 1 ? '' : 's'})`);
  res.redirect(back(userId, 'ok', `Se copió la configuración de ${source.name} (${changes.length} cambio${changes.length === 1 ? '' : 's'}).`));
}));

export default router;
