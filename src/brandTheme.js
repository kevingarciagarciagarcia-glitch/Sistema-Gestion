// Colores del logo de la empresa (los mismos de la proforma y los PDF) para los formularios.
import { documentTheme } from './pdfTheme.js';

export async function brandTheme(db) {
  return documentTheme((await db.prepare('SELECT * FROM company_settings WHERE id = 1').get()) || {});
}
