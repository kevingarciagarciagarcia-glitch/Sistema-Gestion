// Importes de la factura con aritmética entera: cantidades y precios con 6 decimales, dinero en centavos.
// Nada se calcula con coma flotante, para que el XML cuadre al centavo.
import { ivaRate } from './catalogs.js';

// Número o texto («0.045», «1,5») → entero escalado; null si no es válido o es negativo.
export function toScaled(value, decimals = 6) {
  if (value === null || value === undefined) return null;
  const text = typeof value === 'number' ? (Number.isFinite(value) ? value.toFixed(10) : '') : String(value).trim().replace(',', '.');
  const m = /^(\d{1,12})(?:\.(\d*))?$/.exec(text);
  if (!m) return null;
  const digits = (m[2] || '').padEnd(decimals + 1, '0');
  const n = BigInt(m[1] + digits.slice(0, decimals));
  return Number(digits[decimals]) >= 5 ? n + 1n : n;
}

export function fromScaled(n, decimals = 6) {
  const text = String(n).padStart(decimals + 1, '0');
  return `${text.slice(0, -decimals)}.${text.slice(-decimals)}`;
}

export const centsText = (cents) => fromScaled(BigInt(cents), 2);

// División con redondeo «medio hacia arriba» (valores positivos).
const divRound = (n, d) => (n + d / 2n) / d;

// Subtotal y descuento de una línea en centavos. discountPct: porcentaje de 0 a 100, hasta 4 decimales.
export function lineAmounts(quantity, unitPrice, discountPct = 0) {
  const q = toScaled(quantity);
  const p = toScaled(unitPrice);
  const pct = toScaled(discountPct || 0, 4);
  const full = 1000000n; // 100 % con 4 decimales
  if (q === null || p === null || pct === null || pct > full) return null;
  const exact = q * p; // 12 decimales; 10^10 lo lleva a centavos
  const gross = divRound(exact, 10000000000n);
  const net = pct === 0n ? gross : divRound(exact * (full - pct), 10000000000n * full);
  return { quantity: fromScaled(q), unit_price: fromScaled(p), discount: Number(gross - net), subtotal: Number(net) };
}

// Calcula la factura completa. items: [{ quantity, unit_price, discount_pct, rate_code }].
// El IVA se calcula por tarifa sobre la suma de bases y se reparte entre las líneas (mayor resto),
// así la suma de los ítems es igual al total de cada tarifa.
export function computeInvoice(items) {
  const lines = items.map((item, i) => {
    const amounts = lineAmounts(item.quantity, item.unit_price, item.discount_pct);
    const rate = ivaRate(item.rate_code);
    if (!amounts) throw new Error(`Línea ${i + 1}: la cantidad, el precio o el descuento no son válidos.`);
    if (!rate) throw new Error(`Línea ${i + 1}: la tarifa de IVA no es válida.`);
    return { ...amounts, tax: { tax_code: 2, rate_code: rate.code, rate: rate.rate, base: amounts.subtotal, amount: 0 } };
  });

  const byRate = new Map();
  for (const line of lines) {
    const { rate_code: code, rate } = line.tax;
    if (!byRate.has(code)) byRate.set(code, { tax_code: 2, rate_code: code, rate, base: 0, lines: [] });
    byRate.get(code).base += line.subtotal;
    byRate.get(code).lines.push(line);
  }
  const groups = [...byRate.values()].map(({ lines: own, ...group }) => {
    const amount = Number(divRound(BigInt(group.base) * BigInt(group.rate), 100n));
    let left = amount;
    for (const line of own) {
      line.tax.amount = Math.floor((line.subtotal * group.rate) / 100);
      left -= line.tax.amount;
    }
    [...own]
      .sort((a, b) => (b.subtotal * group.rate) % 100 - (a.subtotal * group.rate) % 100)
      .slice(0, left)
      .forEach((line) => { line.tax.amount += 1; });
    return { ...group, amount };
  }).sort((a, b) => b.rate - a.rate || Number(a.rate_code) - Number(b.rate_code));

  const sum = (list, key) => list.reduce((total, x) => total + x[key], 0);
  const subtotal = sum(lines, 'subtotal');
  const tax = sum(groups, 'amount');
  return { lines, groups, subtotal, discount: sum(lines, 'discount'), tax, total: subtotal + tax };
}
