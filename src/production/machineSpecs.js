// Catálogo de máquinas de Producción: tipos, colores, numeración y campos de configuración por apartado.
// Solo el apartado 1 («Capacidad y dimensiones») es obligatorio; el resto es opcional.
//
// Tipos de campo:
//   range     → { min, max } numéricos (unit)
//   number    → número (unit)
//   size      → { largo, ancho } numéricos (unit)
//   text      → texto libre
//   select    → una opción de `options`
//   check     → sí / no (true o ausente)
//   checklist → varias opciones de `options` (arreglo)

export const MAX_MACHINE_NAME = 80;
export const MAX_TEXT = 120;

const RESINS_BASIC = ['PEBD (Baja densidad)', 'PEAD (Alta densidad)'];

export const MACHINE_TYPES = [
  {
    key: 'extrusora', label: 'Extrusora', plural: 'Extrusoras', prefix: 'EXT', color: '#0284c7', soft: '#e0f2fe',
    sections: [
      { title: 'Capacidad y dimensiones', fields: [
        { key: 'output', label: 'Output', kind: 'range', unit: 'kg/h' },
        { key: 'ancho_pelicula', label: 'Ancho de película', kind: 'range', unit: 'cm' },
        { key: 'espesor', label: 'Calibre / espesor', kind: 'range', unit: 'micras' }
      ] },
      { title: 'Compatibilidad de resinas', fields: [
        { key: 'resinas', label: 'Resinas', kind: 'checklist', options: [...RESINS_BASIC, 'PEBDL (Lineal)', 'Material reciclado'] }
      ] },
      { title: 'Tornillo y barril', fields: [
        { key: 'diametro_tornillo', label: 'Diámetro del tornillo', kind: 'number', unit: 'mm' },
        { key: 'relacion_ld', label: 'Relación L/D', kind: 'text', placeholder: 'Ej: 30:1' },
        { key: 'material_tratamiento', label: 'Material / tratamiento', kind: 'text', placeholder: 'Ej: Bimetálico nitrurado' }
      ] },
      { title: 'Cabezal y enfriamiento', fields: [
        { key: 'diametro_dado', label: 'Diámetro del dado', kind: 'number', unit: 'mm' },
        { key: 'cabezal', label: 'Cabezal', kind: 'select', options: ['Rotativo', 'Fijo'] },
        { key: 'anillo_aire', label: 'Anillo de aire', kind: 'text', placeholder: 'Ej: Doble labio' }
      ] },
      { title: 'Sistemas complementarios', fields: [
        { key: 'tratador_corona', label: 'Tratador corona', kind: 'check' },
        { key: 'embobinador', label: 'Embobinador (Winder)', kind: 'text', placeholder: 'Ej: Doble estación' },
        { key: 'dosificadores', label: 'Dosificadores', kind: 'number', unit: 'unid.' }
      ] },
      { title: 'Infraestructura de planta', fields: [
        { key: 'consumo_electrico', label: 'Consumo eléctrico / voltaje', kind: 'text', placeholder: 'Ej: 45 kW / 220 V' },
        { key: 'chiller', label: 'Sistema de enfriamiento (Chiller)', kind: 'check' },
        { key: 'altura_torre', label: 'Altura de torre', kind: 'number', unit: 'm' },
        { key: 'aire_comprimido', label: 'Aire comprimido', kind: 'check' }
      ] }
    ]
  },
  {
    key: 'selladora', label: 'Selladora', plural: 'Selladoras', prefix: 'SEL', color: '#d97706', soft: '#fef3c7',
    sections: [
      { title: 'Capacidad y dimensiones', fields: [
        { key: 'velocidad', label: 'Velocidad', kind: 'number', unit: 'golpes/min' },
        { key: 'ancho_max_sellado', label: 'Ancho máximo de sellado', kind: 'number', unit: 'cm' },
        { key: 'largo_funda', label: 'Largo de funda', kind: 'range', unit: 'cm' },
        { key: 'espesor', label: 'Calibre / espesor', kind: 'range', unit: 'micras' }
      ] },
      { title: 'Tipos de sellado y corte', fields: [
        { key: 'tipos_sellado', label: 'Tipos', kind: 'checklist', options: ['Sellado de fondo (Bottom seal)', 'Sellado lateral (Side seal)', 'Corte caliente / Cuchilla volante', 'Sellado tipo camiseta (T-shirt)'] }
      ] },
      { title: 'Compatibilidad de materiales', fields: [
        { key: 'materiales', label: 'Materiales', kind: 'checklist', options: [...RESINS_BASIC, 'PP (Polipropileno)', 'Material coextruido / laminado'] }
      ] },
      { title: 'Sistema de alimentación y control', fields: [
        { key: 'desbobinador', label: 'Desbobinador (Unwinder)', kind: 'check' },
        { key: 'motor', label: 'Motor', kind: 'select', options: ['Servomotor', 'Motor paso a paso'] },
        { key: 'fotocelula', label: 'Fotocélula (registro de impresión)', kind: 'check' },
        { key: 'control_pid', label: 'Control de temperatura (PID)', kind: 'check' }
      ] },
      { title: 'Sistemas complementarios y accesorios', fields: [
        { key: 'troqueladora', label: 'Troqueladora (asas / manijas)', kind: 'check' },
        { key: 'fuelleador', label: 'Fuelleador (Gusset)', kind: 'check' },
        { key: 'perforadora', label: 'Perforadora / sacabocados', kind: 'check' },
        { key: 'apilador', label: 'Apilador / mesa colectora', kind: 'check' },
        { key: 'banda', label: 'Banda transportadora', kind: 'check' }
      ] },
      { title: 'Infraestructura de planta', fields: [
        { key: 'consumo_electrico', label: 'Consumo eléctrico / voltaje', kind: 'text', placeholder: 'Ej: 15 kW / 220 V' },
        { key: 'aire_comprimido', label: 'Aire comprimido (presión y caudal)', kind: 'text', placeholder: 'Ej: 6 bar / 300 L/min' },
        { key: 'espacio', label: 'Espacio físico / dimensiones', kind: 'text', placeholder: 'Ej: 6 × 2 m' }
      ] }
    ]
  },
  {
    key: 'impresora', label: 'Impresora', plural: 'Impresoras', prefix: 'IMP', color: '#9333ea', soft: '#f3e8ff',
    sections: [
      { title: 'Capacidad y dimensiones', fields: [
        { key: 'velocidad', label: 'Velocidad de impresión', kind: 'number', unit: 'm/min' },
        { key: 'ancho_max_impresion', label: 'Ancho máximo de impresión', kind: 'number', unit: 'cm' },
        { key: 'ancho_max_material', label: 'Ancho máximo de material (bobina)', kind: 'number', unit: 'cm' },
        { key: 'repeticion', label: 'Repetición de impresión (paso)', kind: 'range', unit: 'cm' }
      ] },
      { title: 'Configuración de color y cuerpo impresor', fields: [
        { key: 'num_colores', label: 'Número de colores (tinteros / estaciones)', kind: 'number', unit: 'colores' },
        { key: 'estructura', label: 'Tipo de estructura', kind: 'select', options: ['Tambor central', 'En línea', 'Stack'] },
        { key: 'doble_cara', label: 'Impresión doble cara (tiro y retiro)', kind: 'check' }
      ] },
      { title: 'Sistema de entintado y planchas', fields: [
        { key: 'anilox', label: 'Rodillos anilox (LPI / BCM)', kind: 'text', placeholder: 'Ej: 360 LPI / 3.5 BCM' },
        { key: 'entintado', label: 'Entintado', kind: 'select', options: ['Cámara de rasqueta (Doctor blade)', 'Rodillo tomador'] },
        { key: 'tintas', label: 'Tipo de tintas', kind: 'select', options: ['Base solvente', 'Base agua', 'Ambas'] },
        { key: 'fotopolimero', label: 'Espesor de fotopolímero (clisé) y cinta doble faz', kind: 'text', placeholder: 'Ej: 1.14 mm + 0.5 mm' }
      ] },
      { title: 'Compatibilidad de materiales', fields: [
        { key: 'materiales', label: 'Materiales', kind: 'checklist', options: [...RESINS_BASIC, 'PP / BOPP (Polipropileno)'] },
        { key: 'espesor', label: 'Rango de calibre / espesor', kind: 'range', unit: 'micras' }
      ] },
      { title: 'Control, secado y sistemas complementarios', fields: [
        { key: 'secado', label: 'Sistema de secado', kind: 'select', options: ['Aire caliente', 'Resistencias', 'Gas'] },
        { key: 'control_tension', label: 'Control de tensión automático', kind: 'check' },
        { key: 'epc', label: 'Alineador de borde (EPC)', kind: 'check' },
        { key: 'camara_inspeccion', label: 'Cámara de inspección / estroboscopio', kind: 'check' },
        { key: 'tratador_corona', label: 'Tratador corona en línea', kind: 'check' },
        { key: 'bobinado', label: 'Desbobinador y embobinador', kind: 'select', options: ['Manual', 'Automático', 'Torreta'] }
      ] },
      { title: 'Infraestructura de planta', fields: [
        { key: 'consumo_electrico', label: 'Consumo eléctrico / voltaje', kind: 'text', placeholder: 'Ej: 60 kW / 440 V' },
        { key: 'aire_comprimido', label: 'Aire comprimido (presión y caudal)', kind: 'text', placeholder: 'Ej: 6 bar / 500 L/min' },
        { key: 'extraccion_gases', label: 'Extracción de gases / solventes', kind: 'check' },
        { key: 'espacio', label: 'Espacio físico / dimensiones', kind: 'text', placeholder: 'Ej: 8 × 3 m' }
      ] }
    ]
  },
  {
    key: 'troquel', label: 'Troquel', plural: 'Troqueles', prefix: 'TRO', color: '#e11d48', soft: '#ffe4e6',
    sections: [
      { title: 'Capacidad y dimensiones', fields: [
        { key: 'fuerza_corte', label: 'Fuerza de corte', kind: 'number', unit: 'ton' },
        { key: 'area_util', label: 'Área útil / mesa (largo × ancho)', kind: 'size', unit: 'cm' },
        { key: 'velocidad', label: 'Velocidad', kind: 'number', unit: 'golpes/min' },
        { key: 'carrera', label: 'Altura de apertura / carrera (stroke)', kind: 'number', unit: 'mm' }
      ] },
      { title: 'Tipo de sistema y operación', fields: [
        { key: 'accionamiento', label: 'Sistema de accionamiento', kind: 'select', options: ['Hidráulico', 'Neumático', 'Mecánico'] },
        { key: 'configuracion', label: 'Configuración', kind: 'select', options: ['De puente', 'Balancín', 'En línea', 'Rotativa'] },
        { key: 'control_profundidad', label: 'Control de profundidad de corte', kind: 'check' }
      ] },
      { title: 'Compatibilidad de materiales y espesores', fields: [
        { key: 'altura_paca', label: 'Altura máxima de paca / bloque de fundas', kind: 'number', unit: 'mm' },
        { key: 'plasticos', label: 'Tipos de plástico', kind: 'checklist', options: ['PEAD', 'PEBD', 'PP'] },
        { key: 'troqueles', label: 'Compatibilidad con troqueles', kind: 'checklist', options: ['Acero fleje', 'Forjados'] }
      ] },
      { title: 'Seguridad y control', fields: [
        { key: 'bimanual', label: 'Accionamiento bimanual (dos manos)', kind: 'check' },
        { key: 'cortinas_luz', label: 'Cortinas de luz / sensores de seguridad', kind: 'check' },
        { key: 'temporizador', label: 'Temporizador y regulador de presión', kind: 'check' },
        { key: 'contador_golpes', label: 'Contador de golpes', kind: 'check' }
      ] },
      { title: 'Sistemas complementarios y accesorios', fields: [
        { key: 'mesa_alimentacion', label: 'Mesa de alimentación', kind: 'select', options: ['Manual', 'Deslizante', 'Automática'] },
        { key: 'base_corte', label: 'Tabla / base de corte', kind: 'select', options: ['Polipropileno', 'Nylon'] },
        { key: 'sujecion', label: 'Sistema de sujeción de troquel', kind: 'text', placeholder: 'Ej: Magnético' },
        { key: 'extractor_retal', label: 'Extractor / soplador de retal', kind: 'check' }
      ] },
      { title: 'Infraestructura de planta', fields: [
        { key: 'consumo_electrico', label: 'Consumo eléctrico / voltaje', kind: 'text', placeholder: 'Ej: 7.5 kW / 220 V' },
        { key: 'tanque_hidraulico', label: 'Capacidad del tanque hidráulico', kind: 'number', unit: 'litros' },
        { key: 'enfriamiento_aceite', label: 'Enfriamiento de aceite (intercambiador)', kind: 'check' },
        { key: 'aire_comprimido', label: 'Aire comprimido', kind: 'check' },
        { key: 'espacio_peso', label: 'Espacio físico / peso de la máquina', kind: 'text', placeholder: 'Ej: 2 × 1.5 m / 3 t' }
      ] }
    ]
  },
  {
    key: 'sliter', label: 'Sliter', plural: 'Sliter', prefix: 'SLI', color: '#059669', soft: '#d1fae5',
    sections: [
      { title: 'Capacidad y dimensiones', fields: [
        { key: 'velocidad', label: 'Velocidad máxima de trabajo', kind: 'number', unit: 'm/min' },
        { key: 'ancho_max_madre', label: 'Ancho máximo de bobina madre', kind: 'number', unit: 'cm' },
        { key: 'ancho_corte', label: 'Ancho de corte (bobinas hijas)', kind: 'range', unit: 'cm' },
        { key: 'diametro_desbobinado', label: 'Diámetro máximo de desbobinado', kind: 'number', unit: 'mm' },
        { key: 'diametro_rebobinado', label: 'Diámetro máximo de rebobinado', kind: 'number', unit: 'mm' },
        { key: 'peso_max_bobina', label: 'Peso máximo de bobina', kind: 'number', unit: 'kg' }
      ] },
      { title: 'Sistema de corte', fields: [
        { key: 'cuchillas', label: 'Tipo de cuchillas', kind: 'select', options: ['Navaja', 'Circular / tijera', 'Térmico'] },
        { key: 'cortes_max', label: 'Cantidad máxima de cortes simultáneos', kind: 'number', unit: 'cortes' },
        { key: 'posicionamiento', label: 'Posicionamiento de cuchillas', kind: 'select', options: ['Manual', 'Semiautomático', 'Láser'] },
        { key: 'precision', label: 'Precisión / tolerancia de corte', kind: 'number', unit: '± mm' }
      ] },
      { title: 'Sistema de desbobinado y rebobinado', fields: [
        { key: 'desbobinador', label: 'Tipo de desbobinador', kind: 'select', options: ['Con eje', 'Sin eje (Shaftless)', 'Hidráulico'] },
        { key: 'rebobinado', label: 'Tipo de rebobinado', kind: 'select', options: ['Dúplex', 'Torreta', 'Superficie', 'Centro'] },
        { key: 'ejes_expansivos', label: 'Ejes expansivos neumáticos (diámetros)', kind: 'text', placeholder: 'Ej: 3", 6"' },
        { key: 'embobinado', label: 'Tipo de embobinado', kind: 'select', options: ['Alineado', 'Traslapado'] }
      ] },
      { title: 'Compatibilidad de materiales', fields: [
        { key: 'materiales', label: 'Materiales', kind: 'checklist', options: [...RESINS_BASIC, 'PP / BOPP / CPP (Polipropileno)', 'Laminados / multicapa'] },
        { key: 'espesor', label: 'Rango de calibre / espesor', kind: 'range', unit: 'micras' }
      ] },
      { title: 'Control y sistemas complementarios', fields: [
        { key: 'control_tension', label: 'Control de tensión automático', kind: 'select', options: ['Celdas de carga', 'Frenos neumáticos', 'Servomotores'] },
        { key: 'epc', label: 'Alineador de borde / línea (EPC / LPC)', kind: 'check' },
        { key: 'rodillo_pisador', label: 'Rodillo pisador (Lay-on roller)', kind: 'check' },
        { key: 'extractor_refile', label: 'Extractor / bobinador de refile', kind: 'check' },
        { key: 'contador_metros', label: 'Contador de metros automático', kind: 'check' }
      ] },
      { title: 'Infraestructura de planta', fields: [
        { key: 'consumo_electrico', label: 'Consumo eléctrico / voltaje', kind: 'text', placeholder: 'Ej: 20 kW / 220 V' },
        { key: 'aire_comprimido', label: 'Aire comprimido (presión y caudal)', kind: 'text', placeholder: 'Ej: 6 bar para ejes y frenos' },
        { key: 'espacio_peso', label: 'Espacio físico / dimensiones y peso', kind: 'text', placeholder: 'Ej: 4 × 2 m / 2.5 t' }
      ] }
    ]
  }
];

