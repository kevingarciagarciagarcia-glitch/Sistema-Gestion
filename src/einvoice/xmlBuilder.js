// Factura → XML versión 1.1.0 (XSD del SRI). Función pura.
// El texto sale ya en forma canónica (C14N): sin etiquetas autocerradas, sin saltos de línea entre nodos
// y con los atributos en orden alfabético. El firmador calcula los resúmenes sobre este mismo texto.
import { RIMPE_LEGENDS } from './catalogs.js';
import { centsText } from './totals.js';

// Quita saltos de línea y caracteres que XML no admite, y recorta al máximo permitido.
export function cleanText(value, max = 300) {
  const text = String(value ?? '')
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ')
    .replace(/[\ufffe\uffff]/g, '')
    .toWellFormed()
    .replace(/\s+/g, ' ')
    .trim();
  return [...text].slice(0, max).join('').trim();
}

const escapeText = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escapeAttribute = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

const tag = (name, value, max) => `<${name}>${escapeText(cleanText(value, max))}</${name}>`;
const optional = (name, value, max) => (cleanText(value, max) ? tag(name, value, max) : '');
const group = (name, ...content) => `<${name}>${content.flat().join('')}</${name}>`;
const attribute = (value) => escapeAttribute(cleanText(value));

const xmlDate = (date) => String(date).split('-').reverse().join('/');
const rateText = (rate) => Number(rate).toFixed(2);

// Importes en centavos. issuer: foto de los datos del emisor; totals: resultado de computeInvoice.
export function buildInvoiceXml({
  accessKey, environment, issuer, establishment, point, sequential, issueDate, remissionGuide,
  buyer, totals, items, payments, additionalInfo = []
}) {
  const infoTributaria = group('infoTributaria',
    tag('ambiente', environment),
    tag('tipoEmision', '1'),
    tag('razonSocial', issuer.business_name),
    optional('nombreComercial', issuer.trade_name),
    tag('ruc', issuer.ruc),
    tag('claveAcceso', accessKey),
    tag('codDoc', '01'),
    tag('estab', establishment),
    tag('ptoEmi', point),
    tag('secuencial', String(sequential).padStart(9, '0')),
    tag('dirMatriz', issuer.address),
    optional('agenteRetencion', issuer.withholding_agent_number, 8),
    issuer.rimpe_type ? tag('contribuyenteRimpe', RIMPE_LEGENDS[issuer.rimpe_type]) : '');

  const infoFactura = group('infoFactura',
    tag('fechaEmision', xmlDate(issueDate)),
    optional('dirEstablecimiento', issuer.establishment_address),
    optional('contribuyenteEspecial', issuer.special_taxpayer_number, 13),
    tag('obligadoContabilidad', issuer.keeps_accounting ? 'SI' : 'NO'),
    tag('tipoIdentificacionComprador', buyer.type),
    optional('guiaRemision', remissionGuide),
    tag('razonSocialComprador', buyer.name),
    tag('identificacionComprador', buyer.id, 20),
    optional('direccionComprador', buyer.address),
    tag('totalSinImpuestos', centsText(totals.subtotal)),
    tag('totalDescuento', centsText(totals.discount)),
    group('totalConImpuestos', totals.groups.map((g) => group('totalImpuesto',
      tag('codigo', g.tax_code),
      tag('codigoPorcentaje', g.rate_code),
      tag('baseImponible', centsText(g.base)),
      tag('tarifa', rateText(g.rate)),
      tag('valor', centsText(g.amount))))),
    tag('propina', '0.00'),
    tag('importeTotal', centsText(totals.total)),
    tag('moneda', 'DOLAR'),
    group('pagos', payments.map((p) => group('pago',
      tag('formaPago', p.method),
      tag('total', centsText(p.amount)),
      p.term ? tag('plazo', p.term) + tag('unidadTiempo', 'dias') : ''))));

  const detalles = group('detalles', items.map((item) => {
    const details = (item.details || []).filter((d) => cleanText(d.name) && cleanText(d.value)).slice(0, 3);
    return group('detalle',
      tag('codigoPrincipal', item.main_code, 25),
      optional('codigoAuxiliar', item.aux_code, 25),
      tag('descripcion', item.description),
      tag('cantidad', item.quantity),
      tag('precioUnitario', item.unit_price),
      tag('descuento', centsText(item.discount)),
      tag('precioTotalSinImpuesto', centsText(item.subtotal)),
      details.length
        ? group('detallesAdicionales', details.map((d) => `<detAdicional nombre="${attribute(d.name)}" valor="${attribute(d.value)}"></detAdicional>`))
        : '',
      group('impuestos', group('impuesto',
        tag('codigo', item.tax.tax_code),
        tag('codigoPorcentaje', item.tax.rate_code),
        tag('tarifa', rateText(item.tax.rate)),
        tag('baseImponible', centsText(item.tax.base)),
        tag('valor', centsText(item.tax.amount)))));
  }));

  const info = additionalInfo.filter((i) => cleanText(i.name) && cleanText(i.value)).slice(0, 15);
  const infoAdicional = info.length
    ? group('infoAdicional', info.map((i) => `<campoAdicional nombre="${attribute(i.name)}">${escapeText(cleanText(i.value))}</campoAdicional>`))
    : '';
  return `<?xml version="1.0" encoding="UTF-8"?>\n<factura id="comprobante" version="1.1.0">${infoTributaria}${infoFactura}${detalles}${infoAdicional}</factura>`;
}
