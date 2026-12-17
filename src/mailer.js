// Envío de correos por SMTP (proformas y facturas). Se configura con variables de entorno, no en la base:
//   SMTP_HOST, SMTP_PORT (587), SMTP_SECURE (true para el puerto 465), SMTP_USER, SMTP_PASS,
//   SMTP_FROM (remitente, por ejemplo «Ventas <ventas@empresa.com>»; por defecto SMTP_USER).
// Con Gmail: SMTP_HOST=smtp.gmail.com, SMTP_PORT=465, SMTP_SECURE=true y una «contraseña de aplicación».
import nodemailer from 'nodemailer';

let transporter = null;

export function mailConfigured(env = process.env) {
  return Boolean(env.SMTP_HOST && env.SMTP_USER && env.SMTP_PASS);
}

function getTransporter() {
  if (!transporter) {
    const port = Number(process.env.SMTP_PORT) || 587;
    transporter = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port,
      secure: process.env.SMTP_SECURE ? process.env.SMTP_SECURE === 'true' : port === 465,
      auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS }
    });
  }
  return transporter;
}

// Lista de correos válidos a partir de un texto («a@x.com, b@y.com»).
export function parseRecipients(value) {
  return [...new Set(String(value || '').split(/[,;\s]+/).map((v) => v.trim()).filter(Boolean))];
}
export const isEmail = (value) => /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(String(value || ''));

export async function sendMail({ to, cc, bcc, subject, text, html, attachments, replyTo, fromName }) {
  if (!mailConfigured()) throw new Error('El envío de correos no está configurado en el servidor (variables SMTP_*).');
  const address = process.env.SMTP_FROM || process.env.SMTP_USER;
  const from = fromName && !/</.test(address) ? { name: fromName, address } : address;
  return getTransporter().sendMail({ from, to, cc, bcc, subject, text, html, attachments, replyTo });
}
