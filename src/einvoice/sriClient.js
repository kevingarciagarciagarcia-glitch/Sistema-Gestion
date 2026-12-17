// Web services del SRI (SOAP 1.1, esquema offline) con fetch y el sobre armado a mano.
import { DOMParser } from '@xmldom/xmldom';

const HOSTS = { 1: 'https://celcer.sri.gob.ec', 2: 'https://cel.sri.gob.ec' };
const TIMEOUT_MS = 20000;

// El SRI no respondió o respondió algo que no se entiende: se reintenta más tarde.
export class SriUnavailableError extends Error {}

const escapeXml = (text) => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const envelope = (namespace, operation, content) => '<?xml version="1.0" encoding="UTF-8"?>'
  + `<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:ec="http://ec.gob.sri.ws.${namespace}"><soapenv:Header/>`
  + `<soapenv:Body><ec:${operation}>${content}</ec:${operation}></soapenv:Body></soapenv:Envelope>`;

const children = (node, name) => Array.from(node?.childNodes || []).filter((n) => n.nodeType === 1 && n.localName === name);
const child = (node, name) => children(node, name)[0] || null;
const text = (node, name) => (child(node, name)?.textContent ?? '').trim();
const find = (doc, name) => doc.getElementsByTagNameNS('*', name)[0] || null;

const messagesOf = (node) => children(child(node, 'mensajes'), 'mensaje').map((m) => ({
  identificador: text(m, 'identificador'),
  mensaje: text(m, 'mensaje'),
  informacionAdicional: text(m, 'informacionAdicional'),
  tipo: text(m, 'tipo')
}));

function parse(xml) {
  let doc;
  try {
    doc = new DOMParser({ onError: (level, message) => { if (level !== 'warning') throw new Error(message); } }).parseFromString(xml, 'text/xml');
  } catch {
    throw new SriUnavailableError('El SRI devolvió una respuesta que no se pudo leer.');
  }
  const fault = find(doc, 'Fault');
  if (fault) throw new SriUnavailableError(`El SRI respondió con un error: ${text(fault, 'faultstring') || 'sin detalle'}`);
  return doc;
}

export function parseReception(xml) {
  const node = find(parse(xml), 'RespuestaRecepcionComprobante');
  const status = text(node, 'estado').toUpperCase();
  if (!['RECIBIDA', 'DEVUELTA'].includes(status)) throw new SriUnavailableError('El SRI no indicó si recibió el comprobante.');
  return { status, messages: children(child(node, 'comprobantes'), 'comprobante').flatMap(messagesOf) };
}

// Una clave puede traer varios intentos: si alguno está autorizado, ese vale; si no, el más reciente.
export function parseAuthorization(xml) {
  const node = find(parse(xml), 'RespuestaAutorizacionComprobante');
  if (!node) throw new SriUnavailableError('El SRI no devolvió la autorización.');
  const list = children(child(node, 'autorizaciones'), 'autorizacion').map((a) => ({
    status: text(a, 'estado').toUpperCase(),
    number: text(a, 'numeroAutorizacion'),
    date: text(a, 'fechaAutorizacion'),
    environment: text(a, 'ambiente'),
    document: text(a, 'comprobante'),
    messages: messagesOf(a)
  }));
  if (!list.length) return { status: 'SIN RESPUESTA', messages: [] };
  return list.find((a) => a.status === 'AUTORIZADO')
    || list.sort((a, b) => (Date.parse(b.date) || 0) - (Date.parse(a.date) || 0))[0];
}

export function parseValidity(xml) {
  const node = find(parse(xml), 'EstadoAutorizacionComprobante');
  return { status: (text(node, 'estadoAutorizacion') || text(node, 'estadoConsulta')).toUpperCase(), messages: node ? messagesOf(node) : [] };
}

export function createSriClient({ fetchImpl = fetch, timeoutMs = TIMEOUT_MS } = {}) {
  async function call(environment, service, body) {
    let response;
    let content;
    try {
      response = await fetchImpl(`${HOSTS[environment]}/comprobantes-electronicos-ws/${service}`, {
        method: 'POST',
        headers: { 'Content-Type': 'text/xml; charset=utf-8', SOAPAction: '""' },
        body,
        signal: AbortSignal.timeout(timeoutMs)
      });
      content = await response.text();
    } catch (err) {
      throw new SriUnavailableError(err.name === 'TimeoutError' ? 'El SRI no respondió a tiempo.' : 'No se pudo conectar con el SRI.');
    }
    if (!response.ok && !content.includes('Fault')) throw new SriUnavailableError(`El SRI respondió con el código ${response.status}.`);
    return content;
  }
  return {
    // Recepción: el XML firmado viaja en Base64.
    async send(environment, signedXml) {
      const body = envelope('recepcion', 'validarComprobante', `<xml>${Buffer.from(signedXml, 'utf8').toString('base64')}</xml>`);
      return parseReception(await call(environment, 'RecepcionComprobantesOffline', body));
    },
    async authorize(environment, accessKey) {
      const body = envelope('autorizacion', 'autorizacionComprobante', `<claveAccesoComprobante>${escapeXml(accessKey)}</claveAccesoComprobante>`);
      return parseAuthorization(await call(environment, 'AutorizacionComprobantesOffline', body));
    },
    // AUTORIZADO, NO AUTORIZADO, PENDIENTE DE ANULAR, ANULADO o RECHAZADA (la clave no existe o está fuera de rango).
    async validity(environment, accessKey) {
      const body = envelope('consultas', 'consultarEstadoAutorizacionComprobante', `<claveAcceso>${escapeXml(accessKey)}</claveAcceso>`);
      return parseValidity(await call(environment, 'ConsultaComprobante', body));
    }
  };
}

// Qué hacer con una devolución. «consultar»: el SRI ya tiene la clave; «reintentar»: falla interna suya; «corregir»: error de datos.
export function receptionAction(messages) {
  const codes = messages.map((m) => m.identificador);
  if (codes.some((c) => c === '43' || c === '70')) return 'consultar';
  if (codes.length && codes.every((c) => c === '50')) return 'reintentar';
  return 'corregir';
}

// Consejo para el usuario según el código del SRI.
const ADVICE = {
  2: 'El RUC del emisor no está activo: revisa el RUC en Config. Empresa y su estado en el SRI.',
  10: 'El establecimiento está clausurado en el SRI.',
  27: 'La clase de contribuyente no puede emitir comprobantes electrónicos.',
  28: 'Falta aceptar el acuerdo de medios electrónicos en SRI en Línea.',
  35: 'El XML no cumple el esquema del SRI. Revisa los datos que indica el mensaje.',
  37: 'El RUC no tiene autorización de emisión en este ambiente: solicítala en SRI en Línea › Facturación electrónica.',
  39: 'La firma no es válida: revisa el certificado en la configuración.',
  40: 'El SRI no pudo leer el certificado de firma.',
  45: 'Ese secuencial ya está registrado en el SRI. Al emitir de nuevo se toma el siguiente; revisa también el próximo número en la configuración.',
  46: 'El RUC del emisor no existe en el SRI.',
  52: 'El SRI encontró diferencias en los cálculos.',
  56: 'El establecimiento está cerrado en el SRI.',
  57: 'La autorización de emisión electrónica está suspendida.',
  63: 'El RUC del emisor está clausurado.',
  65: 'La fecha de emisión ya no se acepta. Al emitir de nuevo se usa la fecha de hoy.'
};
export const adviceFor = (code) => ADVICE[code] || null;
