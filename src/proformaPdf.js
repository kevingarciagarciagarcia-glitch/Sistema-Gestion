// PDF de la proforma (A4) para descargar o enviar al cliente.
import PDFDocument from 'pdfkit';
import { deliveryMethodLabel, transportPaymentLabel } from './orderDetails.js';
import { bundleCount, colorSwatch, isGenericPrinted, itemSpecs, itemTitle, lineDiscount, taxBreakdown } from './proformas.js';
import { signatureLines } from './sellerSignature.js';
import { documentLogo, documentTheme } from './pdfTheme.js';

// Los colores salen del logo de la empresa (src/pdfTheme.js) y viajan en doc.theme.
const M = 40; // margen
const PAGE = { width: 595.28, height: 841.89 };
const BOTTOM = PAGE.height - M - 24; // deja lugar al pie de página
const SUPPORTED_IMAGES = ['image/jpeg', 'image/jpg', 'image/png'];

export function money(value, decimals = 2) {
  const n = Number(value) || 0;
  return `$${n.toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals })}`;
}
// Precio unitario: no se redondea (una funda puede costar $0.045); al menos los decimales de la empresa.
export function unitPrice(value, decimals = 2) {
  const n = Number(value) || 0;
  return `$${n.toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: Math.max(decimals, 6) })}`;
}
const qty = (value) => (value === null || value === undefined ? '—' : Number(value).toLocaleString('en-US', { maximumFractionDigits: 3 }));
const show = (value) => (value === null || value === undefined || String(value).trim() === '' ? '—' : String(value));
const dmy = (date) => (date ? String(date).split('-').reverse().join('/') : '—');

function image(doc, data, mime, x, y, fit, { align = 'left', valign = 'top' } = {}) {
  if (!data || !SUPPORTED_IMAGES.includes(String(mime || '').toLowerCase())) return false;
  try {
    doc.image(data, x, y, { fit, align, valign });
    return true;
  } catch {
    return false; // imagen dañada: el PDF se genera igual
  }
}

function header(doc, { proforma, company }) {
  const top = M;
  // El logo ocupa un recuadro grande (≈ 4,7 × 4 cm) que sube hasta casi el borde de la hoja.
  const logoBox = { x: M, y: 14, width: 132, height: 112 };
  const logo = documentLogo(company); // sin el margen en blanco de la imagen
  const hasLogo = !!logo && image(doc, logo.data, logo.mime, logoBox.x, logoBox.y,
    [logoBox.width, logoBox.height], { align: 'center', valign: 'center' });
  const infoX = hasLogo ? M + 142 : M;
  const infoWidth = 330 - (hasLogo ? 142 : 0);
  doc.fillColor(doc.theme.primary).font('Helvetica-Bold').fontSize(13)
    .text(company.business_name || company.trade_name || 'Empresa', infoX, top, { width: infoWidth });
  doc.fillColor(doc.theme.text).font('Helvetica').fontSize(8.2);
  const lines = [
    company.trade_name && company.trade_name !== company.business_name ? company.trade_name : null,
    company.ruc ? `RUC: ${company.ruc}` : null,
    [company.address, company.city].filter(Boolean).join(' · ') || null,
    company.phones ? `Telf.: ${company.phones}` : null,
    [company.company_email, company.website].filter(Boolean).join(' · ') || null
  ].filter(Boolean);
  lines.forEach((line) => doc.text(line, infoX, doc.y + 1, { width: infoWidth }));
  const infoBottom = Math.max(doc.y, hasLogo ? logoBox.y + logoBox.height : 0);

  // Recuadro del documento
  const boxX = PAGE.width - M - 170;
  doc.roundedRect(boxX, top, 170, 74, 6).fillAndStroke(doc.theme.soft, doc.theme.line);
  doc.fillColor(doc.theme.primary).font('Helvetica-Bold').fontSize(16).text('PROFORMA', boxX, top + 9, { width: 170, align: 'center' });
  doc.fontSize(11).fillColor(doc.theme.text).text(`N° ${proforma.code}`, boxX, top + 30, { width: 170, align: 'center' });
  doc.font('Helvetica').fontSize(8.2).fillColor(doc.theme.muted)
    .text(`Fecha: ${dmy(proforma.issue_date)}`, boxX, top + 48, { width: 170, align: 'center' })
    .text(`Válida hasta: ${dmy(proforma.valid_until)}`, boxX, top + 59, { width: 170, align: 'center' });
  return Math.max(infoBottom, top + 74) + 14;
}

