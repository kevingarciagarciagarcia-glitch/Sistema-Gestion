// Textos del historial de estados de las órdenes de pedido y de los avisos (campana).
// Los eventos los genera la base de datos (db/orderEventsSchema.js); aquí solo se describen.

export const PROCESS_LABELS = { extrusion: 'Extrusión', impresion: 'Impresión', sellado: 'Sellado' };

export const PROCESS_STATUS_LABELS = {
  pendiente: 'Pendiente', planificado: 'Planificado', en_proceso: 'En proceso', terminada: 'Terminada'
};

// Etapa de producción del pedido, en el orden en que avanza.
export const PRODUCTION_STAGES = ['sin_procesos', 'pendiente', 'planificado', 'en_proceso', 'terminada'];
export const PRODUCTION_STAGE_LABELS = {
  sin_procesos: 'Sin producción',
  pendiente: 'Procesos definidos',
  planificado: 'Planificado',
  en_proceso: 'En producción',
  terminada: 'Producción terminada'
};

export const DISPATCH_STAGES = ['pendiente', 'parcial', 'completo'];
export const DISPATCH_STAGE_LABELS = { pendiente: 'Por despachar', parcial: 'Despacho parcial', completo: 'Despachado' };

// Color de la etiqueta de cada etapa (mismos tonos que Producción y Logística).
export const STAGE_COLORS = {
  sin_procesos: '#94a3b8', pendiente: '#64748b', planificado: '#0891b2', en_proceso: '#2563eb', terminada: '#16a34a',
  parcial: '#d97706', completo: '#16a34a'
};

const PRODUCTION_FORWARD_TEXT = {
  pendiente: 'Se definieron los procesos de producción',
  planificado: 'Se programó en las máquinas',
  en_proceso: 'Entró en producción',
  terminada: 'Producción terminada'
};

const DISPATCH_FORWARD_TEXT = { parcial: 'Despacho parcial', completo: 'Pedido despachado por completo' };

function isBackward(stages, from, to) {
  return stages.indexOf(to) < stages.indexOf(from);
}

function processStatus(status) {
  return PROCESS_STATUS_LABELS[status] || status;
}

// Devuelve { text, tone, icon } para un evento de order_events.
// tone: 'success' (avance final), 'warning' (retroceso), 'info' (lo demás).
export function describeOrderEvent(event) {
  const { kind, from_status: from, to_status: to } = event;

  if (kind === 'pedido') {
    return { text: 'Se registró la orden de pedido', tone: 'info', icon: '🧾' };
  }

  if (kind === 'proceso') {
    const prefix = `Ítem ${event.item_number} · ${PROCESS_LABELS[event.process] || event.process}`;
    if (!from) return { text: `${prefix}: proceso definido (${processStatus(to)})`, tone: 'info', icon: '🏭' };
    if (!to) return { text: `${prefix}: se quitó el proceso (estaba ${processStatus(from)})`, tone: 'warning', icon: '↩️' };
    const backward = isBackward(PRODUCTION_STAGES, from, to);
    return {
      text: `${prefix}: ${processStatus(from)} → ${processStatus(to)}`,
      tone: backward ? 'warning' : (to === 'terminada' ? 'success' : 'info'),
      icon: backward ? '↩️' : (to === 'terminada' ? '✅' : '🏭')
    };
  }

  if (kind === 'despacho') {
    return to === 'eliminado'
      ? { text: `Se eliminó el despacho #${event.ref_id}`, tone: 'warning', icon: '↩️' }
      : { text: `Se registró el despacho #${event.ref_id}`, tone: 'info', icon: '🚚' };
  }

  if (kind === 'produccion') {
    if (to === 'sin_procesos') return { text: 'Se reversó la producción del pedido', tone: 'warning', icon: '↩️' };
    if (isBackward(PRODUCTION_STAGES, from, to)) {
      return { text: `Producción volvió a «${PRODUCTION_STAGE_LABELS[to] || to}»`, tone: 'warning', icon: '↩️' };
    }
    return { text: PRODUCTION_FORWARD_TEXT[to] || to, tone: to === 'terminada' ? 'success' : 'info', icon: to === 'terminada' ? '✅' : '🏭' };
  }

  if (kind === 'estado_despacho') {
    if (isBackward(DISPATCH_STAGES, from, to)) {
      return { text: `Despacho volvió a «${DISPATCH_STAGE_LABELS[to] || to}»`, tone: 'warning', icon: '↩️' };
    }
    return { text: DISPATCH_FORWARD_TEXT[to] || to, tone: to === 'completo' ? 'success' : 'info', icon: '🚚' };
  }

  return { text: `${kind}: ${to || ''}`.trim(), tone: 'info', icon: '•' };
}

// Fecha y hora en Ecuador, «14/12/2026 16:35».
export function formatEventTime(value) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('es-EC', {
    timeZone: 'America/Guayaquil', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false
  }).format(date).replace(',', '');
}

// Evento listo para la campana o el historial.
export function presentOrderEvent(event) {
  const { text, tone, icon } = describeOrderEvent(event);
  return {
    id: event.id,
    orderId: event.order_id,
    client: event.client || null,
    text,
    tone,
    icon,
    important: Boolean(event.notify),
    by: event.display_name || event.username || null,
    time: formatEventTime(event.created_at),
    url: `/pedidos/${event.order_id}#historial`
  };
}
