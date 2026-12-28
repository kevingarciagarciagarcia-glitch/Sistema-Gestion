// Avisos (campana): módulos, tipos de aviso y cómo se muestran. Sin acceso a la base.
//
// Cada usuario elige, por tipo de aviso, un alcance:
//   none = no lo recibe · mine = solo de los documentos donde es el vendedor · all = de todos los vendedores.
// Valores iniciales (si el usuario no cambió nada): el Administrador recibe «todos»; quien está
// enlazado a un vendedor recibe «solo los míos» en los tipos marcados con forSeller; el resto, nada.
// Los avisos de despacho al cliente son solo para el vendedor (allowAll = false).
//
// Avisos de Tickets: «solo los míos» = tickets que el usuario creó, votó o tiene asignados.
// defaultRule cambia el valor inicial: 'gestor' = «todos» para quien gestiona tickets;
// 'involved' = «solo los míos» para todos; 'locked' = siempre «solo los míos», no se puede apagar.
import { DISPATCH_STAGE_LABELS, PRODUCTION_STAGE_LABELS, formatEventTime } from './orderStatus.js';

// color: identifica el módulo en la ventana flotante, la campana y la lista de avisos.
export const NOTIFICATION_MODULES = [
  { key: 'proformas', label: 'Proformas', icon: '📄', color: '#7c3aed' },
  { key: 'pedidos', label: 'Órdenes de pedido', icon: '🧾', color: '#2563eb' },
  { key: 'produccion', label: 'Producción', icon: '🏭', color: '#ea580c' },
  { key: 'despachos', label: 'Despachos al cliente', icon: '🚚', color: '#0d9488', note: 'Solo para el vendedor del pedido.' },
  { key: 'facturacion', label: 'Facturación', icon: '💵', color: '#16a34a' },
  { key: 'tickets', label: 'Tickets', icon: '🎫', color: '#0891b2', note: '«Solo los míos»: tickets que creó, votó o tiene asignados.' }
];

// Ventana flotante: segundos que se muestra cada aviso nuevo (0 = no se muestra).
export const TOAST_SECONDS = { min: 0, max: 120, default: 8 };

export function parseToastSeconds(value) {
  const text = String(value ?? '').trim();
  if (!/^\d+$/.test(text)) return null;
  const n = Number(text);
  if (!Number.isInteger(n) || n < TOAST_SECONDS.min || n > TOAST_SECONDS.max) return null;
  return n;
}

