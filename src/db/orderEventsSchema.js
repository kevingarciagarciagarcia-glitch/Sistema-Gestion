// Historial de estados de las órdenes de pedido y avisos (campana).
//
// Los estados de las órdenes de producción cambian desde muchos lugares (planificar, turnos,
// registro de producción, reversar, retroceso total…). Para no depender de que cada uno
// recuerde avisar, la base de datos registra los cambios con triggers:
//
// - Eventos «finos» al instante: cada proceso de un ítem que se define, cambia de estado o se
//   quita, y cada despacho que se registra o elimina.
// - Estado general del pedido al confirmar la transacción (triggers diferidos): la etapa de
//   producción y la de despacho se recalculan con el resultado final; si cambian se guarda un
//   evento con notify = true, que es el que aparece en la campana.
//
// El usuario que hizo el cambio llega en app.user_id / app.username, que db.beginTransaction()
// fija con set_config(..., true) a partir del contexto de la petición (requestContext.js).
export const ORDER_EVENTS_SQL = `
  CREATE TABLE IF NOT EXISTS order_events (
    id SERIAL PRIMARY KEY,
    order_id INTEGER NOT NULL REFERENCES sales_orders(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('pedido', 'proceso', 'despacho', 'produccion', 'estado_despacho')),
    item_number INTEGER,
    process TEXT,
    ref_id INTEGER,
    from_status TEXT,
    to_status TEXT,
    notify BOOLEAN NOT NULL DEFAULT false,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    username TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  CREATE INDEX IF NOT EXISTS order_events_order_idx ON order_events (order_id, id);
  CREATE INDEX IF NOT EXISTS order_events_notify_idx ON order_events (id) WHERE notify;

  ALTER TABLE sales_orders ADD COLUMN IF NOT EXISTS production_stage TEXT;
  ALTER TABLE sales_orders ADD COLUMN IF NOT EXISTS dispatch_stage TEXT;
  -- Último aviso que vio cada usuario: los posteriores cuentan como nuevos.
  ALTER TABLE users ADD COLUMN IF NOT EXISTS notifications_seen_id INTEGER;

  CREATE OR REPLACE FUNCTION order_event_user_id() RETURNS INTEGER AS $fn$
    SELECT NULLIF(current_setting('app.user_id', true), '')::INTEGER
  $fn$ LANGUAGE sql STABLE;

  CREATE OR REPLACE FUNCTION order_event_username() RETURNS TEXT AS $fn$
    SELECT NULLIF(current_setting('app.username', true), '')
  $fn$ LANGUAGE sql STABLE;

  -- Etapa de producción del pedido según sus órdenes de producción.
  CREATE OR REPLACE FUNCTION order_production_stage(p_order_id INTEGER) RETURNS TEXT AS $fn$
    SELECT CASE
      WHEN COUNT(po.id) = 0 THEN 'sin_procesos'
      WHEN bool_and(po.status = 'terminada') THEN 'terminada'
      WHEN bool_or(po.status IN ('en_proceso', 'terminada')) THEN 'en_proceso'
      WHEN bool_or(po.status = 'planificado') THEN 'planificado'
      ELSE 'pendiente'
    END
    FROM production_orders po
    JOIN sales_order_items i ON i.id = po.sales_order_item_id
    WHERE i.order_id = p_order_id
  $fn$ LANGUAGE sql STABLE;

  -- Etapa de despacho, con la misma regla que Logística (pendiente, parcial, completo).
  -- Los servicios no se despachan: no cuentan, y un pedido que solo tiene servicios queda completo.
  CREATE OR REPLACE FUNCTION order_dispatch_stage(p_order_id INTEGER) RETURNS TEXT AS $fn$
    SELECT CASE
      WHEN COUNT(i.id) = 0 THEN 'pendiente'
      WHEN COUNT(i.id) FILTER (WHERE i.type <> 'servicio') = 0 THEN 'completo'
      WHEN NOT COALESCE(bool_or(COALESCE(d.dispatched, 0) > 0) FILTER (WHERE i.type <> 'servicio'), false) THEN 'pendiente'
      WHEN bool_and(COALESCE(d.dispatched, 0) >= i.quantity) FILTER (WHERE i.type <> 'servicio') THEN 'completo'
      ELSE 'parcial'
    END
    FROM sales_order_items i
    LEFT JOIN (
      SELECT order_item_id, SUM(quantity) AS dispatched FROM order_dispatch_items GROUP BY order_item_id
    ) d ON d.order_item_id = i.id
    WHERE i.order_id = p_order_id
  $fn$ LANGUAGE sql STABLE;

  -- Recalcula las etapas del pedido y guarda un aviso por cada una que cambió.
  -- p_emit = false solo completa el valor (pedidos que existían antes del historial).
  CREATE OR REPLACE FUNCTION sync_order_stage(p_order_id INTEGER, p_emit BOOLEAN DEFAULT true) RETURNS void AS $fn$
  DECLARE
    cur RECORD;
    v_prod TEXT;
    v_disp TEXT;
    v_data JSONB;
    c_prod CONSTANT TEXT[] := ARRAY['sin_procesos', 'pendiente', 'planificado', 'en_proceso', 'terminada'];
    c_disp CONSTANT TEXT[] := ARRAY['pendiente', 'parcial', 'completo'];
  BEGIN
    SELECT production_stage, dispatch_stage, client, seller_id INTO cur FROM sales_orders WHERE id = p_order_id;
    IF NOT FOUND THEN RETURN; END IF;
    v_prod := order_production_stage(p_order_id);
    v_disp := order_dispatch_stage(p_order_id);
    IF cur.production_stage IS NOT DISTINCT FROM v_prod AND cur.dispatch_stage IS NOT DISTINCT FROM v_disp THEN
      RETURN;
    END IF;
    -- Cada cambio de etapa queda en el historial y avisa (campana) segun notificationsSchema.js.
    IF p_emit AND cur.production_stage IS NOT NULL AND cur.production_stage <> v_prod THEN
      INSERT INTO order_events (order_id, kind, from_status, to_status, notify, user_id, username)
      VALUES (p_order_id, 'produccion', cur.production_stage, v_prod, true, order_event_user_id(), order_event_username());
      v_data := jsonb_build_object('order_id', p_order_id, 'client', cur.client, 'from', cur.production_stage, 'to', v_prod);
      PERFORM emit_notification(
        CASE WHEN array_position(c_prod, v_prod) < array_position(c_prod, cur.production_stage)
          THEN 'produccion_retroceso' ELSE 'produccion_avance' END,
        v_data, '/pedidos/' || p_order_id || '#historial', cur.seller_id, p_order_id);
    END IF;
    IF p_emit AND cur.dispatch_stage IS NOT NULL AND cur.dispatch_stage <> v_disp THEN
      INSERT INTO order_events (order_id, kind, from_status, to_status, notify, user_id, username)
      VALUES (p_order_id, 'estado_despacho', cur.dispatch_stage, v_disp, true, order_event_user_id(), order_event_username());
      v_data := jsonb_build_object('order_id', p_order_id, 'client', cur.client, 'from', cur.dispatch_stage, 'to', v_disp);
      PERFORM emit_notification(
        CASE WHEN array_position(c_disp, v_disp) < array_position(c_disp, cur.dispatch_stage)
          THEN 'despacho_retroceso' ELSE 'despacho_avance' END,
        v_data, '/pedidos/' || p_order_id || '#historial', cur.seller_id, p_order_id);
    END IF;
    UPDATE sales_orders SET production_stage = v_prod, dispatch_stage = v_disp WHERE id = p_order_id;
  END
  $fn$ LANGUAGE plpgsql;

  -- Evento fino: un proceso de un ítem se definió, cambió de estado o se quitó.
  CREATE OR REPLACE FUNCTION order_events_production_order_log() RETURNS trigger AS $fn$
  DECLARE
    v_item RECORD;
    v_row production_orders%ROWTYPE;
  BEGIN
    IF TG_OP = 'UPDATE' AND OLD.status IS NOT DISTINCT FROM NEW.status THEN RETURN NULL; END IF;
    IF TG_OP = 'DELETE' THEN v_row := OLD; ELSE v_row := NEW; END IF;
    IF v_row.sales_order_item_id IS NULL THEN RETURN NULL; END IF;
    SELECT i.order_id, i.item_number INTO v_item
    FROM sales_order_items i JOIN sales_orders o ON o.id = i.order_id
    WHERE i.id = v_row.sales_order_item_id;
    IF NOT FOUND THEN RETURN NULL; END IF;
    INSERT INTO order_events (order_id, kind, item_number, process, from_status, to_status, user_id, username)
    VALUES (
      v_item.order_id, 'proceso', v_item.item_number, v_row.process,
      CASE WHEN TG_OP = 'INSERT' THEN NULL ELSE OLD.status END,
      CASE WHEN TG_OP = 'DELETE' THEN NULL ELSE NEW.status END,
      order_event_user_id(), order_event_username()
    );
    RETURN NULL;
  END
  $fn$ LANGUAGE plpgsql;

  -- Evento fino: se registró o eliminó un despacho.
  CREATE OR REPLACE FUNCTION order_events_dispatch_log() RETURNS trigger AS $fn$
  DECLARE
    v_row order_dispatches%ROWTYPE;
  BEGIN
    IF TG_OP = 'DELETE' THEN v_row := OLD; ELSE v_row := NEW; END IF;
    IF NOT EXISTS (SELECT 1 FROM sales_orders WHERE id = v_row.order_id) THEN RETURN NULL; END IF;
    INSERT INTO order_events (order_id, kind, ref_id, to_status, user_id, username)
    VALUES (
      v_row.order_id, 'despacho', v_row.id,
      CASE WHEN TG_OP = 'DELETE' THEN 'eliminado' ELSE 'registrado' END,
      order_event_user_id(), order_event_username()
    );
    RETURN NULL;
  END
  $fn$ LANGUAGE plpgsql;

  -- Triggers diferidos: recalculan la etapa con el estado final de la transacción.
  CREATE OR REPLACE FUNCTION order_events_sync_from_item() RETURNS trigger AS $fn$
  DECLARE
    v_item_id INTEGER;
    v_order_id INTEGER;
  BEGIN
    IF TG_TABLE_NAME = 'sales_order_items' THEN
      PERFORM sync_order_stage(CASE WHEN TG_OP = 'DELETE' THEN OLD.order_id ELSE NEW.order_id END);
      RETURN NULL;
    END IF;
    IF TG_TABLE_NAME = 'production_orders' THEN
      v_item_id := CASE WHEN TG_OP = 'DELETE' THEN OLD.sales_order_item_id ELSE NEW.sales_order_item_id END;
    ELSE
      v_item_id := CASE WHEN TG_OP = 'DELETE' THEN OLD.order_item_id ELSE NEW.order_item_id END;
    END IF;
    SELECT order_id INTO v_order_id FROM sales_order_items WHERE id = v_item_id;
    IF v_order_id IS NOT NULL THEN PERFORM sync_order_stage(v_order_id); END IF;
    RETURN NULL;
  END
  $fn$ LANGUAGE plpgsql;

  DROP TRIGGER IF EXISTS order_events_production_order_log ON production_orders;
  CREATE TRIGGER order_events_production_order_log
    AFTER INSERT OR UPDATE OF status OR DELETE ON production_orders
    FOR EACH ROW EXECUTE FUNCTION order_events_production_order_log();

  DROP TRIGGER IF EXISTS order_events_dispatch_log ON order_dispatches;
  CREATE TRIGGER order_events_dispatch_log
    AFTER INSERT OR DELETE ON order_dispatches
    FOR EACH ROW EXECUTE FUNCTION order_events_dispatch_log();

  DROP TRIGGER IF EXISTS order_events_sync ON production_orders;
  CREATE CONSTRAINT TRIGGER order_events_sync
    AFTER INSERT OR UPDATE OR DELETE ON production_orders
    DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION order_events_sync_from_item();

  DROP TRIGGER IF EXISTS order_events_sync ON order_dispatch_items;
  CREATE CONSTRAINT TRIGGER order_events_sync
    AFTER INSERT OR UPDATE OR DELETE ON order_dispatch_items
    DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION order_events_sync_from_item();

  DROP TRIGGER IF EXISTS order_events_sync ON sales_order_items;
  CREATE CONSTRAINT TRIGGER order_events_sync
    AFTER INSERT OR UPDATE OR DELETE ON sales_order_items
    DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION order_events_sync_from_item();

  -- Pedidos que ya existían: se completa su etapa actual sin generar avisos.
  SELECT sync_order_stage(id, false) FROM sales_orders WHERE production_stage IS NULL OR dispatch_stage IS NULL;
  -- Los usuarios existentes empiezan sin avisos pendientes.
  UPDATE users SET notifications_seen_id = COALESCE((SELECT MAX(id) FROM order_events), 0) WHERE notifications_seen_id IS NULL;
`;