function field(doc, label, value, x, y, width) {
  doc.font('Helvetica-Bold').fontSize(7.5).fillColor(doc.theme.muted).text(label.toUpperCase(), x, y, { width });
  doc.font('Helvetica').fontSize(9).fillColor(doc.theme.text).text(show(value), x, doc.y + 0.5, { width });
  return doc.y;
}

function clientBox(doc, { proforma, seller }, y) {
  const width = PAGE.width - 2 * M;
  const col = (width - 30) / 3;
  const startY = y + 10;
  const cols = [
    [['Cliente', proforma.client], ['RUC / C.I.', proforma.client_ruc], ['Dirección', [proforma.client_address, proforma.city].filter(Boolean).join(' · ')]],
    [['Atención a', proforma.contact_name], ['Teléfono', proforma.contact_phone], ['Correo', proforma.contact_email]],
    [['Vendedor', seller?.name], ['Sucursal de entrega', proforma.branch], ['Tiempo de entrega', proforma.delivery_days != null ? `${proforma.delivery_days} días hábiles` : null]]
  ];
  // Se mide primero para dibujar el fondo del tamaño justo.
  const fieldHeight = (label, value) => {
    doc.font('Helvetica-Bold').fontSize(7.5);
    const h1 = doc.heightOfString(label.toUpperCase(), { width: col - 5 });
    doc.font('Helvetica').fontSize(9);
    return h1 + 0.5 + doc.heightOfString(show(value), { width: col - 5 }) + 5;
  };
  const height = Math.max(...cols.map((fields) => fields.reduce((sum, [label, value]) => sum + fieldHeight(label, value), 0)));
  doc.roundedRect(M, y, width, height + 14, 6).fillAndStroke('#ffffff', doc.theme.line);
  cols.forEach((fields, i) => {
    let cy = startY;
    fields.forEach(([label, value]) => { cy = field(doc, label, value, M + 10 + i * (col + 5), cy, col - 5) + 5; });
  });
  return y + height + 30;
}

const tableWidth = PAGE.width - 2 * M;

// Columnas de la tabla; «Desc.» solo si algún producto tiene descuento.
function tableColumns(withDiscount) {
  const columns = [
    { key: 'n', label: 'N°', width: 22, align: 'center' },
    { key: 'code', label: 'Código', width: 58 },
    { key: 'desc', label: 'Descripción', width: 0 },
    { key: 'qty', label: 'Cantidad', width: 52, align: 'right' },
    { key: 'unit', label: 'Unidad', width: 48, align: 'center' },
    { key: 'price', label: 'P. unitario', width: 62, align: 'right' },
    ...(withDiscount ? [{ key: 'disc', label: 'Desc.', width: 58, align: 'right' }] : []),
    { key: 'total', label: 'Total', width: 66, align: 'right' }
  ];
  columns.find((c) => c.key === 'desc').width = tableWidth - columns.reduce((s, c) => s + c.width, 0);
  return columns;
}

const percent = (value) => `${Number(value).toLocaleString('en-US', { maximumFractionDigits: 2 })} %`;

function tableHeader(doc, y, TABLE) {
  doc.rect(M, y, tableWidth, 20).fill(doc.theme.primary);
  let x = M;
  doc.font('Helvetica-Bold').fontSize(8).fillColor(doc.theme.onPrimary);
  TABLE.forEach((c) => {
    doc.text(c.label, x + 4, y + 6, { width: c.width - 8, align: c.align || 'left' });
    x += c.width;
  });
  return y + 20;
}

// Cuadrito con el color (o franjas de colores si es surtido).
const MIXED = ['#DC2626', '#FACC15', '#16A34A', '#2563EB'];
function drawSwatch(doc, swatch, x, y) {
  const size = 7;
  doc.save();
  doc.roundedRect(x, y, size, size, 1.5).clip();
  if (swatch.mixed) MIXED.forEach((color, i) => doc.rect(x + (i * size) / 4, y, size / 4, size).fill(color));
  else doc.rect(x, y, size, size).fill(swatch.hex);
  doc.restore();
  doc.roundedRect(x, y, size, size, 1.5).lineWidth(0.5).strokeColor('#94A3B8').stroke();
}

