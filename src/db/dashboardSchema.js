// Dashboard: preferencias de cada usuario por tablero y metas de los indicadores.
// Nota: la base de prueba usa WIN1252; este SQL no lleva caracteres fuera de Latin-1.
export const DASHBOARD_SQL = `
  CREATE TABLE IF NOT EXISTS dashboard_preferences (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    module_key TEXT NOT NULL,
    widgets JSONB,
    date_preset TEXT,
    compare_mode TEXT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, module_key)
  );
  CREATE TABLE IF NOT EXISTS dashboard_goals (
    id SERIAL PRIMARY KEY,
    module_key TEXT NOT NULL,
    metric_key TEXT NOT NULL,
    period TEXT NOT NULL CHECK (period IN ('dia', 'semana', 'mes', 'anio')),
    target NUMERIC NOT NULL,
    valid_from DATE NOT NULL,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  CREATE INDEX IF NOT EXISTS dashboard_goals_metric ON dashboard_goals (module_key, metric_key, valid_from DESC);

`;