export const MACHINE_TYPE_KEYS = MACHINE_TYPES.map((t) => t.key);

export function machineType(key) {
  return MACHINE_TYPES.find((t) => t.key === key) || null;
}

// EXT-01, SEL-12…
export function machineCode(typeKey, number) {
  const type = machineType(typeKey);
  return `${type ? type.prefix : 'MAQ'}-${String(number).padStart(2, '0')}`;
}

function toNumber(value) {
  if (value === undefined || value === null || String(value).trim() === '') return null;
  const n = Number(String(value).replace(',', '.'));
  return Number.isFinite(n) ? n : NaN;
}

function cleanText(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT);
}

// Valida lo recibido del formulario. Devuelve { machine: { type, name, specs } } o { error }.
// `body` = { type, name, specs: { campo: valor } }.
export function parseMachineForm(body) {
  const type = machineType(body?.type);
  if (!type) return { error: 'Selecciona el tipo de máquina' };
  const name = cleanText(body.name).slice(0, MAX_MACHINE_NAME);
  const raw = body.specs && typeof body.specs === 'object' ? body.specs : {};
  const specs = {};

  for (const [index, section] of type.sections.entries()) {
    const required = index === 0;
    for (const field of section.fields) {
      const value = raw[field.key];
      const missing = () => ({ error: `Completa «${field.label}» (${section.title})` });
      const invalid = (msg) => ({ error: `«${field.label}»: ${msg}` });

      if (field.kind === 'range') {
        const min = toNumber(value?.min);
        const max = toNumber(value?.max);
        if (Number.isNaN(min) || Number.isNaN(max) || (min !== null && min < 0) || (max !== null && max < 0)) return invalid('ingresa números válidos');
        if (min === null && max === null) { if (required) return missing(); continue; }
        if (required && (min === null || max === null)) return invalid('ingresa el mínimo y el máximo');
        if (min !== null && max !== null && min > max) return invalid('el mínimo no puede ser mayor que el máximo');
        specs[field.key] = { min, max };
      } else if (field.kind === 'size') {
        const largo = toNumber(value?.largo);
        const ancho = toNumber(value?.ancho);
        if (Number.isNaN(largo) || Number.isNaN(ancho) || (largo !== null && largo < 0) || (ancho !== null && ancho < 0)) return invalid('ingresa números válidos');
        if (largo === null && ancho === null) { if (required) return missing(); continue; }
        if (required && (largo === null || ancho === null)) return invalid('ingresa el largo y el ancho');
        specs[field.key] = { largo, ancho };
      } else if (field.kind === 'number') {
        const n = toNumber(value);
        if (Number.isNaN(n) || (n !== null && n < 0)) return invalid('ingresa un número válido');
        if (n === null) { if (required) return missing(); continue; }
        specs[field.key] = n;
      } else if (field.kind === 'text') {
        const text = cleanText(value);
        if (!text) { if (required) return missing(); continue; }
        specs[field.key] = text;
      } else if (field.kind === 'select') {
        const option = cleanText(value);
        if (!option) { if (required) return missing(); continue; }
        if (!field.options.includes(option)) return invalid('opción no válida');
        specs[field.key] = option;
      } else if (field.kind === 'check') {
        if (value === true || value === 'true' || value === '1' || value === 'on') specs[field.key] = true;
        else if (required) return missing();
      } else if (field.kind === 'checklist') {
        const list = (Array.isArray(value) ? value : value ? [value] : []).map(cleanText);
        const chosen = field.options.filter((option) => list.includes(option));
        if (chosen.length === 0) { if (required) return missing(); continue; }
        specs[field.key] = chosen;
      }
    }
  }
  return { machine: { type: type.key, name, specs } };
}

