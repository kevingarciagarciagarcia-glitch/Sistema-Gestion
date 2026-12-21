// Tickets (requerimientos, observaciones y errores del sistema) y valoración de los módulos.
// Reglas en src/tickets.js; consultas en src/ticketsStore.js y src/ratingsStore.js.
// Nota: la base de prueba usa WIN1252; este SQL no lleva caracteres fuera de Latin-1.
export const TICKETS_SQL = `
  CREATE TABLE IF NOT EXISTS tickets (
    id SERIAL PRIMARY KEY,
    code TEXT NOT NULL UNIQUE,
    kind TEXT NOT NULL CHECK (kind IN ('requerimiento', 'observacion', 'error')),
    title TEXT NOT NULL,
    description TEXT NOT NULL,
    module_key TEXT NOT NULL,
    window_key TEXT,
    source_url TEXT,
    impact TEXT NOT NULL CHECK (impact IN ('molesta', 'retrasa', 'impide')),
    priority TEXT NOT NULL DEFAULT 'media' CHECK (priority IN ('baja', 'media', 'alta', 'critica')),
    status TEXT NOT NULL DEFAULT 'nuevo' CHECK (status IN
      ('nuevo', 'revision', 'planificado', 'desarrollo', 'resuelto', 'cerrado', 'rechazado', 'duplicado')),
    status_reason TEXT,
    closed_without_rating BOOLEAN NOT NULL DEFAULT false,
    duplicate_of INTEGER REFERENCES tickets(id) ON DELETE SET NULL,
    assignee_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    due_date DATE,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    resolved_at TIMESTAMPTZ,
    closed_at TIMESTAMPTZ,
    vote_count INTEGER NOT NULL DEFAULT 0,
    rating_score SMALLINT CHECK (rating_score BETWEEN 1 AND 5),
    rating_comment TEXT,
    rated_at TIMESTAMPTZ,
    rating_reminded_on DATE
  );
  CREATE INDEX IF NOT EXISTS tickets_status_idx ON tickets (status, module_key);

  CREATE TABLE IF NOT EXISTS ticket_votes (
    ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (ticket_id, user_id)
  );
  CREATE INDEX IF NOT EXISTS ticket_votes_user_idx ON ticket_votes (user_id);

  -- is_internal: nota interna, solo la ven los gestores.
  CREATE TABLE IF NOT EXISTS ticket_comments (
    id SERIAL PRIMARY KEY,
    ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    body TEXT NOT NULL,
    is_internal BOOLEAN NOT NULL DEFAULT false,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  CREATE INDEX IF NOT EXISTS ticket_comments_ticket_idx ON ticket_comments (ticket_id, id);

  CREATE TABLE IF NOT EXISTS ticket_attachments (
    id SERIAL PRIMARY KEY,
    ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
    comment_id INTEGER REFERENCES ticket_comments(id) ON DELETE CASCADE,
    filename TEXT NOT NULL,
    mime TEXT NOT NULL,
    size INTEGER NOT NULL,
    data BYTEA NOT NULL,
    uploaded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  CREATE INDEX IF NOT EXISTS ticket_attachments_ticket_idx ON ticket_attachments (ticket_id);

  -- Historial: status, priority, assignee, due_date, rating...
  CREATE TABLE IF NOT EXISTS ticket_events (
    id SERIAL PRIMARY KEY,
    ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    field TEXT NOT NULL,
    old_value TEXT,
    new_value TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  CREATE INDEX IF NOT EXISTS ticket_events_ticket_idx ON ticket_events (ticket_id, id);

  CREATE TABLE IF NOT EXISTS module_ratings (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    module_key TEXT NOT NULL,
    period_start DATE NOT NULL,
    period_end DATE NOT NULL,
    score SMALLINT NOT NULL CHECK (score BETWEEN 1 AND 5),
    comment TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (user_id, module_key, period_start)
  );
  CREATE INDEX IF NOT EXISTS module_ratings_period_idx ON module_ratings (period_start, module_key);

  -- Una sola fila. frequency_since: desde cuando rige la frecuencia vigente (tras un cambio).
  -- pending_frequency / pending_from: cambio que rige desde el proximo periodo.
  -- period_reminded_start: inicio del ultimo periodo cuyo recordatorio ya se envio.
  CREATE TABLE IF NOT EXISTS ticket_settings (
    id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    rating_frequency TEXT NOT NULL DEFAULT 'mensual'
      CHECK (rating_frequency IN ('mensual', 'bimestral', 'trimestral', 'semestral', 'anual')),
    frequency_since DATE,
    pending_frequency TEXT CHECK (pending_frequency IN ('mensual', 'bimestral', 'trimestral', 'semestral', 'anual')),
    pending_from DATE,
    show_rating_author BOOLEAN NOT NULL DEFAULT true,
    period_reminder BOOLEAN NOT NULL DEFAULT true,
    period_reminded_start DATE,
    updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  INSERT INTO ticket_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
`;
