// Procesos con código configurable. Troquelado y Sliter todavía no tienen órdenes:
// su prefijo y número inicial se guardan para cuando se implementen.
export const CODE_PROCESSES = [
  { key: 'extrusion', label: 'Extrusión', table: 'extrusion_orders', numberColumn: 'extrusion_number', codeColumn: 'extrusion_code', sequence: 'production_extrusion_number_seq' },
  { key: 'sellado', label: 'Sellado', table: 'sellado_orders', numberColumn: 'sellado_number', codeColumn: 'sellado_code', sequence: 'production_sealing_number_seq' },
  { key: 'impresion', label: 'Impresión', table: 'impresion_orders', numberColumn: 'impresion_number', codeColumn: 'impresion_code', sequence: 'production_impression_number_seq' },
  { key: 'troquelado', label: 'Troquelado', table: null },
  { key: 'sliter', label: 'Sliter', table: null },
  { key: 'arte', label: 'Artes de impresión', table: 'art_codes', numberColumn: 'art_number', codeColumn: 'code', sequence: 'art_code_number_seq' }
];

export const PREFIX_PATTERN = /^[A-Za-z0-9ÑñÁÉÍÓÚáéíóú._/-]{1,10}$/;
export const MAX_SACK_TYPE_LENGTH = 30;

export function formatOrderCode(prefix, number) {
  return `${prefix ?? ''}${String(number ?? '').padStart(5, '0')}`;
}

export async function getProductionSettings(executor) {
  return executor.prepare('SELECT * FROM production_settings WHERE id = 1').get();
}

export async function getSackTypes(executor) {
  return executor.prepare('SELECT id, name FROM production_sack_types ORDER BY position, id').all();
}

// Próximo número que entregará la secuencia de un proceso.
export async function getNextNumber(executor, process) {
  if (!process.sequence) return null;
  const row = await executor.prepare(`SELECT last_value, is_called FROM ${process.sequence}`).get();
  return row.is_called ? Number(row.last_value) + 1 : Number(row.last_value);
}

export async function getLastUsedNumber(executor, process) {
  if (!process.table) return 0;
  const row = await executor.prepare(`SELECT COALESCE(MAX(${process.numberColumn}), 0) AS last FROM ${process.table}`).get();
  return Number(row.last);
}

// Guarda en la orden su código (prefijo vigente + número). Así, cambiar el prefijo
// después solo afecta a las órdenes nuevas.
export async function assignOrderCode(executor, processKey, orderId) {
  const process = CODE_PROCESSES.find((p) => p.key === processKey);
  const settings = await getProductionSettings(executor);
  const row = await executor.prepare(`SELECT ${process.numberColumn} AS number FROM ${process.table} WHERE id = ?`).get(orderId);
  const code = formatOrderCode(settings[`${processKey}_prefix`], row.number);
  await executor.prepare(`UPDATE ${process.table} SET ${process.codeColumn} = ? WHERE id = ?`).run(code, orderId);
  return code;
}

// Valida el formulario de códigos. `current` es la configuración guardada y
// `lastUsed` el último número usado por proceso (para no repetir códigos).
export function parseCodeSettings(body, current, lastUsed) {
  const values = {};
  for (const process of CODE_PROCESSES) {
    const prefix = String(body[`${process.key}_prefix`] ?? '').trim();
    const start = Number(body[`${process.key}_start`]);
    if (!PREFIX_PATTERN.test(prefix)) {
      return { error: `${process.label}: el prefijo es obligatorio, de hasta 10 caracteres (letras, números, «-», «_», «.» o «/»).` };
    }
    if (!Number.isInteger(start) || start < 1) {
      return { error: `${process.label}: el número inicial debe ser un entero mayor o igual a 1.` };
    }
    const changed = start !== Number(current[`${process.key}_start`]);
    if (changed && start <= (lastUsed[process.key] || 0)) {
      return { error: `${process.label}: el número inicial debe ser mayor que el último número ya usado (${lastUsed[process.key]}).` };
    }
    values[process.key] = { prefix, start, startChanged: changed };
  }
  return { values };
}

// Próximo código de arte (prefijo vigente + número de la secuencia). Si coincide con un
// código escrito a mano antes de que fuera automático, toma el siguiente número.
export async function nextArtCode(executor) {
  const settings = await getProductionSettings(executor);
  for (let attempt = 0; attempt < 1000; attempt += 1) {
    const { n } = await executor.prepare("SELECT nextval('art_code_number_seq') AS n").get();
    const code = formatOrderCode(settings.arte_prefix, Number(n));
    const taken = await executor.prepare('SELECT 1 FROM art_codes WHERE lower(code) = lower(?)').get(code);
    if (!taken) return { number: Number(n), code };
  }
  throw new Error('No se encontró un código de arte libre');
}
