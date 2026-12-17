import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { validateXML } from 'xmllint-wasm';
import { SignedXml } from 'xml-crypto';
import { DOMParser } from '@xmldom/xmldom';
import { buildAccessKey, formatNumber, mod11 } from '../src/einvoice/accessKey.js';
import { buyerFromPerson, checkBuyerId, isValidCedula, rucChecksumOk } from '../src/einvoice/identification.js';
import { centsText, computeInvoice, lineAmounts, toScaled } from '../src/einvoice/totals.js';
import { ivaCodeForRate, selectableRates } from '../src/einvoice/catalogs.js';
import { buildInvoiceXml, cleanText } from '../src/einvoice/xmlBuilder.js';
import { CertificateError, readP12, signWithCertificate } from '../src/einvoice/signer.js';
import { SriUnavailableError, createSriClient, receptionAction } from '../src/einvoice/sriClient.js';
import { RUC, makeP12, sampleInvoice } from './helpers/einvoice.js';

const fixture = (name) => fs.readFileSync(new URL(`./fixtures/sri/${name}`, import.meta.url), 'utf8');

// ---------------------------------------------------------------- Clave de acceso
test('clave de acceso: módulo 11 de la ficha y casos 10 → 1 y 11 → 0', () => {
  assert.equal(mod11('41261533'), 6);
  assert.equal(mod11('0'), 0);
  assert.equal(mod11('6'), 1);
});

test('clave de acceso: 49 dígitos y cada parte en su lugar', () => {
  const key = buildAccessKey({ date: '2026-12-17', ruc: RUC, environment: 1, establishment: '001', point: '002', sequential: 7, numericCode: '1234' });
  assert.equal(key.length, 49);
  assert.equal(key.slice(0, 48), `17122026${'01'}${RUC}1001002000000007000012341`);
  assert.equal(Number(key[48]), mod11(key.slice(0, 48)));
  assert.throws(() => buildAccessKey({ date: '2026-12-17', ruc: '123', environment: 1, establishment: '001', point: '002', sequential: 7, numericCode: '1' }));
  assert.equal(formatNumber('001', '002', 7), '001-002-000000007');
});

// ---------------------------------------------------------------- Identificación
test('identificación: cédula, RUC, pasaporte y consumidor final', () => {
  assert.ok(isValidCedula('1710034065'));
  assert.ok(!isValidCedula('1710034066'));
  assert.ok(!isValidCedula('9910034065'));
  assert.ok(rucChecksumOk('1790016919001'));
  assert.ok(rucChecksumOk('1760001550001'));
  assert.ok(rucChecksumOk('1710034065001'));
  assert.deepEqual(checkBuyerId('04', '1790016919001'), {});
  assert.ok(checkBuyerId('04', '1790016918001').warning);
  assert.ok(checkBuyerId('04', '1790016919002').error);
  assert.ok(checkBuyerId('05', '123').error);
  assert.deepEqual(checkBuyerId('06', 'AB12345'), {});
  assert.ok(checkBuyerId('07', '123').error);
  assert.ok(checkBuyerId('', '').error);
});

test('identificación: se deduce de la ficha de la persona', () => {
  assert.deepEqual(buyerFromPerson({ ruc: '1790016919001', cedula: '' }), { type: '04', id: '1790016919001' });
  assert.deepEqual(buyerFromPerson({ cedula: '171003406-5' }), { type: '05', id: '1710034065' });
  assert.deepEqual(buyerFromPerson({ cedula: '1710034065001' }), { type: '04', id: '1710034065001' });
  assert.deepEqual(buyerFromPerson({ passport: 'X 123' }), { type: '06', id: 'X123' });
  assert.equal(buyerFromPerson({}).type, '07');
});

// ---------------------------------------------------------------- Totales
test('totales: sin errores de coma flotante', () => {
  assert.equal(lineAmounts('1.005', '1').subtotal, 101);
  assert.equal(lineAmounts('1000', '0.045').subtotal, 4500);
  assert.deepEqual(lineAmounts('3', '9.99', '10'), { quantity: '3.000000', unit_price: '9.990000', discount: 300, subtotal: 2697 });
  assert.equal(lineAmounts('1', '1', '101'), null);
  assert.equal(toScaled('-1'), null);
  assert.equal(toScaled('1,5', 2), 150n);
  assert.equal(centsText(5), '0.05');
});

test('totales: el IVA se calcula por tarifa y los ítems suman igual', () => {
  const r = computeInvoice([0.33, 0.33, 0.33].map((p) => ({ quantity: 1, unit_price: p, rate_code: '4' })).concat({ quantity: 1, unit_price: 5, rate_code: '0' }));
  assert.equal(r.subtotal, 599);
  assert.equal(r.tax, 15); // 0.99 × 15 % = 0.1485
  assert.deepEqual(r.lines.map((l) => l.tax.amount), [5, 5, 5, 0]);
  assert.equal(r.total, 614);
  assert.deepEqual(r.groups.map((g) => [g.rate_code, g.base, g.amount]), [['4', 99, 15], ['0', 500, 0]]);
});

