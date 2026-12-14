// Reglas de la Mensajería que no dependen de la base de datos.

export const MAX_MESSAGE_LENGTH = 2000;
export const TIME_ZONE = 'America/Guayaquil';

// Texto del mensaje: se quitan los espacios de los extremos y se unifican los saltos de línea.
export function cleanMessageBody(raw) {
  const body = String(raw ?? '').replace(/\r\n?/g, '\n').trim();
  if (!body) return { error: 'Escribe un mensaje.' };
  if (body.length > MAX_MESSAGE_LENGTH) {
    return { error: `El mensaje no puede pasar de ${MAX_MESSAGE_LENGTH} caracteres.` };
  }
  return { body };
}

// Clave única de la conversación directa entre dos usuarios: «idMenor:idMayor».
export function directKey(userId, otherId) {
  const a = Number(userId);
  const b = Number(otherId);
  if (!Number.isInteger(a) || !Number.isInteger(b) || a <= 0 || b <= 0) return null;
  if (a === b) return null;
  return a < b ? `${a}:${b}` : `${b}:${a}`;
}

export const MAX_GROUP_NAME_LENGTH = 80;

export function cleanGroupName(raw) {
  const name = String(raw ?? '').replace(/\s+/g, ' ').trim();
  if (!name) return { error: 'Escribe el nombre del grupo.' };
  if (name.length > MAX_GROUP_NAME_LENGTH) {
    return { error: `El nombre del grupo no puede pasar de ${MAX_GROUP_NAME_LENGTH} caracteres.` };
  }
  return { name };
}

// Ids de usuario elegidos en un formulario (uno o varios), sin repetidos ni el propio usuario.
export function parseMemberIds(raw, meId) {
  const list = Array.isArray(raw) ? raw : (raw === undefined || raw === null || raw === '' ? [] : [raw]);
  const ids = [];
  for (const value of list) {
    const id = parseId(value);
    if (id && id !== Number(meId) && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

// Id de un parámetro de URL o de consulta: entero positivo, o null.
export function parseId(value) {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function parts(date) {
  const fmt = new Intl.DateTimeFormat('es-EC', {
    timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false
  });
  const out = {};
  for (const p of fmt.formatToParts(date)) out[p.type] = p.value;
  if (out.hour === '24') out.hour = '00';
  return out;
}

// Hora del mensaje en Ecuador: «14:05» si es de hoy, «03/12 14:05» si es de otro día del
// mismo año y «03/12/2025 14:05» si es de otro año.
export function formatMessageTime(value, now = new Date()) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const d = parts(date);
  const n = parts(now);
  const time = `${d.hour}:${d.minute}`;
  if (d.year === n.year && d.month === n.month && d.day === n.day) return time;
  if (d.year === n.year) return `${d.day}/${d.month} ${time}`;
  return `${d.day}/${d.month}/${d.year} ${time}`;
}

// Vista previa de una línea para la lista de conversaciones.
export function previewText(body, max = 60) {
  const text = String(body ?? '').replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

// Nombre visible de un usuario.
export function displayName(user) {
  return (user?.full_name && user.full_name.trim()) || user?.username || 'Usuario';
}
