// Bultos de un despacho de Logística: cada bulto de un ítem lleva sus unidades y su peso de salida (kg).
// La cantidad despachada del ítem sale de los bultos: unidades / 1000 (por millar) o, si el ítem se vende en kg, suma de pesos.

const round = (n, decimals = 2) => {
  const f = 10 ** decimals;
  return Math.round((Number(n) || 0) * f) / f;
};

// El ítem se vende por peso (Kg, Kilo, Kilogramos…).
export function isKgUnit(unitName) {
  return /^\s*k(g|ilo)/i.test(String(unitName || ''));
}

const blank = (value) => value === undefined || value === null || String(value).trim() === '';
const toNumber = (value) => Number(String(value).trim().replace(',', '.'));

// raw: filas del formulario [{ units, weight }]. Se ignoran las filas vacías.
// Devuelve { bundles: [{ units, weight }], quantity, error }.
export function parseBundles(raw, { kgUnit = false, label = 'el ítem' } = {}) {
  const rows = (Array.isArray(raw) ? raw : Object.values(raw || {}))
    .filter((row) => row && !(blank(row.units) && blank(row.weight)));
  const bundles = [];
  for (const [index, row] of rows.entries()) {
    const n = index + 1;
    if (blank(row.weight)) return { error: `Falta el peso del bulto ${n} de ${label}.` };
    const weight = toNumber(row.weight);
    if (!Number.isFinite(weight) || weight <= 0 || weight > 100000) return { error: `El peso del bulto ${n} de ${label} debe ser mayor que 0 kg.` };
    let units = null;
    if (!blank(row.units)) {
      units = toNumber(row.units);
      if (!Number.isFinite(units) || units < 0) return { error: `Las unidades del bulto ${n} de ${label} no son válidas.` };
    }
    bundles.push({ units, weight: round(weight, 3) });
  }
  return { bundles, quantity: bundlesQuantity(bundles, kgUnit), error: null };
}

// Cantidad que despachan los bultos: suma de unidades / 1000 (la cantidad se despacha por millar)
// o, si el ítem se vende en kg, suma de pesos. 0 si no se puede saber (sin unidades ni kg).
export function bundlesQuantity(bundles, kgUnit = false) {
  if (!bundles.length) return 0;
  return kgUnit
    ? round(bundles.reduce((sum, b) => sum + b.weight, 0), 3)
    : round(bundles.reduce((sum, b) => sum + (b.units || 0), 0) / 1000, 3);
}

// Resumen para mostrar: «3 bultos · 1250 u · 30.95 kg».
export function bundleSummary(bundles) {
  const count = bundles.length;
  if (!count) return '';
  const units = bundles.reduce((sum, b) => sum + (Number(b.units) || 0), 0);
  const kg = bundles.reduce((sum, b) => sum + (Number(b.weight) || 0), 0);
  return [`${count} ${count === 1 ? 'bulto' : 'bultos'}`, units ? `${round(units, 3)} u` : '', `${round(kg, 2)} kg`].filter(Boolean).join(' · ');
}
