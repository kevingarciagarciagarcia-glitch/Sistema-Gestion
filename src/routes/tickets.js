// Tickets (requerimientos, observaciones y errores del sistema) y valoración de los módulos.
import { Router } from 'express';
import multer from 'multer';
import ExcelJS from 'exceljs';
import { hasPermission, requirePermission } from '../auth.js';
import { asyncHandler } from '../asyncHandler.js';
import { logActivity } from '../activityLog.js';
import { actorOf } from '../notifications.js';
import { MODULES } from '../permissions.js';
import { MAX_IMAGE_BYTES, IMAGE_TYPES_LABEL, parseImageUpload } from '../orderImages.js';
import { todayInEcuador } from '../orderDetails.js';
import { formatEventTime } from '../orderStatus.js';
import {
  FREQUENCIES, IMPACTS, KINDS, MAX_ATTACHMENTS, ORDERS, PRIORITIES, RATING_COMMENT_MAX, STATUSES, TITLE_MAX, TITLE_MIN,
  DESCRIPTION_MAX, allowedTransitions, checkCanRate, checkCloseWithoutRating, checkStatusChange, cleanSourceUrl, currentPeriod,
  describeEvent, formatDate, formatScore, frequencyOf, impactOf, isIsoDate, isOverdue, kindOf, locateUrl, moduleOf, parseDueDate,
  parseTicketCode, periodFor, priorityOf, scheduleFrequencyChange, statusOf, ticketModules, validateComment, validateRating,
  validateTicket, validateTicketEdit, windowOf
} from '../tickets.js';
import {
  addComment, closeWithoutRating, createTicket, deleteTicket, findAttachment, findTicket, listTickets, manageTicket,
  pendingRatingsOf, rateTicket, reopenByAuthor, similarTickets, statusCounts, ticketDetail, ticketManagers, toggleVote,
  updateTicketText
} from '../ticketsStore.js';
import { getSettings, ratingPeriods, ratingTable, saveRatings, saveSettings, userRatings } from '../ratingsStore.js';

const router = Router();
const canRead = requirePermission('tickets', 'consultar');
const canAdd = requirePermission('tickets', 'agregar');
const canManage = requirePermission('tickets_gestionar', 'modificar');
const isManager = (req) => hasPermission(req.user, 'tickets_gestionar', 'modificar');
const CODE = ':code(TK-\\d{1,9})';

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_IMAGE_BYTES, files: MAX_ATTACHMENTS } })
  .array('adjuntos', MAX_ATTACHMENTS);

// Recibe hasta 3 imágenes; un error de tamaño o cantidad queda en req.uploadError (no corta la petición).
function receiveFiles(req, res, next) {
  upload(req, res, (err) => {
    if (err) {
      req.uploadError = err.code === 'LIMIT_FILE_SIZE' ? `Cada imagen admite hasta ${MAX_IMAGE_BYTES / 1024 / 1024} MB.`
        : (err.code === 'LIMIT_FILE_COUNT' || err.code === 'LIMIT_UNEXPECTED_FILE') ? `Se admiten hasta ${MAX_ATTACHMENTS} imágenes.`
          : 'No se pudieron recibir las imágenes.';
    }
    next();
  });
}

// Imágenes validadas por su contenido. Devuelve { files } o { error }.
function parseFiles(req) {
  if (req.uploadError) return { error: req.uploadError };
  const files = [];
  for (const f of (req.files || []).filter((x) => x.size > 0 || x.originalname)) {
    const { image, error } = parseImageUpload(f);
    if (error) return { error: `${f.originalname || 'Archivo'}: ${error}` };
    files.push(image);
  }
  return { files };
}

const back = (url, key, msg) => `${url}${url.includes('?') ? '&' : '?'}${key}=${encodeURIComponent(msg)}`;
const wantsJson = (req) => req.get('X-Requested-With') === 'fetch' || (req.get('Accept') || '').includes('application/json');

