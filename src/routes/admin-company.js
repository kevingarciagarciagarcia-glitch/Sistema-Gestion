import { Router } from 'express';
import multer from 'multer';
import db from '../db/index.js';
import { requirePermission } from '../auth.js';
import { asyncHandler } from '../asyncHandler.js';
import { logActivity } from '../activityLog.js';
import { clearBrandCache } from '../brandTheme.js';
import { buildTheme, colorsFromLogo, documentColors, isHexColor } from '../pdfTheme.js';

const router = Router();

const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
const ALLOWED_MIME = {
  'image/jpeg': 'jpeg',
  'image/jpg': 'jpeg',
  'image/pjpeg': 'jpeg',
  'image/png': 'png',
  'image/gif': 'gif',
  'image/bmp': 'bmp',
  'image/x-ms-bmp': 'bmp'
};
const LOGO_MAX = { width: 500, height: 300 };
const DECIMAL_OPTIONS = [0, 1, 2, 3, 4, 5, 6];

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_IMAGE_BYTES } });
const uploadImages = upload.fields([{ name: 'logo', maxCount: 1 }, { name: 'signature', maxCount: 1 }]);

// Lee ancho y alto de una imagen PNG, GIF, BMP o JPEG a partir de su cabecera.
function getImageSize(buf) {
  if (buf.length >= 24 && buf.readUInt32BE(0) === 0x89504e47) {
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  }
  if (buf.length >= 10 && buf.toString('ascii', 0, 3) === 'GIF') {
    return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
  }
  if (buf.length >= 26 && buf.toString('ascii', 0, 2) === 'BM') {
    return { width: Math.abs(buf.readInt32LE(18)), height: Math.abs(buf.readInt32LE(22)) };
  }
  if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 < buf.length) {
      if (buf[offset] !== 0xff) { offset += 1; continue; }
      const marker = buf[offset + 1];
      const segmentLength = buf.readUInt16BE(offset + 2);
      const isSof = marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);
      if (isSof) {
        return { width: buf.readUInt16BE(offset + 7), height: buf.readUInt16BE(offset + 5) };
      }
      offset += 2 + segmentLength;
    }
  }
  return null;
}

function validateImage(file, label, maxSize) {
  if (!ALLOWED_MIME[file.mimetype]) {
    return `${label}: formato no permitido. Usa jpg, jpeg, png, gif o bmp.`;
  }
  const size = getImageSize(file.buffer);
  if (!size) {
    return `${label}: no se pudo leer la imagen. Verifica que el archivo no esté dañado.`;
  }
  if (maxSize && (size.width > maxSize.width || size.height > maxSize.height)) {
    return `${label}: la imagen mide ${size.width}x${size.height} px y el máximo permitido es ${maxSize.width}x${maxSize.height} px.`;
  }
  return null;
}

