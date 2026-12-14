import { Router } from 'express';
import db from '../db/index.js';
import { hasPermission, requirePermission } from '../auth.js';
import { asyncHandler } from '../asyncHandler.js';
import { logActivity } from '../activityLog.js';
import {
  cleanGroupName, cleanMessageBody, MAX_GROUP_NAME_LENGTH, MAX_MESSAGE_LENGTH, parseId, parseMemberIds
} from '../messaging.js';
import {
  addMembers, conversationView, createGroup, filterChatUsers, findChatUser, findMembership,
  listChatUsers, listConversations, listMembers, listMessages, markRead, openDirect, removeMember,
  renameGroup, sendMessage, unreadTotal
} from '../messagingStore.js';

const router = Router();
const canRead = requirePermission('mensajes', 'consultar');
const canSend = requirePermission('mensajes', 'agregar');

function wantsJson(req) {
  return req.get('X-Requested-With') === 'fetch' || (req.get('Accept') || '').includes('application/json');
}

function sendJson(res, data, status = 200) {
  res.set('Cache-Control', 'no-store');
  return res.status(status).json(data);
}

// Responde con un error: JSON para fetch, o vuelve a la página con ?error=.
function failer(req, res, back) {
  return (msg, status = 400) => (wantsJson(req)
    ? sendJson(res, { error: msg }, status)
    : res.redirect(`${back}${back.includes('?') ? '&' : '?'}error=${encodeURIComponent(msg)}`));
}

// Carga la conversación de :id si el usuario es miembro; si no, responde 404.
async function loadMembership(req, res) {
  const id = parseId(req.params.id);
  const membership = id ? await findMembership(db, id, req.user.id) : null;
  if (!membership) {
    failer(req, res, '/mensajes')('La conversación no existe o ya no formas parte de ella.', 404);
    return null;
  }
  return membership;
}

router.get('/', canRead, asyncHandler(async (req, res) => {
  // «Nueva conversación» envía ?con=<id de usuario>.
  const otherId = parseId(req.query.con);
  if (otherId) {
    if (otherId === req.user.id || !(await findChatUser(db, otherId))) {
      return res.redirect('/mensajes?error=Ese usuario no está disponible en la Mensajería');
    }
    const conversation = await openDirect(db, req.user.id, otherId);
    return res.redirect(`/mensajes/c/${conversation.id}`);
  }
  await renderPage(req, res, null);
}));

router.get('/c/:id', canRead, asyncHandler(async (req, res) => {
  const membership = await loadMembership(req, res);
  if (membership) await renderPage(req, res, membership);
}));

async function renderPage(req, res, membership) {
  const me = req.user.id;
  let conversation = null;
  let messages = [];
  if (membership) {
    conversation = await conversationView(db, membership, me, hasPermission(req.user, 'mensajes', 'agregar'));
    messages = await listMessages(db, membership.id, me);
    await markRead(db, membership.id, me, messages.at(-1)?.id);
  }
  const [conversations, users, unread] = await Promise.all([
    listConversations(db, me), listChatUsers(db, me), unreadTotal(db, me)
  ]);
  res.render('messages/index', {
    conversations, users, conversation, messages, unread,
    maxLength: MAX_MESSAGE_LENGTH, maxGroupName: MAX_GROUP_NAME_LENGTH,
    canCreate: hasPermission(req.user, 'mensajes', 'agregar'),
    showGroupForm: req.query.nuevo === 'grupo'
  });
}

router.post('/c/:id', canSend, asyncHandler(async (req, res) => {
  const membership = await loadMembership(req, res);
  if (!membership) return;
  const fail = failer(req, res, `/mensajes/c/${membership.id}`);
  const view = await conversationView(db, membership, req.user.id, true);
  if (!view.canSend) return fail('Este usuario ya no está disponible en la Mensajería.', 403);
  const { body, error } = cleanMessageBody(req.body.body);
  if (error) return fail(error);
  const message = await sendMessage(db, membership.id, req.user.id, body);
  if (wantsJson(req)) return sendJson(res, { message });
  res.redirect(`/mensajes/c/${membership.id}`);
}));

// ---------- Grupos ----------

router.post('/grupos', canSend, asyncHandler(async (req, res) => {
  const fail = failer(req, res, '/mensajes?nuevo=grupo');
  const { name, error } = cleanGroupName(req.body.name);
  if (error) return fail(error);
  const wanted = parseMemberIds(req.body.members, req.user.id);
  const members = await filterChatUsers(db, wanted);
  if (members.length === 0) return fail('Elige al menos un miembro para el grupo.');
  const id = await createGroup(db, req.user.id, name, members.map((m) => m.id));
  await logActivity(req, `Creó el grupo de mensajería "${name}"`);
  if (wantsJson(req)) return sendJson(res, { id });
  res.redirect(`/mensajes/c/${id}`);
}));