// Carga el ticket de :code o responde 404.
async function loadTicket(req, res) {
  const ticket = await findTicket(parseTicketCode(req.params.code));
  if (!ticket) {
    if (wantsJson(req)) res.status(404).json({ error: 'El ticket no existe.' });
    else res.redirect(back('/tickets', 'error', 'El ticket no existe o fue eliminado.'));
    return null;
  }
  return ticket;
}

// Datos comunes de las vistas del módulo.
function common(req, extra = {}) {
  return {
    kinds: KINDS, statuses: STATUSES, impacts: IMPACTS, priorities: PRIORITIES, orders: ORDERS,
    modules: ticketModules(), kindOf, statusOf, impactOf, priorityOf, moduleOf, windowOf, formatDate, formatEventTime,
    isManager: isManager(req), today: todayInEcuador(), query: req.query, ...extra
  };
}

// ---------------------------------------------------------------- Lista

function readFilters(query) {
  return {
    estado: String(query.estado || 'abiertos'),
    tipo: String(query.tipo || ''),
    modulo: String(query.modulo || ''),
    responsable: String(query.responsable || ''),
    mios: query.mios === '1',
    votados: query.votados === '1',
    q: String(query.q || '').trim().slice(0, 100),
    orden: ORDERS.some((o) => o.key === query.orden) ? query.orden : 'votos'
  };
}

router.get('/', canRead, asyncHandler(async (req, res) => {
  const filters = readFilters(req.query);
  const [tickets, counts, managers, toRate] = await Promise.all([
    listTickets(req.user.id, filters, isManager(req)),
    statusCounts(),
    ticketManagers(),
    pendingRatingsOf(req.user.id)
  ]);
  res.render('tickets/list', common(req, { currentPage: 'tickets', tickets, counts, managers, filters, toRate, isOverdue }));
}));

