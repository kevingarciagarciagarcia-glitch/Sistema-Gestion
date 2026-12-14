// Código inicial (SKU) del primer producto de una categoría que todavía no tiene numeración.
// Debe terminar en número para que los siguientes continúen la secuencia: BOL-001 → BOL-002.
export const MAX_SKU_LENGTH = 30;
const FIRST_CODE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._/-]*\d$/;

export function validateFirstCode(value) {
  const code = String(value ?? '').trim().toUpperCase();
  if (!code) return { error: 'Escribe el código inicial del producto (por ejemplo, BOL-001).' };
  if (code.length > MAX_SKU_LENGTH) return { error: `El código puede tener hasta ${MAX_SKU_LENGTH} caracteres.` };
  if (/\s/.test(code)) return { error: 'El código no puede tener espacios.' };
  if (!FIRST_CODE_PATTERN.test(code)) {
    return { error: 'El código debe empezar con una letra o número, usar solo letras, números, guion, punto o barra, y terminar en número (por ejemplo, BOL-001) para continuar la secuencia.' };
  }
  return { code };
}
