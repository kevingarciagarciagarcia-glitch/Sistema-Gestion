// Identificación del comprador: cédula, RUC, pasaporte y consumidor final. Sin acceso a la base.
import { FINAL_CONSUMER } from './catalogs.js';

const provinceOk = (id) => {
  const province = Number(id.slice(0, 2));
  return (province >= 1 && province <= 24) || province === 30;
};

// Módulo 10: coeficientes 2,1,2,1… y se resta 9 si el producto pasa de 9.
export function isValidCedula(value) {
  const id = String(value || '');
  if (!/^\d{10}$/.test(id) || !provinceOk(id) || Number(id[2]) > 5) return false;
  let sum = 0;
  for (let i = 0; i < 9; i += 1) {
    const n = Number(id[i]) * (i % 2 === 0 ? 2 : 1);
    sum += n > 9 ? n - 9 : n;
  }
  return (10 - (sum % 10)) % 10 === Number(id[9]);
}

function weighted(id, weights, checkIndex) {
  const rest = weights.reduce((total, w, i) => total + Number(id[i]) * w, 0) % 11;
  return (rest === 0 ? 0 : 11 - rest) === Number(id[checkIndex]);
}

const isRucFormat = (value) => /^\d{10}001$/.test(value) && provinceOk(value);

// Dígito verificador del RUC. Hay RUC válidos que no lo cumplen (sociedades recientes y extranjeros
// sin cédula), por eso quien llama lo trata como advertencia y no como error.
export function rucChecksumOk(value) {
  const ruc = String(value || '');
  const third = Number(ruc[2]);
  if (third < 6) return isValidCedula(ruc.slice(0, 10));
  if (third === 6) return weighted(ruc, [3, 2, 7, 6, 5, 4, 3, 2], 8);
  if (third === 9) return weighted(ruc, [4, 3, 2, 7, 6, 5, 4, 3, 2], 9);
  return false;
}

// Datos del comprador a partir de la ficha de la persona.
export function buyerFromPerson(person) {
  const clean = (v) => String(v || '').replace(/[\s-]/g, '');
  const ruc = clean(person?.ruc);
  const cedula = clean(person?.cedula);
  const passport = clean(person?.passport);
  if (ruc) return { type: '04', id: ruc };
  // Una persona natural con RUC lo guarda en el campo de cédula: se reconoce por sus 13 dígitos.
  if (cedula) return { type: cedula.length === 13 ? '04' : '05', id: cedula };
  if (passport) return { type: '06', id: passport };
  return { type: FINAL_CONSUMER.type, id: FINAL_CONSUMER.id };
}

// Devuelve {} si está bien, { error } si no se puede emitir o { warning } si el SRI lo aceptaría con advertencia.
export function checkBuyerId(type, value) {
  const id = String(value || '').trim();
  switch (type) {
    case '04':
      if (!/^\d{13}$/.test(id)) return { error: 'El RUC del cliente debe tener 13 dígitos.' };
      if (!isRucFormat(id)) return { error: `El RUC ${id} no es válido: revisa los dos primeros dígitos y que termine en 001.` };
      return rucChecksumOk(id) ? {} : { warning: `El RUC ${id} no cumple el dígito verificador. Confírmalo en la consulta de RUC del SRI.` };
    case '05':
      return isValidCedula(id) ? {} : { error: `La cédula ${id || '(vacía)'} no es válida.` };
    case '06':
    case '08':
      return /^[0-9A-Za-z-]{3,20}$/.test(id) ? {} : { error: 'El pasaporte o identificación del exterior debe tener entre 3 y 20 letras o números.' };
    case '07':
      return id === FINAL_CONSUMER.id ? {} : { error: 'El consumidor final se identifica con 13 nueves.' };
    default:
      return { error: 'Elige el tipo de identificación del cliente.' };
  }
}