router.get('/exportar', canRead, asyncHandler(async (req, res) => {
  const filters = readFilters(req.query);
  const tickets = await listTickets(req.user.id, filters, isManager(req), 5000);
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Tickets');
  sheet.columns = [
    { header: 'Código', key: 'code', width: 10 }, { header: 'Tipo', key: 'kind', width: 14 },
    { header: 'Título', key: 'title', width: 50 }, { header: 'Módulo', key: 'module', width: 18 },
    { header: 'Ventana', key: 'window', width: 24 }, { header: 'Impacto', key: 'impact', width: 18 },
    { header: 'Prioridad', key: 'priority', width: 10 }, { header: 'Estado', key: 'status', width: 14 },
    { header: 'Votos', key: 'votes', width: 8 }, { header: 'Comentarios', key: 'comments', width: 12 },
    { header: 'Autor', key: 'author', width: 22 }, { header: 'Responsable', key: 'assignee', width: 22 },
    { header: 'Fecha objetivo', key: 'due', width: 14 }, { header: 'Creado', key: 'created', width: 18 },
    { header: 'Valoración', key: 'rating', width: 11 }, { header: 'Descripción', key: 'description', width: 80 }
  ];
  sheet.getRow(1).font = { bold: true };
  for (const t of tickets) {
    sheet.addRow({
      code: t.code, kind: kindOf(t.kind)?.label, title: t.title, module: moduleOf(t.module_key)?.label || t.module_key,
      window: windowOf(t.module_key, t.window_key)?.label || '', impact: impactOf(t.impact)?.label,
      priority: priorityOf(t.priority)?.label, status: statusOf(t.status)?.label, votes: t.vote_count, comments: t.comment_count,
      author: t.author_name || '', assignee: t.assignee_name || '', due: formatDate(t.due_date), created: formatEventTime(t.created_at),
      rating: t.rating_score || '', description: t.description
    });
  }
  sheet.autoFilter = { from: 'A1', to: 'P1' };
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="tickets-${todayInEcuador()}.xlsx"`);
  await workbook.xlsx.write(res);
  res.end();
}));

// ---------------------------------------------------------------- Crear

// «ventana=1»: el formulario se abre dentro de la ventana emergente del botón «🎫 Reportar»
// (sin menú lateral) y, al crear el ticket, avisa a la pantalla de origen en lugar de navegar.
const isEmbedded = (req) => req.query.ventana === '1' || req.body?.ventana === '1';

function renderForm(req, res, { values, errors = {}, status = 200 }) {
  res.status(status).render('tickets/form', common(req, {
    currentPage: 'nuevo', values, errors, embedded: isEmbedded(req), limits: { TITLE_MIN, TITLE_MAX, DESCRIPTION_MAX, MAX_ATTACHMENTS, MAX_MB: MAX_IMAGE_BYTES / 1024 / 1024, IMAGE_TYPES_LABEL }
  }));
}

router.get('/nuevo', canAdd, (req, res) => {
  const source = cleanSourceUrl(req.query.desde);
  const located = source ? locateUrl(source) : { moduleKey: '', windowKey: null };
  renderForm(req, res, { values: { kind: '', title: '', description: '', impact: '', module_key: located.moduleKey, window_key: located.windowKey || '', source_url: source || '' } });
});

router.post('/', canAdd, receiveFiles, asyncHandler(async (req, res) => {
  const { value, errors } = validateTicket(req.body);
  const { files, error: fileError } = parseFiles(req);
  if (fileError) errors.adjuntos = fileError;
  if (Object.keys(errors).length) return renderForm(req, res, { values: { ...req.body, ...value }, errors, status: 400 });
  const ticket = await createTicket(value, req.user, files, actorOf(req.user));
  await logActivity(req, `Creó el ticket ${ticket.code} (${kindOf(ticket.kind).label}): ${ticket.title}`);
  if (isEmbedded(req)) return res.render('tickets/created-embed', { code: ticket.code });
  res.redirect(back(`/tickets/${ticket.code}`, 'ok', `Ticket ${ticket.code} creado. Te avisaremos de cada cambio.`));
}));

router.get('/api/parecidos', canAdd, asyncHandler(async (req, res) => {
  const moduleKey = moduleOf(req.query.modulo) ? req.query.modulo : null;
  const exclude = parseTicketCode(req.query.excluir);
  res.set('Cache-Control', 'no-store');
  res.json({ tickets: await similarTickets(String(req.query.titulo || '').slice(0, 200), moduleKey, exclude) });
}));

// ---------------------------------------------------------------- Adjuntos

router.get('/adjuntos/:id(\\d{1,9})', canRead, asyncHandler(async (req, res) => {
  const file = await findAttachment(Number(req.params.id), isManager(req));
  if (!file) return res.status(404).send('Adjunto no encontrado');
  res.set({
    'Content-Type': file.mime,
    'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(file.filename)}`,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'private, max-age=86400'
  });
  res.send(file.data);
}));

// ---------------------------------------------------------------- Valoración por módulo

// Módulos a los que el usuario tiene acceso (alguna ventana que pueda consultar).
const accessibleModules = (user) => MODULES.filter((m) => m.windows.some((w) => hasPermission(user, w.key, 'consultar')));

router.get('/valoracion/valorar', requirePermission('valoracion', 'consultar'), asyncHandler(async (req, res) => {
  const today = todayInEcuador();
  const settings = await getSettings(today);
  const period = currentPeriod(settings, today);
  res.render('tickets/rate', common(req, {
    currentPage: 'valorar', period, modules: accessibleModules(req.user), saved: await userRatings(req.user.id, period.start),
    values: null, errors: {}, maxComment: RATING_COMMENT_MAX, canSave: hasPermission(req.user, 'valoracion', 'agregar')
  }));
}));