function itemRow(doc, item, index, y, decimals, TABLE) {
  const desc = TABLE.find((c) => c.key === 'desc');
  const specList = itemSpecs(item);
  const specs = specList.join('\n');
  const title = itemTitle(item);
  // Impreso Genérico: la muestra del color va al lado de la medida.
  const swatch = isGenericPrinted(item) && specList.length ? colorSwatch(item) : null;
  doc.font('Helvetica-Bold').fontSize(8.6);
  const nameHeight = doc.heightOfString(title, { width: desc.width - 8 });
  doc.font('Helvetica').fontSize(7.6);
  const specsHeight = specs ? doc.heightOfString(specs, { width: desc.width - 8 }) + 2 : 0;
  // Bultos debajo de la cantidad y «Bultos» debajo de la unidad.
  const bundles = bundleCount(item);
  // Con descuento o bultos, las celdas llevan dos renglones.
  const height = Math.max(Number(item.discount_pct) > 0 || bundles ? 30 : 20, nameHeight + specsHeight + 10);
  if (y + height > BOTTOM) return { pageBreak: true };

  if (index % 2 === 1) doc.rect(M, y, tableWidth, height).fill(doc.theme.stripe);
  const values = {
    n: String(index + 1),
    code: show(item.product_code),
    qty: qty(item.quantity),
    unit: show(item.unit_name),
    price: unitPrice(item.unit_price, decimals),
    disc: Number(item.discount_pct) > 0 ? `${percent(item.discount_pct)}\n- ${money(lineDiscount(item), decimals)}` : '—',
    total: money(item.line_total, decimals)
  };
  let x = M;
  TABLE.forEach((c) => {
    if (c.key === 'desc') {
      doc.font('Helvetica-Bold').fontSize(8.6).fillColor(doc.theme.text).text(title, x + 4, y + 5, { width: c.width - 8 });
      if (specs) {
        const specY = doc.y + 1;
        doc.font('Helvetica').fontSize(7.6).fillColor(doc.theme.muted).text(specs, x + 4, specY, { width: c.width - 8 });
        if (swatch) drawSwatch(doc, swatch, x + 4 + doc.font('Helvetica').fontSize(7.6).widthOfString(specList[0]) + 4, specY);
      }
    } else {
      doc.font(c.key === 'total' ? 'Helvetica-Bold' : 'Helvetica').fontSize(8.4).fillColor(doc.theme.text)
        .text(values[c.key], x + 4, y + 5, { width: c.width - 8, align: c.align || 'left' });
      if (bundles && (c.key === 'qty' || c.key === 'unit')) {
        doc.font('Helvetica').fontSize(7.6).fillColor(doc.theme.muted)
          .text(c.key === 'qty' ? bundles : 'Bultos', x + 4, y + 16, { width: c.width - 8, align: c.align || 'left' });
      }
    }
    x += c.width;
  });
  doc.moveTo(M, y + height).lineTo(M + tableWidth, y + height).lineWidth(0.5).strokeColor(doc.theme.line).stroke();
  return { y: y + height };
}

function totalsBox(doc, proforma, y, decimals) {
  const width = 200;
  const x = PAGE.width - M - width;
  // Mismos campos que la factura: descuento, subtotal e IVA por tarifa, total y saldo.
  const tax = taxBreakdown(proforma);
  const discount = Number(proforma.discount) > 0 ? `- ${money(proforma.discount, decimals)}` : money(0, decimals);
  const rows = [
    ['Subtotal', money(proforma.subtotal, decimals)],
    ['Descuento', discount],
    ...tax.subtotals.map((r) => [`Subtotal ${r.rate} %`, money(r.amount, decimals)]),
    ...tax.taxes.map((r) => [`IVA ${r.rate} %`, money(r.amount, decimals)])
  ];
  let cy = y;
  doc.fontSize(9);
  rows.forEach(([label, value]) => {
    doc.font('Helvetica').fillColor(doc.theme.muted).text(label, x, cy, { width: 110 });
    doc.font('Helvetica').fillColor(doc.theme.text).text(value, x + 110, cy, { width: width - 110, align: 'right' });
    cy += 15;
  });
  doc.roundedRect(x, cy + 2, width, 26, 5).fill(doc.theme.primary);
  doc.font('Helvetica-Bold').fontSize(11).fillColor(doc.theme.onPrimary)
    .text('TOTAL', x + 10, cy + 10, { width: 90 })
    .text(money(proforma.total, decimals), x + 90, cy + 10, { width: width - 100, align: 'right' });
  return cy + 34;
}