test('totales: los repartos cuadran con importes al azar', () => {
  for (let n = 0; n < 300; n += 1) {
    const items = Array.from({ length: 1 + (n % 9) }, () => ({
      quantity: (Math.random() * 500).toFixed(3), unit_price: (Math.random() * 3).toFixed(6), discount_pct: (Math.random() * 30).toFixed(2), rate_code: Math.random() < 0.6 ? '4' : '5'
    }));
    const r = computeInvoice(items);
    for (const g of r.groups) {
      const own = r.lines.filter((l) => l.tax.rate_code === g.rate_code);
      assert.equal(own.reduce((s, l) => s + l.tax.amount, 0), g.amount);
      assert.equal(own.reduce((s, l) => s + l.tax.base, 0), g.base);
    }
    assert.equal(r.total, r.subtotal + r.tax);
  }
});

test('tarifas: el porcentaje de la empresa se traduce al código del SRI', () => {
  assert.equal(ivaCodeForRate(15), '4');
  assert.equal(ivaCodeForRate('0'), '0');
  assert.equal(ivaCodeForRate(null), null);
  assert.equal(ivaCodeForRate(11), null);
  assert.ok(selectableRates(12).some((r) => r.code === '2'));
  assert.ok(!selectableRates(15).some((r) => r.code === '2'));
});

// ---------------------------------------------------------------- XML
async function assertValid(xml) {
  const result = await validateXML({
    xml: [{ fileName: 'factura.xml', contents: xml }],
    schema: [fixture('factura_V1.1.0.xsd')],
    // xmllint no admite el DOCTYPE externo del esquema del W3C.
    preload: [{ fileName: 'xmldsig-core-schema.xsd', contents: fixture('xmldsig-core-schema.xsd').replace(/<!DOCTYPE[\s\S]*?\]>/, '') }]
  });
  assert.ok(result.valid, result.rawOutput);
}

test('XML: cumple el XSD oficial 1.1.0, también sin datos opcionales', async () => {
  const invoice = sampleInvoice();
  await assertValid(buildInvoiceXml(invoice));
  await assertValid(buildInvoiceXml({
    ...invoice,
    issuer: { business_name: 'X', ruc: RUC, address: 'Quito' },
    buyer: { type: '07', id: '9999999999999', name: 'CONSUMIDOR FINAL' },
    payments: [{ method: '01', amount: invoice.totals.total }],
    additionalInfo: []
  }));
});

test('XML: limpia caracteres no admitidos y recorta', () => {
  assert.equal(cleanText('  a\r\n\tb\u0007c  '), 'a b c');
  assert.equal(cleanText('ñ'.repeat(400)).length, 300);
  assert.ok(!buildInvoiceXml(sampleInvoice()).includes('Caja\ncon'));
});

// ---------------------------------------------------------------- Firma

test('certificado: lee los datos y distingue la contraseña incorrecta', () => {
  const p12 = makeP12();
  const cert = readP12(p12, 'clave');
  assert.equal(cert.subject, 'JOSÉ PEÑA');
  assert.equal(cert.issuer, 'AUTORIDAD DE PRUEBA');
  assert.deepEqual(cert.rucs, [RUC]);
  assert.equal(cert.serialNumber, String(0x0102030405060708n));
  assert.equal(cert.issuerName, 'CN=AUTORIDAD DE PRUEBA,O=Firmas & Cía\\, S.A.,C=EC');
  assert.throws(() => readP12(p12, 'otra'), /contraseña/);
  assert.throws(() => readP12(Buffer.from('nada'), ''), CertificateError);
});

test('firma: la verifica una librería independiente y detecta cambios', async () => {
  const signed = signWithCertificate(buildInvoiceXml(sampleInvoice()), readP12(makeP12(), 'clave'));
  await assertValid(signed);
  const verify = (xml) => {
    const doc = new DOMParser().parseFromString(xml, 'text/xml');
    const node = doc.getElementsByTagNameNS('http://www.w3.org/2000/09/xmldsig#', 'Signature')[0];
    const pem = readP12(makeP12(), 'clave').certificateDer.toString('base64').match(/.{1,64}/g).join('\n');
    const checker = new SignedXml({ publicCert: `-----BEGIN CERTIFICATE-----\n${pem}\n-----END CERTIFICATE-----` });
    checker.loadSignature(node);
    return checker.checkSignature(xml);
  };
  assert.equal(verify(signed), true);
  assert.equal((signed.match(/<ds:Reference /g) || []).length, 3);
  const tampered = signed.replace('<importeTotal>', '<importeTotal>9');
  let ok = false;
  try { ok = verify(tampered); } catch { ok = false; }
  assert.equal(ok, false);
});

