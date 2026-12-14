import { Router } from 'express';
import { asyncHandler } from '../asyncHandler.js';
import { canSeeOrderNotifications, getNotifications, markNotificationsSeen } from '../orderEvents.js';

const router = Router();

router.use((req, res, next) => {
  if (canSeeOrderNotifications(req.user)) return next();
  if (req.accepts(['html', 'json']) === 'json') return res.status(403).json({ error: 'Sin permiso' });
  return res.status(403).render('403', { windowKey: 'ordenes', action: 'consultar' });
});

// Campana: número de avisos nuevos y los últimos avisos (la consulta cada minuto notifications.js).
router.get('/resumen', asyncHandler(async (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json(await getNotifications(req.user, { limit: 15 }));
}));

router.post('/vistas', asyncHandler(async (req, res) => {
  await markNotificationsSeen(req.user);
  res.json({ ok: true });
}));

// Todos los avisos, de 50 en 50.
router.get('/', asyncHandler(async (req, res) => {
  const beforeId = Number(req.query.antes) > 0 ? Number(req.query.antes) : null;
  const { items } = await getNotifications(req.user, { limit: 50, beforeId });
  res.render('notifications/list', {
    items,
    nextBeforeId: items.length === 50 ? items[items.length - 1].id : null
  });
}));

export default router;
