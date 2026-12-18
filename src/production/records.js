// Registro de producción: reglas puras (sin acceso a la base). Ver .claude/Registros.md.
//
// Extrusión → rollos (meta en kg), Impresión → rollos (uno por cada rollo de extrusión),
// Sellado → bultos (meta en bultos; el peso queda como dato).

export const AREAS = [
  { key: 'extrusion', label: 'Extrusión', machineType: 'extrusora', piece: 'rollo', prefix: 'R' },
  { key: 'impresion', label: 'Impresión', machineType: 'impresora', piece: 'rollo', prefix: 'I' },
  { key: 'sellado', label: 'Sellado', machineType: 'selladora', piece: 'bulto', prefix: 'B' }
];
export const AREA_KEYS = AREAS.map((a) => a.key);
export const areaOf = (key) => AREAS.find((a) => a.key === key) || null;
export const areaByMachineType = (type) => AREAS.find((a) => a.machineType === type) || null;

export const PIECE_LABELS = { rollo: 'Rollo', bulto: 'Bulto' };
export const PIECE_PLURAL = { rollo: 'rollos', bulto: 'bultos' };
export const SOURCE_LABELS = { balanza: 'Balanza', teclado: 'Teclado', manual: 'Manual' };
export const MAX_WEIGHT_KG = 5000;
const EPS = 0.005;

export const round2 = (n) => Math.round(Number(n) * 100) / 100;

// Código de la pieza: R-00056-009 (prefijo del área, número de la orden, número de pieza).
export function pieceCode(process, orderNumber, sequence) {
  const area = areaOf(process);
  const num = String(Math.max(0, Math.trunc(Number(orderNumber) || 0))).padStart(5, '0');
  return `${area ? area.prefix : 'P'}-${num}-${String(sequence).padStart(3, '0')}`;
}

const num = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(String(v).replace(',', '.'));
  return Number.isFinite(n) ? n : NaN;
};

// Peso bruto, tara y neto. applyTare = casilla «Descontar tara».
export function netWeight({ gross, applyTare, tareKg }) {
  const g = num(gross);
  if (g === null || Number.isNaN(g) || g <= 0) return { error: 'Ingresa un peso bruto mayor que cero.' };
  if (g > MAX_WEIGHT_KG) return { error: `El peso no puede pasar de ${MAX_WEIGHT_KG} kg.` };
  const tare = applyTare ? round2(Number(tareKg) || 0) : 0;
  if (tare < 0) return { error: 'La tara no es válida.' };
  const net = round2(g - tare);
  if (net <= 0) return { error: 'La tara debe ser menor que el peso bruto.' };
  return { gross: round2(g), tare, net };
}

// Piezas previstas de una orden.
//   extrusión: ⌈ kg a fabricar ÷ kg por parada ⌉
//   impresión: los rollos registrados en la extrusión vinculada (o los previstos si aún no termina)
//   sellado:   ⌈ (millar × 1000) ÷ fundas por bulto ⌉
export function expectedPieces(info) {
  if (info.process === 'extrusion') {
    const goal = Number(info.kgToProduce) || 0;
    const perStop = Number(info.kgPerStop) || 0;
    return goal > 0 && perStop > 0 ? Math.ceil(goal / perStop - 1e-9) : null;
  }
  if (info.process === 'impresion') {
    const rolls = Number(info.sourceRolls) || 0;
    if (info.sourceFinished) return rolls;
    const planned = expectedPieces({ process: 'extrusion', kgToProduce: info.sourceKg, kgPerStop: info.sourceKgPerStop });
    return Math.max(rolls, planned || 0) || null;
  }
  if (info.process === 'sellado') {
    const millar = Number(info.quantity) || 0;
    const perBundle = Number(info.perBundle) || 0;
    return millar > 0 && perBundle > 0 ? Math.ceil((millar * 1000) / perBundle - 1e-9) : null;
  }
  return null;
}

// Avance de la orden con sus piezas válidas.
// Devuelve { unit, goal, done, pct, reached, pieces, expected, kg, units }.
export function orderProgress(info, records) {
  const valid = (records || []).filter((r) => r.status !== 'anulado');
  const kg = round2(valid.reduce((s, r) => s + Number(r.net_kg || 0), 0));
  const units = valid.reduce((s, r) => s + (Number(r.units) || 0), 0);
  const pieces = valid.length;
  const expected = expectedPieces(info);
  let unit; let goal; let done; let reached;
  if (info.process === 'extrusion') {
    unit = 'kg';
    goal = Number(info.kgToProduce) || 0;
    done = kg;
    reached = goal > 0 && done >= goal - EPS;
  } else if (info.process === 'impresion') {
    unit = 'rollos';
    goal = expected || 0;
    done = pieces;
    // Termina cuando la extrusión ya terminó y se imprimieron todos sus rollos.
    reached = Boolean(info.sourceFinished) && goal > 0 && done >= goal;
  } else {
    unit = 'bultos';
    goal = expected || 0;
    done = pieces;
    reached = goal > 0 && done >= goal;
  }
  const pct = goal > 0 ? round2((done / goal) * 100) : null;
  return { unit, goal, done, pct, reached, pieces, expected, kg, units };
}

// Texto corto del avance: «8/18 rollos · 448 kg».
export function progressLabel(process, progress) {
  const piece = areaOf(process)?.piece || 'rollo';
  const count = `${progress.pieces}${progress.expected ? `/${progress.expected}` : ''} ${PIECE_PLURAL[piece]}`;
  if (process === 'extrusion') return `${count} · ${fmt(progress.kg)} / ${fmt(progress.goal)} kg`;
  return `${count} · ${fmt(progress.kg)} kg`;
}

