// Sincronización en línea: entrega una marca que cambia cuando otro usuario guarda algo que la pantalla muestra.
import { createHash } from 'node:crypto';
import { SYNC_TABLES } from './db/syncSchema.js';

const ALL = Object.keys(SYNC_TABLES);

// Módulos cuyos datos aparecen en las pantallas de cada dirección.
const PATHS = [
  ['/dashboard', ALL],
  ['/inventario', ['inventario']],
  ['/pedidos', ['ventas', 'produccion', 'logistica', 'personas']],
  ['/produccion', ['produccion', 'ventas', 'inventario']],
  ['/logistica', ['logistica', 'ventas', 'produccion']],
  ['/personas', ['personas', 'logistica']],
  ['/contabilidad', ['contabilidad']],
  ['/tickets', ['tickets']],
  ['/administracion', ['administracion']]
];

export function syncModules(path) {
  const clean = String(path || '');
  const found = PATHS.find(([prefix]) => clean === prefix || clean.startsWith(`${prefix}/`));
  return found ? found[1] : [];
}

// Se usan los últimos cambios y no solo el mayor: una transacción larga puede confirmar con un número menor.
export async function syncToken(db, path) {
  const modules = syncModules(path);
  if (modules.length === 0) return null;
  const parts = await Promise.all(modules.map((module) => db
    .prepare('SELECT id FROM sync_changes WHERE module = ? ORDER BY id DESC LIMIT 20').all(module)));
  return createHash('sha1').update(JSON.stringify(parts.map((list) => list.map((r) => String(r.id))))).digest('base64url').slice(0, 16);
}
