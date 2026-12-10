// Imágenes de referencia de impresión de los productos personalizados (sin acceso a la base).

export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export const IMAGE_TYPES_LABEL = 'JPG, PNG, WEBP o GIF';

// El tipo se decide por el contenido del archivo, no por su nombre ni por lo que diga el navegador.
export function detectImageType(buffer) {
  if (!buffer || buffer.length < 12) return null;
  const b = buffer;
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  if (b.toString('ascii', 0, 4) === 'GIF8') return 'image/gif';
  if (b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

// Valida el archivo recibido por multer. Devuelve { image } o { error }.
export function parseImageUpload(file) {
  if (!file || !file.buffer || file.size === 0) return { error: 'Selecciona una imagen' };
  if (file.size > MAX_IMAGE_BYTES) return { error: `La imagen supera el máximo de ${MAX_IMAGE_BYTES / 1024 / 1024} MB` };
  const mime = detectImageType(file.buffer);
  if (!mime) return { error: `El archivo debe ser una imagen (${IMAGE_TYPES_LABEL})` };
  const filename = String(file.originalname || 'imagen').replace(/[\\/\r\n"]/g, '_').slice(0, 200);
  return { image: { data: file.buffer, mime, filename, size: file.size } };
}

// Id de imagen de una línea del pedido: entero positivo o null.
export function imageIdOrNull(value) {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
}
