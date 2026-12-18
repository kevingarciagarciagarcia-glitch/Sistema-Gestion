// Utilidades de las pruebas de facturación electrónica: certificado autofirmado y factura de ejemplo.
import forge from 'node-forge';
import { buildAccessKey } from '../../src/einvoice/accessKey.js';
import { computeInvoice } from '../../src/einvoice/totals.js';

export const RUC = '1790016919001';
let keys;

export function makeP12({ password = 'clave', from = new Date(Date.now() - 86400000), to = new Date(Date.now() + 90 * 86400000), ruc = RUC } = {}) {
  keys ||= forge.pki.rsa.generateKeyPair(2048);
  const cert = forge.pki.createCertificate();
  cert.publicKey = keys.publicKey;
  cert.serialNumber = '0102030405060708';
  cert.validity.notBefore = from;
  cert.validity.notAfter = to;
  const name = (cn) => [
    { shortName: 'C', value: 'EC' },
    { shortName: 'O', value: 'Firmas & Cía, S.A.', valueTagClass: forge.asn1.Type.UTF8 },
    { shortName: 'CN', value: cn, valueTagClass: forge.asn1.Type.UTF8 }
  ];
  cert.setSubject(name('JOSÉ PEÑA'));
  cert.setIssuer(name('AUTORIDAD DE PRUEBA'));
  cert.setExtensions([
    { name: 'keyUsage', digitalSignature: true },
    { id: '1.3.6.1.4.1.37746.3.11', value: forge.asn1.create(forge.asn1.Class.UNIVERSAL, forge.asn1.Type.PRINTABLESTRING, false, ruc) }
  ]);
  cert.sign(keys.privateKey, forge.md.sha256.create());
  const p12 = forge.pkcs12.toPkcs12Asn1(keys.privateKey, [cert], password, { algorithm: '3des' });
  return Buffer.from(forge.asn1.toDer(p12).getBytes(), 'binary');
}

export function sampleInvoice() {
  const raw = [
    { main_code: 'PT-01', aux_code: '7861', description: 'Funda kraft «Ñandú» & Cía <N° 5>', quantity: '1000', unit_price: '0.045', discount_pct: '0', rate_code: '4', details: [{ name: 'Color', value: 'Café "claro"' }, { name: 'Unidad', value: 'UN' }] },
    { main_code: 'PT-02', description: 'Caja\ncon salto', quantity: '3.5', unit_price: '1.333333', discount_pct: '10', rate_code: '4' },
    { main_code: 'PT-03', description: 'Libro', quantity: '2', unit_price: '10', discount_pct: '0', rate_code: '0' }
  ];
  const totals = computeInvoice(raw);
  return {
    accessKey: buildAccessKey({ date: '2026-12-17', ruc: RUC, environment: 1, establishment: '001', point: '002', sequential: 7, numericCode: '00001234' }),
    environment: 1,
    issuer: {
      business_name: 'EMPRESA DE PRUEBA S.A.', trade_name: 'La Prueba', ruc: RUC, address: 'Av. Amazonas N1 & Colón',
      establishment_address: 'Sucursal', keeps_accounting: true, special_taxpayer_number: '5368', withholding_agent_number: '1', rimpe_type: 'emprendedor'
    },
    establishment: '001', point: '002', sequential: 7, issueDate: '2026-12-17',
    buyer: { type: '05', id: '1710034065', name: 'María Ñaupari & Hijos', address: 'Quito' },
    totals,
    items: raw.map((r, i) => ({ ...r, ...totals.lines[i] })),
    payments: [{ method: '20', amount: totals.total, term: 30, time_unit: 'dias' }],
    additionalInfo: [{ name: 'Email', value: 'a@b.ec' }, { name: 'Nota', value: '1 < 2 > 0 & "ok"' }]
  };
}