function fmt(n) {
  return Number(n).toLocaleString('es-EC', { maximumFractionDigits: 3 });
}

// Texto de un valor guardado («20 – 80 kg/h», «Sí», «PEBD, PEAD»…). null si no tiene valor.
export function formatSpecValue(field, value) {
  if (value === undefined || value === null || value === '') return null;
  const unit = field.unit ? ` ${field.unit}` : '';
  switch (field.kind) {
    case 'range': {
      const { min, max } = value;
      if (min != null && max != null) return min === max ? `${fmt(min)}${unit}` : `${fmt(min)} – ${fmt(max)}${unit}`;
      if (min != null) return `desde ${fmt(min)}${unit}`;
      if (max != null) return `hasta ${fmt(max)}${unit}`;
      return null;
    }
    case 'size': {
      const { largo, ancho } = value;
      if (largo == null && ancho == null) return null;
      return `${largo != null ? fmt(largo) : '—'} × ${ancho != null ? fmt(ancho) : '—'}${unit}`;
    }
    case 'number': return `${fmt(value)}${unit}`;
    case 'check': return value ? 'Sí' : null;
    case 'checklist': return Array.isArray(value) && value.length ? value.join(', ') : null;
    default: return String(value);
  }
}

// Detalle del apartado 1 para la etiqueta: [{ label, value }].
export function capacitySummary(typeKey, specs) {
  const type = machineType(typeKey);
  if (!type) return [];
  return type.sections[0].fields.map((field) => ({ label: field.label, value: formatSpecValue(field, specs?.[field.key]) || '—' }));
}

// Todos los apartados con sus valores (solo los que tienen dato): [{ title, items: [{ label, value }] }].
export function specSections(typeKey, specs) {
  const type = machineType(typeKey);
  if (!type) return [];
  return type.sections.map((section) => ({
    title: section.title,
    items: section.fields
      .map((field) => ({ label: field.label, value: formatSpecValue(field, specs?.[field.key]) }))
      .filter((item) => item.value !== null)
  }));
}
