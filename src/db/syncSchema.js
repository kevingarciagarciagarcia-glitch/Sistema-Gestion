// Sincronización en línea: qué módulos cambiaron, para que las pantallas abiertas en otros equipos
// (la app del celular y el escritorio) sepan que hay datos nuevos.
//
// La base de datos anota cada cambio con triggers por sentencia, así que cuenta lo que se guarda
// desde cualquier pantalla o proceso. Solo se insertan filas (sin contadores compartidos): dos
// usuarios que guardan a la vez no se bloquean entre sí, y el cambio se ve al confirmar la transacción.

// Tablas que alimentan las pantallas de cada módulo.
export const SYNC_TABLES = {
  inventario: [
    'products', 'product_unit_conversions', 'product_warehouse_stock', 'product_printing_colors', 'product_use_types', 'product_labels',
    'categories', 'units', 'warehouses', 'colors', 'movements', 'movement_batches', 'supplies', 'supply_warehouse_stock'
  ],
  ventas: ['proformas', 'proforma_items', 'sales_orders', 'sales_order_items', 'sellers', 'invoices', 'invoice_items'],
  produccion: [
    'production_orders', 'production_records', 'production_item_plans', 'production_finish_requests', 'extrusion_orders', 'extrusion_recipe_lines',
    'impresion_orders', 'sellado_orders', 'sealing_roll_inputs', 'machines', 'machine_assignments', 'shift_slots', 'shift_allocations', 'art_codes'
  ],
  logistica: ['order_dispatches', 'order_dispatch_items', 'transports', 'transport_destinations', 'transport_rates'],
  personas: ['people', 'person_roles', 'person_branches', 'departments', 'job_positions'],
  contabilidad: ['accounts', 'accounting_periods', 'journal_entries', 'journal_entry_lines'],
  tickets: ['tickets', 'ticket_comments', 'ticket_votes', 'module_ratings'],
  administracion: ['profiles', 'profile_permissions', 'company_settings']
};

const rows = Object.entries(SYNC_TABLES).flatMap(([module, tables]) => tables.map((table) => `('${table}', '${module}')`)).join(', ');

// Los triggers se crean solo si faltan: en los demás arranques no se bloquea ninguna tabla.
export const SYNC_SQL = `
  CREATE TABLE IF NOT EXISTS sync_changes (
    id BIGSERIAL PRIMARY KEY,
    module TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  CREATE INDEX IF NOT EXISTS sync_changes_module_idx ON sync_changes (module, id DESC);

  CREATE OR REPLACE FUNCTION sync_mark_change() RETURNS TRIGGER AS $fn$
  BEGIN
    -- Una sentencia que no tocó ninguna fila no es un cambio.
    IF EXISTS (SELECT 1 FROM changed_rows) THEN
      INSERT INTO sync_changes (module) VALUES (TG_ARGV[0]);
    END IF;
    RETURN NULL;
  END
  $fn$ LANGUAGE plpgsql;

  DO $do$
  DECLARE
    item RECORD;
    op RECORD;
  BEGIN
    FOR item IN SELECT * FROM (VALUES ${rows}) AS t(tbl, module) LOOP
      CONTINUE WHEN to_regclass(item.tbl) IS NULL;
      FOR op IN SELECT * FROM (VALUES ('INSERT', 'NEW'), ('UPDATE', 'NEW'), ('DELETE', 'OLD')) AS o(event, source) LOOP
        CONTINUE WHEN EXISTS (
          SELECT 1 FROM pg_trigger WHERE tgrelid = to_regclass(item.tbl) AND tgname = 'sync_change_' || lower(op.event)
        );
        EXECUTE format(
          'CREATE TRIGGER %I AFTER %s ON %I REFERENCING %s TABLE AS changed_rows FOR EACH STATEMENT EXECUTE FUNCTION sync_mark_change(%L)',
          'sync_change_' || lower(op.event), op.event, item.tbl, op.source, item.module
        );
      END LOOP;
    END LOOP;
  END
  $do$;
`;

export const SYNC_CLEANUP_SQL = "DELETE FROM sync_changes WHERE created_at < now() - INTERVAL '7 days'";