router.post('/valoracion/valorar', requirePermission('valoracion', 'agregar'), asyncHandler(async (req, res) => {
  const today = todayInEcuador();
  const settings = await getSettings(today);
  const period = currentPeriod(settings, today);
  const modules = accessibleModules(req.user);
  const entries = [];
  const errors = {};
  for (const m of modules) {
    const score = String(req.body[`score_${m.key}`] || '').trim();
    const comment = req.body[`comment_${m.key}`];
    if (!score) {
      if (String(comment || '').trim()) errors[m.key] = 'Elige las estrellas para guardar la observación.';
      continue;
    }
    const r = validateRating(score, comment);
    if (r.error) errors[m.key] = r.error;
    else entries.push({ module_key: m.key, score: r.score, comment: r.comment });
  }
  if (Object.keys(errors).length || !entries.length) {
    return res.status(400).render('tickets/rate', common(req, {
      currentPage: 'valorar', period, modules, saved: await userRatings(req.user.id, period.start), values: req.body,
      errors: Object.keys(errors).length ? errors : { _: 'Valora al menos un módulo.' }, maxComment: RATING_COMMENT_MAX, canSave: true
    }));
  }
  await saveRatings(req.user.id, period, entries);
  await logActivity(req, `Valoró ${entries.length} módulo${entries.length === 1 ? '' : 's'} (${period.label})`);
  res.redirect(back('/tickets/valoracion/valorar', 'ok', `Gracias. Se guardó tu valoración de ${period.label}; puedes corregirla hasta que termine el periodo.`));
}));

async function loadTable(req) {
  const today = todayInEcuador();
  const settings = await getSettings(today);
  const current = currentPeriod(settings, today);
  const periods = await ratingPeriods(current);
  const wanted = isIsoDate(req.query.periodo) ? periods.find((p) => p.start === req.query.periodo) : null;
  const period = wanted || current;
  const table = await ratingTable(period, settings.show_rating_author);
  return { settings, current, periods, period, table };
}

router.get('/valoracion', requirePermission('valoracion_reporte', 'consultar'), asyncHandler(async (req, res) => {
  const data = await loadTable(req);
  res.render('tickets/ratings', common(req, { currentPage: 'tabla', ...data, formatScore, ratingModules: MODULES }));
}));

