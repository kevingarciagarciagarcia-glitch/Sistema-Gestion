// Firma XAdES-BES (esquema 1.3.2, enveloped, RSA-SHA1) con un certificado .p12. Funciones puras, sin base.
// SHA-1 no es una elección nuestra: es el algoritmo que exige la ficha técnica del SRI (6.8).
import crypto from 'node:crypto';
import forge from 'node-forge';

const DS = 'http://www.w3.org/2000/09/xmldsig#';
const ETSI = 'http://uri.etsi.org/01903/v1.3.2#';
const C14N = 'http://www.w3.org/TR/2001/REC-xml-c14n-20010315';

export class CertificateError extends Error {}

const sha1 = (data) => crypto.createHash('sha1').update(data).digest('base64');
const escapeXml = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// ---------------------------------------------------------------- Nombres X.500 (RFC 2253)
const SHORT_NAMES = {
  '2.5.4.3': 'CN', '2.5.4.6': 'C', '2.5.4.7': 'L', '2.5.4.8': 'ST', '2.5.4.9': 'STREET', '2.5.4.10': 'O', '2.5.4.11': 'OU',
  '0.9.2342.19200300.100.1.25': 'DC', '0.9.2342.19200300.100.1.1': 'UID'
};

function attributeText(attribute) {
  const { UTF8, BMPSTRING } = forge.asn1.Type;
  if (attribute.valueTagClass === UTF8) return Buffer.from(attribute.value, 'binary').toString('utf8');
  if (attribute.valueTagClass === BMPSTRING) return Buffer.from(attribute.value, 'binary').swap16().toString('utf16le');
  return attribute.value;
}

