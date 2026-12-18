// Reglas del plan de cuentas, sin base de datos: se prueban con node --test.
//
// Una cuenta tiene: code, name, parent_id, level, nature, type, is_movement, is_system, active.
// «usage» es lo que la ata a documentos: { entries } líneas de asiento y { links } enlaces a
// configuraciones (por ejemplo, la cuenta de inventario de una categoría). Hoy siempre es 0;
// el libro diario (tarea 2) y el costo en inventario (tarea 3) lo llenarán.

export const NATURES = ['deudora', 'acreedora'];
export const NATURE_LABELS = { deudora: 'Deudora', acreedora: 'Acreedora' };

export const TYPES = ['activo', 'pasivo', 'patrimonio', 'ingreso', 'costo', 'gasto'];
export const TYPE_LABELS = {
  activo: 'Activo', pasivo: 'Pasivo', patrimonio: 'Patrimonio', ingreso: 'Ingreso', costo: 'Costo', gasto: 'Gasto'
};

export const NAME_MAX = 150;

const opposite = (nature) => (nature === 'deudora' ? 'acreedora' : 'deudora');

// Tipo de cuenta según su código Supercias: 1 activo, 2 pasivo, 3 patrimonio, 4 ingreso,
// 51 costo de ventas y producción, el resto del 5 gasto.
export function typeForCode(code) {
  const c = String(code);
  if (c.startsWith('1')) return 'activo';
  if (c.startsWith('2')) return 'pasivo';
  if (c.startsWith('3')) return 'patrimonio';
  if (c.startsWith('4')) return 'ingreso';
  if (c.startsWith('51')) return 'costo';
  return 'gasto';
}

// Saldo normal: activos, costos y gastos deudores; pasivo, patrimonio e ingresos acreedores.
// Las cuentas que el catálogo marca con «(-)» (depreciaciones, deterioros, descuentos en
// ventas, inventario final en el costo) tienen la naturaleza contraria a su grupo.
export function natureFor(code, name = '') {
  const group = String(code)[0];
  const base = group === '1' || group === '5' ? 'deudora' : 'acreedora';
  return /^\s*\(-\)/.test(String(name)) ? opposite(base) : base;
}

// Arma las filas del plan predeterminado a partir del catálogo [[código, nombre], …]:
// la madre de cada cuenta es el código más largo del catálogo que es prefijo del suyo.
// Devuelve las cuentas ordenadas de modo que cada madre va antes que sus hijas.
export function buildChart(entries) {
  const byCode = new Map(entries.map(([code, name]) => [String(code), String(name)]));
  const parentOf = (code) => {
    for (let len = code.length - 1; len > 0; len -= 1) {
      const prefix = code.slice(0, len);
      if (byCode.has(prefix)) return prefix;
    }
    return null;
  };
  const rows = [...byCode.entries()].map(([code, name]) => ({
    code, name, parentCode: parentOf(code), nature: natureFor(code, name), type: typeForCode(code)
  }));
  const withChildren = new Set(rows.map((r) => r.parentCode).filter(Boolean));
  const levelOf = new Map();
  const level = (row) => {
    if (!levelOf.has(row.code)) {
      levelOf.set(row.code, row.parentCode ? level(rows.find((r) => r.code === row.parentCode)) + 1 : 1);
    }
    return levelOf.get(row.code);
  };
  return rows
    .map((row) => ({ ...row, level: level(row), is_movement: withChildren.has(row.code) ? 0 : 1 }))
    .sort((a, b) => a.level - b.level || compareCodes(a.code, b.code));
}

// Orden del árbol: por código como texto (1, 101, 10101, 1010101, 102…).
export function compareCodes(a, b) {
  return String(a).localeCompare(String(b), 'en');
}

// Código de una nueva subcuenta: el de la madre con el siguiente número libre.
// Se agregan dos dígitos (1010301 → 101030101, 101030102…); si la madre ya tiene hijas
// con otro largo (el grupo 4 tiene 41 y 43), se sigue ese largo (→ 44).
// Devuelve { code } o { error } si ya no quedan números.
export function nextChildCode(parentCode, childCodes = []) {
  const parent = String(parentCode);
  const own = childCodes.map(String).filter((c) => c.startsWith(parent) && c.length > parent.length);
  const width = own.length ? own[0].length - parent.length : 2;
  const used = new Set(own.filter((c) => c.length - parent.length === width).map((c) => Number(c.slice(parent.length))));
  const max = 10 ** width - 1;
  const highest = used.size ? Math.max(...used) : 0;
  let next = highest + 1;
  // Si se llegó al final, se usa el primer número libre que quede.
  if (next > max) {
    next = 1;
    while (next <= max && used.has(next)) next += 1;
  }
  if (next > max) return { error: `La cuenta ${parent} ya no tiene números libres para más subcuentas.` };
  return { code: parent + String(next).padStart(width, '0') };
}