router.get('/valoracion/exportar', requirePermission('valoracion_reporte', 'consultar'), asyncHandler(async (req, res) => {
  const { period, table } = await loadTable(req);
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Tabla de valoración');
  sheet.addRow([`Tabla de valoración · ${period.label} (${formatDate(period.start)} al ${formatDate(period.end)})`]).font = { bold: true, size: 13 };
  sheet.addRow([]);
  const head = sheet.addRow(['Módulo', 'Promedio', '% (de 5)', 'Opiniones', 'Variación', '1★', '2★', '3★', '4★', '5★', 'Última observación', 'Autor', 'Tickets abiertos', 'Satisfacción de tickets', 'Tickets valorados']);
  head.font = { bold: true };
  for (const r of [...table.rows, table.total]) {
    const row = sheet.addRow([
      r.label, r.average, r.average === null ? null : r.percent / 100, r.count, r.variation, ...r.distribution,
      r.lastComment?.text || '', r.lastComment?.author || '', r.openTickets, r.satisfaction, r.satisfactionCount
    ]);
    row.getCell(3).numFmt = '0%';
    if (r === table.total) row.font = { bold: true };
  }
  sheet.columns.forEach((c, i) => { c.width = i === 0 ? 20 : (i === 10 ? 60 : 12); });

  const obs = workbook.addWorksheet('Observaciones');
  obs.addRow(['Fecha', 'Módulo', 'Estrellas', 'Observación', 'Autor']).font = { bold: true };
  for (const o of table.observations) obs.addRow([formatEventTime(o.at), moduleOf(o.module_key)?.label || o.module_key, o.score, o.comment, o.author]);
  obs.columns = [{ width: 18 }, { width: 18 }, { width: 10 }, { width: 80 }, { width: 22 }];

  const tk = workbook.addWorksheet('Valoración de tickets');
  tk.addRow(['Fecha', 'Ticket', 'Título', 'Módulo', 'Estrellas', 'Observación', 'Autor']).font = { bold: true };
  for (const o of table.ticketObservations) tk.addRow([formatEventTime(o.rated_at), o.code, o.title, moduleOf(o.module_key)?.label || o.module_key, o.score, o.comment || '', o.author]);
  tk.columns = [{ width: 18 }, { width: 10 }, { width: 40 }, { width: 18 }, { width: 10 }, { width: 60 }, { width: 22 }];

  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="valoracion-${period.start}.xlsx"`);
  await workbook.xlsx.write(res);
  res.end();
}));

// ---------------------------------------------------------------- Configuración

router.get('/configuracion', requirePermission('tickets_config', 'consultar'), asyncHandler(async (req, res) => {
  const today = todayInEcuador();
  const settings = await getSettings(today);
  res.render('tickets/settings', common(req, {
    currentPage: 'configuracion', settings, frequencies: FREQUENCIES, frequencyOf, period: currentPeriod(settings, today),
    nextPeriod: settings.pending_frequency ? periodFor(settings.pending_from, settings.pending_frequency, settings.pending_from) : null,
    canEdit: hasPermission(req.user, 'tickets_config', 'modificar')
  }));
}));

router.post('/configuracion', requirePermission('tickets_config', 'modificar'), asyncHandler(async (req, res) => {
  const today = todayInEcuador();
  const settings = await getSettings(today);
  const schedule = scheduleFrequencyChange(settings, String(req.body.frequency || ''), today);
  if (schedule.error) return res.redirect(back('/tickets/configuracion', 'error', schedule.error));
  const next = {
    ...schedule,
    show_rating_author: req.body.show_author === '1',
    period_reminder: req.body.reminder === '1'
  };
  const changes = [];
  if (next.pending_frequency !== (settings.pending_frequency || null)) {
    changes.push(next.pending_frequency
      ? `frecuencia de la valoración: ${frequencyOf(next.pending_frequency).label} desde el ${formatDate(next.pending_from)}`
      : `se anuló el cambio de frecuencia pendiente (sigue ${frequencyOf(settings.rating_frequency).label})`);
  }
  if (next.show_rating_author !== settings.show_rating_author) changes.push(`mostrar autor de las observaciones: ${next.show_rating_author ? 'Sí' : 'No'}`);
  if (next.period_reminder !== settings.period_reminder) changes.push(`recordatorio al inicio de cada periodo: ${next.period_reminder ? 'Sí' : 'No'}`);
  if (!changes.length) return res.redirect(back('/tickets/configuracion', 'ok', 'No había cambios.'));
  await saveSettings(next, req.user.id);
  await logActivity(req, `Cambió la configuración de Tickets: ${changes.join('; ')}`);
  res.redirect(back('/tickets/configuracion', 'ok', 'Configuración guardada.'));
}));

// ---------------------------------------------------------------- Detalle

router.get(`/${CODE}`, canRead, asyncHandler(async (req, res) => {
  const ticket = await loadTicket(req, res);
  if (!ticket) return;
  const manager = isManager(req);
  const detail = await ticketDetail(ticket, req.user.id, manager);
  // Conversación: comentarios e historial intercalados por fecha.
  const timeline = [
    ...detail.comments.map((c) => ({ type: 'comment', at: c.created_at, ...c, files: detail.attachments.filter((a) => a.comment_id === c.id) })),
    ...detail.events.map((e) => ({ type: 'event', at: e.created_at, ...e, text: describeEvent(e) }))
  ].sort((a, b) => new Date(a.at) - new Date(b.at) || (a.type === 'event' ? 1 : -1));
  const isAuthor = Number(ticket.created_by) === Number(req.user.id);
  res.render('tickets/view', common(req, {
    currentPage: 'tickets', ticket, timeline, voters: detail.voters, voted: detail.voted,
    files: detail.attachments.filter((a) => !a.comment_id),
    isAuthor,
    canVote: hasPermission(req.user, 'tickets', 'agregar') && !['cerrado', 'rechazado', 'duplicado'].includes(ticket.status),
    canComment: hasPermission(req.user, 'tickets', 'agregar'),
    canEdit: isAuthor && ticket.status === 'nuevo' && hasPermission(req.user, 'tickets', 'modificar'),
    canDelete: isAuthor && ticket.status === 'nuevo' && hasPermission(req.user, 'tickets', 'eliminar'),
    canRate: !checkCanRate(ticket, req.user.id),
    canReopen: isAuthor && ticket.status === 'resuelto',
    canCloseWithoutRating: manager && ticket.status === 'resuelto' && !ticket.author_active,
    transitions: manager ? allowedTransitions(ticket.status).filter((s) => ticket.status !== 'cerrado' || (ticket.rating_score && ticket.rating_score <= 2)) : [],
    managers: manager ? await ticketManagers() : [],
    editing: req.query.editar === '1',
    limits: { TITLE_MIN, TITLE_MAX, DESCRIPTION_MAX, MAX_ATTACHMENTS, MAX_MB: MAX_IMAGE_BYTES / 1024 / 1024, RATING_COMMENT_MAX }
  }));
}));

router.post(`/${CODE}/editar`, requirePermission('tickets', 'modificar'), asyncHandler(async (req, res) => {
  const ticket = await loadTicket(req, res);
  if (!ticket) return;
  const url = `/tickets/${ticket.code}`;
  if (Number(ticket.created_by) !== Number(req.user.id) || ticket.status !== 'nuevo') {
    return res.redirect(back(url, 'error', 'Solo quien creó el ticket puede editarlo, y solo mientras está en Nuevo.'));
  }
  const { value, errors } = validateTicketEdit(req.body);
  if (Object.keys(errors).length) return res.redirect(back(`${url}?editar=1`, 'error', Object.values(errors).join(' ')));
  await updateTicketText(ticket.id, value, req.user.id);
  res.redirect(back(url, 'ok', 'Ticket actualizado.'));
}));

router.post(`/${CODE}/eliminar`, requirePermission('tickets', 'eliminar'), asyncHandler(async (req, res) => {
  const ticket = await loadTicket(req, res);
  if (!ticket) return;
  if (Number(ticket.created_by) !== Number(req.user.id) || ticket.status !== 'nuevo') {
    return res.redirect(back(`/tickets/${ticket.code}`, 'error', 'Solo quien creó el ticket puede eliminarlo, y solo mientras está en Nuevo.'));
  }
  await deleteTicket(ticket.id);
  await logActivity(req, `Eliminó el ticket ${ticket.code}: ${ticket.title}`);
  res.redirect(back('/tickets', 'ok', `Ticket ${ticket.code} eliminado.`));
}));

router.post(`/${CODE}/votar`, canAdd, asyncHandler(async (req, res) => {
  const ticket = await loadTicket(req, res);
  if (!ticket) return;
  if (['cerrado', 'rechazado', 'duplicado'].includes(ticket.status)) {
    const msg = 'Este ticket ya no admite votos.';
    return wantsJson(req) ? res.status(400).json({ error: msg }) : res.redirect(back(`/tickets/${ticket.code}`, 'error', msg));
  }
  const result = await toggleVote(ticket.id, req.user.id);
  if (wantsJson(req)) return res.set('Cache-Control', 'no-store').json(result);
  res.redirect(req.body.volver === 'lista' ? '/tickets' : `/tickets/${ticket.code}`);
}));

router.post(`/${CODE}/comentarios`, canAdd, receiveFiles, asyncHandler(async (req, res) => {
  const ticket = await loadTicket(req, res);
  if (!ticket) return;
  const url = `/tickets/${ticket.code}`;
  const internal = req.body.interna === '1';
  if (internal && !isManager(req)) return res.redirect(back(url, 'error', 'Solo un gestor puede escribir notas internas.'));
  const { body, error } = validateComment(req.body.body);
  if (error) return res.redirect(back(`${url}#comentar`, 'error', error));
  const { files, error: fileError } = parseFiles(req);
  if (fileError) return res.redirect(back(`${url}#comentar`, 'error', fileError));
  await addComment(ticket, req.user, body, internal, files, actorOf(req.user));
  res.redirect(`${url}#fin`);
}));

