import { Router } from 'express';
import db from '../db/index.js';
import { requirePermission } from '../auth.js';
import { asyncHandler } from '../asyncHandler.js';
import { logActivity } from '../activityLog.js';

const router = Router();

// Usuario del sistema del vendedor: solo ese usuario aprueba las proformas del vendedor.
async function validUserId(raw, sellerId = null) {
  const userId = Number(raw) || null;
  if (!userId) return { userId: null };
  const user = await db.prepare('SELECT id, COALESCE(full_name, username) AS name FROM users WHERE id = ? AND is_active = 1').get(userId);
  if (!user) return { error: 'El usuario elegido no existe o está inactivo' };
  const taken = await db.prepare('SELECT name FROM sellers WHERE user_id = ? AND id <> ?').get(userId, sellerId || 0);
  if (taken) return { error: `El usuario ${user.name} ya está vinculado al vendedor ${taken.name}` };
  return { userId, userName: user.name };
}

router.get('/', requirePermission('vendedores', 'consultar'), asyncHandler(async (req, res) => {
  const sellers = await db.prepare(`
    SELECT s.*, COUNT(o.id)::int AS order_count,
      (SELECT COUNT(*)::int FROM proformas p WHERE p.seller_id = s.id) AS proforma_count,
      COALESCE(u.full_name, u.username) AS user_name
    FROM sellers s
    LEFT JOIN sales_orders o ON o.seller_id = s.id
    LEFT JOIN users u ON u.id = s.user_id
    GROUP BY s.id, u.full_name, u.username
    ORDER BY s.name
  `).all();
  const users = await db.prepare(`
    SELECT id, username, full_name FROM users WHERE is_active = 1 ORDER BY COALESCE(full_name, username)
  `).all();

  res.render('sellers/list', { sellers, users });
}));

router.post('/', requirePermission('vendedores', 'agregar'), asyncHandler(async (req, res) => {
  const { name } = req.body;
  if (!name || !name.trim()) {
    return res.redirect('/pedidos/vendedores?error=El nombre es obligatorio');
  }
  const link = await validUserId(req.body.user_id);
  if (link.error) return res.redirect(`/pedidos/vendedores?error=${encodeURIComponent(link.error)}`);

  try {
    await db.prepare('INSERT INTO sellers (name, user_id) VALUES (?, ?)').run(name.trim(), link.userId);
  } catch (err) {
    return res.redirect('/pedidos/vendedores?error=Ya existe un vendedor con ese nombre');
  }

  await logActivity(req, `Creó el vendedor "${name.trim()}"${link.userName ? ` (usuario ${link.userName})` : ''}`);
  res.redirect('/pedidos/vendedores');
}));

router.post('/:id/usuario', requirePermission('vendedores', 'modificar'), asyncHandler(async (req, res) => {
  const seller = await db.prepare('SELECT * FROM sellers WHERE id = ?').get(req.params.id);
  if (!seller) return res.redirect('/pedidos/vendedores');
  const link = await validUserId(req.body.user_id, seller.id);
  if (link.error) return res.redirect(`/pedidos/vendedores?error=${encodeURIComponent(link.error)}`);
  await db.prepare('UPDATE sellers SET user_id = ? WHERE id = ?').run(link.userId, seller.id);
  await logActivity(req, link.userId
    ? `Vinculó el vendedor "${seller.name}" con el usuario ${link.userName}`
    : `Quitó el usuario del vendedor "${seller.name}"`);
  res.redirect(`/pedidos/vendedores?ok=${encodeURIComponent(`Vendedor ${seller.name} actualizado.`)}`);
}));

router.post('/:id/delete', requirePermission('vendedores', 'eliminar'), asyncHandler(async (req, res) => {
  const { n } = await db.prepare('SELECT COUNT(*)::int AS n FROM sales_orders WHERE seller_id = ?').get(req.params.id);
  if (n > 0) {
    return res.redirect('/pedidos/vendedores?error=No se puede eliminar: hay órdenes de pedido con este vendedor');
  }

  const seller = await db.prepare('SELECT * FROM sellers WHERE id = ?').get(req.params.id);
  await db.prepare('DELETE FROM sellers WHERE id = ?').run(req.params.id);
  await logActivity(req, `Eliminó el vendedor "${seller?.name || req.params.id}"`);
  res.redirect('/pedidos/vendedores');
}));

export default router;
