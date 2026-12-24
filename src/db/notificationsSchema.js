// Avisos (campana) por usuario: quién recibe cada aviso según el vendedor del documento y la
// configuración de Administración › Conf. Notificaciones. Los tipos y textos están en src/notificationTypes.js.
//
// - notification_types: copia del catálogo de código (se sincroniza al arrancar).
// - notification_settings: alcance elegido por usuario y tipo (none, mine, all). Solo se guarda
//   lo que difiere del valor inicial (notification_default_scope).
// - notifications: un registro por aviso, con sus datos (data) para armar el texto.
// - notification_recipients: quién lo recibe y cuándo lo leyó.
//
// emit_notification() calcula los destinatarios en el momento del aviso. La llaman los triggers
// de etapas del pedido (orderEventsSchema.js) y el código de proformas, pedidos y facturas.
// Nota: la base de prueba usa WIN1252; este SQL no lleva caracteres fuera de Latin-1.
export const NOTIFICATIONS_SQL = `
  CREATE TABLE IF NOT EXISTS notification_types (
    key TEXT PRIMARY KEY,
    module TEXT NOT NULL,
    for_seller BOOLEAN NOT NULL DEFAULT true,
    allow_all BOOLEAN NOT NULL DEFAULT true
  );
  -- Valor inicial del alcance: 'seller' (vendedor/Administrador), 'gestor' (todos para quien gestiona
  -- tickets), 'involved' (solo los mios para todos), 'locked' (siempre solo los mios, no se apaga).
  ALTER TABLE notification_types ADD COLUMN IF NOT EXISTS default_rule TEXT NOT NULL DEFAULT 'seller';

  -- Permiso de un usuario (el mismo calculo que hasPermission en auth.js).
  CREATE OR REPLACE FUNCTION user_can(p_user_id INTEGER, p_window TEXT, p_action TEXT) RETURNS BOOLEAN AS $fn$
    SELECT EXISTS (
      SELECT 1 FROM users u JOIN profiles p ON p.id = u.profile_id
      WHERE u.id = p_user_id AND (
        p.is_fixed = 1
        OR EXISTS (SELECT 1 FROM profile_permissions pp WHERE pp.profile_id = p.id AND pp.window_key = p_window AND pp.action = p_action)
      )
    )
  $fn$ LANGUAGE sql STABLE;

  CREATE TABLE IF NOT EXISTS notification_settings (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    type TEXT NOT NULL REFERENCES notification_types(key) ON DELETE CASCADE,
    scope TEXT NOT NULL CHECK (scope IN ('none', 'mine', 'all')),
    PRIMARY KEY (user_id, type)
  );

  CREATE TABLE IF NOT EXISTS notifications (
    id SERIAL PRIMARY KEY,
    type TEXT NOT NULL,
    data JSONB NOT NULL DEFAULT '{}'::jsonb,
    link TEXT,
    seller_id INTEGER REFERENCES sellers(id) ON DELETE SET NULL,
    order_id INTEGER REFERENCES sales_orders(id) ON DELETE SET NULL,
    actor_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    actor_name TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );

  CREATE TABLE IF NOT EXISTS notification_recipients (
    notification_id INTEGER NOT NULL REFERENCES notifications(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    read_at TIMESTAMPTZ,
    PRIMARY KEY (notification_id, user_id)
  );
  CREATE INDEX IF NOT EXISTS notification_recipients_user_idx ON notification_recipients (user_id, notification_id DESC);
  CREATE INDEX IF NOT EXISTS notification_recipients_unread_idx ON notification_recipients (user_id) WHERE read_at IS NULL;

  -- Ventana flotante de avisos nuevos: segundos que se muestra (0 = no se muestra). Conf. Notificaciones.
  ALTER TABLE company_settings ADD COLUMN IF NOT EXISTS notification_toast_seconds INTEGER NOT NULL DEFAULT 8;

  -- Vendedor de la factura: el elegido en la factura o, si no, el de su orden de pedido.
  ALTER TABLE invoices ADD COLUMN IF NOT EXISTS seller_id INTEGER REFERENCES sellers(id) ON DELETE SET NULL;
  -- Fecha de validez de la que ya se avisó «Proforma vencida» (proformaExpiry.js).
  ALTER TABLE proformas ADD COLUMN IF NOT EXISTS expiry_notified_until TEXT;
  -- Fecha del último movimiento del que ya se avisó «Pedido sin moverse» (orderStalled.js).
  ALTER TABLE sales_orders ADD COLUMN IF NOT EXISTS stalled_notified_move TEXT;

  -- Alcance inicial: Administrador = all (si el tipo lo permite); vendedor = mine; el resto = none.
  CREATE OR REPLACE FUNCTION notification_default_scope(p_user_id INTEGER, p_type TEXT) RETURNS TEXT AS $fn$
    SELECT CASE
      WHEN t.default_rule IN ('locked', 'involved') THEN 'mine'
      WHEN t.default_rule = 'gestor' THEN CASE WHEN user_can(p_user_id, 'tickets_gestionar', 'modificar') THEN 'all' ELSE 'none' END
      WHEN t.allow_all AND EXISTS (
        SELECT 1 FROM users u JOIN profiles p ON p.id = u.profile_id WHERE u.id = p_user_id AND p.is_fixed = 1
      ) THEN 'all'
      WHEN t.for_seller AND EXISTS (SELECT 1 FROM sellers s WHERE s.user_id = p_user_id) THEN 'mine'
      ELSE 'none'
    END
    FROM notification_types t WHERE t.key = p_type
  $fn$ LANGUAGE sql STABLE;

  -- Alcance que rige para el usuario: el elegido o el inicial. «all» no existe si el tipo es solo del vendedor.
  CREATE OR REPLACE FUNCTION notification_scope(p_user_id INTEGER, p_type TEXT) RETURNS TEXT AS $fn$
    SELECT CASE
      WHEN t.default_rule = 'locked' THEN 'mine'
      WHEN v.scope = 'all' AND NOT t.allow_all THEN 'mine'
      ELSE v.scope
    END
    FROM notification_types t
    CROSS JOIN LATERAL (
      SELECT COALESCE(
        (SELECT s.scope FROM notification_settings s WHERE s.user_id = p_user_id AND s.type = p_type),
        notification_default_scope(p_user_id, p_type)
      ) AS scope
    ) v
    WHERE t.key = p_type
  $fn$ LANGUAGE sql STABLE;

  -- Guarda el aviso y sus destinatarios. Devuelve su id, o NULL si nadie lo recibe.
  -- p_owner_user: a quién avisar si el documento no tiene vendedor (por ejemplo, quien creó la factura).
  -- Quien hizo el cambio no recibe su propio aviso.
  CREATE OR REPLACE FUNCTION emit_notification(
    p_type TEXT, p_data JSONB, p_link TEXT, p_seller_id INTEGER, p_order_id INTEGER,
    p_owner_user INTEGER DEFAULT NULL, p_actor_id INTEGER DEFAULT NULL, p_actor_name TEXT DEFAULT NULL
  ) RETURNS INTEGER AS $fn$
  DECLARE
    v_allow_all BOOLEAN;
    v_owner INTEGER;
    v_actor INTEGER := COALESCE(p_actor_id, order_event_user_id());
    v_actor_name TEXT := COALESCE(p_actor_name, order_event_username());
    v_id INTEGER;
    v_count INTEGER;
  BEGIN
    SELECT allow_all INTO v_allow_all FROM notification_types WHERE key = p_type;
    -- Un tipo desconocido no debe frenar el cambio que lo genera: no se avisa.
    IF NOT FOUND THEN
      RAISE WARNING 'Tipo de aviso desconocido: %', p_type;
      RETURN NULL;
    END IF;
    IF p_seller_id IS NOT NULL THEN
      SELECT user_id INTO v_owner FROM sellers WHERE id = p_seller_id;
    ELSE
      v_owner := p_owner_user;
    END IF;

    INSERT INTO notifications (type, data, link, seller_id, order_id, actor_id, actor_name)
    VALUES (p_type, COALESCE(p_data, '{}'::jsonb), p_link, p_seller_id, p_order_id, v_actor, v_actor_name)
    RETURNING id INTO v_id;

    INSERT INTO notification_recipients (notification_id, user_id)
    SELECT v_id, u.id
    FROM users u
    CROSS JOIN LATERAL (
      SELECT CASE
        -- Sin vendedor, quien creó el documento lo recibe salvo que lo haya apagado.
        WHEN p_seller_id IS NULL AND u.id = v_owner
          THEN COALESCE((SELECT s.scope FROM notification_settings s WHERE s.user_id = u.id AND s.type = p_type), 'mine')
        ELSE notification_scope(u.id, p_type)
      END AS scope
    ) sc
    WHERE u.is_active = 1
      AND u.id IS DISTINCT FROM v_actor
      AND (
        (sc.scope = 'all' AND (v_allow_all OR u.id = v_owner))
        OR (sc.scope = 'mine' AND u.id = v_owner)
      );
    GET DIAGNOSTICS v_count = ROW_COUNT;
    IF v_count = 0 THEN
      DELETE FROM notifications WHERE id = v_id;
      RETURN NULL;
    END IF;
    RETURN v_id;
  END
  $fn$ LANGUAGE plpgsql;

  -- Avisos de Tickets. Solo los recibe quien puede abrir la ventana (p_window, p_action).
  -- "Solo los mios" = p_related (autor, votantes o responsable, segun el aviso).
  -- p_gestores_only: notas internas, solo para quien gestiona tickets.
  CREATE OR REPLACE FUNCTION emit_ticket_notification(
    p_type TEXT, p_data JSONB, p_link TEXT, p_related INTEGER[], p_gestores_only BOOLEAN,
    p_actor_id INTEGER, p_actor_name TEXT, p_window TEXT DEFAULT 'tickets', p_action TEXT DEFAULT 'consultar'
  ) RETURNS INTEGER AS $fn$
  DECLARE
    v_allow_all BOOLEAN;
    v_id INTEGER;
    v_count INTEGER;
  BEGIN
    SELECT allow_all INTO v_allow_all FROM notification_types WHERE key = p_type;
    IF NOT FOUND THEN
      RAISE WARNING 'Tipo de aviso desconocido: %', p_type;
      RETURN NULL;
    END IF;

    INSERT INTO notifications (type, data, link, actor_id, actor_name)
    VALUES (p_type, COALESCE(p_data, '{}'::jsonb), p_link, p_actor_id, p_actor_name)
    RETURNING id INTO v_id;

    INSERT INTO notification_recipients (notification_id, user_id)
    SELECT v_id, u.id
    FROM users u
    CROSS JOIN LATERAL (SELECT notification_scope(u.id, p_type) AS scope) sc
    WHERE u.is_active = 1
      AND u.id IS DISTINCT FROM p_actor_id
      AND user_can(u.id, p_window, p_action)
      AND (NOT COALESCE(p_gestores_only, false) OR user_can(u.id, 'tickets_gestionar', 'modificar'))
      AND (
        (sc.scope = 'all' AND v_allow_all)
        OR (sc.scope IN ('all', 'mine') AND u.id = ANY(COALESCE(p_related, '{}'::INTEGER[])))
      );
    GET DIAGNOSTICS v_count = ROW_COUNT;
    IF v_count = 0 THEN
      DELETE FROM notifications WHERE id = v_id;
      RETURN NULL;
    END IF;
    RETURN v_id;
  END
  $fn$ LANGUAGE plpgsql;
`;

// Los avisos leídos se guardan 90 días.
export const NOTIFICATIONS_CLEANUP_SQL = `
  DELETE FROM notifications n
  WHERE n.created_at < now() - interval '90 days'
    AND NOT EXISTS (SELECT 1 FROM notification_recipients r WHERE r.notification_id = n.id AND r.read_at IS NULL)
`;