// Del último al primero y separados por comas. Los atributos sin nombre corto van como OID=#DER (igual que Java).
function nameToRfc2253(attributes) {
  const { asn1 } = forge;
  return [...attributes].reverse().map((a) => {
    const short = SHORT_NAMES[a.type];
    if (!short) return `${a.type}=#${asn1.toDer(asn1.create(asn1.Class.UNIVERSAL, a.valueTagClass, false, a.value)).toHex()}`;
    const value = attributeText(a).replace(/[,+"\\<>;]/g, '\\$&').replace(/^[ #]/, '\\$&').replace(/ $/, '\\ ');
    return `${short}=${value}`;
  }).join(',');
}

// ---------------------------------------------------------------- Lectura del .p12
// Elige el certificado de firma: el que tiene su clave privada, está vigente y permite firma digital.
export function readP12(p12Buffer, password, now = new Date()) {
  let p12;
  try {
    const asn1 = forge.asn1.fromDer(forge.util.createBuffer(p12Buffer.toString('binary')));
    p12 = forge.pkcs12.pkcs12FromAsn1(asn1, false, password || '');
  } catch (err) {
    throw new CertificateError(/password|MAC/i.test(err.message)
      ? 'La contraseña del certificado no es correcta.'
      : 'No se pudo leer el certificado. Verifica que sea un archivo .p12 o .pfx válido.');
  }
  const { oids } = forge.pki;
  const bags = (type) => p12.getBags({ bagType: type })[type] || [];
  const keys = [...bags(oids.pkcs8ShroudedKeyBag), ...bags(oids.keyBag)].map((b) => b.key).filter(Boolean);
  if (!keys.length) throw new CertificateError('El archivo no contiene la clave privada (RSA) del certificado.');
  const pairs = bags(oids.certBag).map((b) => b.cert).filter(Boolean).flatMap((cert) => {
    const key = keys.find((k) => cert.publicKey?.n && k.n.equals(cert.publicKey.n));
    return key ? [{ cert, key }] : [];
  });
  if (!pairs.length) throw new CertificateError('La clave privada del archivo no corresponde a ninguno de sus certificados.');
  const score = ({ cert }) => {
    const usage = cert.getExtension('keyUsage');
    const valid = cert.validity.notBefore <= now && now <= cert.validity.notAfter;
    return (valid ? 4 : 0) + (usage?.digitalSignature ? 2 : 0) + (usage ? 0 : 1);
  };
  const { cert, key } = pairs.sort((a, b) => score(b) - score(a) || b.cert.validity.notAfter - a.cert.validity.notAfter)[0];

  // Las entidades ecuatorianas guardan el RUC en una extensión propia, cada una con su identificador: se busca en todas.
  const raw = [...cert.extensions, ...cert.subject.attributes].map((item) => String(item.value || ''));
  const commonName = (name) => (name.getField('CN') ? attributeText(name.getField('CN')) : nameToRfc2253(name.attributes));
  return {
    privateKeyPem: forge.pki.privateKeyToPem(key),
    certificateDer: Buffer.from(forge.asn1.toDer(forge.pki.certificateToAsn1(cert)).getBytes(), 'binary'),
    issuerName: nameToRfc2253(cert.issuer.attributes),
    serialNumber: BigInt(`0x${cert.serialNumber}`).toString(),
    subject: commonName(cert.subject),
    issuer: commonName(cert.issuer),
    validFrom: cert.validity.notBefore,
    validTo: cert.validity.notAfter,
    rucs: [...new Set(raw.flatMap((v) => v.match(/(?<!\d)\d{10}001(?!\d)/g) || []))]
  };
}

// Hora de Ecuador (UTC-5, sin horario de verano): 2026-12-16T10:30:00-05:00
const signingTime = (date) => `${new Date(date.getTime() - 5 * 3600000).toISOString().slice(0, 19)}-05:00`;

// ---------------------------------------------------------------- Firma
// certificate: resultado de readP12. xml: salida de buildInvoiceXml, que ya es canónica.
export function signWithCertificate(xml, certificate, { now = new Date() } = {}) {
  const body = xml.replace(/^<\?xml[^>]*\?>\s*/, '');
  // El resumen se calcula sobre el texto tal cual: si no fuera canónico, el SRI rechazaría la firma.
  const selfClosing = /<[\w:]+(?:\s[\w:]+="[^"]*")*\s*\/>/;
  if (!body.startsWith('<factura id="comprobante"') || !body.endsWith('</factura>') || /<!|\r|>\s+</.test(body) || selfClosing.test(body)) {
    throw new Error('El XML por firmar no está en forma canónica.');
  }
  if (now < certificate.validFrom || now > certificate.validTo) {
    throw new CertificateError('El certificado de firma electrónica está vencido o aún no es válido.');
  }
  const id = () => crypto.randomInt(100000, 999999999);
  const signatureId = `Signature${id()}`;
  const propertiesId = `${signatureId}-SignedProperties${id()}`;
  const certificateId = `Certificate${id()}`;
  const referenceId = `Reference-ID-${id()}`;
  const scope = `xmlns:ds="${DS}" xmlns:etsi="${ETSI}"`;
  // C14N inclusiva: el nodo firmado lleva también los espacios de nombres que hereda de ds:Signature.
  const canonical = (node) => node.replace(/^<[\w:]+/, (open) => `${open} ${scope}`);
  const digest = (value) => `<ds:DigestMethod Algorithm="${DS}sha1"></ds:DigestMethod><ds:DigestValue>${sha1(value)}</ds:DigestValue>`;
  const jwk = crypto.createPublicKey(certificate.privateKeyPem).export({ format: 'jwk' });
  const base64 = (value) => Buffer.from(value, 'base64url').toString('base64');

  const signedProperties = `<etsi:SignedProperties Id="${propertiesId}"><etsi:SignedSignatureProperties>`
    + `<etsi:SigningTime>${signingTime(now)}</etsi:SigningTime>`
    + `<etsi:SigningCertificate><etsi:Cert><etsi:CertDigest>${digest(certificate.certificateDer)}</etsi:CertDigest>`
    + `<etsi:IssuerSerial><ds:X509IssuerName>${escapeXml(certificate.issuerName)}</ds:X509IssuerName><ds:X509SerialNumber>${certificate.serialNumber}</ds:X509SerialNumber></etsi:IssuerSerial>`
    + '</etsi:Cert></etsi:SigningCertificate></etsi:SignedSignatureProperties>'
    + `<etsi:SignedDataObjectProperties><etsi:DataObjectFormat ObjectReference="#${referenceId}"><etsi:Description>contenido comprobante</etsi:Description><etsi:MimeType>text/xml</etsi:MimeType></etsi:DataObjectFormat></etsi:SignedDataObjectProperties>`
    + '</etsi:SignedProperties>';

  const keyInfo = `<ds:KeyInfo Id="${certificateId}"><ds:X509Data><ds:X509Certificate>${certificate.certificateDer.toString('base64')}</ds:X509Certificate></ds:X509Data>`
    + `<ds:KeyValue><ds:RSAKeyValue><ds:Modulus>${base64(jwk.n)}</ds:Modulus><ds:Exponent>${base64(jwk.e)}</ds:Exponent></ds:RSAKeyValue></ds:KeyValue></ds:KeyInfo>`;

  const signedInfo = '<ds:SignedInfo>'
    + `<ds:CanonicalizationMethod Algorithm="${C14N}"></ds:CanonicalizationMethod>`
    + `<ds:SignatureMethod Algorithm="${DS}rsa-sha1"></ds:SignatureMethod>`
    + `<ds:Reference Id="SignedPropertiesID${id()}" Type="http://uri.etsi.org/01903#SignedProperties" URI="#${propertiesId}">${digest(canonical(signedProperties))}</ds:Reference>`
    + `<ds:Reference URI="#${certificateId}">${digest(canonical(keyInfo))}</ds:Reference>`
    + `<ds:Reference Id="${referenceId}" URI="#comprobante"><ds:Transforms><ds:Transform Algorithm="${DS}enveloped-signature"></ds:Transform></ds:Transforms>${digest(body)}</ds:Reference>`
    + '</ds:SignedInfo>';

  const signatureValue = crypto.createSign('RSA-SHA1').update(canonical(signedInfo)).sign(certificate.privateKeyPem, 'base64');
  const signature = `<ds:Signature ${scope} Id="${signatureId}">${signedInfo}<ds:SignatureValue>${signatureValue}</ds:SignatureValue>${keyInfo}`
    + `<ds:Object><etsi:QualifyingProperties Target="#${signatureId}">${signedProperties}</etsi:QualifyingProperties></ds:Object></ds:Signature>`;
  return `<?xml version="1.0" encoding="UTF-8"?>\n${body.slice(0, -'</factura>'.length)}${signature}</factura>`;
}