export const NOTIFICATION_TYPES = [
  { key: 'pf_aceptada_cliente', module: 'proformas', label: 'El cliente aceptó y firmó la proforma', forSeller: true, allowAll: true },
  { key: 'pf_aprobada', module: 'proformas', label: 'Proforma aprobada', forSeller: true, allowAll: true },
  { key: 'pf_aprobacion_quitada', module: 'proformas', label: 'Se quitó la aprobación de la proforma', forSeller: true, allowAll: true },
  { key: 'pf_convertida', module: 'proformas', label: 'Proforma pasada a orden de pedido', forSeller: true, allowAll: true },
  { key: 'pf_reversada', module: 'proformas', label: 'Se reversó el paso a orden de pedido', forSeller: true, allowAll: true },
  { key: 'pf_vencida', module: 'proformas', label: 'La proforma venció sin cerrarse', forSeller: true, allowAll: true },
  { key: 'pf_enlace_abierto', module: 'proformas', label: 'El cliente abrió el enlace de la proforma', forSeller: false, allowAll: true },
  { key: 'pedido_creado', module: 'pedidos', label: 'Orden de pedido registrada', forSeller: true, allowAll: true },
  { key: 'pedido_eliminado', module: 'pedidos', label: 'Orden de pedido eliminada', forSeller: true, allowAll: true },
  { key: 'pedido_sin_movimiento', module: 'pedidos', label: 'El pedido lleva días sin moverse', forSeller: true, allowAll: true },
  { key: 'produccion_avance', module: 'produccion', label: 'Avance de producción (procesos, planificado, en producción, terminada)', forSeller: true, allowAll: true },
  { key: 'produccion_retroceso', module: 'produccion', label: 'La producción retrocedió o se reversó', forSeller: true, allowAll: true },
  { key: 'despacho_avance', module: 'despachos', label: 'Despacho parcial o completo', forSeller: true, allowAll: false },
  { key: 'despacho_retroceso', module: 'despachos', label: 'Se eliminó un despacho', forSeller: true, allowAll: false },
  { key: 'factura_autorizada', module: 'facturacion', label: 'Factura autorizada por el SRI', forSeller: true, allowAll: true },
  { key: 'factura_rechazada', module: 'facturacion', label: 'Factura devuelta o no autorizada por el SRI', forSeller: true, allowAll: true },
  { key: 'factura_anulada', module: 'facturacion', label: 'Factura anulada o descartada', forSeller: true, allowAll: true },
  { key: 'factura_correo_fallido', module: 'facturacion', label: 'No se pudo enviar la factura por correo al cliente', forSeller: true, allowAll: true },
  { key: 'ticket_creado', module: 'tickets', label: 'Se creó un ticket', forSeller: false, allowAll: true, defaultRule: 'gestor' },
  { key: 'ticket_estado', module: 'tickets', label: 'Cambió el estado de un ticket', forSeller: false, allowAll: true, defaultRule: 'involved' },
  { key: 'ticket_comentario', module: 'tickets', label: 'Comentaron en un ticket', forSeller: false, allowAll: true, defaultRule: 'involved' },
  { key: 'ticket_asignado', module: 'tickets', label: 'Te asignaron un ticket', forSeller: false, allowAll: false, defaultRule: 'involved' },
  { key: 'ticket_valoracion_baja', module: 'tickets', label: 'Un ticket resuelto recibió 1 o 2 estrellas', forSeller: false, allowAll: true, defaultRule: 'gestor' },
  { key: 'ticket_valorar_pendiente', module: 'tickets', label: 'Tienes un ticket resuelto por valorar', forSeller: false, allowAll: false, defaultRule: 'locked' },
  { key: 'ticket_valorar_modulos', module: 'tickets', label: 'Recordatorio: valora los módulos del periodo', forSeller: false, allowAll: false, defaultRule: 'locked' }
];

export const SCOPES = [
  { value: 'none', label: 'Ninguno' },
  { value: 'mine', label: 'Solo los míos' },
  { value: 'all', label: 'Todos' }
];

const TYPE_BY_KEY = new Map(NOTIFICATION_TYPES.map((t) => [t.key, t]));
const MODULE_BY_KEY = new Map(NOTIFICATION_MODULES.map((m) => [m.key, m]));

export const notificationType = (key) => TYPE_BY_KEY.get(key) || null;
export const notificationModule = (key) => MODULE_BY_KEY.get(key) || null;

// Alcance válido para el tipo: «todos» no existe en los avisos solo para el vendedor.
// Los avisos fijos (locked) son siempre «solo los míos».
export function normalizeScope(typeKey, scope) {
  const type = notificationType(typeKey);
  if (!type || !SCOPES.some((s) => s.value === scope)) return null;
  if (type.defaultRule === 'locked') return 'mine';
  if (scope === 'all' && !type.allowAll) return 'mine';
  return scope;
}

export const isLockedType = (typeKey) => notificationType(typeKey)?.defaultRule === 'locked';

// Alcance inicial (el mismo cálculo que notification_default_scope en la base).
export function defaultScope(typeKey, { isAdmin = false, isSeller = false, isTicketManager = false } = {}) {
  const type = notificationType(typeKey);
  if (!type) return 'none';
  if (type.defaultRule === 'locked' || type.defaultRule === 'involved') return 'mine';
  if (type.defaultRule === 'gestor') return isAdmin || isTicketManager ? 'all' : 'none';
  if (isAdmin && type.allowAll) return 'all';
  if (type.forSeller && isSeller) return 'mine';
  return 'none';
}

