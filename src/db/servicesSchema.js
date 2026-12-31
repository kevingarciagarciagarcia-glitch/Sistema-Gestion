// Inventario › Servicios: lo que se vende sin mover el inventario (diseño, instalación, flete, etc.).
// Un servicio no es un producto: no tiene stock, ni kardex, ni pasa por Producción o Logística.
// Las columnas nuevas de las líneas son opcionales: proformas, pedidos y facturas anteriores no cambian.
export const SERVICES_SQL = `
  CREATE TABLE IF NOT EXISTS services (
    id SERIAL PRIMARY KEY,
    sku TEXT NOT NULL,
    name TEXT NOT NULL,
    category TEXT,
    price DOUBLE PRECISION CHECK (price IS NULL OR price >= 0),
    iva_rate_code TEXT NOT NULL,
    is_active BOOLEAN NOT NULL DEFAULT true,
    description TEXT,
    internal_note TEXT,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'America/Guayaquil', 'YYYY-MM-DD HH24:MI:SS'),
    updated_at TEXT
  );
  CREATE UNIQUE INDEX IF NOT EXISTS services_sku_idx ON services (upper(sku));

  -- Líneas de proforma y de orden de pedido: servicio, descripción libre e IVA elegido en la línea.
  -- Un servicio ya usado no se puede borrar (RESTRICT): solo se desactiva.
  ALTER TABLE proforma_items ADD COLUMN IF NOT EXISTS service_id INTEGER REFERENCES services(id) ON DELETE RESTRICT;
  ALTER TABLE proforma_items ADD COLUMN IF NOT EXISTS custom_description TEXT;
  ALTER TABLE proforma_items ADD COLUMN IF NOT EXISTS iva_rate_code TEXT;
  ALTER TABLE sales_order_items ADD COLUMN IF NOT EXISTS service_id INTEGER REFERENCES services(id) ON DELETE RESTRICT;
  ALTER TABLE sales_order_items ADD COLUMN IF NOT EXISTS custom_description TEXT;
  ALTER TABLE sales_order_items ADD COLUMN IF NOT EXISTS iva_rate_code TEXT;
  ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS service_id INTEGER REFERENCES services(id) ON DELETE RESTRICT;
  CREATE INDEX IF NOT EXISTS sales_order_items_service_idx ON sales_order_items (service_id) WHERE service_id IS NOT NULL;
  CREATE INDEX IF NOT EXISTS invoice_items_service_idx ON invoice_items (service_id) WHERE service_id IS NOT NULL;

  -- Tipo «servicio» en las líneas. Un servicio no apunta a un producto y siempre lleva su servicio.
  ALTER TABLE proforma_items DROP CONSTRAINT IF EXISTS proforma_items_type_check;
  ALTER TABLE proforma_items ADD CONSTRAINT proforma_items_type_check CHECK (type IN ('rollo', 'funda', 'lamina', 'servicio'));
  ALTER TABLE sales_order_items DROP CONSTRAINT IF EXISTS sales_order_items_type_check;
  ALTER TABLE sales_order_items ADD CONSTRAINT sales_order_items_type_check CHECK (type IN ('rollo', 'funda', 'lamina', 'servicio'));
  ALTER TABLE proforma_items DROP CONSTRAINT IF EXISTS proforma_items_service_check;
  ALTER TABLE proforma_items ADD CONSTRAINT proforma_items_service_check
    CHECK ((type = 'servicio') = (service_id IS NOT NULL) AND (type <> 'servicio' OR product_id IS NULL));
  ALTER TABLE sales_order_items DROP CONSTRAINT IF EXISTS sales_order_items_service_check;
  ALTER TABLE sales_order_items ADD CONSTRAINT sales_order_items_service_check
    CHECK ((type = 'servicio') = (service_id IS NOT NULL) AND (type <> 'servicio' OR product_id IS NULL));

  -- La pestaña Inventario › Productos › Producción se reemplaza por Servicios. Su categoría fija se
  -- quita solo si está vacía (sin subcategorías, productos ni suministros); si tiene algo, se conserva.
  DELETE FROM categories c
  WHERE c.name = 'Producto en Producción' AND c.parent_id IS NULL
    AND NOT EXISTS (SELECT 1 FROM categories s WHERE s.parent_id = c.id)
    AND NOT EXISTS (SELECT 1 FROM products p WHERE p.category_id = c.id)
    AND NOT EXISTS (SELECT 1 FROM supplies s WHERE s.category_id = c.id);
`;
