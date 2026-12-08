// Artes de impresión: listas fijas y validación del formulario (sin acceso a la base).

export const ART_SIDES = ['Anverso', 'Reverso', 'Anverso y Reverso'];
export const ART_MACHINES = ['1-2 colores', '1-4 colores', '1-6 colores', '1-8 colores', '1-10 colores', '1-12 colores'];
export const MAX_ART_COLORS = 12;
export const MAX_DESIGN_BYTES = 15 * 1024 * 1024;
const MAX_TEXT = 120;

const text = (value) => String(value ?? '').trim();
const optional = (value) => text(value) || null;

// Colores que admite una máquina: «1-8 colores» → 8.
export function machineMaxColors(machine) {
  const match = /^1-(\d+) colores$/.exec(machine || '');
  return match ? Number(match[1]) : 0;
}

export function isPdf(file) {
  return Boolean(file?.buffer && file.buffer.length > 4 && file.buffer.subarray(0, 5).toString('latin1') === '%PDF-');
}

// `options.clientIds`: clientes válidos. `options.paletteNames`: colores de la paleta.
// `options.design`: archivo subido (multer) o null. `options.hasDesign`: el arte ya tiene un PDF.
export function parseArtForm(body, { clientIds = [], paletteNames = [], design = null, hasDesign = false } = {}) {
  const art = {
    received_date: text(body.received_date),
    reference: text(body.reference),
    measure: optional(body.measure),
    printed_area: optional(body.printed_area),
    sealing: optional(body.sealing),
    barcode: optional(body.barcode),
    sides_to_print: text(body.sides_to_print),
    roller: optional(body.roller),
    clises: optional(body.clises),
    machine: text(body.machine),
    plate: optional(body.plate),
    client_id: Number(body.client_id)
  };

  if (!/^\d{4}-\d{2}-\d{2}$/.test(art.received_date) || Number.isNaN(Date.parse(art.received_date))) {
    return { error: 'Indica la fecha de recepción del arte' };
  }
  if (!art.reference) return { error: 'La referencia es obligatoria' };
  for (const [key, label] of [['reference', 'La referencia'], ['measure', 'La medida'], ['printed_area', 'El área de impresión'],
    ['sealing', 'El sellado'], ['barcode', 'El código de barras'], ['roller', 'El rodillo'], ['clises', 'Los clises'], ['plate', 'La plancha']]) {
    if (art[key] && art[key].length > MAX_TEXT) return { error: `${label} admite hasta ${MAX_TEXT} caracteres` };
  }
  if (!clientIds.includes(art.client_id)) return { error: 'Selecciona el cliente' };
  if (!ART_SIDES.includes(art.sides_to_print)) return { error: `Selecciona los lados a imprimir: ${ART_SIDES.join(', ')}` };
  if (!ART_MACHINES.includes(art.machine)) return { error: 'Selecciona la máquina' };

  const maxColors = machineMaxColors(art.machine);
  const count = Number(body.color_count);
  if (!Number.isInteger(count) || count < 1 || count > MAX_ART_COLORS) {
    return { error: `Referencia de colores: la cantidad de colores debe estar entre 1 y ${MAX_ART_COLORS}` };
  }
  if (count > maxColors) {
    return { error: `Referencia de colores: la máquina ${art.machine} imprime hasta ${maxColors} colores y el arte tiene ${count}` };
  }

  const raw = body.colors && typeof body.colors === 'object' ? Object.values(body.colors) : [];
  if (raw.length < count) return { error: 'Referencia de colores: completa cada color' };
  const palette = new Map(paletteNames.map((name) => [name.toLowerCase(), name]));
  const colors = [];
  for (let i = 0; i < count; i += 1) {
    const code = optional(raw[i]?.code);
    const chosen = text(raw[i]?.name);
    const name = chosen ? palette.get(chosen.toLowerCase()) : null;
    if (chosen && !name) return { error: `Color ${i + 1}: «${chosen}» no está en la paleta de colores` };
    if (!code && !name) return { error: `Color ${i + 1}: ingresa el código del color o elígelo en la paleta` };
    if (code && code.length > 40) return { error: `Color ${i + 1}: el código admite hasta 40 caracteres` };
    colors.push({ code, name });
  }

  if (design) {
    if (!isPdf(design)) return { error: 'El diseño debe ser un archivo PDF' };
    if (design.size > MAX_DESIGN_BYTES) return { error: 'El PDF del diseño supera el máximo de 15 MB' };
  } else if (!hasDesign) {
    return { error: 'Adjunta el PDF del diseño' };
  }

  return { art, colors };
}
