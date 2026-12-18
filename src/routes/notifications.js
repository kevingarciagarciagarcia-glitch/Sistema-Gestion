import { Router } from 'express';
import { asyncHandler } from '../asyncHandler.js';
import { getNotifications, getToastSeconds, markRead } from '../notifications.js';
import { NOTIFICATION_MODULES } from '../notificationTypes.js';

// Cada usuario ve solo sus avisos (los que le tocan según Administración › Conf. Notificaciones).
const router = Router();

// Campana: número de avisos sin leer y los últimos avisos (la consulta cada minuto js/notifications.js).
router.get('/resumen', asyncHandler(async (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({ ...(await getNotifications(req.user, { limit: 15 })), toastSeconds: await getToastSeconds() });
}));

// Marca como leídos los avisos indicados (ids) o, sin ids, todos.
router.post('/vistas', asyncHandler(async (req, res) => {
  const raw = req.body?.ids;
  const ids = raw === undefined ? null : String(raw).split(',');
  await markRead(req.user, ids);
  // Desde el botón de la lista (formulario con «volver») se regresa a la página; desde la campana, JSON.
  if (typeof req.body?.volver !== 'string') return res.json({ ok: true });
  res.redirect(req.body.volver.startsWith('/notificaciones') ? req.body.volver : '/notificaciones');
}));

// Abrir un aviso: lo marca como leído y lleva al documento.
router.get('/:id(\\d{1,9})', asyncHandler(async (req, res) => {
  const { items } = await getNotifications(req.user, { limit: 1, beforeId: Number(req.params.id) + 1 });
  const item = items[0];
  if (!item || item.id !== Number(req.params.id)) return res.redirect('/notificaciones');
  await markRead(req.user, [item.id]);
  res.redirect(/^\/(?!\/)/.test(item.url || '') ? item.url : '/notificaciones');
}));

// Todos los avisos del usuario, de 50 en 50, con filtro por módulo y «solo sin leer».
router.get('/', asyncHandler(async (req, res) => {
  const beforeId = Number(req.query.antes) > 0 ? Number(req.query.antes) : null;
  const module = NOTIFICATION_MODULES.some((m) => m.key === req.query.modulo) ? req.query.modulo : null;
  const unreadOnly = req.query.sin_leer === '1';
  const { items, unread } = await getNotifications(req.user, { limit: 50, beforeId, module, unreadOnly });
  res.render('notifications/list', {
    items, unread, modules: NOTIFICATION_MODULES, module, unreadOnly,
    nextBeforeId: items.length === 50 ? items[items.length - 1].id : null
  });
}));

export default router;