const usageCount = (usage = {}) => (Number(usage.entries) || 0) + (Number(usage.links) || 0);

// Texto del motivo cuando una cuenta ya está atada a asientos o configuraciones.
export function usageReason(usage = {}) {
  const parts = [];
  const entries = Number(usage.entries) || 0;
  const links = Number(usage.links) || 0;
  if (entries) parts.push(`${entries} ${entries === 1 ? 'línea de asiento' : 'líneas de asiento'}`);
  if (links) parts.push(`${links} ${links === 1 ? 'configuración enlazada' : 'configuraciones enlazadas'}`);
  return parts.join(' y ');
}

// ¿Se le puede agregar una subcuenta? Solo si está activa y no tiene movimientos ni enlaces.
export function canAddChild(account, usage = {}) {
  if (!account) return { ok: false, reason: 'La cuenta no existe.' };
  if (!account.active) return { ok: false, reason: 'La cuenta está desactivada. Actívala antes de agregarle subcuentas.' };
  if (usageCount(usage) > 0) {
    return {
      ok: false,
      reason: `La cuenta ya tiene movimientos (${usageReason(usage)}). Sus saldos quedarían repartidos entre la madre y las hijas, así que no admite subcuentas.`,
      count: usageCount(usage)
    };
  }
  return { ok: true };
}

// Qué se puede editar: el nombre siempre; naturaleza y tipo solo sin movimientos.
// El código nunca.
export function editableFields(account, usage = {}) {
  const locked = usageCount(usage) > 0;
  return {
    name: true,
    nature: !locked,
    type: !locked,
    reason: locked ? `Tiene movimientos (${usageReason(usage)}): solo se puede cambiar el nombre.` : null
  };
}

// ¿Se puede borrar? Solo las creadas por el usuario, sin hijas y sin movimientos.
// Las demás se desactivan.
export function canDelete(account, { childCount = 0, usage = {} } = {}) {
  if (!account) return { ok: false, reason: 'La cuenta no existe.' };
  if (account.is_system) return { ok: false, reason: 'Es una cuenta del plan de la Superintendencia: no se borra, se desactiva.' };
  if (childCount > 0) return { ok: false, reason: 'Tiene subcuentas: borra o desactiva primero sus subcuentas.' };
  if (usageCount(usage) > 0) return { ok: false, reason: `Tiene movimientos (${usageReason(usage)}): desactívala en lugar de borrarla.` };
  return { ok: true };
}

// Datos de una subcuenta nueva: hereda naturaleza y tipo de la madre salvo que se elijan
// otros (cuentas de contrapartida, como una depreciación acumulada).
// Devuelve { account } o { error }.
export function parseChildForm(body, parent) {
  const name = String(body?.name ?? '').trim().replace(/\s+/g, ' ');
  if (!name) return { error: 'Escribe el nombre de la subcuenta.' };
  if (name.length > NAME_MAX) return { error: `El nombre admite hasta ${NAME_MAX} caracteres.` };
  const nature = body?.nature ? String(body.nature) : parent.nature;
  const type = body?.type ? String(body.type) : parent.type;
  if (!NATURES.includes(nature)) return { error: 'Elige una naturaleza válida.' };
  if (!TYPES.includes(type)) return { error: 'Elige un tipo de cuenta válido.' };
  return { account: { name, nature, type } };
}

// Cambios de una cuenta existente, respetando lo que no se puede editar.
// Devuelve { changes } o { error }.
export function parseEditForm(body, account, usage = {}) {
  const allowed = editableFields(account, usage);
  const name = String(body?.name ?? '').trim().replace(/\s+/g, ' ');
  if (!name) return { error: 'El nombre de la cuenta es obligatorio.' };
  if (name.length > NAME_MAX) return { error: `El nombre admite hasta ${NAME_MAX} caracteres.` };
  const changes = { name };
  const nature = body?.nature ? String(body.nature) : account.nature;
  const type = body?.type ? String(body.type) : account.type;
  if (nature !== account.nature) {
    if (!allowed.nature) return { error: allowed.reason };
    if (!NATURES.includes(nature)) return { error: 'Elige una naturaleza válida.' };
    changes.nature = nature;
  }
  if (type !== account.type) {
    if (!allowed.type) return { error: allowed.reason };
    if (!TYPES.includes(type)) return { error: 'Elige un tipo de cuenta válido.' };
    changes.type = type;
  }
  return { changes };
}
