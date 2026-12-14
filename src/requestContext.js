import { AsyncLocalStorage } from 'node:async_hooks';

// Usuario de la petición en curso, disponible en cualquier consulta sin pasar req.
// db.beginTransaction() lo entrega a PostgreSQL para que los triggers del historial de pedidos
// sepan quién hizo el cambio.
const storage = new AsyncLocalStorage();

export function requestContextMiddleware(req, res, next) {
  storage.run({ userId: req.user?.id || null, username: req.user?.username || null }, next);
}

export function currentRequestUser() {
  return storage.getStore() || null;
}
