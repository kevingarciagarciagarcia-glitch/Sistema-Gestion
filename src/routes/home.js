import { Router } from 'express';
import { requireAuth, hasPermission } from '../auth.js';
import { MODULES } from '../permissions.js';
import { isOperatorOnly } from '../operatorMode.js';

const router = Router();

router.get('/', requireAuth, (req, res) => {
  // Los usuarios que solo tienen el Modo operador entran directo a su pantalla.
  if (isOperatorOnly(req.user)) return res.redirect('/operador');

  // La tarjeta abre la página principal del módulo, o la primera ventana que el
  // perfil puede consultar si no tiene acceso a la principal.
  const visibleModules = MODULES
    .map((mod) => {
      const allowed = mod.windows.filter((win) => hasPermission(req.user, win.key, 'consultar'));
      if (allowed.length === 0) return null;
      const homeAllowed = allowed.some((win) => win.url === mod.homeUrl);
      return { ...mod, homeUrl: homeAllowed ? mod.homeUrl : allowed[0].url };
    })
    .filter(Boolean);

  res.render('home', { visibleModules });
});

export default router;