// Tipos agrupados por módulo, para la pantalla de configuración y los filtros.
export function typesByModule() {
  return NOTIFICATION_MODULES.map((module) => ({ ...module, types: NOTIFICATION_TYPES.filter((t) => t.module === module.key) }));
}

const stage = (labels, key) => labels[key] || key || '—';

// Título (documento y cliente), texto y tono de un aviso a partir de sus datos guardados.
// tone: 'success' (avance final), 'warning' (retroceso o error), 'info' (lo demás).
export function describeNotification(type, data = {}) {
  const d = data || {};
  const orderRef = d.order_code || (d.order_id ? `#${d.order_id}` : '');
  const order = orderRef ? `Pedido ${orderRef}` : 'Pedido';
  const withClient = (title, client) => (client ? `${title} · ${client}` : title);
  const proforma = withClient(`Proforma ${d.code || ''}`.trim(), d.client);
  const invoice = withClient(`Factura ${d.number || (d.invoice_id ? `borrador #${d.invoice_id}` : '')}`.trim(), d.buyer);
  const noSeller = d.no_seller ? ' La factura no tiene vendedor: asígnale uno.' : '';
  const ticket = `${d.code || 'Ticket'}${d.title ? ` · ${d.title}` : ''}`;
  switch (type) {
    case 'pf_aceptada_cliente':
      return { title: proforma, text: `El cliente aceptó y firmó la proforma${d.signer ? ` (${d.signer})` : ''}.`, tone: 'success' };
    case 'pf_aprobada':
      return { title: proforma, text: 'Proforma aprobada. Ya se puede pasar a orden de pedido.', tone: 'success' };
    case 'pf_aprobacion_quitada':
      return { title: proforma, text: 'Se quitó la aprobación de la proforma.', tone: 'warning' };
    case 'pf_convertida':
      return { title: proforma, text: `Se pasó a la orden de pedido ${orderRef}.`, tone: 'success' };
    case 'pf_reversada':
      return { title: proforma, text: `Se reversó el paso a pedido${orderRef ? ` (se eliminó la orden ${orderRef})` : ''}.`, tone: 'warning' };
    case 'pf_vencida': {
      const date = String(d.valid_until || '').split('-').reverse().join('/');
      const text = d.accepted
        ? `El cliente la aceptó, pero venció el ${date} sin aprobarse. Amplía la validez para poder aprobarla.`
        : `Venció el ${date} sin respuesta del cliente. Amplía la validez o haz una nueva.`;
      return { title: proforma, text, tone: 'warning' };
    }
    case 'pf_enlace_abierto':
      return { title: proforma, text: 'El cliente abrió el enlace de la proforma.', tone: 'info' };
    case 'pedido_creado':
      return { title: withClient(order, d.client), text: d.proforma ? `Se registró la orden de pedido desde la proforma ${d.proforma}.` : 'Se registró la orden de pedido.', tone: 'info' };
    case 'pedido_eliminado':
      return { title: withClient(order, d.client), text: 'Se eliminó la orden de pedido.', tone: 'warning' };
    case 'pedido_sin_movimiento': {
      const date = (value) => String(value || '').slice(0, 10).split('-').reverse().join('/');
      const due = d.delivery_date ? ` Fecha de entrega: ${date(d.delivery_date)}.` : '';
      return { title: withClient(order, d.client), text: `Sin moverse desde el ${date(d.last_move)}${d.city ? ` (${d.city})` : ''}.${due}`, tone: 'warning' };
    }
    case 'produccion_avance':
    case 'produccion_retroceso': {
      const to = stage(PRODUCTION_STAGE_LABELS, d.to);
      const text = d.to === 'sin_procesos' ? 'Se reversó la producción del pedido.'
        : type === 'produccion_retroceso' ? `La producción volvió a «${to}».` : `Producción: ${to}.`;
      return { title: withClient(order, d.client), text, tone: type === 'produccion_retroceso' ? 'warning' : (d.to === 'terminada' ? 'success' : 'info') };
    }
    case 'despacho_avance':
    case 'despacho_retroceso': {
      const to = stage(DISPATCH_STAGE_LABELS, d.to);
      const text = type === 'despacho_retroceso' ? `Se eliminó un despacho: el pedido volvió a «${to}».`
        : (d.to === 'completo' ? 'Pedido despachado por completo.' : 'Despacho parcial del pedido.');
      return { title: withClient(order, d.client), text, tone: type === 'despacho_retroceso' ? 'warning' : (d.to === 'completo' ? 'success' : 'info') };
    }
    case 'factura_autorizada':
      return { title: invoice, text: `Factura autorizada por el SRI.${noSeller}`, tone: 'success' };
    case 'factura_rechazada':
      return { title: invoice, text: `${d.status === 'no_autorizada' ? 'El SRI no autorizó la factura' : 'El SRI devolvió la factura'}: revísala y vuelve a emitirla.${noSeller}`, tone: 'warning' };
    case 'factura_anulada':
      return { title: invoice, text: `${d.discarded ? 'Factura descartada' : 'Factura anulada'}${d.reason ? `: ${d.reason}` : '.'}${noSeller}`, tone: 'warning' };
    case 'factura_correo_fallido':
      return { title: invoice, text: `No se pudo enviar la factura por correo al cliente${d.error ? `: ${d.error}` : '.'}${noSeller}`, tone: 'warning' };
    case 'ticket_creado':
      return { title: ticket, text: `Nuevo ${d.kind_label ? d.kind_label.toLowerCase() : 'ticket'}${d.module_label ? ` en ${d.module_label}` : ''}${d.impact_label ? ` · ${d.impact_label}` : ''}.`, tone: 'info' };
    case 'ticket_estado':
      return { title: ticket, text: `Pasó a «${d.status_label || d.status || ''}»${d.status === 'resuelto' && d.ask_rating ? '. Valóralo para cerrarlo.' : '.'}`, tone: ['resuelto', 'cerrado'].includes(d.status) ? 'success' : (['rechazado', 'duplicado'].includes(d.status) ? 'warning' : 'info') };
    case 'ticket_comentario':
      return { title: ticket, text: d.internal ? 'Nueva nota interna.' : 'Nuevo comentario.', tone: 'info' };
    case 'ticket_asignado':
      return { title: ticket, text: 'Te asignaron este ticket.', tone: 'info' };
    case 'ticket_valoracion_baja':
      return { title: ticket, text: `Recibió ${d.score} estrella${Number(d.score) === 1 ? '' : 's'}${d.comment ? `: «${String(d.comment).slice(0, 120)}»` : '.'}`, tone: 'warning' };
    case 'ticket_valorar_pendiente':
      return { title: ticket, text: `Tienes un ticket resuelto por valorar: ${d.code || ''}. Valóralo para cerrarlo.`, tone: 'warning' };
    case 'ticket_valorar_modulos':
      return { title: 'Valoración de módulos', text: `Valora los módulos de este periodo${d.period ? ` (${d.period})` : ''}.`, tone: 'info' };
    default:
      return { title: 'Aviso', text: type, tone: 'info' };
  }
}

// Fila de la base (notifications + notification_recipients) lista para la campana y la lista.
export function presentNotification(row) {
  const type = notificationType(row.type);
  const module = notificationModule(type?.module);
  // order_code: el que trae el aviso o, si no, el de la orden que sigue existiendo.
  const data = row.order_code && !row.data?.order_code ? { ...row.data, order_code: row.order_code } : row.data;
  const { title, text, tone } = describeNotification(row.type, data);
  return {
    id: row.id,
    type: row.type,
    module: type?.module || null,
    moduleLabel: module?.label || '',
    icon: module?.icon || '🔔',
    color: module?.color || '#64748b',
    title,
    text,
    tone,
    url: row.link || '#',
    by: row.actor_display || row.actor_name || null,
    time: formatEventTime(row.created_at),
    unread: !row.read_at
  };
}