function conditions(doc, { proforma, company }, y) {
  const width = PAGE.width - 2 * M - 220;
  const items = [
    ['Forma de pago', [proforma.payment_terms, Number(proforma.advance_pct) > 0 ? `Anticipo ${proforma.advance_pct} %` : null].filter(Boolean).join(' · ')],
    ['Tiempo de entrega', proforma.delivery_days != null ? `${proforma.delivery_days} días hábiles desde la aprobación${Number(proforma.advance_pct) > 0 ? ' y el anticipo' : ''}` : null],
    ['Validez de la oferta', `${proforma.validity_days} días (hasta el ${dmy(proforma.valid_until)})`],
    ['Forma de entrega', [deliveryMethodLabel(proforma.delivery_method), proforma.transport_name, transportPaymentLabel(proforma.transport_payment)].filter(Boolean).join(' · ')],
    ['Tolerancia de cantidad', Number(proforma.quantity_tolerance) > 0 ? `± ${proforma.quantity_tolerance} % sobre la cantidad pedida (se factura lo entregado)` : null],
    ['Garantía', proforma.warranty]
  ].filter(([, value]) => value);
  doc.font('Helvetica-Bold').fontSize(9.5).fillColor(doc.theme.accent).text('Condiciones comerciales', M, y, { width });
  let cy = doc.y + 4;
  items.forEach(([label, value]) => {
    doc.font('Helvetica-Bold').fontSize(8.2).fillColor(doc.theme.text).text(`${label}: `, M, cy, { width, continued: true })
      .font('Helvetica').fillColor(doc.theme.text).text(value);
    cy = doc.y + 2.5;
  });
  return cy;
}

function textBlock(doc, title, body, y) {
  if (!body) return y;
  const width = PAGE.width - 2 * M;
  doc.font('Helvetica').fontSize(8.2);
  const h = doc.heightOfString(body, { width }) + 18;
  if (y + h > BOTTOM) { doc.addPage(); y = M; }
  doc.font('Helvetica-Bold').fontSize(9.5).fillColor(doc.theme.accent).text(title, M, y, { width });
  doc.font('Helvetica').fontSize(8.2).fillColor(doc.theme.text).text(body, M, doc.y + 3, { width });
  return doc.y + 10;
}

function signatures(doc, { company, seller, proforma }, y) {
  const needed = 95;
  if (y + needed > BOTTOM) { doc.addPage(); y = M; }
  const colWidth = 200;
  const leftX = M + 20;
  const rightX = PAGE.width - M - colWidth - 20;
  const lineY = y + 62;
  // Firma de presentación del vendedor; si no tiene, la firma general de la empresa.
  const ownSignature = image(doc, seller?.signature_data, seller?.signature_mime, leftX, y, [colWidth, 58], { align: 'center', valign: 'bottom' });
  if (!ownSignature) image(doc, company.signature_data, company.signature_mime, leftX + 30, y, [140, 56]);
  doc.moveTo(leftX, lineY).lineTo(leftX + colWidth, lineY).lineWidth(0.8).strokeColor(doc.theme.text).stroke();
  doc.moveTo(rightX, lineY).lineTo(rightX + colWidth, lineY).stroke();
  const lines = signatureLines(seller, company.trade_name || company.business_name || '');
  doc.font('Helvetica-Bold').fontSize(8.6).fillColor(doc.theme.text)
    .text(lines.name, leftX, lineY + 4, { width: colWidth, align: 'center' });
  doc.font('Helvetica').fontSize(7.8).fillColor(doc.theme.muted);
  lines.details.forEach((line) => doc.text(line, leftX, doc.y, { width: colWidth, align: 'center' }));
  // Si el cliente aceptó desde el enlace, su firma dibujada, su nombre y la fecha.
  if (proforma?.client_accepted_at && proforma.client_signature_data) {
    image(doc, proforma.client_signature_data, 'image/png', rightX, y, [colWidth, 58], { align: 'center', valign: 'bottom' });
    doc.font('Helvetica-Bold').fontSize(8.6).fillColor(doc.theme.text)
      .text(proforma.client_accepted_name || 'Cliente', rightX, lineY + 4, { width: colWidth, align: 'center' });
    doc.font('Helvetica').fontSize(7.8).fillColor(doc.theme.muted);
    if (proforma.client_accepted_doc) doc.text(`C.I./RUC ${proforma.client_accepted_doc}`, rightX, doc.y, { width: colWidth, align: 'center' });
    doc.text(`Aceptada el ${dmy(String(proforma.client_accepted_at).slice(0, 10))} ${String(proforma.client_accepted_at).slice(11, 16)}`, rightX, doc.y, { width: colWidth, align: 'center' });
  } else {
    doc.font('Helvetica-Bold').fontSize(8.6).fillColor(doc.theme.text).text('Aceptación del cliente', rightX, lineY + 4, { width: colWidth, align: 'center' });
    doc.font('Helvetica').fontSize(7.8).fillColor(doc.theme.muted).text('Nombre, firma y fecha', rightX, doc.y, { width: colWidth, align: 'center' });
  }
  return lineY + 34;
}

