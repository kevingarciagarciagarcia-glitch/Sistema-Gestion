import { Router } from 'express';
import db from '../db/index.js';
import { hasPermission, requirePermission } from '../auth.js';
import { asyncHandler } from '../asyncHandler.js';
import { cleanMessageBody, MAX_MESSAGE_LENGTH, parseId } from '../messaging.js';
import {
  findAnyUser, findChatUser, findConversation, listChatUsers, listConversations,
  listMessages, markRead, sendMessage, unreadTotal
} from '../messagingStore.js';

const router = Router();
const canRead = requirePermission('mensajes', 'consultar');
const canSend = requirePermission('mensajes', 'agregar');

function wantsJson(req) {
  return req.get('X-Requested-With') === 'fetch' || (req.get('Accept') || '').includes('application/json');
}

function jsonError(res, status, error) {
  res.set('Cache-Control', 'no-store');
  return res.status(status).json({ error });
}

async function renderPage(req, res, other = null) {
  const me = req.user.id;
  const [conversations, users] = await Promise.all([listConversations(db, me), listChatUsers(db, me)]);
  let messages = [];
  let canReply = false;
  if (other) {
    const conversation = await findConversation(db, me, other.id);
    if (conversation) {
      messages = await listMessages(db, conversation.id, me);
      await markRead(db, conversation.id, me, messages.at(-1)?.id);
      const item = conversations.find((c) => c.id === conversation.id);
      if (item) item.unread = 0;
    }
    canReply = hasPermission(req.user, 'mensajes', 'agregar') && Boolean(await findChatUser(db, other.id));
  }
  res.render('messages/index', {
    conversations, users, other, messages, canReply, maxLength: MAX_MESSAGE_LENGTH,
    unread: await unreadTotal(db, me)
  });
}

router.get('/', canRead, asyncHandler(async (req, res) => {
  // «Nueva conversación» envía ?con=<id de usuario>.
  const otherId = parseId(req.query.con);
  if (otherId) return res.redirect(`/mensajes/u/${otherId}`);
  await renderPage(req, res);
}));

router.get('/u/:userId', canRead, asyncHandler(async (req, res) => {
  const otherId = parseId(req.params.userId);
  if (!otherId || otherId === req.user.id) return res.redirect('/mensajes');
  const other = await findAnyUser(db, otherId);
  if (!other) return res.redirect('/mensajes?error=El usuario no existe');
  await renderPage(req, res, other);
}));

router.post('/u/:userId', canSend, asyncHandler(async (req, res) => {
  const otherId = parseId(req.params.userId);
  const json = wantsJson(req);
  const fail = (msg, status = 400) => (json
    ? jsonError(res, status, msg)
    : res.redirect(`/mensajes/u/${otherId || ''}?error=${encodeURIComponent(msg)}`));

  if (!otherId || otherId === req.user.id) return fail('Elige con quién conversar.');
  const other = await findChatUser(db, otherId);
  if (!other) return fail('Ese usuario no está disponible en la Mensajería.', 404);
  const { body, error } = cleanMessageBody(req.body.body);
  if (error) return fail(error);

  const message = await sendMessage(db, req.user.id, otherId, body);
  if (json) {
    res.set('Cache-Control', 'no-store');
    return res.json({ message });
  }
  res.redirect(`/mensajes/u/${otherId}`);
}));

// Mensajes nuevos de una conversación (después de ?after=<id>); los marca como leídos.
router.get('/api/u/:userId', canRead, asyncHandler(async (req, res) => {
  const otherId = parseId(req.params.userId);
  if (!otherId) return jsonError(res, 400, 'Usuario no válido.');
  const conversation = await findConversation(db, req.user.id, otherId);
  const after = parseId(req.query.after) || 0;
  const messages = conversation ? await listMessages(db, conversation.id, req.user.id, after) : [];
  if (conversation) await markRead(db, conversation.id, req.user.id, messages.at(-1)?.id);
  res.set('Cache-Control', 'no-store');
  res.json({ messages });
}));

// Total de no leídos y lista de conversaciones (para el aviso del menú y la lista).
router.get('/api/resumen', asyncHandler(async (req, res) => {
  if (!hasPermission(req.user, 'mensajes', 'consultar')) return jsonError(res, 403, 'Sin acceso.');
  const me = req.user.id;
  const [unread, conversations] = await Promise.all([
    unreadTotal(db, me),
    req.query.lista ? listConversations(db, me) : Promise.resolve(undefined)
  ]);
  res.set('Cache-Control', 'no-store');
  res.json({ unread, conversations });
}));

export default router;