router.post(`/${CODE}/gestion`, canManage, asyncHandler(async (req, res) => {
  const ticket = await loadTicket(req, res);
  if (!ticket) return;
  const url = `/tickets/${ticket.code}`;
  const fail = (msg) => res.redirect(back(url, 'error', msg));
  const changes = {};

  const status = String(req.body.status || ticket.status);
  if (status !== ticket.status) {
    const reason = String(req.body.reason || '').trim();
    let duplicateOf = null;
    if (status === 'duplicado') {
      duplicateOf = await findTicket(parseTicketCode(req.body.duplicate_of));
      if (!duplicateOf && String(req.body.duplicate_of || '').trim()) return fail('No existe el ticket original indicado.');
    }
    const error = checkStatusChange(ticket, status, { reason, duplicateOfId: duplicateOf?.id || null });
    if (error) return fail(error);
    Object.assign(changes, { status, reason, duplicateOf });
  }
  if (req.body.priority !== undefined) {
    if (!priorityOf(req.body.priority)) return fail('Prioridad desconocida.');
    changes.priority = req.body.priority;
  }
  if (req.body.assignee_id !== undefined) {
    const id = Number(req.body.assignee_id) || null;
    if (id) {
      const manager = (await ticketManagers()).find((m) => m.id === id);
      if (!manager) return fail('El responsable debe ser un usuario activo que gestiona tickets.');
      Object.assign(changes, { assigneeId: id, assigneeName: manager.name });
    } else {
      changes.assigneeId = null;
    }
  }
  if (req.body.due_date !== undefined) {
    const { date, error } = parseDueDate(req.body.due_date);
    if (error) return fail(error);
    changes.dueDate = date;
  }
  const { log } = await manageTicket(ticket.id, changes, req.user, actorOf(req.user));
  if (!log.length) return res.redirect(back(url, 'ok', 'No había cambios.'));
  await logActivity(req, `Gestionó el ticket ${ticket.code}: ${log.join('; ')}`);
  res.redirect(back(url, 'ok', 'Cambios guardados.'));
}));