function footers(doc, proforma) {
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i += 1) {
    doc.switchToPage(i);
    // Sin margen inferior mientras se escribe el pie, para que no abra una hoja nueva.
    const bottomMargin = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    const y = PAGE.height - M + 6;
    doc.moveTo(M, y - 6).lineTo(PAGE.width - M, y - 6).lineWidth(0.5).strokeColor(doc.theme.line).stroke();
    doc.font('Helvetica').fontSize(7.5).fillColor(doc.theme.muted)
      .text(`Proforma ${proforma.code} · Documento sin valor tributario`, M, y, { width: 300, lineBreak: false })
      .text(`Página ${i - range.start + 1} de ${range.count}`, PAGE.width - M - 150, y, { width: 150, align: 'right', lineBreak: false });
    doc.page.margins.bottom = bottomMargin;
  }
}

// proforma con sus totales; items con unit_name; company = company_settings; seller = { name, phone?, email? }.
export function renderProformaPdf({ proforma, items, company = {}, seller = null }) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4', margin: M, bufferPages: true,
      info: { Title: `Proforma ${proforma.code}`, Author: company.business_name || '', Subject: `Proforma para ${proforma.client}` }
    });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    doc.theme = documentTheme(company);
    const decimals = Number.isInteger(Number(company.decimals)) ? Math.min(Math.max(Number(company.decimals), 0), 6) : 2;

    let y = header(doc, { proforma, company });
    y = clientBox(doc, { proforma, seller }, y);
    const columns = tableColumns(items.some((it) => Number(it.discount_pct) > 0));
    y = tableHeader(doc, y, columns);
    items.forEach((item, index) => {
      let row = itemRow(doc, item, index, y, decimals, columns);
      if (row.pageBreak) {
        doc.addPage();
        y = tableHeader(doc, M, columns);
        row = itemRow(doc, item, index, y, decimals, columns);
        if (row.pageBreak) row = { y: y + 20 }; // línea más alta que una página: se corta
      }
      y = row.y;
    });
    if (!items.length) {
      doc.font('Helvetica').fontSize(9).fillColor(doc.theme.muted).text('Sin productos.', M, y + 8);
      y += 28;
    }

    // Condiciones a la izquierda y totales a la derecha.
    y += 12;
    if (y + 130 > BOTTOM) { doc.addPage(); y = M; }
    const totalsBottom = totalsBox(doc, proforma, y, decimals);
    const conditionsBottom = conditions(doc, { proforma, company }, y);
    y = Math.max(totalsBottom, conditionsBottom) + 12;

    y = textBlock(doc, 'Observaciones', proforma.general_observation, y);
    y = textBlock(doc, 'Datos para el pago', company.bank_accounts, y);
    y = textBlock(doc, 'Términos y condiciones', company.proforma_terms, y);
    signatures(doc, { company, seller, proforma }, y + 6);
    footers(doc, proforma);
    doc.end();
  });
}