async function loadAdminGroup(req, res) {
  const membership = await loadMembership(req, res);
  if (!membership) return null;
  if (membership.kind !== 'grupo' || !membership.is_admin) {
    failer(req, res, `/mensajes/c/${membership.id}`)('Solo un administrador del grupo puede hacer esto.', 403);
    return null;
  }
  return membership;
}

router.post('/c/:id/nombre', canSend, asyncHandler(async (req, res) => {
  const group = await loadAdminGroup(req, res);
  if (!group) return;
  const { name, error } = cleanGroupName(req.body.name);
  if (error) return failer(req, res, `/mensajes/c/${group.id}`)(error);
  await renameGroup(db, group.id, name);
  await logActivity(req, `Renombró el grupo de mensajería "${group.name}" a "${name}"`);
  res.redirect(`/mensajes/c/${group.id}`);
}));

router.post('/c/:id/miembros', canSend, asyncHandler(async (req, res) => {
  const group = await loadAdminGroup(req, res);
  if (!group) return;
  const members = await filterChatUsers(db, parseMemberIds(req.body.members, req.user.id));
  if (members.length === 0) return failer(req, res, `/mensajes/c/${group.id}`)('Elige a quién agregar.');
  await addMembers(db, group.id, members.map((m) => m.id));
  await logActivity(req, `Agregó a ${members.map((m) => m.name).join(', ')} al grupo de mensajería "${group.name}"`);
  res.redirect(`/mensajes/c/${group.id}`);
}));

router.post('/c/:id/miembros/:userId/quitar', canSend, asyncHandler(async (req, res) => {
  const group = await loadAdminGroup(req, res);
  if (!group) return;
  const userId = parseId(req.params.userId);
  if (!userId || userId === req.user.id) return failer(req, res, `/mensajes/c/${group.id}`)('Para salir del grupo usa «Salir del grupo».');
  const removed = (await listMembers(db, group.id)).find((m) => m.id === userId);
  if (!removed) return res.redirect(`/mensajes/c/${group.id}`);
  await removeMember(db, group.id, userId);
  await logActivity(req, `Quitó a ${removed.name} del grupo de mensajería "${group.name}"`);
  res.redirect(`/mensajes/c/${group.id}`);
}));

router.post('/c/:id/salir', canRead, asyncHandler(async (req, res) => {
  const membership = await loadMembership(req, res);
  if (!membership) return;
  if (membership.kind !== 'grupo') return failer(req, res, `/mensajes/c/${membership.id}`)('Solo se puede salir de un grupo.');
  await removeMember(db, membership.id, req.user.id);
  await logActivity(req, `Salió del grupo de mensajería "${membership.name}"`);
  res.redirect('/mensajes');
}));

// ---------- API para la página y el chat flotante ----------

router.get('/api/c/:id', canRead, asyncHandler(async (req, res) => {
  const membership = await loadMembership(req, res);
  if (!membership) return;
  const after = parseId(req.query.after) || 0;
  const messages = await listMessages(db, membership.id, req.user.id, after);
  await markRead(db, membership.id, req.user.id, messages.at(-1)?.id);
  const data = { messages };
  if (req.query.info) {
    const view = await conversationView(db, membership, req.user.id, hasPermission(req.user, 'mensajes', 'agregar'));
    data.conversation = { id: view.id, isGroup: view.isGroup, name: view.name, subtitle: view.subtitle, canSend: view.canSend };
  }
  sendJson(res, data);
}));

// Abre (o crea) la conversación directa con un usuario: { id }.
router.post('/api/directa', canRead, asyncHandler(async (req, res) => {
  const otherId = parseId(req.body.user);
  if (!otherId || otherId === req.user.id || !(await findChatUser(db, otherId))) {
    return sendJson(res, { error: 'Ese usuario no está disponible en la Mensajería.' }, 404);
  }
  const conversation = await openDirect(db, req.user.id, otherId);
  sendJson(res, { id: conversation.id });
}));

router.get('/api/usuarios', canRead, asyncHandler(async (req, res) => {
  const users = await listChatUsers(db, req.user.id);
  sendJson(res, { users: users.map((u) => ({ id: u.id, name: u.name, username: u.username })) });
}));

// Total de no leídos y, con ?lista=1, las conversaciones.
router.get('/api/resumen', asyncHandler(async (req, res) => {
  if (!hasPermission(req.user, 'mensajes', 'consultar')) return sendJson(res, { error: 'Sin acceso.' }, 403);
  const me = req.user.id;
  const [unread, conversations] = await Promise.all([
    unreadTotal(db, me),
    req.query.lista ? listConversations(db, me) : Promise.resolve(undefined)
  ]);
  sendJson(res, { unread, conversations });
}));

export default router;