router.post(`/${CODE}/reabrir`, canAdd, asyncHandler(async (req, res) => {
  const ticket = await loadTicket(req, res);
  if (!ticket) return;
  const url = `/tickets/${ticket.code}`;
  if (Number(ticket.created_by) !== Number(req.user.id)) return res.redirect(back(url, 'error', 'Solo quien creó el ticket puede reabrirlo.'));
  const { body, error } = validateComment(req.body.body);
  if (error) return res.redirect(back(url, 'error', 'Para reabrir el ticket cuenta qué no quedó bien.'));
  const result = await reopenByAuthor(ticket, req.user, body, actorOf(req.user));
  if (result.error) return res.redirect(back(url, 'error', result.error));
  await logActivity(req, `Reabrió el ticket ${ticket.code}`);
  res.redirect(back(url, 'ok', 'Ticket reabierto: volvió a En revisión.'));
}));

router.post(`/${CODE}/valorar`, canAdd, asyncHandler(async (req, res) => {
  const ticket = await loadTicket(req, res);
  if (!ticket) return;
  const url = `/tickets/${ticket.code}`;
  const denied = checkCanRate(ticket, req.user.id);
  if (denied) return res.redirect(back(url, 'error', denied));
  const r = validateRating(req.body.score, req.body.comment);
  if (r.error) return res.redirect(back(`${url}#valorar`, 'error', r.error));
  const result = await rateTicket(ticket, req.user, r.score, r.comment, actorOf(req.user));
  if (result.error) return res.redirect(back(url, 'error', result.error));
  await logActivity(req, `Valoró el ticket ${ticket.code} con ${r.score} de 5 y quedó Cerrado`);
  res.redirect(back(url, 'ok', '¡Gracias por tu valoración! El ticket quedó cerrado.'));
}));

router.post(`/${CODE}/cerrar-sin-valoracion`, canManage, asyncHandler(async (req, res) => {
  const ticket = await loadTicket(req, res);
  if (!ticket) return;
  const url = `/tickets/${ticket.code}`;
  const reason = String(req.body.reason || '').trim();
  const error = checkCloseWithoutRating(ticket, { authorActive: Boolean(ticket.author_active), reason });
  if (error) return res.redirect(back(url, 'error', error));
  const result = await closeWithoutRating(ticket, req.user, reason);
  if (result.error) return res.redirect(back(url, 'error', result.error));
  await logActivity(req, `Cerró sin valoración el ticket ${ticket.code} (usuario inactivo): ${reason}`);
  res.redirect(back(url, 'ok', 'Ticket cerrado sin valoración.'));
}));

export default router;
