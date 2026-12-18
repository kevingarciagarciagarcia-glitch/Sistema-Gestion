import { Router } from 'express';
import multer from 'multer';
import db from '../db/index.js';
import { hasPermission, requirePermission } from '../auth.js';
import { asyncHandler } from '../asyncHandler.js';
import { logActivity } from '../activityLog.js';
import { SIGNATURE_MAX_BYTES, parseSellerProfile, signatureImageType } from '../sellerSignature.js';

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
    SELECT s.id, s.name, s.user_id, s.title, s.signature_updated_at, s.signature_data IS NOT NULL AS has_signature,
      COUNT(o.id)::int AS order_count,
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

// ---------------------------------------------------------------- Firma de presentación
// La edita quien tiene Vendedores › Modificar o el propio vendedor (su usuario vinculado).
const canEditSignature = (user, seller) => hasPermission(user, 'vendedores', 'modificar') || (seller.user_id && seller.user_id === user?.id);
const canSeeSignature = (user, seller) => canEditSignature(user, seller) || hasPermission(user, 'vendedores', 'consultar');
const uploadSignature = multer({ storage: multer.memoryStorage(), limits: { fileSize: SIGNATURE_MAX_BYTES, files: 1 } }).single('signature');

async function findSeller(id) {
  return db.prepare(`
    SELECT id, name, user_id, title, phone, email, signature_mime, signature_updated_at, signature_data IS NOT NULL AS has_signature
    FROM sellers WHERE id = ?
  `).get(Number(id) || 0);
}

const signatureUrl = (id) => `/pedidos/vendedores/${id}/firma`;
const backToSignature = (res, id, error) => res.redirect(`${signatureUrl(id)}?error=${encodeURIComponent(error)}`);

router.get('/:id(\\d+)/firma', asyncHandler(async (req, res) => {
  const seller = await findSeller(req.params.id);
  if (!seller || !canSeeSignature(req.user, seller)) return res.redirect('/');
  res.render('sellers/signature', {
    seller,
    canEdit: canEditSignature(req.user, seller),
    isSelf: seller.user_id === req.user.id,
    backUrl: hasPermission(req.user, 'vendedores', 'consultar') ? '/pedidos/vendedores' : '/pedidos/proformas'
  });
}));

router.get('/:id(\\d+)/firma/imagen', asyncHandler(async (req, res) => {
  const seller = await findSeller(req.params.id);
  if (!seller || !canSeeSignature(req.user, seller)) return res.status(404).end();
  const row = await db.prepare('SELECT signature_data, signature_mime FROM sellers WHERE id = ?').get(seller.id);
  if (!row?.signature_data) return res.status(404).end();
  res.set({ 'Content-Type': row.signature_mime, 'Cache-Control': 'private, no-cache', 'X-Content-Type-Options': 'nosniff' });
  res.send(row.signature_data);
}));

router.post('/:id(\\d+)/firma', (req, res, next) => {
  uploadSignature(req, res, (err) => {
    if (!err) return next();
    const message = err.code === 'LIMIT_FILE_SIZE' ? 'La imagen de la firma puede pesar como máximo 2 MB.' : 'No se pudo recibir la imagen. Intenta nuevamente.';
    return backToSignature(res, req.params.id, message);
  });
}, asyncHandler(async (req, res) => {
  const seller = await findSeller(req.params.id);
  if (!seller || !canEditSignature(req.user, seller)) return res.redirect('/');
  const { profile, error } = parseSellerProfile(req.body);
  if (error) return backToSignature(res, seller.id, error);

  let mime = null;
  if (req.file) {
    mime = signatureImageType(req.file.buffer);
    if (!mime) return backToSignature(res, seller.id, 'La firma debe ser una imagen JPG o PNG.');
  }

  await db.prepare('UPDATE sellers SET title = ?, phone = ?, email = ? WHERE id = ?').run(profile.title, profile.phone, profile.email, seller.id);
  const stamp = "to_char(now() AT TIME ZONE 'America/Guayaquil', 'YYYY-MM-DD HH24:MI:SS')";
  if (req.file) {
    await db.prepare(`UPDATE sellers SET signature_data = ?, signature_mime = ?, signature_updated_at = ${stamp} WHERE id = ?`).run(req.file.buffer, mime, seller.id);
  } else if (req.body.remove_signature) {
    await db.prepare(`UPDATE sellers SET signature_data = NULL, signature_mime = NULL, signature_updated_at = ${stamp} WHERE id = ?`).run(seller.id);
  }
  await logActivity(req, `Actualizó la firma de presentación del vendedor "${seller.name}"`);
  res.redirect(`${signatureUrl(seller.id)}?ok=${encodeURIComponent('Firma guardada. Ya sale en el PDF de sus proformas.')}`);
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
