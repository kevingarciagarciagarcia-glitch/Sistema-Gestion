// Siglas de las unidades de medida (Kilogramo → kg). Las unidades nuevas las piden al crearse;
// a las que ya existían se les asignan con suggestAbbreviation al iniciar la base.

export const ABBREVIATION_MAX = 10;

const KNOWN = {
  unidad: 'u', unidades: 'u', und: 'u', pieza: 'pza', piezas: 'pza',
  caja: 'cj', cajas: 'cj', millar: 'mil', millares: 'mil', ciento: 'cto', docena: 'doc', docenas: 'doc',
  par: 'par', pares: 'par', juego: 'jgo', juegos: 'jgo', kit: 'kit',
  kilogramo: 'kg', kilogramos: 'kg', kilo: 'kg', kilos: 'kg', kg: 'kg', gramo: 'g', gramos: 'g', g: 'g',
  miligramo: 'mg', miligramos: 'mg', libra: 'lb', libras: 'lb', onza: 'oz', onzas: 'oz',
  tonelada: 't', toneladas: 't', quintal: 'qq', quintales: 'qq', arroba: '@',
  litro: 'L', litros: 'L', mililitro: 'mL', mililitros: 'mL', galon: 'gal', galones: 'gal', caneca: 'cnc',
  metro: 'm', metros: 'm', centimetro: 'cm', centimetros: 'cm', milimetro: 'mm', milimetros: 'mm',
  pulgada: 'in', pulgadas: 'in', pie: 'ft', pies: 'ft', yarda: 'yd', yardas: 'yd', micra: 'µm', micras: 'µm',
  'metro cuadrado': 'm²', 'metros cuadrados': 'm²', 'metro cubico': 'm³', 'metros cubicos': 'm³',
  rollo: 'rll', rollos: 'rll', bobina: 'bob', bobinas: 'bob', bulto: 'bto', bultos: 'bto',
  paquete: 'paq', paquetes: 'paq', saco: 'sc', sacos: 'sc', funda: 'fda', fundas: 'fda',
  lamina: 'lam', laminas: 'lam', plancha: 'plch', planchas: 'plch', resma: 'rsm', resmas: 'rsm',
  pliego: 'plg', pliegos: 'plg', hoja: 'hj', hojas: 'hj', tambor: 'tbr', tambores: 'tbr',
  galonera: 'glr', balde: 'bld', baldes: 'bld', frasco: 'fco', botella: 'bot', botellas: 'bot',
  pallet: 'plt', pallets: 'plt', palet: 'plt', hora: 'h', horas: 'h', servicio: 'serv'
};

const plain = (v) => String(v ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();

// Siglas sugeridas para un nombre: las conocidas o, si no, las primeras letras de cada palabra.
export function suggestAbbreviation(name) {
  const key = plain(name);
  if (!key) return '';
  if (KNOWN[key]) return KNOWN[key];
  const words = key.split(' ').filter((w) => !['de', 'del', 'la', 'el', 'por', 'x'].includes(w));
  if (words.length > 1) return words.map((w) => w[0]).join('').slice(0, ABBREVIATION_MAX);
  return key.replace(/[^a-z0-9]/g, '').slice(0, 3) || key.slice(0, 3);
}

// Valida las siglas que escribe el usuario: obligatorias, cortas y sin espacios.
export function parseAbbreviation(value) {
  const text = String(value ?? '').trim();
  if (!text) return { error: 'Las siglas son obligatorias.' };
  if (text.length > ABBREVIATION_MAX) return { error: `Las siglas pueden tener hasta ${ABBREVIATION_MAX} caracteres.` };
  if (/\s/.test(text)) return { error: 'Las siglas no pueden llevar espacios.' };
  return { value: text };
}

// Para no repetir siglas al completar las unidades existentes: kg, kg2, kg3…
export function uniqueAbbreviation(base, taken) {
  const used = new Set([...taken].map((t) => String(t).toLowerCase()));
  if (!used.has(base.toLowerCase())) return base;
  for (let i = 2; ; i += 1) {
    const candidate = `${base}${i}`;
    if (!used.has(candidate.toLowerCase())) return candidate;
  }
}