export const fmt = (n) => Number(n || 0).toLocaleString('es-EC', { minimumFractionDigits: 0, maximumFractionDigits: 2 });

// Aviso «¿Seguro?»: el neto pasa de 2 × kg por parada.
export function isHeavy(net, kgPerStop) {
  const perStop = Number(kgPerStop) || 0;
  return perStop > 0 && Number(net) > perStop * 2;
}

// Lista de la pantalla: registradas, «esperando peso» y previstas.
export function pieceSlots(records, expected) {
  const list = (records || []).map((r) => ({ kind: r.status === 'anulado' ? 'anulado' : 'registrado', record: r, sequence: r.sequence }));
  const validCount = list.filter((x) => x.kind === 'registrado').length;
  const lastSeq = list.reduce((m, x) => Math.max(m, x.sequence), 0);
  const total = Math.max(Number(expected) || 0, validCount + 1);
  const missing = total - validCount;
  for (let i = 0; i < missing; i += 1) list.push({ kind: i === 0 ? 'esperando' : 'previsto', sequence: lastSeq + i + 1 });
  return list;
}

// Formulario de tara (Configuración › Taras).
export function parseTareForm(body) {
  const area = String(body.area || '');
  if (!AREA_KEYS.includes(area)) return { error: 'Elige el área de la tara.' };
  const name = String(body.name || '').trim().slice(0, 60);
  if (!name) return { error: 'Escribe el nombre de la tara (por ejemplo «Tubo 3"»).' };
  const kg = num(body.kg);
  if (kg === null || Number.isNaN(kg) || kg < 0 || kg > 500) return { error: 'El peso de la tara debe estar entre 0 y 500 kg.' };
  const flag = (v) => (Array.isArray(v) ? v.includes('1') : v === '1' || v === 'on' || v === true);
  return { tare: { area, name, kg: round2(kg), is_default: flag(body.is_default), active: body.active === undefined ? true : flag(body.active) } };
}

// Motivo obligatorio (corregir, anular, finalizar, adicional).
export function cleanReason(value, label = 'el motivo') {
  const reason = String(value || '').trim().slice(0, 300);
  return reason ? { reason } : { error: `Escribe ${label}.` };
}

// ---------------------------------------------------------------- Código de barras (Code 128 B)

// Anchos barra/espacio de cada símbolo 0..106 (106 = parada).
export const CODE128_PATTERNS = [
  '212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213',
  '221312', '231212', '112232', '122132', '122231', '113222', '123122', '123221', '223211', '221132',
  '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112', '322211',
  '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313',
  '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331',
  '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311', '332111',
  '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214',
  '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111',
  '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211', '212141',
  '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141',
  '114131', '311141', '411131', '211412', '211214', '211232', '2331112'
];
const START_B = 104;
const STOP = 106;

// Símbolos (con inicio, dígito de control y parada) de un texto ASCII 32..126.
export function code128Symbols(text) {
  const values = [...String(text)].map((ch) => {
    const c = ch.charCodeAt(0);
    if (c < 32 || c > 126) throw new Error('Carácter no válido para el código de barras');
    return c - 32;
  });
  const checksum = values.reduce((sum, v, i) => sum + v * (i + 1), START_B) % 103;
  return [START_B, ...values, checksum, STOP];
}

// Code 128 C: dos dígitos por símbolo, la mitad de ancho que el B. Para números largos como la clave
// de acceso del SRI (49 dígitos); si la cantidad es impar, el último dígito va en el juego B.
const START_C = 105;
const CODE_B = 100;
export function code128CSymbols(digits) {
  const text = String(digits);
  if (!/^\d{2,}$/.test(text)) throw new Error('El código de barras tipo C solo admite dígitos');
  const values = text.match(/\d\d/g).map(Number);
  if (text.length % 2) values.push(CODE_B, Number(text.at(-1)) + 16);
  const checksum = values.reduce((sum, v, i) => sum + v * (i + 1), START_C) % 103;
  return [START_C, ...values, checksum, STOP];
}

// SVG del código de barras (módulos de 1 unidad, con zona blanca de 10 módulos a cada lado).
export function code128Svg(text, { height = 40, symbols = code128Symbols(text) } = {}) {
  let x = 10;
  const bars = [];
  for (const s of symbols) {
    const widths = CODE128_PATTERNS[s];
    for (let i = 0; i < widths.length; i += 1) {
      const w = Number(widths[i]);
      if (i % 2 === 0) bars.push(`<rect x="${x}" y="0" width="${w}" height="${height}"/>`);
      x += w;
    }
  }
  const total = x + 10;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${height}" preserveAspectRatio="none" role="img" aria-label="${String(text).replace(/[<>&"]/g, '')}">${bars.join('')}</svg>`;
}

// CSV con separador «;» (Excel en español) y BOM.
export function toCsv(headers, rows) {
  const cell = (v) => {
    let s = v === null || v === undefined ? '' : String(v);
    // Evita que Excel interprete el texto como fórmula.
    if (/^[=+@\t\r]/.test(s) || /^-[^\d]/.test(s)) s = `'${s}`;
    return /[";\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return '﻿' + [headers, ...rows].map((r) => r.map(cell).join(';')).join('\r\n');
}
