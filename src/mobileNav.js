// Navegación de la app: módulos y ventanas que el usuario puede abrir, y accesos rápidos para crear.
// «can» es (ventana, acción) => boolean: res.locals.hasPermission.
import { MODULES } from './permissions.js';

// La tarjeta abre la página principal del módulo, o la primera ventana que el
// perfil puede consultar si no tiene acceso a la principal.
export function visibleModules(can) {
  return MODULES
    .map((mod) => {
      const allowed = mod.windows.filter((win) => can(win.key, 'consultar'));
      if (allowed.length === 0) return null;
      const homeAllowed = allowed.some((win) => win.url === mod.homeUrl);
      return { ...mod, homeUrl: homeAllowed ? mod.homeUrl : allowed[0].url, allowed };
    })
    .filter(Boolean);
}

// Ventanas para el buscador del menú: una por dirección (varias claves son permisos de una misma ventana).
export function visibleWindows(modules) {
  const seen = new Set();
  return modules.flatMap((mod) => mod.allowed
    .filter((win) => !seen.has(win.url) && seen.add(win.url))
    .map((win) => ({ label: win.label, url: win.url, module: mod.label, icon: mod.icon })));
}

const QUICK_ACTIONS = [
  { label: 'Orden de pedido', icon: '🛒', url: '/pedidos/new', keys: ['ordenes'] },
  { label: 'Proforma', icon: '📄', url: '/pedidos/proformas/new', keys: ['proformas'] },
  { label: 'Factura', icon: '🧾', url: '/pedidos/facturas/new', keys: ['facturas'] },
  { label: 'Movimiento de stock', icon: '🔄', url: '/inventario/movimientos/new', keys: ['movimientos'] },
  { label: 'Registrar producción', icon: '🏭', url: '/produccion/registro', keys: ['registrar_produccion'], needsView: true },
  { label: 'Producto', icon: '📦', url: '/inventario/productos/new', keys: ['materia_prima', 'produccion', 'terminado'] },
  { label: 'Persona o cliente', icon: '👤', url: '/personas/new', keys: ['personas'] },
  { label: 'Ticket', icon: '🎫', url: '/tickets/nuevo', keys: ['tickets'] }
];

export function quickActions(can) {
  return QUICK_ACTIONS.filter((a) => a.keys.some((key) => can(key, 'agregar') && (!a.needsView || can(key, 'consultar'))));
}

export function currentModule(path) {
  if (path === '/notificaciones' || path.startsWith('/notificaciones/')) return { key: 'avisos', label: 'Avisos', icon: '🔔', homeUrl: '/notificaciones' };
  return MODULES.find((mod) => {
    const root = `/${mod.homeUrl.split('/')[1]}`;
    return path === root || path.startsWith(`${root}/`);
  }) || null;
}
