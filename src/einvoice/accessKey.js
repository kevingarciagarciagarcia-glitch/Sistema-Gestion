// Clave de acceso de 49 dígitos (ficha técnica, Tabla 1). Sin acceso a la base.

// Dígito verificador: módulo 11 con factores 2 a 7 de derecha a izquierda.
export function mod11(digits) {
  let factor = 2;
  let sum = 0;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    sum += Number(digits[i]) * factor;
    factor = factor === 7 ? 2 : factor + 1;
  }
  const check = 11 - (sum % 11);
  if (check === 11) return 0;
  return check === 10 ? 1 : check;
}

const pad = (value, length) => String(value ?? '').padStart(length, '0');

// date: 'YYYY-MM-DD' (hora de Ecuador). numericCode: 8 dígitos al azar que se guardan con la factura.
export function buildAccessKey({ date, docType = '01', ruc, environment, establishment, point, sequential, numericCode, emissionType = '1' }) {
  const [y, m, d] = String(date).split('-');
  const parts = [`${d}${m}${y}`, docType, ruc, environment, establishment, point, pad(sequential, 9), pad(numericCode, 8), emissionType].map(String);
  const lengths = [8, 2, 13, 1, 3, 3, 9, 8, 1];
  if (parts.some((part, i) => part.length !== lengths[i] || !/^\d+$/.test(part))) {
    throw new Error('Clave de acceso: datos incompletos o no numéricos.');
  }
  const base = parts.join('');
  return base + mod11(base);
}

// 001-001-000000123
export const formatNumber = (establishment, point, sequential) => `${establishment}-${point}-${pad(sequential, 9)}`;
