// Colores del logo de la empresa (los mismos de la proforma y los PDF) para los formularios y el tema de pantalla.
import { documentTheme, mix, contrast, isHexColor } from './pdfTheme.js';

export async function brandTheme(db) {
  return documentTheme((await db.prepare('SELECT * FROM company_settings WHERE id = 1').get()) || {});
}

// Fondo de las tarjetas en modo oscuro (public/css/style.css, --card del tema oscuro).
export const DARK_CARD = '#161d27';

// Aclara un color hasta que se lea como texto sobre el fondo oscuro.
export function lightenForContrast(hex, background = DARK_CARD, minimum = 4.5) {
  if (!isHexColor(hex)) return hex;
  let color = hex;
  for (let i = 1; i <= 20 && contrast(color, background) < minimum; i += 1) color = mix(hex, '#ffffff', i * 0.05);
  return color;
}

// Colores de marca para el tema de pantalla: los del logo y sus versiones para texto en modo oscuro.
export function screenBrand(theme) {
  return {
    primary: theme.primary,
    accent: theme.accent,
    primaryOnDark: lightenForContrast(theme.primary),
    accentOnDark: lightenForContrast(theme.accent)
  };
}

// Se lee en cada página: se guarda 60 segundos y se renueva al cambiar la configuración de la empresa.
let cached = null;
export async function cachedScreenBrand(db) {
  if (cached && Date.now() - cached.at < 60 * 1000) return cached.value;
  const value = screenBrand(await brandTheme(db));
  cached = { at: Date.now(), value };
  return value;
}
export function clearBrandCache() {
  cached = null;
}
