// SRI simulado: sustituye a fetch para cualquier dirección de sri.gob.ec, así que nada sale hacia el SRI real.
import fs from 'node:fs';
import path from 'node:path';

export const SRI_MODES = {
  ok: 'autoriza todo',
  caido: 'no responde: la factura queda en cola y se reintenta sola',
  lento: 'recibe la factura, pero todavía no la autoriza',
  devuelve: 'devuelve la factura por un error de datos (35)',
  repetido: 'dice que el número ya está usado (45)',
  niega: 'recibe la factura y no la autoriza (52)',
  anulada: 'responde que la factura consultada ya está anulada (para registrar la anulación)'
};

const soap = (body) => new Response(`<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body><r>${body}</r></soap:Body></soap:Envelope>`);
const message = (id, text) => `<mensajes><mensaje><identificador>${id}</identificador><mensaje>${text}</mensaje><informacionAdicional>SRI simulado</informacionAdicional><tipo>ERROR</tipo></mensaje></mensajes>`;

export function installFakeSri({ dir, getMode }) {
  fs.mkdirSync(dir, { recursive: true });
  const fileOf = (key) => path.join(dir, `${key}.xml`);
  const realFetch = globalThis.fetch;

  const reception = (mode, body) => {
    const xml = Buffer.from(/<xml>(.*?)<\/xml>/s.exec(body)[1], 'base64').toString('utf8');
    const key = /<claveAcceso>(\d{49})</.exec(xml)[1];
    const returned = (id, text) => soap(`<RespuestaRecepcionComprobante><estado>DEVUELTA</estado><comprobantes><comprobante><claveAcceso>${key}</claveAcceso>${message(id, text)}</comprobante></comprobantes></RespuestaRecepcionComprobante>`);
    if (mode === 'devuelve') return returned(35, 'ARCHIVO NO CUMPLE ESTRUCTURA XML');
    if (mode === 'repetido') return returned(45, 'ERROR SECUENCIAL REGISTRADO');
    if (fs.existsSync(fileOf(key))) return returned(43, 'CLAVE ACCESO REGISTRADA');
    fs.writeFileSync(fileOf(key), xml);
    return soap('<RespuestaRecepcionComprobante><estado>RECIBIDA</estado><comprobantes/></RespuestaRecepcionComprobante>');
  };

  const authorization = (mode, key) => {
    if (mode === 'lento' || !fs.existsSync(fileOf(key))) {
      return soap('<RespuestaAutorizacionComprobante><numeroComprobantes>0</numeroComprobantes><autorizaciones/></RespuestaAutorizacionComprobante>');
    }
    const xml = fs.readFileSync(fileOf(key), 'utf8');
    const denied = mode === 'niega';
    // Una factura negada se corrige y se reenvía con la misma clave: el SRI deja de tenerla.
    if (denied) fs.rmSync(fileOf(key));
    return soap(`<RespuestaAutorizacionComprobante><autorizaciones><autorizacion><estado>${denied ? 'NO AUTORIZADO' : 'AUTORIZADO'}</estado>`
      + `<numeroAutorizacion>${key}</numeroAutorizacion><fechaAutorizacion>${new Date().toISOString()}</fechaAutorizacion>`
      + `<ambiente>${key[23] === '1' ? 'PRUEBAS' : 'PRODUCCIÓN'}</ambiente><comprobante><![CDATA[${xml}]]></comprobante>`
      + `${denied ? message(52, 'ERROR EN DIFERENCIAS') : '<mensajes/>'}</autorizacion></autorizaciones></RespuestaAutorizacionComprobante>`);
  };

  globalThis.fetch = async (url, options) => {
    const { hostname } = new URL(String(url?.url || url));
    if (hostname !== 'sri.gob.ec' && !hostname.endsWith('.sri.gob.ec')) return realFetch(url, options);
    const mode = getMode();
    if (mode === 'caido') throw new TypeError('SRI simulado: caído');
    if (String(url).includes('Recepcion')) return reception(mode, options.body);
    const key = /<claveAcceso(?:Comprobante)?>(\d{49})</.exec(options.body)[1];
    if (String(url).includes('ConsultaComprobante')) {
      return soap(`<EstadoAutorizacionComprobante><claveAcceso>${key}</claveAcceso><estadoAutorizacion>${mode === 'anulada' ? 'ANULADO' : 'AUTORIZADO'}</estadoAutorizacion></EstadoAutorizacionComprobante>`);
    }
    return authorization(mode, key);
  };
}
