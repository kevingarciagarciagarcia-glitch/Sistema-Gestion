// RIDE: representación impresa de la factura electrónica (formato del Anexo 2 de la ficha técnica).
// Usa los datos guardados con la factura, no los actuales de la empresa; solo el logo y los colores son los de hoy.
import PDFDocument from 'pdfkit';
import { documentLogo, documentTheme } from '../pdfTheme.js';
import { CODE128_PATTERNS, code128CSymbols } from '../production/records.js';
import { ENVIRONMENTS, IVA_RATES, RIMPE_LEGENDS, paymentLabel } from './catalogs.js';

const M = 30;
const PAGE = { width: 595.28, height: 841.89 };
const WIDTH = PAGE.width - 2 * M;
const BOTTOM = PAGE.height - M - 14;
const GAP = 8;

const money = (cents) => (cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const decimal = (value, min = 2) => Number(value).toLocaleString('en-US', { minimumFractionDigits: min, maximumFractionDigits: 6 });
const dmy = (date) => String(date || '').slice(0, 10).split('-').reverse().join('/');
const dmyTime = (value) => (value ? `${dmy(value)} ${value.slice(11)}` : '');

// Subtotal de cada tarifa vigente, aunque sea cero, y de las demás que use la factura.
export function rideTotals(invoice) {
  const base = (code) => invoice.totals.groups.find((g) => g.rate_code === code);
  const rates = IVA_RATES.filter((r) => ['4', '0', '6', '7'].includes(r.code) || base(r.code));
  return [
    ...rates.map((r) => [`SUBTOTAL ${r.label.replace(' de IVA', '').toUpperCase()}`, base(r.code)?.base || 0]),
    ['SUBTOTAL SIN IMPUESTOS', invoice.totals.subtotal],
    ['TOTAL DESCUENTO', invoice.totals.discount],
    ...rates.filter((r) => r.rate > 0).map((r) => [`IVA ${r.rate} %`, base(r.code)?.amount || 0]),
    ['PROPINA', 0]
  ];
}

function barcode(doc, text, x, y, width, height) {
  const widths = code128CSymbols(text).flatMap((s) => [...CODE128_PATTERNS[s]].map(Number));
  const unit = width / (widths.reduce((a, b) => a + b, 0) + 20); // 10 módulos en blanco a cada lado
  let cx = x + 10 * unit;
  widths.forEach((w, i) => {
    if (i % 2 === 0) doc.rect(cx, y, w * unit, height);
    cx += w * unit;
  });
  doc.fill('#000000');
}

function box(doc, x, y, width, height) {
  doc.roundedRect(x, y, width, height, 6).lineWidth(0.8).strokeColor(doc.theme.line).stroke();
}

// «Etiqueta: valor» en una línea que continúa. Devuelve la posición siguiente.
function labeled(doc, label, value, x, y, width, size = 8) {
  doc.font('Helvetica-Bold').fontSize(size).fillColor(doc.theme.text).text(`${label}: `, x, y, { width, continued: true })
    .font('Helvetica').text(String(value ?? '') || '—', { width });
  return doc.y + 3;
}

function documentBox(doc, invoice, x, y, width) {
  const inner = width - 20;
  const left = x + 10;
  let cy = y + 10;
  const line = (text, { bold = false, size = 8, gap = 3, color = doc.theme.text } = {}) => {
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(size).fillColor(color).text(text, left, cy, { width: inner });
    cy = doc.y + gap;
  };
  line(`RUC: ${invoice.issuer.ruc}`, { bold: true, size: 11, gap: 5 });
  line('FACTURA', { bold: true, size: 15, color: doc.theme.primary, gap: 2 });
  line(`No. ${invoice.number}`, { bold: true, size: 11, gap: 6 });
  line('NÚMERO DE AUTORIZACIÓN', { bold: true });
  line(invoice.authorization_number || 'PENDIENTE DE AUTORIZACIÓN', { size: 7.6, gap: 6 });
  cy = labeled(doc, 'FECHA Y HORA DE AUTORIZACIÓN', dmyTime(invoice.authorization_date), left, cy, inner);
  cy = labeled(doc, 'AMBIENTE', ENVIRONMENTS[invoice.environment], left, cy, inner);
  cy = labeled(doc, 'EMISIÓN', 'NORMAL', left, cy, inner) + 3;
  line('CLAVE DE ACCESO', { bold: true });
  barcode(doc, invoice.access_key, left, cy, inner, 34);
  cy += 37;
  doc.font('Helvetica').fontSize(7.6).fillColor(doc.theme.text).text(invoice.access_key, left, cy, { width: inner, align: 'center' });
  return doc.y + 10;
}

function issuerBox(doc, invoice, company, x, y, width, bottom) {
  const { issuer } = invoice;
  const logo = documentLogo(company);
  let cy = y;
  if (logo && /^image\/(png|jpe?g|pjpeg)$/i.test(logo.mime || '')) {
    try {
      doc.image(logo.data, x, y, { fit: [width, 88], align: 'center', valign: 'center' });
      cy = y + 96;
    } catch {
      // imagen dañada: el RIDE sale sin logo
    }
  }
  const top = cy;
  const inner = width - 20;
  const left = x + 10;
  cy += 10;
  doc.font('Helvetica-Bold').fontSize(11).fillColor(doc.theme.primary).text(issuer.business_name, left, cy, { width: inner });
  cy = doc.y + 3;
  if (issuer.trade_name && issuer.trade_name !== issuer.business_name) {
    doc.font('Helvetica').fontSize(9).fillColor(doc.theme.text).text(issuer.trade_name, left, cy, { width: inner });
    cy = doc.y + 4;
  }
  cy = labeled(doc, 'Dirección matriz', issuer.address, left, cy, inner);
  cy = labeled(doc, 'Dirección sucursal', issuer.establishment_address, left, cy, inner);
  if (issuer.special_taxpayer_number) cy = labeled(doc, 'Contribuyente especial Nro.', issuer.special_taxpayer_number, left, cy, inner);
  cy = labeled(doc, 'OBLIGADO A LLEVAR CONTABILIDAD', issuer.keeps_accounting ? 'SI' : 'NO', left, cy, inner);
  if (issuer.withholding_agent_number) cy = labeled(doc, 'Agente de retención, resolución No.', issuer.withholding_agent_number, left, cy, inner);
  if (issuer.rimpe_type) {
    doc.font('Helvetica-Bold').fontSize(8).text(RIMPE_LEGENDS[issuer.rimpe_type], left, cy, { width: inner });
    cy = doc.y + 3;
  }
  const end = Math.max(cy + 7, bottom);
  box(doc, x, top, width, end - top);
  return end;
}

function buyerBox(doc, invoice, y) {
  const left = M + 10;
  const half = (WIDTH - 30) / 2;
  let a = labeled(doc, 'Razón social / Nombres y apellidos', invoice.buyer_name, left, y + 9, half + 60);
  const b = labeled(doc, 'Identificación', invoice.buyer_id, left + half + 75, y + 9, half - 65);
  const row = Math.max(a, b);
  a = labeled(doc, 'Dirección', invoice.buyer_address, left, row, half + 60);
  let c = labeled(doc, 'Fecha de emisión', dmy(invoice.issue_date), left + half + 75, row, half - 65);
  if (invoice.remission_guide) c = labeled(doc, 'Guía de remisión', invoice.remission_guide, left + half + 75, c, half - 65);
  const end = Math.max(a, c) + 6;
  box(doc, M, y, WIDTH, end - y);
  return end + GAP;
}

const COLUMNS = [
  { label: 'Cód. principal', width: 66, value: (it) => it.main_code },
  { label: 'Cód. auxiliar', width: 52, value: (it) => it.aux_code || '' },
  { label: 'Cantidad', width: 50, align: 'right', value: (it) => decimal(it.quantity) },
  { label: 'Descripción', width: 0, value: (it) => it.description },
  { label: 'Detalle adicional', width: 92, value: (it) => (it.details || []).map((d) => `${d.name}: ${d.value}`).join('\n') },
  { label: 'Precio unitario', width: 52, align: 'right', value: (it) => decimal(it.unit_price) },
  { label: 'Descuento', width: 48, align: 'right', value: (it) => money(it.discount) },
  { label: 'Precio total', width: 54, align: 'right', value: (it) => money(it.subtotal) }
];
COLUMNS[3].width = WIDTH - COLUMNS.reduce((sum, c) => sum + c.width, 0);

function tableHeader(doc, y) {
  doc.rect(M, y, WIDTH, 24).fill(doc.theme.primary);
  doc.font('Helvetica-Bold').fontSize(7.2).fillColor(doc.theme.onPrimary);
  let x = M;
  for (const c of COLUMNS) {
    const height = doc.heightOfString(c.label, { width: c.width - 6 });
    doc.text(c.label, x + 3, y + (24 - height) / 2 + 1, { width: c.width - 6, align: 'center' });
    x += c.width;
  }
  return y + 24;
}

function table(doc, items, start) {
  let y = tableHeader(doc, start);
  for (const item of items) {
    doc.font('Helvetica').fontSize(7.6);
    const height = Math.max(...COLUMNS.map((c) => doc.heightOfString(String(c.value(item)), { width: c.width - 6 }))) + 8;
    if (y + height > BOTTOM) {
      doc.addPage();
      y = tableHeader(doc, M);
      doc.font('Helvetica').fontSize(7.6);
    }
    doc.fillColor(doc.theme.text);
    let x = M;
    for (const c of COLUMNS) {
      doc.text(String(c.value(item)), x + 3, y + 4, { width: c.width - 6, align: c.align || 'left' });
      x += c.width;
    }
    y += height;
    doc.moveTo(M, y).lineTo(M + WIDTH, y).lineWidth(0.5).strokeColor(doc.theme.line).stroke();
  }
  return y + GAP + 2;
}

function infoBlock(doc, invoice, y, width) {
  const left = M + 10;
  const inner = width - 20;
  let cy = y;
  // Cada campo es corto (300 caracteres como máximo): si no cabe, sigue en otra hoja.
  const room = (height) => {
    if (cy + height <= BOTTOM) return;
    doc.addPage();
    cy = M;
  };
  const title = (text) => {
    room(30);
    doc.font('Helvetica-Bold').fontSize(8.5).fillColor(doc.theme.accent).text(text, left, cy, { width: inner });
    cy = doc.y + 4;
  };
  if (invoice.info.length) {
    title('INFORMACIÓN ADICIONAL');
    for (const row of invoice.info) {
      doc.font('Helvetica').fontSize(8);
      room(doc.heightOfString(`${row.name}: ${row.value}`, { width: inner }) + 3);
      cy = labeled(doc, row.name, row.value, left, cy, inner);
    }
    cy += 6;
  }
  title('FORMA DE PAGO');
  for (const p of invoice.payments) {
    room(24);
    const label = `${p.method} - ${paymentLabel(p.method)}${p.term ? ` · plazo ${p.term} días` : ''}`;
    doc.font('Helvetica').fontSize(8).fillColor(doc.theme.text).text(label, left, cy, { width: inner - 70 });
    const next = doc.y;
    doc.font('Helvetica-Bold').text(`$${money(p.amount)}`, left + inner - 66, cy, { width: 66, align: 'right' });
    cy = Math.max(next, doc.y) + 4;
  }
}

function totalsBlock(doc, invoice, y, x, width) {
  let cy = y;
  for (const [label, amount] of rideTotals(invoice)) {
    doc.font('Helvetica').fontSize(8).fillColor(doc.theme.text).text(label, x + 6, cy + 3.5, { width: width - 90 });
    doc.text(money(amount), x + width - 84, cy + 3.5, { width: 78, align: 'right' });
    doc.rect(x, cy, width, 15).lineWidth(0.5).strokeColor(doc.theme.line).stroke();
    cy += 15;
  }
  doc.rect(x, cy, width, 20).fill(doc.theme.primary);
  doc.font('Helvetica-Bold').fontSize(10).fillColor(doc.theme.onPrimary).text('VALOR TOTAL', x + 6, cy + 5.5, { width: width - 90 });
  doc.text(`$${money(invoice.totals.total)}`, x + width - 94, cy + 5.5, { width: 88, align: 'right' });
}

// Marca diagonal: las facturas de prueba o anuladas no deben confundirse con una válida.
function watermark(doc, text) {
  doc.save();
  doc.rotate(-45, { origin: [PAGE.width / 2, PAGE.height / 2] });
  doc.font('Helvetica-Bold').fontSize(54).fillColor('#dc2626').fillOpacity(0.13)
    .text(text, PAGE.width / 2 - 400, PAGE.height / 2 - 30, { width: 800, align: 'center', lineBreak: false });
  doc.restore();
  doc.fillOpacity(1);
}

// invoice: resultado de getInvoice (ya emitida). Devuelve el PDF en un Buffer.
export function renderRide({ invoice, company }) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 0, bufferPages: true, info: { Title: `Factura ${invoice.number}`, Author: invoice.issuer.business_name } });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    doc.theme = documentTheme(company);

    const half = (WIDTH - GAP) / 2;
    const docBottom = documentBox(doc, invoice, M + half + GAP, M, half);
    const top = issuerBox(doc, invoice, company, M, M, half, docBottom);
    box(doc, M + half + GAP, M, half, top - M);
    let y = buyerBox(doc, invoice, top + GAP);
    y = table(doc, invoice.items, y);

    const rightWidth = 222;
    if (y + rideTotals(invoice).length * 15 + 20 > BOTTOM) {
      doc.addPage();
      y = M;
    }
    totalsBlock(doc, invoice, y, M + WIDTH - rightWidth, rightWidth);
    infoBlock(doc, invoice, y, WIDTH - rightWidth - GAP);

    const { count } = doc.bufferedPageRange();
    const mark = invoice.status === 'anulada' ? 'ANULADA' : (invoice.environment === 1 ? 'SIN VALOR TRIBUTARIO' : null);
    for (let i = 0; i < count; i += 1) {
      doc.switchToPage(i);
      if (mark) watermark(doc, mark);
      doc.font('Helvetica').fontSize(7).fillColor(doc.theme.muted)
        .text(`Factura ${invoice.number} · Página ${i + 1} de ${count}`, M, PAGE.height - M + 4, { width: WIDTH, align: 'center', lineBreak: false });
    }
    doc.end();
  });
}
