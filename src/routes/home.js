import { Router } from 'express';
import { requireAuth } from '../auth.js';
import { quickActions, visibleModules } from '../mobileNav.js';
import { isOperatorOnly } from '../operatorMode.js';

const router = Router();

router.get('/', requireAuth, (req, res) => {
  // Los usuarios que solo tienen el Modo operador entran directo a su pantalla.
  if (isOperatorOnly(req.user)) return res.redirect('/operador');

  res.render('home', { visibleModules: visibleModules(res.locals.hasPermission), actions: quickActions(res.locals.hasPermission) });
});

export default router;