function nowEcuador() {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Guayaquil',
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
    }).formatToParts(new Date()).map((p) => [p.type, p.value])
  );
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second}`;
}

function cleanText(value) {
  const trimmed = String(value ?? '').trim();
  return trimmed || null;
}

async function getSettings() {
  const settings = await db.prepare(`
    SELECT id, ruc, business_name, trade_name, establishments, keeps_accounting, special_taxpayer,
           large_taxpayer, exporter, exporter_type, rimpe, withholding_agent, city, phones, address,
           decimals, notification_email, default_warranty, default_payment_terms, updated_at, dispatch_warehouse_id,
           proforma_prefix, order_prefix, proforma_validity_days, iva_rate, company_email, website, bank_accounts, proforma_terms,
           pdf_color_primary, pdf_color_accent,
           logo_data IS NOT NULL AS has_logo, signature_data IS NOT NULL AS has_signature
    FROM company_settings WHERE id = 1
  `).get();
  if (settings) {
    settings.proforma_approver_ids = (await db.prepare('SELECT user_id FROM proforma_approvers').all()).map((r) => r.user_id);
    Object.assign(settings, await orderNumbering());
  }
  return settings;
}

// Numeración de órdenes de pedido: el número que tomará la próxima orden y el mayor ya usado.
async function orderNumbering(executor = db) {
  const seq = await executor.prepare('SELECT CASE WHEN is_called THEN last_value + 1 ELSE last_value END AS n FROM order_number_seq').get();
  const max = await executor.prepare(`
    SELECT COALESCE(MAX(number), 0) AS n, COUNT(*)::int AS count,
      (SELECT code FROM sales_orders ORDER BY number, id LIMIT 1) AS first_code
    FROM sales_orders
  `).get();
  return { order_next_number: Number(seq.n), order_max_number: Number(max.n), order_count: max.count, order_first_code: max.first_code };
}

// Usuarios activos que se pueden elegir como aprobadores de proformas.
async function activeUsers() {
  return db.prepare('SELECT id, username, full_name FROM users WHERE is_active = 1 ORDER BY COALESCE(full_name, username)').all();
}

// Ids elegidos en el formulario (una casilla por usuario).
function approverIdsFrom(body) {
  const raw = body.proforma_approvers === undefined ? [] : [].concat(body.proforma_approvers);
  return [...new Set(raw.map(Number).filter((n) => Number.isInteger(n) && n > 0))];
}

// Colores de los PDF: los del logo (automático) y los que se usan ahora, para mostrarlos en el formulario.
async function pdfColorsInfo(settings) {
  const logo = await db.prepare('SELECT logo_data, logo_mime FROM company_settings WHERE id = 1').get();
  const fromLogo = logo?.logo_data ? colorsFromLogo(logo.logo_data, logo.logo_mime) : null;
  const current = documentColors({ ...settings, logo_data: logo?.logo_data, logo_mime: logo?.logo_mime });
  return { fromLogo, current, theme: buildTheme(current) };
}

async function renderForm(res, settings, { error = null, saved = false } = {}) {
  res.render('admin/company-settings', {
    settings,
    pdfColors: await pdfColorsInfo(settings),
    warehouses: await db.prepare('SELECT id, name FROM warehouses ORDER BY name').all(),
    users: await activeUsers(),
    error,
    saved,
    decimalOptions: DECIMAL_OPTIONS,
    canEdit: res.locals.hasPermission('config_empresa', 'modificar')
  });
}

router.get('/', requirePermission('config_empresa', 'consultar'), asyncHandler(async (req, res) => {
  await renderForm(res, await getSettings(), { saved: req.query.saved === '1' });
}));

// Renumera las órdenes de pedido existentes desde un número (de la más antigua a la más reciente)
// y la secuencia sigue después. El id interno no cambia: los enlaces siguen igual.
router.post('/renumerar-ordenes', requirePermission('config_empresa', 'modificar'), asyncHandler(async (req, res) => {
  const back = (key, message) => res.redirect(`/administracion/empresa?${key}=${encodeURIComponent(message)}`);
  const start = Number(String(req.body.start ?? '').trim());
  if (!Number.isInteger(start) || start < 1 || start > 99999999) {
    return back('renumber_error', 'Escribe un número entero mayor que 0 para renumerar las órdenes de pedido.');
  }
  const tx = await db.beginTransaction();
  let count;
  try {
    // Nadie crea órdenes mientras tanto: el número de la nueva podría chocar con los nuevos.
    await tx.prepare('LOCK TABLE sales_orders IN EXCLUSIVE MODE').run();
    // Primero números provisionales negativos, para que el índice único no choque a mitad del cambio.
    await tx.prepare('UPDATE sales_orders SET number = -id').run();
    const result = await tx.prepare(`
      WITH ranked AS (SELECT id, ROW_NUMBER() OVER (ORDER BY id) AS rn FROM sales_orders)
      UPDATE sales_orders so SET number = ? + ranked.rn - 1, code = format_order_code((? + ranked.rn - 1)::int)
      FROM ranked WHERE ranked.id = so.id
    `).run(start, start);
    count = result.changes;
    if (count) await tx.prepare("SELECT setval('order_number_seq', ?, true)").get(start + count - 1);
    else await tx.prepare("SELECT setval('order_number_seq', ?, false)").get(start);
    await tx.commit();
  } catch (err) {
    await tx.rollback();
    throw err;
  }
  const settings = await db.prepare('SELECT order_prefix FROM company_settings WHERE id = 1').get();
  const prefix = settings?.order_prefix ?? 'OP-';
  const range = count ? `${prefix}${start} a ${prefix}${start + count - 1}` : '';
  await logActivity(req, count ? `Renumeró ${count} órdenes de pedido: ahora van de ${range}` : `Fijó la numeración de órdenes de pedido en ${start}`);
  return back('renumbered', count
    ? `Se renumeraron ${count} órdenes de pedido: ahora van de ${range}. La próxima será ${prefix}${start + count}.`
    : `No había órdenes de pedido. La primera será ${prefix}${start}.`);
}));

router.get('/logo', requirePermission('config_empresa', 'consultar'), asyncHandler(async (req, res) => {
  const row = await db.prepare('SELECT logo_data, logo_mime FROM company_settings WHERE id = 1').get();
  if (!row?.logo_data) return res.status(404).end();
  res.setHeader('Content-Type', row.logo_mime || 'application/octet-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.send(row.logo_data);
}));

router.get('/firma', requirePermission('config_empresa', 'consultar'), asyncHandler(async (req, res) => {
  const row = await db.prepare('SELECT signature_data, signature_mime FROM company_settings WHERE id = 1').get();
  if (!row?.signature_data) return res.status(404).end();
  res.setHeader('Content-Type', row.signature_mime || 'application/octet-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.send(row.signature_data);
}));

router.post('/', requirePermission('config_empresa', 'modificar'), (req, res, next) => {
  uploadImages(req, res, async (err) => {
    if (!err) return next();
    const current = await getSettings().catch(() => ({}));
    const message = err.code === 'LIMIT_FILE_SIZE'
      ? 'Cada imagen puede pesar como máximo 2 MB.'
      : 'No se pudo recibir la imagen. Intenta nuevamente.';
    await renderForm(res, { ...current, ...req.body }, { error: message });
  });
}, asyncHandler(async (req, res) => {
  const body = req.body;
  const current = await getSettings();

  const establishments = String(body.establishments || '').replace(/\s+/g, '');
  const decimals = Number(body.decimals);
  const exporter = body.exporter ? 1 : 0;

  const values = {
    ruc: cleanText(body.ruc),
    business_name: cleanText(body.business_name),
    trade_name: cleanText(body.trade_name),
    establishments: establishments || null,
    keeps_accounting: body.keeps_accounting === '1' ? 1 : 0,
    special_taxpayer: body.special_taxpayer ? 1 : 0,
    large_taxpayer: body.large_taxpayer ? 1 : 0,
    exporter,
    exporter_type: exporter ? (body.exporter_type === 'no_habitual' ? 'no_habitual' : 'habitual') : null,
    rimpe: body.rimpe ? 1 : 0,
    withholding_agent: body.withholding_agent ? 1 : 0,
    city: cleanText(body.city),
    phones: cleanText(body.phones),
    address: cleanText(body.address),
    decimals,
    notification_email: cleanText(body.notification_email),
    default_warranty: cleanText(body.default_warranty),
    default_payment_terms: cleanText(body.default_payment_terms),
    dispatch_warehouse_id: Number(body.dispatch_warehouse_id) || null,
    proforma_prefix: String(body.proforma_prefix ?? '').trim().slice(0, 10),
    order_prefix: String(body.order_prefix ?? '').trim().slice(0, 10),
    proforma_validity_days: Number(body.proforma_validity_days),
    iva_rate: Number(body.iva_rate),
    company_email: cleanText(body.company_email),
    website: cleanText(body.website),
    bank_accounts: cleanText(body.bank_accounts)?.slice(0, 1000) ?? null,
    proforma_terms: cleanText(body.proforma_terms)?.slice(0, 3000) ?? null,
    // «Automático» guarda vacío: los PDF toman los colores del logo vigente.
    pdf_color_primary: body.pdf_colors_mode === 'manual' ? String(body.pdf_color_primary || '').toLowerCase() : null,
    pdf_color_accent: body.pdf_colors_mode === 'manual' ? String(body.pdf_color_accent || '').toLowerCase() : null
  };

  const approverIds = approverIdsFrom(body);

  // Para volver a mostrar el formulario con lo que el usuario escribió si algo falla.
  const formState = { ...current, ...values, proforma_approver_ids: approverIds };
  const fail = (message) => renderForm(res, formState, { error: message });

  if (values.ruc && !/^\d{13}$/.test(values.ruc)) {
    return fail('El RUC debe tener 13 dígitos numéricos.');
  }
  if (values.establishments && !/^\d{3}(,\d{3})*$/.test(values.establishments)) {
    return fail('Número de Establecimientos: usa el formato 001,002,003 (tres dígitos separados por comas).');
  }
  if (!DECIMAL_OPTIONS.includes(decimals)) {
    return fail('Selecciona un número de decimales válido.');
  }
  if (values.notification_email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(values.notification_email)) {
    return fail('El email de notificación no es válido.');
  }
  const numbering = await orderNumbering();
  formState.order_max_number = numbering.order_max_number;
  const nextRaw = String(body.order_next_number ?? '').trim();
  const nextNumber = nextRaw === '' ? numbering.order_next_number : Number(nextRaw);
  formState.order_next_number = nextRaw === '' ? numbering.order_next_number : nextRaw;
  if (!Number.isInteger(nextNumber) || nextNumber < 1 || nextNumber > 99999999) {
    return fail('El próximo número de orden de pedido debe ser un número entero mayor que 0.');
  }
  if (nextNumber !== numbering.order_next_number && nextNumber <= numbering.order_max_number) {
    return fail(`El próximo número de orden de pedido debe ser mayor que ${numbering.order_max_number}, el último ya usado.`);
  }
  if (!Number.isInteger(values.proforma_validity_days) || values.proforma_validity_days < 1 || values.proforma_validity_days > 365) {
    return fail('La validez de la proforma debe estar entre 1 y 365 días.');
  }
  if (!Number.isFinite(values.iva_rate) || values.iva_rate < 0 || values.iva_rate > 100 || String(body.iva_rate ?? '').trim() === '') {
    return fail('El IVA debe ser un porcentaje entre 0 y 100.');
  }
  if (values.company_email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(values.company_email)) {
    return fail('El email de ventas no es válido.');
  }
  if (body.pdf_colors_mode === 'manual' && !(isHexColor(values.pdf_color_primary) && isHexColor(values.pdf_color_accent))) {
    return fail('Elige el color principal y el secundario de los documentos PDF.');
  }
  if (values.dispatch_warehouse_id && !await db.prepare('SELECT id FROM warehouses WHERE id = ?').get(values.dispatch_warehouse_id)) {
    return fail('Selecciona una bodega de despacho válida.');
  }

  const activeIds = new Set((await activeUsers()).map((u) => u.id));
  if (approverIds.some((id) => !activeIds.has(id))) {
    return fail('Uno de los aprobadores de proformas no es un usuario activo.');
  }

  const logoFile = req.files?.logo?.[0];
  const signatureFile = req.files?.signature?.[0];
  if (logoFile) {
    const logoError = validateImage(logoFile, 'Logo de la Empresa', LOGO_MAX);
    if (logoError) return fail(logoError);
  }
  if (signatureFile) {
    const signatureError = validateImage(signatureFile, 'Firma Proforma', null);
    if (signatureError) return fail(signatureError);
  }

  await db.prepare(`
    UPDATE company_settings
    SET ruc = ?, business_name = ?, trade_name = ?, establishments = ?, keeps_accounting = ?,
        special_taxpayer = ?, large_taxpayer = ?, exporter = ?, exporter_type = ?, rimpe = ?,
        withholding_agent = ?, city = ?, phones = ?, address = ?, decimals = ?, notification_email = ?,
        default_warranty = ?, default_payment_terms = ?, dispatch_warehouse_id = ?,
        proforma_prefix = ?, order_prefix = ?, proforma_validity_days = ?, iva_rate = ?, company_email = ?, website = ?,
        bank_accounts = ?, proforma_terms = ?, pdf_color_primary = ?, pdf_color_accent = ?, updated_at = ?
    WHERE id = 1
  `).run(
    values.ruc, values.business_name, values.trade_name, values.establishments, values.keeps_accounting,
    values.special_taxpayer, values.large_taxpayer, values.exporter, values.exporter_type, values.rimpe,
    values.withholding_agent, values.city, values.phones, values.address, values.decimals, values.notification_email,
    values.default_warranty, values.default_payment_terms, values.dispatch_warehouse_id,
    values.proforma_prefix, values.order_prefix, values.proforma_validity_days, values.iva_rate, values.company_email, values.website,
    values.bank_accounts, values.proforma_terms, values.pdf_color_primary, values.pdf_color_accent, nowEcuador()
  );

  if (logoFile) {
    await db.prepare('UPDATE company_settings SET logo_data = ?, logo_mime = ? WHERE id = 1').run(logoFile.buffer, logoFile.mimetype);
  } else if (body.remove_logo) {
    await db.prepare('UPDATE company_settings SET logo_data = NULL, logo_mime = NULL WHERE id = 1').run();
  }

  if (signatureFile) {
    await db.prepare('UPDATE company_settings SET signature_data = ?, signature_mime = ? WHERE id = 1').run(signatureFile.buffer, signatureFile.mimetype);
  } else if (body.remove_signature) {
    await db.prepare('UPDATE company_settings SET signature_data = NULL, signature_mime = NULL WHERE id = 1').run();
  }

  // Aprobadores de proformas: se reemplaza la lista y se registra si cambió.
  const before = [...(current?.proforma_approver_ids || [])].sort((a, b) => a - b).join(',');
  const after = [...approverIds].sort((a, b) => a - b).join(',');
  if (before !== after) {
    const tx = await db.beginTransaction();
    try {
      await tx.prepare('DELETE FROM proforma_approvers').run();
      for (const id of approverIds) await tx.prepare('INSERT INTO proforma_approvers (user_id) VALUES (?)').run(id);
      await tx.commit();
    } catch (err) {
      await tx.rollback();
      throw err;
    }
    const names = approverIds.length
      ? (await db.prepare('SELECT COALESCE(full_name, username) AS n FROM users WHERE id = ANY(?::int[]) ORDER BY 1').all(approverIds)).map((r) => r.n).join(', ')
      : 'ninguno';
    await logActivity(req, `Cambió los aprobadores de proformas: ${names}`);
  }

  if (nextNumber !== numbering.order_next_number) {
    // setval(n, false): la próxima orden toma exactamente n.
    await db.prepare("SELECT setval('order_number_seq', ?, false)").get(nextNumber);
    await logActivity(req, `Cambió la numeración de órdenes de pedido: la próxima será la ${nextNumber}`);
  }

  clearBrandCache();
  await logActivity(req, 'Actualizó la configuración de la empresa');
  res.redirect('/administracion/empresa?saved=1');
}));

export default router;
