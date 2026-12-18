// Certificado de firma (.p12) cifrado en la base con AES-256-GCM. La clave está en EINVOICE_KEY
// (32 bytes en base64): sin ella, una copia de la base no sirve para firmar.
import crypto from 'node:crypto';
import db from '../db/index.js';
import { CertificateError, readP12 } from './signer.js';

export function encryptionKey(env = process.env) {
  const text = String(env.EINVOICE_KEY || '').trim();
  if (!text) throw new CertificateError('Falta la variable de entorno EINVOICE_KEY en el servidor: es la clave que cifra el certificado.');
  const key = Buffer.from(text, 'base64');
  if (key.length !== 32) throw new CertificateError('EINVOICE_KEY no es válida: deben ser 32 bytes en base64.');
  return key;
}
export function keyConfigured(env = process.env) {
  try { return Boolean(encryptionKey(env)); } catch { return false; }
}

// [iv 12][etiqueta 16][datos]. «label» impide intercambiar un dato cifrado por otro.
export function encrypt(data, label, key = encryptionKey()) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv).setAAD(Buffer.from(label));
  const body = Buffer.concat([cipher.update(data), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]);
}
export function decrypt(data, label, key = encryptionKey()) {
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, data.subarray(0, 12), { authTagLength: 16 }).setAAD(Buffer.from(label));
    decipher.setAuthTag(data.subarray(12, 28));
    return Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]);
  } catch {
    throw new CertificateError('No se pudo descifrar el certificado: EINVOICE_KEY cambió desde que se subió. Vuelve a subir el archivo .p12.');
  }
}

// Reemplaza el certificado activo. «certificate» es el resultado de readP12 sobre el mismo archivo.
export async function saveCertificate(tx, { buffer, password, certificate, userId }) {
  const p12 = encrypt(buffer, 'p12');
  const secret = encrypt(Buffer.from(password || '', 'utf8'), 'password');
  // El anterior se borra para no conservar claves privadas sin uso.
  await tx.prepare('DELETE FROM sri_certificates').run();
  const info = await tx.prepare(`
    INSERT INTO sri_certificates (p12_encrypted, password_encrypted, subject, issuer, serial, rucs, valid_from, valid_to, active, uploaded_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, true, ?) RETURNING id
  `).run(p12, secret, certificate.subject, certificate.issuer, certificate.serialNumber, certificate.rucs.join(', ') || null,
    certificate.validFrom.toISOString(), certificate.validTo.toISOString(), userId);
  return info.lastInsertRowid;
}

// Certificado listo para firmar: se descifra en memoria y nunca sale del servidor.
export async function loadCertificate(executor = db) {
  const row = await executor.prepare('SELECT * FROM sri_certificates WHERE active').get();
  if (!row) throw new CertificateError('No hay un certificado de firma electrónica. Súbelo en Factura electrónica › Configuración.');
  return readP12(decrypt(row.p12_encrypted, 'p12'), decrypt(row.password_encrypted, 'password').toString('utf8'));
}

export const daysLeft = (validTo, now = new Date()) => Math.floor((new Date(validTo) - now) / 86400000);

// Datos visibles del certificado activo (sin el archivo ni la contraseña).
export async function certificateInfo(executor = db) {
  const row = await executor.prepare(`
    SELECT c.id, c.subject, c.issuer, c.serial, c.rucs, c.valid_from, c.valid_to, c.uploaded_at, COALESCE(u.full_name, u.username) AS uploaded_by_name
    FROM sri_certificates c LEFT JOIN users u ON u.id = c.uploaded_by WHERE c.active
  `).get();
  return row ? { ...row, days_left: daysLeft(row.valid_to) } : null;
}