test('firma: rechaza certificados vencidos y XML que no es canónico', () => {
  const expired = readP12(makeP12({ from: new Date('2020-01-01'), to: new Date('2021-01-01') }), 'clave');
  assert.throws(() => signWithCertificate(buildInvoiceXml(sampleInvoice()), expired), /vencido/);
  assert.throws(() => signWithCertificate('<factura id="comprobante" version="1.1.0"><a/></factura>', readP12(makeP12(), 'clave')), /canónica/);
});

// ---------------------------------------------------------------- Cliente del SRI
const soap = (body) => `<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body>${body}</soap:Body></soap:Envelope>`;
const replying = (body, status = 200) => {
  const calls = [];
  const client = createSriClient({ fetchImpl: async (url, options) => { calls.push({ url, ...options }); return new Response(body, { status }); } });
  return { client, calls };
};

test('SRI: recepción recibida y devuelta', async () => {
  const ok = replying(soap('<ns2:validarComprobanteResponse xmlns:ns2="http://ec.gob.sri.ws.recepcion"><RespuestaRecepcionComprobante><estado>RECIBIDA</estado><comprobantes/></RespuestaRecepcionComprobante></ns2:validarComprobanteResponse>'));
  assert.deepEqual(await ok.client.send(1, '<a>ñ</a>'), { status: 'RECIBIDA', messages: [] });
  assert.equal(ok.calls[0].url, 'https://celcer.sri.gob.ec/comprobantes-electronicos-ws/RecepcionComprobantesOffline');
  assert.ok(ok.calls[0].body.includes(`<xml>${Buffer.from('<a>ñ</a>').toString('base64')}</xml>`));
  const back = replying(soap('<r><RespuestaRecepcionComprobante><estado>DEVUELTA</estado><comprobantes><comprobante><claveAcceso>1</claveAcceso><mensajes><mensaje><identificador>43</identificador><mensaje>CLAVE ACCESO REGISTRADA</mensaje><tipo>ERROR</tipo></mensaje></mensajes></comprobante></comprobantes></RespuestaRecepcionComprobante></r>'));
  const result = await back.client.send(2, '<a></a>');
  assert.equal(result.status, 'DEVUELTA');
  assert.deepEqual(result.messages, [{ identificador: '43', mensaje: 'CLAVE ACCESO REGISTRADA', informacionAdicional: '', tipo: 'ERROR' }]);
  assert.equal(receptionAction(result.messages), 'consultar');
  assert.equal(receptionAction([{ identificador: '50' }]), 'reintentar');
  assert.equal(receptionAction([{ identificador: '35' }]), 'corregir');
});

test('SRI: la autorización prefiere el intento autorizado', async () => {
  const one = (estado, fecha) => `<autorizacion><estado>${estado}</estado><numeroAutorizacion>9</numeroAutorizacion><fechaAutorizacion>${fecha}</fechaAutorizacion><ambiente>PRUEBAS</ambiente><comprobante><![CDATA[<factura/>]]></comprobante><mensajes/></autorizacion>`;
  const wrap = (list) => soap(`<r><RespuestaAutorizacionComprobante><autorizaciones>${list}</autorizaciones></RespuestaAutorizacionComprobante></r>`);
  const both = await replying(wrap(one('AUTORIZADO', '2026-12-17T10:00:00-05:00') + one('NO AUTORIZADO', '2026-12-17T11:00:00-05:00'))).client.authorize(1, 'x');
  assert.equal(both.status, 'AUTORIZADO');
  assert.equal(both.document, '<factura/>');
  assert.equal((await replying(wrap('')).client.authorize(1, 'x')).status, 'SIN RESPUESTA');
});

test('SRI: consulta de validez', async () => {
  const { client } = replying(soap('<r><EstadoAutorizacionComprobante><claveAcceso>1</claveAcceso><estadoAutorizacion>ANULADO</estadoAutorizacion></EstadoAutorizacionComprobante></r>'));
  assert.equal((await client.validity(2, '1')).status, 'ANULADO');
});

test('SRI: caídas, errores y respuestas ilegibles se tratan como «no disponible»', async () => {
  const down = createSriClient({ fetchImpl: async () => { throw new TypeError('fetch failed'); } });
  await assert.rejects(down.send(1, 'x'), SriUnavailableError);
  await assert.rejects(replying('<html><body>503</html>', 503).client.send(1, 'x'), SriUnavailableError);
  await assert.rejects(replying('<html>mantenimiento', 200).client.authorize(1, 'x'), SriUnavailableError);
  await assert.rejects(replying(soap('<soap:Fault><faultstring>boom</faultstring></soap:Fault>'), 500).client.send(1, 'x'), /boom/);
});
