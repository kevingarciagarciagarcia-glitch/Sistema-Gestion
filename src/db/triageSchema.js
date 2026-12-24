// Días de entrega por provincia del triage de pedidos (Triage > Configuración).
// triage_settings: plazo general, último día antes de la entrega (inclusive) de rojo, naranja y azul;
//   page_seconds: segundos que la pantalla muestra cada página cuando no caben todos los pedidos.
// triage_province_days: días para pasar a rojo de las provincias que no usan el general.
//   province: nombre de la provincia tal como está en ecuadorCities.js.
export const TRIAGE_SQL = `
  CREATE TABLE IF NOT EXISTS triage_settings (
    id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    red_days INTEGER NOT NULL DEFAULT 1 CHECK (red_days >= 0),
    orange_days INTEGER NOT NULL DEFAULT 3,
    blue_days INTEGER NOT NULL DEFAULT 7,
    CHECK (red_days < orange_days AND orange_days < blue_days)
  );
  ALTER TABLE triage_settings ADD COLUMN IF NOT EXISTS page_seconds INTEGER NOT NULL DEFAULT 12 CHECK (page_seconds > 0);
  INSERT INTO triage_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
  CREATE TABLE IF NOT EXISTS triage_province_days (
    province TEXT PRIMARY KEY,
    red_days INTEGER NOT NULL CHECK (red_days >= 0)
  );
`;
