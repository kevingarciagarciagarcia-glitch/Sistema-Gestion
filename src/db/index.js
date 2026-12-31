import pg from 'pg';
import { hashPassword } from '../password.js';
import { SUPERCIAS_ACCOUNTS } from '../accounting/superciasCatalog.js';
import { buildChart } from '../accounting/accountRules.js';
import { currentRequestUser } from '../requestContext.js';
import { ORDER_EVENTS_SQL } from './orderEventsSchema.js';
import { NOTIFICATIONS_CLEANUP_SQL, NOTIFICATIONS_SQL } from './notificationsSchema.js';
import { TICKETS_SQL } from './ticketsSchema.js';
import { DASHBOARD_SQL } from './dashboardSchema.js';
import { TRIAGE_SQL } from './triageSchema.js';
import { SERVICES_SQL } from './servicesSchema.js';
import { suggestAbbreviation, uniqueAbbreviation } from '../unitAbbreviations.js';
import { NOTIFICATION_TYPES } from '../notificationTypes.js';

const { Pool } = pg;

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error('Falta la variable de entorno DATABASE_URL con la cadena de conexión a PostgreSQL.');
}

const useSsl = process.env.PGSSL === 'false'
  ? false
  : { rejectUnauthorized: false };

const pool = new Pool({ connectionString, ssl: useSsl });

// Traduce placeholders estilo SQLite (?) al formato $1, $2... que usa pg.
function toPgSql(sql) {
  let i = 0;
  return sql.replace(/\?/g, () => `$${++i}`);
}

function prepare(sql, executor = pool) {
  const pgSql = toPgSql(sql);
  return {
    async get(...params) {
      const result = await executor.query(pgSql, params);
      return result.rows[0];
    },
    async all(...params) {
      const result = await executor.query(pgSql, params);
      return result.rows;
    },
    async run(...params) {
      const result = await executor.query(pgSql, params);
      return { changes: result.rowCount, lastInsertRowid: result.rows[0]?.id };
    }
  };
}

async function exec(sql) {
  await pool.query(sql);
}

// Transacción explícita: todas las consultas hechas con tx.prepare(...) comparten
// la misma conexión, para que BEGIN/COMMIT/ROLLBACK apliquen a todas ellas.
async function beginTransaction() {
  const client = await pool.connect();
  await client.query('BEGIN');
  // Quién hace el cambio, para el historial de estados de los pedidos (orderEventsSchema.js).
  const user = currentRequestUser();
  if (user?.userId) {
    try {
      await client.query("SELECT set_config('app.user_id', $1, true), set_config('app.username', $2, true)",
        [String(user.userId), user.username || '']);
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      client.release();
      throw err;
    }
  }
  return {
    prepare: (sql) => prepare(sql, client),
    async commit() {
      await client.query('COMMIT');
      client.release();
    },
    async rollback() {
      await client.query('ROLLBACK');
      client.release();
    }
  };
}

const db = { prepare, exec, beginTransaction };

// Plan de cuentas predeterminado (catálogo NIIF de la Superintendencia de Compañías).
// Se carga solo si la tabla está vacía, así al reiniciar no se duplica; todas las cuentas
// sembradas quedan como del sistema (no se borran, se desactivan).
export async function seedChartOfAccounts(executor = db) {
  const { n } = await executor.prepare('SELECT COUNT(*) AS n FROM accounts').get();
  if (Number(n) > 0) return 0;
  const tx = await beginTransaction();
  try {
    const idByCode = new Map();
    for (const row of buildChart(SUPERCIAS_ACCOUNTS)) {
      const info = await tx.prepare(`
        INSERT INTO accounts (code, name, parent_id, level, nature, type, is_movement, is_system, active)
        VALUES (?, ?, ?, ?, ?, ?, ?, 1, 1) RETURNING id
      `).run(row.code, row.name, row.parentCode ? idByCode.get(row.parentCode) : null, row.level, row.nature, row.type, row.is_movement);
      idByCode.set(row.code, info.lastInsertRowid);
    }
    await tx.commit();
    return idByCode.size;
  } catch (err) {
    await tx.rollback();
    throw err;
  }
}

async function initSchema() {
  await exec(`
    CREATE TABLE IF NOT EXISTS categories (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      description TEXT,
      parent_id INTEGER REFERENCES categories(id) ON DELETE CASCADE,
      is_fixed INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS units (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL UNIQUE
    );
    ALTER TABLE units ADD COLUMN IF NOT EXISTS abbreviation TEXT;

    CREATE TABLE IF NOT EXISTS warehouses (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      description TEXT
    );

    CREATE TABLE IF NOT EXISTS profiles (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      description TEXT,
      is_fixed INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS profile_permissions (
      id SERIAL PRIMARY KEY,
      profile_id INTEGER NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      window_key TEXT NOT NULL,
      action TEXT NOT NULL,
      UNIQUE (profile_id, window_key, action)
    );

    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      full_name TEXT,
      profile_id INTEGER REFERENCES profiles(id) ON DELETE SET NULL,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'America/Guayaquil', 'YYYY-MM-DD HH24:MI:SS')
    );

    CREATE TABLE IF NOT EXISTS products (
      id SERIAL PRIMARY KEY,
      sku TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
      unit_id INTEGER REFERENCES units(id) ON DELETE SET NULL,
      quantity DOUBLE PRECISION NOT NULL DEFAULT 0,
      min_stock DOUBLE PRECISION NOT NULL DEFAULT 0,
      description TEXT,
      width DOUBLE PRECISION,
      length DOUBLE PRECISION,
      thickness DOUBLE PRECISION,
      color TEXT,
      has_printing INTEGER NOT NULL DEFAULT 0,
      printing_type TEXT CHECK (printing_type IN ('serigrafia', 'flexografia')),
      printing_side TEXT CHECK (printing_side IN ('anverso', 'reverso', 'anverso_reverso')),
      printing_reference TEXT,
      printing_colors INTEGER,
      has_fuelle INTEGER NOT NULL DEFAULT 0,
      fuelle_type TEXT CHECK (fuelle_type IN ('lateral', 'fondo', 'superior_fondo')),
      fuelle_measure_1 DOUBLE PRECISION,
      fuelle_measure_2 DOUBLE PRECISION,
      spec_code TEXT,
      spec_brand TEXT,
      spec_presentation TEXT,
      created_at TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'America/Guayaquil', 'YYYY-MM-DD HH24:MI:SS')
    );

    CREATE TABLE IF NOT EXISTS supplies (
      id SERIAL PRIMARY KEY,
      code TEXT NOT NULL UNIQUE,
      description TEXT NOT NULL,
      category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
      unit_id INTEGER REFERENCES units(id) ON DELETE SET NULL,
      min_stock DOUBLE PRECISION NOT NULL DEFAULT 0,
      quantity DOUBLE PRECISION NOT NULL DEFAULT 0,
      associated_machine TEXT,
      condition TEXT,
      supplier TEXT,
      supplier_contact TEXT,
      created_at TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'America/Guayaquil', 'YYYY-MM-DD HH24:MI:SS')
    );

    CREATE TABLE IF NOT EXISTS movement_batches (
      id SERIAL PRIMARY KEY,
      type TEXT NOT NULL CHECK (type IN ('in', 'out', 'traspaso')),
      warehouse_id INTEGER REFERENCES warehouses(id) ON DELETE SET NULL,
      from_warehouse_id INTEGER REFERENCES warehouses(id) ON DELETE SET NULL,
      to_warehouse_id INTEGER REFERENCES warehouses(id) ON DELETE SET NULL,
      reason TEXT,
      load_type TEXT CHECK (load_type IN ('materia_prima', 'terminado')),
      created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'America/Guayaquil', 'YYYY-MM-DD HH24:MI:SS')
    );

    CREATE TABLE IF NOT EXISTS movements (
      id SERIAL PRIMARY KEY,
      batch_id INTEGER REFERENCES movement_batches(id) ON DELETE CASCADE,
      item_type TEXT NOT NULL DEFAULT 'product' CHECK (item_type IN ('product', 'supply')),
      product_id INTEGER REFERENCES products(id) ON DELETE CASCADE,
      supply_id INTEGER REFERENCES supplies(id) ON DELETE CASCADE,
      type TEXT NOT NULL CHECK (type IN ('in', 'out', 'traspaso')),
      quantity DOUBLE PRECISION NOT NULL CHECK (quantity > 0),
      input_unit_id INTEGER REFERENCES units(id) ON DELETE SET NULL,
      input_quantity DOUBLE PRECISION,
      warehouse_id INTEGER REFERENCES warehouses(id) ON DELETE SET NULL,
      from_warehouse_id INTEGER REFERENCES warehouses(id) ON DELETE SET NULL,
      to_warehouse_id INTEGER REFERENCES warehouses(id) ON DELETE SET NULL,
      reason TEXT,
      created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'America/Guayaquil', 'YYYY-MM-DD HH24:MI:SS'),
      CHECK (
        (item_type = 'product' AND product_id IS NOT NULL AND supply_id IS NULL) OR
        (item_type = 'supply' AND supply_id IS NOT NULL AND product_id IS NULL)
      )
    );

    CREATE TABLE IF NOT EXISTS supply_warehouse_stock (
      id SERIAL PRIMARY KEY,
      supply_id INTEGER NOT NULL REFERENCES supplies(id) ON DELETE CASCADE,
      warehouse_id INTEGER NOT NULL REFERENCES warehouses(id) ON DELETE CASCADE,
      quantity DOUBLE PRECISION NOT NULL DEFAULT 0,
      UNIQUE (supply_id, warehouse_id)
    );

    CREATE TABLE IF NOT EXISTS product_unit_conversions (
      id SERIAL PRIMARY KEY,
      product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
      base_quantity DOUBLE PRECISION NOT NULL CHECK (base_quantity > 0),
      target_unit_id INTEGER NOT NULL REFERENCES units(id) ON DELETE CASCADE,
      target_quantity DOUBLE PRECISION NOT NULL CHECK (target_quantity > 0)
    );

    CREATE TABLE IF NOT EXISTS colors (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      hex TEXT
    );

    CREATE TABLE IF NOT EXISTS product_printing_colors (
      id SERIAL PRIMARY KEY,
      product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
      position INTEGER NOT NULL,
      color_name TEXT NOT NULL,
      UNIQUE (product_id, position)
    );

    CREATE TABLE IF NOT EXISTS product_warehouse_stock (
      id SERIAL PRIMARY KEY,
      product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
      warehouse_id INTEGER NOT NULL REFERENCES warehouses(id) ON DELETE CASCADE,
      quantity DOUBLE PRECISION NOT NULL DEFAULT 0,
      UNIQUE (product_id, warehouse_id)
    );

    CREATE TABLE IF NOT EXISTS sellers (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL UNIQUE
    );

    CREATE TABLE IF NOT EXISTS sales_orders (
      id SERIAL PRIMARY KEY,
      client TEXT NOT NULL,
      proforma_number TEXT,
      order_date TEXT,
      delivery_date TEXT,
      city TEXT,
      branch TEXT,
      seller_id INTEGER REFERENCES sellers(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'America/Guayaquil', 'YYYY-MM-DD HH24:MI:SS')
    );

    CREATE TABLE IF NOT EXISTS sales_order_items (
      id SERIAL PRIMARY KEY,
      order_id INTEGER NOT NULL REFERENCES sales_orders(id) ON DELETE CASCADE,
      item_number INTEGER NOT NULL,
      source_type TEXT NOT NULL DEFAULT 'personalizado' CHECK (source_type IN ('inventario', 'personalizado')),
      product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
      product_code TEXT,
      type TEXT NOT NULL CHECK (type IN ('rollo', 'funda', 'lamina')),
      product TEXT NOT NULL,
      color TEXT,
      width DOUBLE PRECISION,
      length DOUBLE PRECISION,
      thickness DOUBLE PRECISION,
      has_fuelle INTEGER NOT NULL DEFAULT 0,
      fuelle_type TEXT CHECK (fuelle_type IN ('lateral', 'fondo', 'superior_fondo')),
      fuelle_measure_1 DOUBLE PRECISION,
      fuelle_measure_2 DOUBLE PRECISION,
      has_printing INTEGER NOT NULL DEFAULT 0,
      printing_type TEXT CHECK (printing_type IN ('serigrafia', 'flexografia')),
      printing_side TEXT CHECK (printing_side IN ('anverso', 'reverso', 'anverso_reverso')),
      printing_colors INTEGER,
      printing_colors_text TEXT,
      printing_reference TEXT,
      quantity DOUBLE PRECISION NOT NULL DEFAULT 0,
      qty_per_bundle DOUBLE PRECISION,
      qty_per_package DOUBLE PRECISION,
      total_kg DOUBLE PRECISION,
      unit_price DOUBLE PRECISION NOT NULL DEFAULT 0,
      line_total DOUBLE PRECISION NOT NULL DEFAULT 0,
      observation TEXT
    );

    CREATE TABLE IF NOT EXISTS order_dispatches (
      id SERIAL PRIMARY KEY,
      order_id INTEGER NOT NULL REFERENCES sales_orders(id) ON DELETE CASCADE,
      dispatch_date TEXT,
      reference TEXT,
      observation TEXT,
      created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'America/Guayaquil', 'YYYY-MM-DD HH24:MI:SS')
    );

    CREATE TABLE IF NOT EXISTS order_dispatch_items (
      id SERIAL PRIMARY KEY,
      dispatch_id INTEGER NOT NULL REFERENCES order_dispatches(id) ON DELETE CASCADE,
      order_item_id INTEGER NOT NULL REFERENCES sales_order_items(id) ON DELETE CASCADE,
      quantity DOUBLE PRECISION NOT NULL CHECK (quantity > 0)
    );

    CREATE TABLE IF NOT EXISTS people (
      id SERIAL PRIMARY KEY,
      type TEXT NOT NULL CHECK (type IN ('natural', 'juridico', 'sin_ruc')),
      ruc TEXT,
      cedula TEXT,
      name TEXT NOT NULL,
      commercial_name TEXT,
      phone TEXT,
      email TEXT,
      province TEXT,
      address TEXT,
      created_at TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'America/Guayaquil', 'YYYY-MM-DD HH24:MI:SS')
    );

    CREATE TABLE IF NOT EXISTS person_roles (
      id SERIAL PRIMARY KEY,
      person_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
      role TEXT NOT NULL CHECK (role IN ('cliente', 'proveedor', 'empleado', 'accionista')),
      UNIQUE (person_id, role)
    );

    -- Personas › Departamentos y cargos (.claude/Operadores.md). Códigos automáticos y consecutivos.
    CREATE SEQUENCE IF NOT EXISTS department_code_seq;
    CREATE SEQUENCE IF NOT EXISTS job_position_code_seq;

    CREATE TABLE IF NOT EXISTS departments (
      id SERIAL PRIMARY KEY,
      code INTEGER NOT NULL UNIQUE DEFAULT nextval('department_code_seq'),
      name TEXT NOT NULL UNIQUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );

    -- machine_type: área de producción del cargo (extrusora, impresora…); NULL si no es de producción.
    CREATE TABLE IF NOT EXISTS job_positions (
      id SERIAL PRIMARY KEY,
      department_id INTEGER NOT NULL REFERENCES departments(id) ON DELETE RESTRICT,
      code INTEGER NOT NULL UNIQUE DEFAULT nextval('job_position_code_seq'),
      name TEXT NOT NULL,
      machine_type TEXT CHECK (machine_type IN ('extrusora', 'impresora', 'selladora', 'troquel', 'sliter')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (department_id, name)
    );

    -- Un empleado puede tener varios cargos (por ejemplo, extrusor y sellador).
    CREATE TABLE IF NOT EXISTS person_job_positions (
      person_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
      job_position_id INTEGER NOT NULL REFERENCES job_positions(id) ON DELETE RESTRICT,
      PRIMARY KEY (person_id, job_position_id)
    );

    CREATE TABLE IF NOT EXISTS activity_log (
      id SERIAL PRIMARY KEY,
      user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      username TEXT,
      description TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'America/Guayaquil', 'YYYY-MM-DD HH24:MI:SS')
    );
  `);

  await exec(`
    CREATE SEQUENCE IF NOT EXISTS production_extrusion_number_seq;
    CREATE SEQUENCE IF NOT EXISTS production_impression_number_seq;
    CREATE SEQUENCE IF NOT EXISTS production_sealing_number_seq;

    CREATE TABLE IF NOT EXISTS production_item_plans (
      id SERIAL PRIMARY KEY,
      sales_order_item_id INTEGER NOT NULL UNIQUE REFERENCES sales_order_items(id) ON DELETE CASCADE,
      created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'America/Guayaquil', 'YYYY-MM-DD HH24:MI:SS')
    );

    CREATE TABLE IF NOT EXISTS production_orders (
      id SERIAL PRIMARY KEY,
      sales_order_item_id INTEGER REFERENCES sales_order_items(id) ON DELETE CASCADE,
      process TEXT NOT NULL CHECK (process IN ('extrusion', 'impresion', 'sellado')),
      sequence INTEGER NOT NULL CHECK (sequence BETWEEN 1 AND 3),
      status TEXT NOT NULL DEFAULT 'pendiente' CHECK (status IN ('pendiente', 'planificado', 'en_proceso', 'terminada')),
      created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'America/Guayaquil', 'YYYY-MM-DD HH24:MI:SS'),
      UNIQUE (sales_order_item_id, process)
    );

    CREATE TABLE IF NOT EXISTS extrusion_orders (
      id SERIAL PRIMARY KEY,
      production_order_id INTEGER NOT NULL UNIQUE REFERENCES production_orders(id) ON DELETE CASCADE,
      extrusion_number INTEGER NOT NULL UNIQUE DEFAULT nextval('production_extrusion_number_seq'),
      extrusion_date TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'America/Guayaquil', 'YYYY-MM-DD'),
      product_description TEXT NOT NULL,
      color TEXT,
      kg_to_produce DOUBLE PRECISION NOT NULL DEFAULT 0 CHECK (kg_to_produce >= 0),
      roll_width DOUBLE PRECISION NOT NULL DEFAULT 0 CHECK (roll_width >= 0),
      roll_width_source TEXT NOT NULL DEFAULT 'ancho' CHECK (roll_width_source IN ('ancho', 'largo', 'manual')),
      thickness DOUBLE PRECISION,
      fuelle_lateral DOUBLE PRECISION NOT NULL DEFAULT 0,
      fuelle_superior DOUBLE PRECISION NOT NULL DEFAULT 0,
      fuelle_fondo DOUBLE PRECISION NOT NULL DEFAULT 0,
      additive_uv INTEGER NOT NULL DEFAULT 0,
      additive_oxo INTEGER NOT NULL DEFAULT 0,
      additive_ab INTEGER NOT NULL DEFAULT 0,
      additive_tratado INTEGER NOT NULL DEFAULT 0,
      kg_per_stop DOUBLE PRECISION,
      instructions TEXT
    );

    CREATE TABLE IF NOT EXISTS extrusion_recipe_lines (
      id SERIAL PRIMARY KEY,
      extrusion_order_id INTEGER NOT NULL REFERENCES extrusion_orders(id) ON DELETE CASCADE,
      material TEXT NOT NULL,
      percentage DOUBLE PRECISION NOT NULL CHECK (percentage > 0 AND percentage <= 100),
      kg DOUBLE PRECISION NOT NULL CHECK (kg >= 0),
      brand TEXT,
      material_code TEXT,
      UNIQUE (extrusion_order_id, material)
    );

    CREATE TABLE IF NOT EXISTS art_codes (
      id SERIAL PRIMARY KEY,
      code TEXT NOT NULL UNIQUE,
      reference TEXT NOT NULL,
      measure TEXT,
      printed_area TEXT,
      sealing TEXT,
      sides_to_print TEXT,
      roller TEXT,
      clises TEXT,
      plate TEXT
    );

    CREATE TABLE IF NOT EXISTS impresion_orders (
      id SERIAL PRIMARY KEY,
      production_order_id INTEGER NOT NULL UNIQUE REFERENCES production_orders(id) ON DELETE CASCADE,
      extrusion_order_id INTEGER NOT NULL REFERENCES extrusion_orders(id) ON DELETE CASCADE,
      impresion_number INTEGER NOT NULL UNIQUE DEFAULT nextval('production_impression_number_seq'),
      impresion_date TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'America/Guayaquil', 'YYYY-MM-DD'),
      art_code_id INTEGER REFERENCES art_codes(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS sellado_orders (
      id SERIAL PRIMARY KEY,
      production_order_id INTEGER NOT NULL UNIQUE REFERENCES production_orders(id) ON DELETE CASCADE,
      extrusion_order_id INTEGER REFERENCES extrusion_orders(id) ON DELETE SET NULL,
      sellado_number INTEGER NOT NULL UNIQUE DEFAULT nextval('production_sealing_number_seq'),
      sellado_date TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'America/Guayaquil', 'YYYY-MM-DD'),
      is_manual INTEGER NOT NULL DEFAULT 0,
      manual_client TEXT,
      manual_product TEXT,
      manual_quantity DOUBLE PRECISION,
      manual_qty_per_bundle DOUBLE PRECISION,
      manual_qty_per_package DOUBLE PRECISION,
      manual_roll_width DOUBLE PRECISION,
      manual_thickness DOUBLE PRECISION,
      manual_fuelle_lateral DOUBLE PRECISION NOT NULL DEFAULT 0,
      manual_fuelle_superior DOUBLE PRECISION NOT NULL DEFAULT 0,
      manual_fuelle_fondo DOUBLE PRECISION NOT NULL DEFAULT 0,
      manual_total_kg DOUBLE PRECISION,
      seal_type TEXT CHECK (seal_type IN ('lateral', 'fondo', 'solo_corte')),
      sack_type TEXT CHECK (sack_type IN ('60x80', '60x90', '60x110')),
      strokes_per_minute DOUBLE PRECISION,
      observation TEXT
    );
  `);
  await exec(`
    ALTER TABLE sellado_orders ALTER COLUMN seal_type DROP NOT NULL;
    ALTER TABLE sellado_orders ALTER COLUMN sack_type DROP NOT NULL;
  `);
  // El tipo de sello de la orden de Sellado usa las mismas opciones que el «Tipo de sellado» del producto
  // (Producción › Configuración), más «Solo corte»: se guarda el nombre, ya no una clave fija.
  await exec(`
    ALTER TABLE sellado_orders DROP CONSTRAINT IF EXISTS sellado_orders_seal_type_check;
    UPDATE sellado_orders SET seal_type = CASE seal_type WHEN 'lateral' THEN 'Lateral' WHEN 'fondo' THEN 'Fondo' ELSE 'Solo corte' END
      WHERE seal_type IN ('lateral', 'fondo', 'solo_corte');
  `);

  // sales_orders se crea antes que people en este script, así que el vínculo
  // a la persona (cliente) se agrega aquí, de forma idempotente.
  await exec('ALTER TABLE sales_orders ADD COLUMN IF NOT EXISTS client_id INTEGER REFERENCES people(id) ON DELETE SET NULL');

  // Para bases ya existentes: sales_order_items fue creada antes de que existieran estos campos
  // (origen inventario/personalizado, fuelle, impresión, cantidades por bulto/paquete y observación).
  await exec("ALTER TABLE sales_order_items ADD COLUMN IF NOT EXISTS source_type TEXT NOT NULL DEFAULT 'personalizado' CHECK (source_type IN ('inventario', 'personalizado'))");
  await exec('ALTER TABLE sales_order_items ADD COLUMN IF NOT EXISTS product_id INTEGER REFERENCES products(id) ON DELETE SET NULL');
  await exec('ALTER TABLE sales_order_items ADD COLUMN IF NOT EXISTS has_fuelle INTEGER NOT NULL DEFAULT 0');
  await exec("ALTER TABLE sales_order_items ADD COLUMN IF NOT EXISTS fuelle_type TEXT CHECK (fuelle_type IN ('lateral', 'fondo', 'superior_fondo'))");
  await exec('ALTER TABLE sales_order_items ADD COLUMN IF NOT EXISTS fuelle_measure_1 DOUBLE PRECISION');
  await exec('ALTER TABLE sales_order_items ADD COLUMN IF NOT EXISTS fuelle_measure_2 DOUBLE PRECISION');
  await exec('ALTER TABLE sales_order_items ADD COLUMN IF NOT EXISTS has_printing INTEGER NOT NULL DEFAULT 0');
  await exec("ALTER TABLE sales_order_items ADD COLUMN IF NOT EXISTS printing_type TEXT CHECK (printing_type IN ('serigrafia', 'flexografia'))");
  await exec("ALTER TABLE sales_order_items ADD COLUMN IF NOT EXISTS printing_side TEXT CHECK (printing_side IN ('anverso', 'reverso', 'anverso_reverso'))");
  await exec('ALTER TABLE sales_order_items ADD COLUMN IF NOT EXISTS printing_colors INTEGER');
  await exec('ALTER TABLE sales_order_items ADD COLUMN IF NOT EXISTS printing_reference TEXT');
  await exec('ALTER TABLE sales_order_items ADD COLUMN IF NOT EXISTS qty_per_bundle DOUBLE PRECISION');
  await exec('ALTER TABLE sales_order_items ADD COLUMN IF NOT EXISTS qty_per_package DOUBLE PRECISION');
  await exec('ALTER TABLE sales_order_items ADD COLUMN IF NOT EXISTS observation TEXT');
  await exec('ALTER TABLE sales_order_items ADD COLUMN IF NOT EXISTS product_code TEXT');
  await exec('ALTER TABLE sales_order_items ADD COLUMN IF NOT EXISTS printing_colors_text TEXT');

  // Para bases ya existentes: movements fue creada antes de que existiera movement_batches.
  await exec('ALTER TABLE movements ADD COLUMN IF NOT EXISTS batch_id INTEGER REFERENCES movement_batches(id) ON DELETE CASCADE');
  // Familia de materia prima (texto libre, como Código y Marca).
  await exec('ALTER TABLE products ADD COLUMN IF NOT EXISTS spec_family TEXT');

  // Para bases ya existentes: movement_batches fue creada antes de que existiera load_type.
  await exec("ALTER TABLE movement_batches ADD COLUMN IF NOT EXISTS load_type TEXT CHECK (load_type IN ('materia_prima', 'terminado'))");

  // Configuración de la empresa: un único registro (id = 1).
  await exec(`
    CREATE TABLE IF NOT EXISTS company_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      ruc TEXT,
      business_name TEXT,
      trade_name TEXT,
      establishments TEXT,
      keeps_accounting INTEGER NOT NULL DEFAULT 0,
      special_taxpayer INTEGER NOT NULL DEFAULT 0,
      large_taxpayer INTEGER NOT NULL DEFAULT 0,
      exporter INTEGER NOT NULL DEFAULT 0,
      exporter_type TEXT CHECK (exporter_type IN ('no_habitual', 'habitual')),
      rimpe INTEGER NOT NULL DEFAULT 0,
      withholding_agent INTEGER NOT NULL DEFAULT 0,
      city TEXT,
      phones TEXT,
      address TEXT,
      decimals INTEGER NOT NULL DEFAULT 2 CHECK (decimals BETWEEN 0 AND 6),
      notification_email TEXT,
      logo_data BYTEA,
      logo_mime TEXT,
      signature_data BYTEA,
      signature_mime TEXT,
      default_warranty TEXT,
      default_payment_terms TEXT,
      updated_at TEXT
    )
  `);
  await exec('INSERT INTO company_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING');
  // Configuración de Producción: prefijo y número inicial de cada proceso, y tipos de saco.
  await exec(`
    CREATE TABLE IF NOT EXISTS production_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      extrusion_prefix TEXT NOT NULL DEFAULT 'OE-',
      extrusion_start INTEGER NOT NULL DEFAULT 1,
      sellado_prefix TEXT NOT NULL DEFAULT 'OS-',
      sellado_start INTEGER NOT NULL DEFAULT 1,
      impresion_prefix TEXT NOT NULL DEFAULT 'OI-',
      impresion_start INTEGER NOT NULL DEFAULT 1,
      troquelado_prefix TEXT NOT NULL DEFAULT 'OT-',
      troquelado_start INTEGER NOT NULL DEFAULT 1,
      sliter_prefix TEXT NOT NULL DEFAULT 'OSL-',
      sliter_start INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT
    );
    INSERT INTO production_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

    CREATE TABLE IF NOT EXISTS production_sack_types (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      position INTEGER NOT NULL DEFAULT 0
    );

    -- El tipo de saco ahora sale de production_sack_types, no de una lista fija.
    ALTER TABLE sellado_orders DROP CONSTRAINT IF EXISTS sellado_orders_sack_type_check;

    -- Código de cada orden (prefijo + número) fijado al crearla.
    ALTER TABLE extrusion_orders ADD COLUMN IF NOT EXISTS extrusion_code TEXT;
    ALTER TABLE impresion_orders ADD COLUMN IF NOT EXISTS impresion_code TEXT;
    ALTER TABLE sellado_orders ADD COLUMN IF NOT EXISTS sellado_code TEXT;
    UPDATE extrusion_orders SET extrusion_code = 'OE-' || lpad(extrusion_number::text, GREATEST(5, length(extrusion_number::text)), '0') WHERE extrusion_code IS NULL;
    UPDATE impresion_orders SET impresion_code = 'OI-' || lpad(impresion_number::text, GREATEST(5, length(impresion_number::text)), '0') WHERE impresion_code IS NULL;
    UPDATE sellado_orders SET sellado_code = 'OS-' || lpad(sellado_number::text, GREATEST(5, length(sellado_number::text)), '0') WHERE sellado_code IS NULL;
  `);
  const { n: sackTypeCount } = await prepare('SELECT COUNT(*) AS n FROM production_sack_types').get();
  if (Number(sackTypeCount) === 0) {
    await exec(`INSERT INTO production_sack_types (name, position) VALUES ('60x80', 1), ('60x90', 2), ('60x110', 3)`);
  }

  // Extrusión: aditivos y materiales de la receta se administran en Configuración de Producción;
  // cada material de la receta toma una materia prima de bodega, cuyo stock queda reservado.
  await exec(`
    CREATE TABLE IF NOT EXISTS production_additives (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      position INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS production_materials (
      id SERIAL PRIMARY KEY,
      key TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      position INTEGER NOT NULL DEFAULT 0,
      active BOOLEAN NOT NULL DEFAULT true
    );
    ALTER TABLE extrusion_orders ADD COLUMN IF NOT EXISTS additives TEXT[];
    UPDATE extrusion_orders SET additives = array_remove(ARRAY[
      CASE WHEN additive_uv = 1 THEN 'UV' END,
      CASE WHEN additive_oxo = 1 THEN 'OXO' END,
      CASE WHEN additive_ab = 1 THEN 'AB' END,
      CASE WHEN additive_tratado = 1 THEN 'Tratado' END
    ], NULL) WHERE additives IS NULL;
    ALTER TABLE extrusion_orders ALTER COLUMN additives SET DEFAULT '{}';
    ALTER TABLE extrusion_recipe_lines ADD COLUMN IF NOT EXISTS product_id INTEGER REFERENCES products(id) ON DELETE SET NULL;
    CREATE INDEX IF NOT EXISTS extrusion_recipe_lines_product_idx ON extrusion_recipe_lines (product_id) WHERE product_id IS NOT NULL;
  `);
  const { n: additiveCount } = await prepare('SELECT COUNT(*) AS n FROM production_additives').get();
  if (Number(additiveCount) === 0) {
    await exec(`INSERT INTO production_additives (name, position) VALUES ('UV', 1), ('OXO', 2), ('AB', 3), ('Tratado', 4) ON CONFLICT (name) DO NOTHING`);
  }
  const { n: materialCount } = await prepare('SELECT COUNT(*) AS n FROM production_materials').get();
  if (Number(materialCount) === 0) {
    await exec(`
      INSERT INTO production_materials (key, name, position) VALUES
        ('alta_virgen', 'Alta virgen', 1), ('baja_virgen', 'Baja virgen', 2), ('lineal_virgen', 'Lineal virgen', 3),
        ('metaloceno', 'Metaloceno', 4), ('peletizado', 'Peletizado', 5), ('chicle', 'Chicle', 6),
        ('reprocesado', 'Reprocesado', 7), ('fill1', 'Fill1', 8), ('carbonato', 'Carbonato', 9),
        ('pigmento', 'Pigmento', 10), ('antiblock', 'Antiblock', 11)
      ON CONFLICT (key) DO NOTHING
    `);
  }

  // Composición del producto terminado: opciones de «Tipo de resina» (una por producto) y
  // «Tipo de uso» (varias, con porcentaje). Se configuran en Producción › Configuración. En el
  // producto se guarda el nombre: quitar una opción no cambia los productos que ya la usan.
  await exec(`
    CREATE TABLE IF NOT EXISTS product_attribute_options (
      id SERIAL PRIMARY KEY,
      kind TEXT NOT NULL CHECK (kind IN ('resina', 'uso')),
      name TEXT NOT NULL,
      position INTEGER NOT NULL DEFAULT 0,
      active BOOLEAN NOT NULL DEFAULT true
    );
    CREATE UNIQUE INDEX IF NOT EXISTS product_attribute_options_name_idx ON product_attribute_options (kind, lower(name));
    ALTER TABLE products ADD COLUMN IF NOT EXISTS resin_type TEXT;
    CREATE TABLE IF NOT EXISTS product_use_types (
      product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
      position INTEGER NOT NULL,
      name TEXT NOT NULL,
      percent NUMERIC(5,2) NOT NULL CHECK (percent > 0 AND percent <= 100),
      PRIMARY KEY (product_id, position)
    );
  `);
  const { n: attributeOptionCount } = await prepare('SELECT COUNT(*) AS n FROM product_attribute_options').get();
  if (Number(attributeOptionCount) === 0) {
    await exec(`
      INSERT INTO product_attribute_options (kind, name, position) VALUES
        ('resina', 'Alta Densidad', 1), ('resina', 'Baja Densidad', 2),
        ('uso', 'Material Virgen', 1), ('uso', 'Material Reciclado', 2)
    `);
  }
  // Tipo de sellado del producto terminado (uno por producto): opciones iniciales Lateral y Fondo.
  await exec(`
    ALTER TABLE product_attribute_options DROP CONSTRAINT IF EXISTS product_attribute_options_kind_check;
    ALTER TABLE product_attribute_options ADD CONSTRAINT product_attribute_options_kind_check CHECK (kind IN ('resina', 'uso', 'sellado'));
    ALTER TABLE products ADD COLUMN IF NOT EXISTS sealing_type TEXT;
    INSERT INTO product_attribute_options (kind, name, position)
      SELECT v.kind, v.name, v.position FROM (VALUES ('sellado', 'Lateral', 1), ('sellado', 'Fondo', 2)) AS v(kind, name, position)
      WHERE NOT EXISTS (SELECT 1 FROM product_attribute_options WHERE kind = 'sellado');
  `);

  // Personas: tipo Extranjero, ciudad, datos comerciales y detalles de entrega del cliente.
  await exec(`
    ALTER TABLE people DROP CONSTRAINT IF EXISTS people_type_check;
    ALTER TABLE people ADD CONSTRAINT people_type_check CHECK (type IN ('natural', 'juridico', 'sin_ruc', 'extranjero'));
    ALTER TABLE people ADD COLUMN IF NOT EXISTS passport TEXT;
    ALTER TABLE people ADD COLUMN IF NOT EXISTS city TEXT;
    ALTER TABLE people ADD COLUMN IF NOT EXISTS payment_days INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE people ADD COLUMN IF NOT EXISTS credit_amount DOUBLE PRECISION NOT NULL DEFAULT 0;
    ALTER TABLE people ADD COLUMN IF NOT EXISTS client_category TEXT;
    ALTER TABLE people ADD COLUMN IF NOT EXISTS seller_id INTEGER REFERENCES sellers(id) ON DELETE SET NULL;
    ALTER TABLE people ADD COLUMN IF NOT EXISTS invoice_cutoff_day INTEGER CHECK (invoice_cutoff_day BETWEEN 1 AND 31);
    ALTER TABLE people ADD COLUMN IF NOT EXISTS delivery_contact TEXT;
    ALTER TABLE people ADD COLUMN IF NOT EXISTS delivery_phone TEXT;
    ALTER TABLE people ADD COLUMN IF NOT EXISTS delivery_days TEXT;
    ALTER TABLE people ADD COLUMN IF NOT EXISTS delivery_time_from TEXT;
    ALTER TABLE people ADD COLUMN IF NOT EXISTS delivery_time_to TEXT;
    ALTER TABLE people ADD COLUMN IF NOT EXISTS delivery_address TEXT;
    ALTER TABLE people ADD COLUMN IF NOT EXISTS has_branches INTEGER NOT NULL DEFAULT 0;

    CREATE TABLE IF NOT EXISTS person_branches (
      id SERIAL PRIMARY KEY,
      person_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
      position INTEGER NOT NULL,
      address TEXT NOT NULL,
      manager_name TEXT NOT NULL,
      manager_phone TEXT NOT NULL,
      UNIQUE (person_id, position)
    );
  `);

  // Bodega de la que salen los despachos de Logística (egreso automático).
  await exec('ALTER TABLE company_settings ADD COLUMN IF NOT EXISTS dispatch_warehouse_id INTEGER REFERENCES warehouses(id) ON DELETE SET NULL');
  // Hoja de salida generada por cada despacho y unidad elegida en cada línea.
  await exec('ALTER TABLE order_dispatches ADD COLUMN IF NOT EXISTS movement_batch_id INTEGER REFERENCES movement_batches(id) ON DELETE SET NULL');
  await exec('ALTER TABLE order_dispatch_items ADD COLUMN IF NOT EXISTS input_unit_id INTEGER REFERENCES units(id) ON DELETE SET NULL');

  // Artes de impresión: código automático (prefijo en production_settings + secuencia),
  // fecha de recepción, cliente, código de barras, máquina, colores y PDF del diseño.
  // Los artes creados antes conservan el código que se escribió a mano.
  await exec(`
    CREATE SEQUENCE IF NOT EXISTS art_code_number_seq;
    ALTER TABLE production_settings ADD COLUMN IF NOT EXISTS arte_prefix TEXT NOT NULL DEFAULT 'ART-';
    ALTER TABLE production_settings ADD COLUMN IF NOT EXISTS arte_start INTEGER NOT NULL DEFAULT 1;

    ALTER TABLE art_codes ADD COLUMN IF NOT EXISTS art_number INTEGER UNIQUE;
    ALTER TABLE art_codes ADD COLUMN IF NOT EXISTS received_date TEXT;
    ALTER TABLE art_codes ADD COLUMN IF NOT EXISTS client_id INTEGER REFERENCES people(id) ON DELETE SET NULL;
    ALTER TABLE art_codes ADD COLUMN IF NOT EXISTS client_name TEXT;
    ALTER TABLE art_codes ADD COLUMN IF NOT EXISTS barcode TEXT;
    ALTER TABLE art_codes ADD COLUMN IF NOT EXISTS machine TEXT;
    ALTER TABLE art_codes ADD COLUMN IF NOT EXISTS created_at TEXT DEFAULT to_char(now() AT TIME ZONE 'America/Guayaquil', 'YYYY-MM-DD HH24:MI:SS');

    -- «Lados a imprimir» pasa a ser una lista: se normalizan los textos que ya coinciden.
    UPDATE art_codes SET sides_to_print = 'Anverso' WHERE lower(trim(sides_to_print)) = 'anverso';
    UPDATE art_codes SET sides_to_print = 'Reverso' WHERE lower(trim(sides_to_print)) = 'reverso';
    UPDATE art_codes SET sides_to_print = 'Anverso y Reverso' WHERE lower(trim(sides_to_print)) IN ('anverso y reverso', 'anverso/reverso', 'ambos');

    CREATE TABLE IF NOT EXISTS art_code_colors (
      id SERIAL PRIMARY KEY,
      art_code_id INTEGER NOT NULL REFERENCES art_codes(id) ON DELETE CASCADE,
      position INTEGER NOT NULL,
      color_name TEXT,
      color_code TEXT,
      CHECK (color_name IS NOT NULL OR color_code IS NOT NULL),
      UNIQUE (art_code_id, position)
    );

    -- El PDF va en su propia tabla para que las consultas de artes no lo carguen.
    CREATE TABLE IF NOT EXISTS art_code_designs (
      art_code_id INTEGER PRIMARY KEY REFERENCES art_codes(id) ON DELETE CASCADE,
      file_name TEXT NOT NULL,
      size INTEGER NOT NULL,
      data BYTEA NOT NULL,
      uploaded_at TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'America/Guayaquil', 'YYYY-MM-DD HH24:MI:SS')
    );
  `);

  // Transportes (módulo Personas). El código (TR-00001) sale de su propia secuencia,
  // así un código no se reutiliza aunque se elimine el transporte.
  await exec(`
    CREATE SEQUENCE IF NOT EXISTS transport_code_seq;

    CREATE TABLE IF NOT EXISTS transports (
      id SERIAL PRIMARY KEY,
      code TEXT NOT NULL UNIQUE DEFAULT ('TR-' || lpad(nextval('transport_code_seq')::text, 5, '0')),
      id_number TEXT,
      name TEXT NOT NULL,
      contact_name TEXT NOT NULL,
      contact_phone TEXT NOT NULL,
      location_url TEXT NOT NULL,
      service_from TEXT NOT NULL,
      service_to TEXT NOT NULL,
      departure_days TEXT NOT NULL,
      reception_from TEXT NOT NULL,
      reception_to TEXT NOT NULL,
      departure_times TEXT NOT NULL,
      insured INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'America/Guayaquil', 'YYYY-MM-DD HH24:MI:SS')
    );

    CREATE TABLE IF NOT EXISTS transport_destinations (
      id SERIAL PRIMARY KEY,
      transport_id INTEGER NOT NULL REFERENCES transports(id) ON DELETE CASCADE,
      position INTEGER NOT NULL,
      name TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS transport_rates (
      id SERIAL PRIMARY KEY,
      transport_id INTEGER NOT NULL REFERENCES transports(id) ON DELETE CASCADE,
      position INTEGER NOT NULL,
      unit TEXT NOT NULL,
      price DOUBLE PRECISION NOT NULL CHECK (price > 0)
    );
  `);

  // Orden de pedido: detalles adicionales (observación general, forma de entrega,
  // transporte de Logística y forma de pago del flete).
  await exec(`
    ALTER TABLE sales_orders ADD COLUMN IF NOT EXISTS general_observation TEXT;
    ALTER TABLE sales_orders ADD COLUMN IF NOT EXISTS delivery_method TEXT CHECK (delivery_method IN ('encomienda', 'carga_pesada', 'interno'));
    ALTER TABLE sales_orders ADD COLUMN IF NOT EXISTS transport_id INTEGER REFERENCES transports(id) ON DELETE SET NULL;
    ALTER TABLE sales_orders ADD COLUMN IF NOT EXISTS transport_name TEXT;
    ALTER TABLE sales_orders ADD COLUMN IF NOT EXISTS transport_payment TEXT CHECK (transport_payment IN ('flete_al_cobro', 'flete_pagado'));
  `);

  // Imagen de referencia de impresión de los productos personalizados del pedido.
  // Se sube antes de guardar la orden; las que nunca se asocian a una línea se limpian.
  await exec(`
    CREATE TABLE IF NOT EXISTS sales_item_images (
      id SERIAL PRIMARY KEY,
      data BYTEA NOT NULL,
      mime TEXT NOT NULL,
      filename TEXT NOT NULL,
      size INTEGER NOT NULL,
      created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    ALTER TABLE sales_order_items ADD COLUMN IF NOT EXISTS printing_image_id INTEGER REFERENCES sales_item_images(id) ON DELETE SET NULL;
    -- Al guardar el personalizado en inventario, la imagen queda también en la ficha del producto.
    ALTER TABLE products ADD COLUMN IF NOT EXISTS printing_image_id INTEGER REFERENCES sales_item_images(id) ON DELETE SET NULL;
  `);

  // Etiquetas guardadas y tipo de producto (Funda, Rollo, Lámina) del producto terminado.
  await exec(`
    CREATE TABLE IF NOT EXISTS product_labels (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    ALTER TABLE products ADD COLUMN IF NOT EXISTS product_type TEXT CHECK (product_type IN ('funda', 'rollo', 'lamina'));
    ALTER TABLE products ADD COLUMN IF NOT EXISTS label_id INTEGER REFERENCES product_labels(id) ON DELETE SET NULL;
    ALTER TABLE sales_order_items ADD COLUMN IF NOT EXISTS label_id INTEGER REFERENCES product_labels(id) ON DELETE SET NULL;
  `);

  // Cada línea del pedido decide si se fabrica (pasa a Producción) o se despacha del stock,
  // aparte de si el producto está en el catálogo. Las líneas antiguas se completan según su origen.
  await exec(`
    ALTER TABLE sales_order_items ADD COLUMN IF NOT EXISTS fulfillment TEXT CHECK (fulfillment IN ('producir', 'stock'));
    UPDATE sales_order_items SET fulfillment = CASE WHEN source_type = 'inventario' THEN 'stock' ELSE 'producir' END WHERE fulfillment IS NULL;
    ALTER TABLE sales_order_items ALTER COLUMN fulfillment SET DEFAULT 'producir';
    ALTER TABLE sales_order_items ALTER COLUMN fulfillment SET NOT NULL;
    -- Productos creados desde la orden de pedido (personalizados): se pueden modificar desde la orden.
    ALTER TABLE products ADD COLUMN IF NOT EXISTS created_from_order BOOLEAN NOT NULL DEFAULT false;
  `);

  // Ventas › Proformas: cotización al cliente con las mismas líneas que la orden de pedido,
  // condiciones comerciales, IVA, PDF y envío por correo o WhatsApp. Se puede convertir en orden de pedido.
  await exec(`
    CREATE SEQUENCE IF NOT EXISTS proforma_number_seq;
    CREATE TABLE IF NOT EXISTS proformas (
      id SERIAL PRIMARY KEY,
      number INTEGER NOT NULL UNIQUE,
      code TEXT NOT NULL UNIQUE,
      client TEXT NOT NULL,
      client_id INTEGER REFERENCES people(id) ON DELETE SET NULL,
      client_ruc TEXT,
      client_address TEXT,
      contact_name TEXT,
      contact_email TEXT,
      contact_phone TEXT,
      city TEXT,
      branch TEXT,
      seller_id INTEGER REFERENCES sellers(id) ON DELETE SET NULL,
      issue_date TEXT NOT NULL,
      validity_days INTEGER NOT NULL DEFAULT 15 CHECK (validity_days BETWEEN 1 AND 365),
      valid_until TEXT NOT NULL,
      delivery_days INTEGER CHECK (delivery_days BETWEEN 0 AND 365),
      payment_terms TEXT,
      advance_pct DOUBLE PRECISION NOT NULL DEFAULT 0 CHECK (advance_pct BETWEEN 0 AND 100),
      warranty TEXT,
      quantity_tolerance DOUBLE PRECISION NOT NULL DEFAULT 0 CHECK (quantity_tolerance BETWEEN 0 AND 50),
      general_observation TEXT,
      delivery_method TEXT CHECK (delivery_method IN ('encomienda', 'carga_pesada', 'interno')),
      transport_id INTEGER REFERENCES transports(id) ON DELETE SET NULL,
      transport_name TEXT,
      transport_payment TEXT CHECK (transport_payment IN ('flete_al_cobro', 'flete_pagado')),
      discount_pct DOUBLE PRECISION NOT NULL DEFAULT 0 CHECK (discount_pct BETWEEN 0 AND 100),
      iva_pct DOUBLE PRECISION NOT NULL DEFAULT 15 CHECK (iva_pct BETWEEN 0 AND 100),
      subtotal DOUBLE PRECISION NOT NULL DEFAULT 0,
      discount DOUBLE PRECISION NOT NULL DEFAULT 0,
      taxable DOUBLE PRECISION NOT NULL DEFAULT 0,
      iva DOUBLE PRECISION NOT NULL DEFAULT 0,
      total DOUBLE PRECISION NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'borrador' CHECK (status IN ('borrador', 'enviada', 'aceptada', 'aprobada', 'rechazada', 'convertida')),
      status_note TEXT,
      sales_order_id INTEGER REFERENCES sales_orders(id) ON DELETE SET NULL,
      share_token TEXT NOT NULL UNIQUE,
      created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'America/Guayaquil', 'YYYY-MM-DD HH24:MI:SS'),
      updated_at TEXT
    );
    CREATE TABLE IF NOT EXISTS proforma_items (
      id SERIAL PRIMARY KEY,
      proforma_id INTEGER NOT NULL REFERENCES proformas(id) ON DELETE CASCADE,
      item_number INTEGER NOT NULL,
      source_type TEXT NOT NULL DEFAULT 'personalizado' CHECK (source_type IN ('inventario', 'personalizado')),
      product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
      product_code TEXT,
      type TEXT NOT NULL CHECK (type IN ('rollo', 'funda', 'lamina')),
      product TEXT NOT NULL,
      color TEXT,
      width DOUBLE PRECISION,
      length DOUBLE PRECISION,
      thickness DOUBLE PRECISION,
      has_fuelle INTEGER NOT NULL DEFAULT 0,
      fuelle_type TEXT CHECK (fuelle_type IN ('lateral', 'fondo', 'superior_fondo')),
      fuelle_measure_1 DOUBLE PRECISION,
      fuelle_measure_2 DOUBLE PRECISION,
      has_printing INTEGER NOT NULL DEFAULT 0,
      printing_type TEXT CHECK (printing_type IN ('serigrafia', 'flexografia')),
      printing_side TEXT CHECK (printing_side IN ('anverso', 'reverso', 'anverso_reverso')),
      printing_colors INTEGER,
      printing_colors_text TEXT,
      printing_reference TEXT,
      printing_image_id INTEGER REFERENCES sales_item_images(id) ON DELETE SET NULL,
      quantity DOUBLE PRECISION NOT NULL DEFAULT 0,
      qty_per_bundle DOUBLE PRECISION,
      qty_per_package DOUBLE PRECISION,
      total_kg DOUBLE PRECISION,
      unit_price DOUBLE PRECISION NOT NULL DEFAULT 0,
      line_total DOUBLE PRECISION NOT NULL DEFAULT 0,
      observation TEXT,
      label_id INTEGER REFERENCES product_labels(id) ON DELETE SET NULL,
      fulfillment TEXT NOT NULL DEFAULT 'producir' CHECK (fulfillment IN ('producir', 'stock'))
    );
    CREATE INDEX IF NOT EXISTS proforma_items_proforma_idx ON proforma_items (proforma_id);
    -- Historial de envíos (correo, WhatsApp, descarga del enlace).
    CREATE TABLE IF NOT EXISTS proforma_sends (
      id SERIAL PRIMARY KEY,
      proforma_id INTEGER NOT NULL REFERENCES proformas(id) ON DELETE CASCADE,
      channel TEXT NOT NULL CHECK (channel IN ('correo', 'whatsapp', 'enlace')),
      recipient TEXT,
      ok BOOLEAN NOT NULL DEFAULT true,
      error TEXT,
      created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'America/Guayaquil', 'YYYY-MM-DD HH24:MI:SS')
    );
    CREATE INDEX IF NOT EXISTS proforma_sends_proforma_idx ON proforma_sends (proforma_id);
    -- Configuración de la proforma en «Datos de la empresa».
    ALTER TABLE company_settings ADD COLUMN IF NOT EXISTS proforma_prefix TEXT NOT NULL DEFAULT 'PF-';
    ALTER TABLE company_settings ADD COLUMN IF NOT EXISTS proforma_validity_days INTEGER NOT NULL DEFAULT 15;
    ALTER TABLE company_settings ADD COLUMN IF NOT EXISTS iva_rate DOUBLE PRECISION NOT NULL DEFAULT 15;
    ALTER TABLE company_settings ADD COLUMN IF NOT EXISTS company_email TEXT;
    ALTER TABLE company_settings ADD COLUMN IF NOT EXISTS website TEXT;
    ALTER TABLE company_settings ADD COLUMN IF NOT EXISTS bank_accounts TEXT;
    ALTER TABLE company_settings ADD COLUMN IF NOT EXISTS proforma_terms TEXT;
    -- Colores de los documentos PDF elegidos a mano; vacíos = se toman del logo.
    ALTER TABLE company_settings ADD COLUMN IF NOT EXISTS pdf_color_primary TEXT;
    ALTER TABLE company_settings ADD COLUMN IF NOT EXISTS pdf_color_accent TEXT;

    -- Aprobación: cada vendedor se vincula a su usuario del sistema; solo ese usuario aprueba sus proformas.
    ALTER TABLE sellers ADD COLUMN IF NOT EXISTS user_id INTEGER UNIQUE REFERENCES users(id) ON DELETE SET NULL;
    -- Firma de presentación de cada vendedor (sale en el PDF de sus proformas en lugar de la firma de la empresa).
    ALTER TABLE sellers ADD COLUMN IF NOT EXISTS title TEXT;
    ALTER TABLE sellers ADD COLUMN IF NOT EXISTS phone TEXT;
    ALTER TABLE sellers ADD COLUMN IF NOT EXISTS email TEXT;
    ALTER TABLE sellers ADD COLUMN IF NOT EXISTS signature_data BYTEA;
    ALTER TABLE sellers ADD COLUMN IF NOT EXISTS signature_mime TEXT;
    ALTER TABLE sellers ADD COLUMN IF NOT EXISTS signature_updated_at TEXT;
    ALTER TABLE proformas ADD COLUMN IF NOT EXISTS approved_by INTEGER REFERENCES users(id) ON DELETE SET NULL;
    ALTER TABLE proformas ADD COLUMN IF NOT EXISTS approved_at TEXT;
    -- Descuento por producto (%): la línea vale cantidad x precio x (1 - descuento). Pasa de la proforma a la orden.
    ALTER TABLE proforma_items ADD COLUMN IF NOT EXISTS discount_pct DOUBLE PRECISION NOT NULL DEFAULT 0;
    ALTER TABLE sales_order_items ADD COLUMN IF NOT EXISTS discount_pct DOUBLE PRECISION NOT NULL DEFAULT 0;
    ALTER TABLE proformas DROP CONSTRAINT IF EXISTS proformas_status_check;
    ALTER TABLE proformas ADD CONSTRAINT proformas_status_check
      CHECK (status IN ('borrador', 'enviada', 'aceptada', 'aprobada', 'rechazada', 'convertida'));
    -- Usuarios que aprueban las proformas (Administracion > Datos de la empresa).
    CREATE TABLE IF NOT EXISTS proforma_approvers (
      user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE
    );
    -- Aceptacion del cliente desde el enlace: nombre, cedula/RUC, firma dibujada, fecha e IP.
    ALTER TABLE proformas ADD COLUMN IF NOT EXISTS client_accepted_name TEXT;
    ALTER TABLE proformas ADD COLUMN IF NOT EXISTS client_accepted_doc TEXT;
    ALTER TABLE proformas ADD COLUMN IF NOT EXISTS client_signature_data BYTEA;
    ALTER TABLE proformas ADD COLUMN IF NOT EXISTS client_accepted_at TEXT;
    ALTER TABLE proformas ADD COLUMN IF NOT EXISTS client_accepted_ip TEXT;
  `);

  // Producción › Conf. de Máquinas: cada máquina con su tipo, número correlativo por tipo y su configuración.
  await exec(`
    CREATE TABLE IF NOT EXISTS machines (
      id SERIAL PRIMARY KEY,
      type TEXT NOT NULL,
      number INTEGER NOT NULL,
      name TEXT,
      specs JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (type, number)
    );
  `);

  // Producción › Planificar producción (Modelo de Despacho por Máquina).
  // Estado «planificado»: en bases existentes se reemplaza la restricción anterior del estado.
  await exec(`
    DO $$
    DECLARE c RECORD;
    BEGIN
      FOR c IN
        SELECT conname FROM pg_constraint
        WHERE conrelid = 'production_orders'::regclass AND contype = 'c'
          AND pg_get_constraintdef(oid) LIKE '%status%' AND pg_get_constraintdef(oid) NOT LIKE '%planificado%'
      LOOP
        EXECUTE format('ALTER TABLE production_orders DROP CONSTRAINT %I', c.conname);
      END LOOP;
      IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'production_orders'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%planificado%'
      ) THEN
        ALTER TABLE production_orders ADD CONSTRAINT production_orders_status_check
          CHECK (status IN ('pendiente', 'planificado', 'en_proceso', 'terminada'));
      END IF;
    END $$;
  `);
  await exec(`
    ALTER TABLE machines ADD COLUMN IF NOT EXISTS operational_status TEXT NOT NULL DEFAULT 'en_marcha'
      CHECK (operational_status IN ('en_marcha', 'en_preparacion', 'detenida', 'mantenimiento'));

    -- OP asignada a una máquina: posición 0 = dentro de la máquina (en proceso); 1..n = cola (planificado).
    CREATE TABLE IF NOT EXISTS machine_assignments (
      id SERIAL PRIMARY KEY,
      machine_id INTEGER NOT NULL REFERENCES machines(id) ON DELETE CASCADE,
      production_order_id INTEGER NOT NULL UNIQUE REFERENCES production_orders(id) ON DELETE CASCADE,
      queue_position INTEGER NOT NULL CHECK (queue_position >= 0),
      assigned_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      assigned_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      started_at TIMESTAMPTZ,
      CONSTRAINT machine_assignments_position_unique UNIQUE (machine_id, queue_position) DEFERRABLE INITIALLY DEFERRED
    );
    CREATE UNIQUE INDEX IF NOT EXISTS machine_assignments_one_active ON machine_assignments (machine_id) WHERE queue_position = 0;

    -- Lo producido por cada máquina (al completar la OP activa).
    CREATE TABLE IF NOT EXISTS machine_order_history (
      id SERIAL PRIMARY KEY,
      machine_id INTEGER REFERENCES machines(id) ON DELETE SET NULL,
      production_order_id INTEGER REFERENCES production_orders(id) ON DELETE SET NULL,
      started_at TIMESTAMPTZ,
      finished_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      finished_by INTEGER REFERENCES users(id) ON DELETE SET NULL
    );
  `);

  // Planificar producción › Por turno (.claude/PlanificacionT.md).
  await exec(`
    CREATE TABLE IF NOT EXISTS production_shifts (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      code TEXT NOT NULL UNIQUE,
      start_time TEXT NOT NULL,               -- HH:MM; si end_time <= start_time termina al día siguiente
      end_time TEXT NOT NULL,
      break_minutes INTEGER NOT NULL DEFAULT 0 CHECK (break_minutes >= 0),
      weekdays INTEGER[] NOT NULL DEFAULT '{1,2,3,4,5,6}',  -- 1 = lunes … 7 = domingo
      color TEXT NOT NULL DEFAULT '#0ea5e9',
      sort_order INTEGER NOT NULL DEFAULT 0,
      active BOOLEAN NOT NULL DEFAULT true
    );
    INSERT INTO production_shifts (name, code, start_time, end_time, break_minutes, weekdays, color, sort_order)
    SELECT * FROM (VALUES
      ('Día', 'D', '07:00', '19:00', 60, '{1,2,3,4,5,6}'::int[], '#f59e0b', 1),
      ('Noche', 'N', '19:00', '07:00', 60, '{1,2,3,4,5,6}'::int[], '#6366f1', 2)
    ) AS v WHERE NOT EXISTS (SELECT 1 FROM production_shifts);

    ALTER TABLE production_settings ADD COLUMN IF NOT EXISTS shift_params JSONB NOT NULL DEFAULT '{}';

    CREATE TABLE IF NOT EXISTS shift_slots (
      id SERIAL PRIMARY KEY,
      machine_id INTEGER NOT NULL REFERENCES machines(id) ON DELETE CASCADE,
      shift_id INTEGER NOT NULL REFERENCES production_shifts(id) ON DELETE RESTRICT,
      work_date DATE NOT NULL,                -- fecha en la que inicia el turno
      operator_id INTEGER REFERENCES people(id) ON DELETE RESTRICT,
      helper_id INTEGER REFERENCES people(id) ON DELETE SET NULL,
      status TEXT NOT NULL DEFAULT 'abierto' CHECK (status IN ('abierto', 'en_curso', 'cerrado')),
      downtime_minutes INTEGER NOT NULL DEFAULT 0 CHECK (downtime_minutes >= 0),
      downtime_reason TEXT,
      notes TEXT,
      started_at TIMESTAMPTZ,
      closed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      closed_at TIMESTAMPTZ,
      UNIQUE (machine_id, shift_id, work_date),
      CONSTRAINT shift_slots_helper_check CHECK (helper_id IS NULL OR helper_id <> operator_id)
    );

    CREATE TABLE IF NOT EXISTS shift_allocations (
      id SERIAL PRIMARY KEY,
      shift_slot_id INTEGER NOT NULL REFERENCES shift_slots(id) ON DELETE CASCADE,
      production_order_id INTEGER NOT NULL REFERENCES production_orders(id) ON DELETE CASCADE,
      sequence INTEGER NOT NULL CHECK (sequence >= 1),
      planned_qty NUMERIC(12,2) NOT NULL CHECK (planned_qty > 0),
      unit TEXT NOT NULL CHECK (unit IN ('kg', 'millar')),
      planned_minutes INTEGER NOT NULL CHECK (planned_minutes >= 0),
      minutes_manual BOOLEAN NOT NULL DEFAULT false,
      produced_qty NUMERIC(12,2) CHECK (produced_qty >= 0),
      assigned_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      assigned_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (shift_slot_id, production_order_id),
      CONSTRAINT shift_allocations_seq_unique UNIQUE (shift_slot_id, sequence) DEFERRABLE INITIALLY DEFERRED
    );
    CREATE INDEX IF NOT EXISTS shift_allocations_po ON shift_allocations (production_order_id);

    ALTER TABLE machine_order_history ADD COLUMN IF NOT EXISTS shift_slot_id INTEGER REFERENCES shift_slots(id) ON DELETE SET NULL;
  `);

  // Registro de producción: rollos y bultos pesados (.claude/Registros.md).
  await exec(`
    CREATE TABLE IF NOT EXISTS production_tares (
      id SERIAL PRIMARY KEY,
      area TEXT NOT NULL CHECK (area IN ('extrusion', 'impresion', 'sellado')),
      name TEXT NOT NULL,
      kg NUMERIC(10,2) NOT NULL CHECK (kg >= 0),
      is_default BOOLEAN NOT NULL DEFAULT false,
      active BOOLEAN NOT NULL DEFAULT true,
      UNIQUE (area, name)
    );

    CREATE TABLE IF NOT EXISTS production_records (
      id SERIAL PRIMARY KEY,
      code TEXT NOT NULL UNIQUE,                    -- R-00056-009 / I-... / B-...
      production_order_id INTEGER NOT NULL REFERENCES production_orders(id) ON DELETE CASCADE,
      machine_id INTEGER REFERENCES machines(id) ON DELETE SET NULL,
      shift_slot_id INTEGER REFERENCES shift_slots(id) ON DELETE SET NULL,
      piece_type TEXT NOT NULL CHECK (piece_type IN ('rollo', 'bulto')),
      sequence INTEGER NOT NULL CHECK (sequence >= 1),
      gross_kg NUMERIC(10,2) NOT NULL CHECK (gross_kg > 0),
      tare_applied BOOLEAN NOT NULL DEFAULT false,
      tare_id INTEGER REFERENCES production_tares(id) ON DELETE SET NULL,
      tare_kg NUMERIC(10,2) NOT NULL DEFAULT 0 CHECK (tare_kg >= 0),
      net_kg NUMERIC(10,2) NOT NULL CHECK (net_kg > 0),
      units INTEGER CHECK (units > 0),              -- sellado: fundas del bulto
      source_record_id INTEGER REFERENCES production_records(id) ON DELETE RESTRICT, -- impresión -> rollo de extrusión
      is_additional BOOLEAN NOT NULL DEFAULT false,
      additional_reason TEXT,
      source TEXT NOT NULL DEFAULT 'teclado' CHECK (source IN ('balanza', 'teclado', 'manual')),
      operator_id INTEGER REFERENCES people(id) ON DELETE SET NULL,
      status TEXT NOT NULL DEFAULT 'valido' CHECK (status IN ('valido', 'anulado')),
      void_reason TEXT,
      voided_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      voided_at TIMESTAMPTZ,
      edit_reason TEXT,
      edited_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      edited_at TIMESTAMPTZ,
      labels_printed INTEGER NOT NULL DEFAULT 0,
      created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (production_order_id, sequence)
    );
    CREATE INDEX IF NOT EXISTS production_records_created ON production_records (created_at);
    CREATE INDEX IF NOT EXISTS production_records_slot ON production_records (shift_slot_id);
    -- Un rollo de extrusión se imprime una sola vez (entre registros válidos).
    CREATE UNIQUE INDEX IF NOT EXISTS production_records_one_print ON production_records (source_record_id) WHERE status = 'valido';

    -- Casilla «Descontar tara» y tara elegida, recordadas por máquina.
    CREATE TABLE IF NOT EXISTS machine_tare (
      machine_id INTEGER PRIMARY KEY REFERENCES machines(id) ON DELETE CASCADE,
      apply BOOLEAN NOT NULL DEFAULT false,
      tare_id INTEGER REFERENCES production_tares(id) ON DELETE SET NULL
    );

    -- Sellado: rollo montado en la selladora (escaneado).
    CREATE TABLE IF NOT EXISTS sealing_roll_inputs (
      id SERIAL PRIMARY KEY,
      machine_id INTEGER NOT NULL REFERENCES machines(id) ON DELETE CASCADE,
      production_order_id INTEGER NOT NULL REFERENCES production_orders(id) ON DELETE CASCADE,
      roll_record_id INTEGER NOT NULL REFERENCES production_records(id) ON DELETE CASCADE,
      mounted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      consumed_at TIMESTAMPTZ,
      mounted_by INTEGER REFERENCES users(id) ON DELETE SET NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS sealing_roll_inputs_mounted ON sealing_roll_inputs (machine_id) WHERE consumed_at IS NULL;

    -- Bulto <-> rollo(s) de origen.
    CREATE TABLE IF NOT EXISTS bundle_sources (
      bundle_record_id INTEGER NOT NULL REFERENCES production_records(id) ON DELETE CASCADE,
      roll_record_id INTEGER NOT NULL REFERENCES production_records(id) ON DELETE CASCADE,
      PRIMARY KEY (bundle_record_id, roll_record_id)
    );
  `);

  // Reconfiguración (.claude/Reconfiguracion.md): fecha del último cambio de estado de la máquina,
  // motivo de la detención (sin órdenes, planta apagada, manual) y % de la extrusión que habilita la OP siguiente.
  // Las máquinas que ya existían conservan su estado; las nuevas empiezan detenidas «sin órdenes».
  await exec(`
    ALTER TABLE machines ADD COLUMN IF NOT EXISTS status_changed_at TIMESTAMPTZ;
    ALTER TABLE machines ADD COLUMN IF NOT EXISTS stop_reason TEXT;
    UPDATE machines SET status_changed_at = now(),
      stop_reason = CASE WHEN operational_status = 'detenida' THEN 'manual' END
      WHERE status_changed_at IS NULL;
    ALTER TABLE machines ALTER COLUMN status_changed_at SET DEFAULT now();
    ALTER TABLE machines ALTER COLUMN operational_status SET DEFAULT 'detenida';
    ALTER TABLE machines ALTER COLUMN stop_reason SET DEFAULT 'sin_ordenes';
    -- «Apagar planta» reemplaza la detención automática de los lunes 07:00.
    UPDATE machines SET stop_reason = 'manual' WHERE stop_reason = 'inicio_semana';
    ALTER TABLE machines DROP CONSTRAINT IF EXISTS machines_stop_reason_check;
    ALTER TABLE machines ADD CONSTRAINT machines_stop_reason_check CHECK (stop_reason IN ('sin_ordenes', 'planta_apagada', 'manual'));
    ALTER TABLE production_settings ADD COLUMN IF NOT EXISTS sequence_unlock_pct NUMERIC(5,2) NOT NULL DEFAULT 50
      CHECK (sequence_unlock_pct > 0 AND sequence_unlock_pct <= 100);
  `);

  // Cliente y número de orden de pedido asociados a una hoja de movimiento.
  // Último N° de pieza usado por la orden: al eliminar un registro su código no se reutiliza.
  await exec('ALTER TABLE production_orders ADD COLUMN IF NOT EXISTS last_record_sequence INTEGER NOT NULL DEFAULT 0');
  await exec('ALTER TABLE movement_batches ADD COLUMN IF NOT EXISTS client_name TEXT');
  await exec('ALTER TABLE movement_batches ADD COLUMN IF NOT EXISTS order_number TEXT');

  // Mensajería: conversaciones directas (1 a 1, direct_key = «idMenor:idMayor») y grupos,
  // sus miembros (con hasta qué mensaje leyó cada uno) y los mensajes.
  await exec(`
    CREATE TABLE IF NOT EXISTS conversations (
      id SERIAL PRIMARY KEY,
      kind TEXT NOT NULL DEFAULT 'directa' CHECK (kind IN ('directa', 'grupo')),
      name TEXT,
      direct_key TEXT UNIQUE,
      created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      last_message_at TIMESTAMPTZ
    );

    CREATE TABLE IF NOT EXISTS conversation_members (
      conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      is_admin BOOLEAN NOT NULL DEFAULT false,
      last_read_message_id INTEGER NOT NULL DEFAULT 0,
      joined_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (conversation_id, user_id)
    );
    CREATE INDEX IF NOT EXISTS conversation_members_user_idx ON conversation_members (user_id);

    CREATE TABLE IF NOT EXISTS messages (
      id SERIAL PRIMARY KEY,
      conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
      sender_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      body TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS messages_conversation_idx ON messages (conversation_id, id);
  `);

  // Primera versión de la Mensajería (solo 1 a 1, con user_a/user_b y conversation_reads):
  // se pasa al modelo con miembros sin perder los mensajes.
  await exec(`
    DO $$
    BEGIN
      IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'conversations' AND column_name = 'user_a') THEN
        ALTER TABLE conversations ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'directa' CHECK (kind IN ('directa', 'grupo'));
        ALTER TABLE conversations ADD COLUMN IF NOT EXISTS name TEXT;
        ALTER TABLE conversations ADD COLUMN IF NOT EXISTS direct_key TEXT UNIQUE;
        ALTER TABLE conversations ADD COLUMN IF NOT EXISTS created_by INTEGER REFERENCES users(id) ON DELETE SET NULL;
        UPDATE conversations SET direct_key = user_a || ':' || user_b, created_by = user_a WHERE direct_key IS NULL;
        INSERT INTO conversation_members (conversation_id, user_id)
          SELECT id, user_a FROM conversations UNION SELECT id, user_b FROM conversations
          ON CONFLICT DO NOTHING;
        IF to_regclass('conversation_reads') IS NOT NULL THEN
          UPDATE conversation_members m SET last_read_message_id = r.last_read_message_id
            FROM conversation_reads r WHERE r.conversation_id = m.conversation_id AND r.user_id = m.user_id;
          DROP TABLE conversation_reads;
        END IF;
        ALTER TABLE conversations DROP COLUMN user_a, DROP COLUMN user_b;
      END IF;
    END $$;
  `);

  // Para bases ya existentes: created_at se guardaba en UTC. Se ajusta el DEFAULT a la
  // zona horaria de Ecuador (America/Guayaquil, UTC-5) para que los nuevos registros
  // reflejen la hora local correcta.
  const TIMEZONE_TABLES = ['users', 'products', 'supplies', 'movement_batches', 'movements', 'sales_orders', 'people', 'activity_log'];
  for (const table of TIMEZONE_TABLES) {
    await exec(`ALTER TABLE ${table} ALTER COLUMN created_at SET DEFAULT to_char(now() AT TIME ZONE 'America/Guayaquil', 'YYYY-MM-DD HH24:MI:SS')`);
  }

  // Contabilidad: plan de cuentas. El codigo crece por digitos (1, 101, 10101, 1010101...);
  // level no tiene tope para que el plan crezca con subcuentas propias.
  await exec(`
    CREATE TABLE IF NOT EXISTS accounts (
      id SERIAL PRIMARY KEY,
      code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      parent_id INTEGER REFERENCES accounts(id),
      level INTEGER NOT NULL,
      nature TEXT NOT NULL CHECK (nature IN ('deudora', 'acreedora')),
      type TEXT NOT NULL CHECK (type IN ('activo', 'pasivo', 'patrimonio', 'ingreso', 'costo', 'gasto')),
      is_movement INTEGER NOT NULL DEFAULT 1,
      is_system INTEGER NOT NULL DEFAULT 0,
      active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'America/Guayaquil', 'YYYY-MM-DD HH24:MI:SS'),
      updated_at TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'America/Guayaquil', 'YYYY-MM-DD HH24:MI:SS')
    );
    CREATE INDEX IF NOT EXISTS idx_accounts_parent ON accounts(parent_id);
  `);
  await seedChartOfAccounts();

  // Contabilidad: libro diario. Cada asiento sabe de que documento viene (source_type +
  // source_id); un asiento contabilizado no se borra, se reversa con otro asiento.
  // Un periodo sin fila se considera abierto.
  await exec(`
    CREATE TABLE IF NOT EXISTS accounting_periods (
      id SERIAL PRIMARY KEY,
      year INTEGER NOT NULL CHECK (year BETWEEN 2000 AND 2999),
      month INTEGER NOT NULL CHECK (month BETWEEN 1 AND 12),
      status TEXT NOT NULL DEFAULT 'abierto' CHECK (status IN ('abierto', 'cerrado')),
      closed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      closed_at TEXT,
      UNIQUE (year, month)
    );

    CREATE SEQUENCE IF NOT EXISTS journal_entry_number_seq;

    CREATE TABLE IF NOT EXISTS journal_entries (
      id SERIAL PRIMARY KEY,
      number INTEGER UNIQUE,
      date TEXT NOT NULL CHECK (date ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
      description TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'borrador' CHECK (status IN ('borrador', 'contabilizado', 'reversado')),
      source_type TEXT NOT NULL DEFAULT 'manual'
        CHECK (source_type IN ('manual', 'movimiento', 'despacho', 'registro_produccion', 'factura')),
      source_id INTEGER,
      reversal_of_id INTEGER REFERENCES journal_entries(id),
      created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'America/Guayaquil', 'YYYY-MM-DD HH24:MI:SS'),
      updated_at TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'America/Guayaquil', 'YYYY-MM-DD HH24:MI:SS'),
      posted_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      posted_at TEXT,
      CHECK ((source_type = 'manual') = (source_id IS NULL))
    );
    CREATE INDEX IF NOT EXISTS idx_journal_entries_date ON journal_entries(date);
    CREATE INDEX IF NOT EXISTS idx_journal_entries_source ON journal_entries(source_type, source_id);
    -- Un documento se contabiliza una sola vez mientras su asiento no este reversado.
    CREATE UNIQUE INDEX IF NOT EXISTS uq_journal_entries_source ON journal_entries(source_type, source_id)
      WHERE source_type <> 'manual' AND status = 'contabilizado' AND reversal_of_id IS NULL;

    CREATE TABLE IF NOT EXISTS journal_entry_lines (
      id SERIAL PRIMARY KEY,
      entry_id INTEGER NOT NULL REFERENCES journal_entries(id) ON DELETE CASCADE,
      line_no INTEGER NOT NULL,
      account_id INTEGER NOT NULL REFERENCES accounts(id),
      debit NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (debit >= 0),
      credit NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (credit >= 0),
      description TEXT,
      person_id INTEGER REFERENCES people(id) ON DELETE SET NULL,
      CHECK ((debit > 0 AND credit = 0) OR (credit > 0 AND debit = 0)),
      UNIQUE (entry_id, line_no)
    );
    CREATE INDEX IF NOT EXISTS idx_journal_lines_account ON journal_entry_lines(account_id);
  `);
  // Ventas > Factura electronica (SRI, esquema offline). Importes en NUMERIC: nada que vaya al XML
  // se guarda en coma flotante. Una factura emitida no se borra: se anula.
  await exec(`
    ALTER TABLE company_settings ADD COLUMN IF NOT EXISTS sri_environment SMALLINT NOT NULL DEFAULT 1 CHECK (sri_environment IN (1, 2));
    ALTER TABLE company_settings ADD COLUMN IF NOT EXISTS special_taxpayer_number TEXT;
    ALTER TABLE company_settings ADD COLUMN IF NOT EXISTS large_taxpayer_number TEXT;
    ALTER TABLE company_settings ADD COLUMN IF NOT EXISTS withholding_agent_number TEXT;
    ALTER TABLE company_settings ADD COLUMN IF NOT EXISTS rimpe_type TEXT CHECK (rimpe_type IN ('emprendedor', 'negocio_popular'));
    ALTER TABLE company_settings ADD COLUMN IF NOT EXISTS provider_ruc TEXT;
    ALTER TABLE company_settings ADD COLUMN IF NOT EXISTS einvoice_email_bcc TEXT;
    ALTER TABLE company_settings ADD COLUMN IF NOT EXISTS einvoice_receivable_account_id INTEGER REFERENCES accounts(id) ON DELETE SET NULL;
    ALTER TABLE company_settings ADD COLUMN IF NOT EXISTS einvoice_sales_account_id INTEGER REFERENCES accounts(id) ON DELETE SET NULL;
    ALTER TABLE company_settings ADD COLUMN IF NOT EXISTS einvoice_iva_account_id INTEGER REFERENCES accounts(id) ON DELETE SET NULL;
    -- Codigo de la Tabla 17 del SRI; vacio = la tarifa de Config. Empresa.
    ALTER TABLE products ADD COLUMN IF NOT EXISTS iva_rate_code TEXT;

    CREATE TABLE IF NOT EXISTS sri_certificates (
      id SERIAL PRIMARY KEY,
      p12_encrypted BYTEA NOT NULL,
      password_encrypted BYTEA NOT NULL,
      subject TEXT, issuer TEXT, serial TEXT, rucs TEXT,
      valid_from TEXT NOT NULL, valid_to TEXT NOT NULL,
      active BOOLEAN NOT NULL DEFAULT false,
      uploaded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      uploaded_at TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'America/Guayaquil', 'YYYY-MM-DD HH24:MI:SS')
    );
    CREATE UNIQUE INDEX IF NOT EXISTS uq_sri_certificates_active ON sri_certificates (active) WHERE active;

    -- Establecimiento + punto de emision. Cada ambiente lleva su propio secuencial.
    CREATE TABLE IF NOT EXISTS emission_points (
      id SERIAL PRIMARY KEY,
      establishment TEXT NOT NULL CHECK (establishment ~ '^[0-9]{3}$'),
      point TEXT NOT NULL CHECK (point ~ '^[0-9]{3}$'),
      establishment_address TEXT NOT NULL,
      description TEXT,
      next_invoice_seq INTEGER NOT NULL DEFAULT 1 CHECK (next_invoice_seq BETWEEN 1 AND 1000000000),
      next_invoice_seq_test INTEGER NOT NULL DEFAULT 1 CHECK (next_invoice_seq_test BETWEEN 1 AND 1000000000),
      next_credit_note_seq INTEGER NOT NULL DEFAULT 1,
      active BOOLEAN NOT NULL DEFAULT true,
      UNIQUE (establishment, point)
    );

    CREATE TABLE IF NOT EXISTS invoices (
      id SERIAL PRIMARY KEY,
      emission_point_id INTEGER NOT NULL REFERENCES emission_points(id),
      sequential INTEGER,
      number TEXT,
      access_key TEXT UNIQUE CHECK (access_key ~ '^[0-9]{49}$'),
      numeric_code TEXT,
      environment SMALLINT CHECK (environment IN (1, 2)),
      issue_date TEXT NOT NULL CHECK (issue_date ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
      sales_order_id INTEGER REFERENCES sales_orders(id) ON DELETE SET NULL,
      dispatch_id INTEGER REFERENCES order_dispatches(id) ON DELETE SET NULL,
      client_id INTEGER REFERENCES people(id) ON DELETE SET NULL,
      buyer_id_type TEXT NOT NULL CHECK (buyer_id_type IN ('04', '05', '06', '07', '08')),
      buyer_id TEXT NOT NULL,
      buyer_name TEXT NOT NULL,
      buyer_address TEXT,
      buyer_email TEXT,
      buyer_phone TEXT,
      remission_guide TEXT,
      -- Datos del emisor al emitir: un cambio posterior de la empresa no altera el RIDE.
      issuer JSONB,
      subtotal_without_taxes NUMERIC(14,2) NOT NULL DEFAULT 0,
      total_discount NUMERIC(14,2) NOT NULL DEFAULT 0,
      total_tax NUMERIC(14,2) NOT NULL DEFAULT 0,
      total NUMERIC(14,2) NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'borrador' CHECK (status IN
        ('borrador', 'firmada', 'recibida', 'devuelta', 'en_proceso', 'autorizada', 'no_autorizada', 'anulada')),
      authorization_number TEXT,
      authorization_date TEXT,
      signed_xml TEXT,
      authorized_xml TEXT,
      received_at TEXT,
      next_retry_at TIMESTAMPTZ,
      retry_count INTEGER NOT NULL DEFAULT 0,
      -- Mientras dura, un solo proceso conversa con el SRI por esta factura.
      locked_until TIMESTAMPTZ,
      accounting_error TEXT,
      email_pending BOOLEAN NOT NULL DEFAULT false,
      emailed_at TEXT,
      voided_at TEXT, void_date TEXT, void_reason TEXT,
      share_token TEXT NOT NULL UNIQUE,
      created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'America/Guayaquil', 'YYYY-MM-DD HH24:MI:SS'),
      updated_at TEXT,
      CHECK (status = 'borrador' OR (sequential IS NOT NULL AND number IS NOT NULL AND access_key IS NOT NULL AND environment IS NOT NULL)),
      UNIQUE (emission_point_id, environment, sequential)
    );
    CREATE INDEX IF NOT EXISTS invoices_status_idx ON invoices (status, next_retry_at);
    CREATE INDEX IF NOT EXISTS invoices_order_idx ON invoices (sales_order_id);
    CREATE INDEX IF NOT EXISTS invoices_date_idx ON invoices (issue_date);

    CREATE TABLE IF NOT EXISTS invoice_items (
      id SERIAL PRIMARY KEY,
      invoice_id INTEGER NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
      line_number INTEGER NOT NULL,
      sales_order_item_id INTEGER REFERENCES sales_order_items(id) ON DELETE SET NULL,
      product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
      main_code TEXT NOT NULL,
      aux_code TEXT,
      description TEXT NOT NULL,
      quantity NUMERIC(18,6) NOT NULL CHECK (quantity > 0),
      unit_price NUMERIC(18,6) NOT NULL CHECK (unit_price >= 0),
      discount_pct NUMERIC(7,4) NOT NULL DEFAULT 0 CHECK (discount_pct BETWEEN 0 AND 100),
      discount NUMERIC(14,2) NOT NULL DEFAULT 0,
      subtotal NUMERIC(14,2) NOT NULL,
      details JSONB NOT NULL DEFAULT '[]',
      UNIQUE (invoice_id, line_number)
    );
    CREATE INDEX IF NOT EXISTS invoice_items_order_item_idx ON invoice_items (sales_order_item_id);

    CREATE TABLE IF NOT EXISTS invoice_item_taxes (
      id SERIAL PRIMARY KEY,
      invoice_item_id INTEGER NOT NULL REFERENCES invoice_items(id) ON DELETE CASCADE,
      tax_code SMALLINT NOT NULL,
      rate_code TEXT NOT NULL,
      rate NUMERIC(5,2) NOT NULL,
      base NUMERIC(14,2) NOT NULL,
      amount NUMERIC(14,2) NOT NULL
    );
    CREATE INDEX IF NOT EXISTS invoice_item_taxes_item_idx ON invoice_item_taxes (invoice_item_id);

    CREATE TABLE IF NOT EXISTS invoice_payments (
      id SERIAL PRIMARY KEY,
      invoice_id INTEGER NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
      method TEXT NOT NULL,
      amount NUMERIC(14,2) NOT NULL CHECK (amount >= 0),
      term INTEGER, time_unit TEXT
    );
    CREATE INDEX IF NOT EXISTS invoice_payments_invoice_idx ON invoice_payments (invoice_id);

    -- system: lo agrega el sistema al emitir (proveedor, gran contribuyente); no se edita a mano.
    CREATE TABLE IF NOT EXISTS invoice_additional_info (
      id SERIAL PRIMARY KEY,
      invoice_id INTEGER NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      value TEXT NOT NULL,
      system BOOLEAN NOT NULL DEFAULT false
    );
    CREATE INDEX IF NOT EXISTS invoice_additional_info_invoice_idx ON invoice_additional_info (invoice_id);

    -- Bitacora de cada intercambio con el SRI y de cada envio al cliente.
    CREATE TABLE IF NOT EXISTS invoice_events (
      id SERIAL PRIMARY KEY,
      invoice_id INTEGER NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK (kind IN ('firma', 'recepcion', 'autorizacion', 'correo', 'asiento', 'anulacion', 'error')),
      status TEXT,
      detail TEXT,
      messages JSONB,
      created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'America/Guayaquil', 'YYYY-MM-DD HH24:MI:SS')
    );
    CREATE INDEX IF NOT EXISTS invoice_events_invoice_idx ON invoice_events (invoice_id);
  `);
  // Inventario › Servicios y las columnas nuevas de las líneas (antes de los triggers de etapas).
  await exec(SERVICES_SQL);
  await exec(ORDER_EVENTS_SQL);
  await exec(TRIAGE_SQL);
  // Avisos por usuario (campana): tablas, catálogo de tipos y limpieza de los leídos viejos.
  await exec(NOTIFICATIONS_SQL);
  for (const t of NOTIFICATION_TYPES) {
    await prepare(`
      INSERT INTO notification_types (key, module, for_seller, allow_all, default_rule) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (key) DO UPDATE SET module = EXCLUDED.module, for_seller = EXCLUDED.for_seller, allow_all = EXCLUDED.allow_all,
        default_rule = EXCLUDED.default_rule
    `).run(t.key, t.module, t.forSeller, t.allowAll, t.defaultRule || 'seller');
  }
  await prepare('DELETE FROM notification_types WHERE NOT (key = ANY(?::text[]))').run(NOTIFICATION_TYPES.map((t) => t.key));
  await exec(NOTIFICATIONS_CLEANUP_SQL);
  // Tickets (requerimientos, observaciones y errores) y valoración de los módulos.
  await exec(TICKETS_SQL);
  // Dashboard: preferencias por usuario y metas de los indicadores.
  await exec(DASHBOARD_SQL);

  // «Producto en Producción» ya no es fija (la pestaña es ahora Servicios); si aún tiene algo, se conserva.
  const FIXED_CATEGORIES = ['Materia Prima', 'Producto Terminado', 'Suministros Varios'];
  const existingCategoryNames = (await prepare('SELECT name FROM categories').all()).map((c) => c.name);
  for (const name of FIXED_CATEGORIES) {
    if (existingCategoryNames.includes(name)) {
      await prepare('UPDATE categories SET is_fixed = 1 WHERE name = ? AND parent_id IS NULL').run(name);
    } else {
      await prepare('INSERT INTO categories (name, is_fixed) VALUES (?, 1)').run(name);
    }
  }

  const { n: unitCount } = await prepare('SELECT COUNT(*) AS n FROM units').get();
  if (Number(unitCount) === 0) {
    for (const name of ['Unidad', 'Caja', 'Kilogramo', 'Gramo', 'Litro', 'Metro']) {
      await prepare('INSERT INTO units (name, abbreviation) VALUES (?, ?)').run(name, suggestAbbreviation(name));
    }
  }
  // Siglas de las unidades (kg, u, mil…): las que no tienen reciben las conocidas o unas generadas
  // del nombre, sin repetir; se pueden corregir en Inventario › Configuraciones › Unidades.
  const unitsWithoutAbbreviation = await prepare("SELECT id, name FROM units WHERE abbreviation IS NULL OR trim(abbreviation) = '' ORDER BY id").all();
  if (unitsWithoutAbbreviation.length) {
    const taken = (await prepare("SELECT abbreviation FROM units WHERE abbreviation IS NOT NULL AND trim(abbreviation) <> ''").all()).map((u) => u.abbreviation);
    for (const unit of unitsWithoutAbbreviation) {
      const abbreviation = uniqueAbbreviation(suggestAbbreviation(unit.name) || `u${unit.id}`, taken);
      taken.push(abbreviation);
      await prepare('UPDATE units SET abbreviation = ? WHERE id = ?').run(abbreviation, unit.id);
    }
  }
  await exec('CREATE UNIQUE INDEX IF NOT EXISTS units_abbreviation_idx ON units (lower(abbreviation))');

  const { n: colorCount } = await prepare('SELECT COUNT(*) AS n FROM colors').get();
  if (Number(colorCount) === 0) {
    const DEFAULT_COLORS = {
      'Azul': '#2563EB', 'Rojo': '#DC2626', 'Verde': '#16A34A', 'Amarillo': '#FACC15',
      'Naranja': '#F97316', 'Rosado': '#EC4899', 'Morado': '#7C3AED', 'Lila': '#C4B5FD',
      'Celeste': '#38BDF8', 'Turqueza': '#14B8A6', 'Fucsia': '#D946EF', 'Blanco': '#FFFFFF',
      'Negro': '#111827', 'Plata': '#C0C0C0', 'Dorado': '#D4AF37', 'Beige': '#E3D5B8'
    };
    for (const [name, hex] of Object.entries(DEFAULT_COLORS)) {
      await prepare('INSERT INTO colors (name, hex) VALUES (?, ?)').run(name, hex);
    }
  }

  let adminProfile = await prepare("SELECT * FROM profiles WHERE name = 'Administrador'").get();
  if (!adminProfile) {
    const info = await prepare('INSERT INTO profiles (name, description, is_fixed) VALUES (?, ?, 1) RETURNING id')
      .run('Administrador', 'Acceso total a todos los módulos y ventanas del sistema.');
    adminProfile = { id: info.lastInsertRowid };
  } else if (!adminProfile.is_fixed) {
    await prepare('UPDATE profiles SET is_fixed = 1 WHERE id = ?').run(adminProfile.id);
  }

  // Modo operador: cada usuario operador se enlaza a su persona (empleado) para ver sus turnos de máquina.
  await exec(`
    ALTER TABLE users ADD COLUMN IF NOT EXISTS person_id INTEGER UNIQUE REFERENCES people(id) ON DELETE SET NULL;
    -- Tema de pantalla de cada usuario: claro, oscuro o sistema (automatico segun el equipo).
    ALTER TABLE users ADD COLUMN IF NOT EXISTS theme TEXT NOT NULL DEFAULT 'claro';
  `);
  // Perfil «Operador» listo para usar: solo entra al Modo operador. Se crea una vez; después se edita como cualquier perfil.
  const operatorProfile = await prepare("SELECT id FROM profiles WHERE name = 'Operador'").get();
  if (!operatorProfile) {
    const info = await prepare('INSERT INTO profiles (name, description) VALUES (?, ?) RETURNING id')
      .run('Operador', 'Solo entra al Modo operador: ve sus máquinas y la programación de su turno y registra la producción.');
    for (const action of ['consultar', 'agregar']) {
      await prepare('INSERT INTO profile_permissions (profile_id, window_key, action) VALUES (?, ?, ?)').run(info.lastInsertRowid, 'modo_operador', action);
    }
  }

  // Perfil «Supervisor»: entra al Modo operador, ve todas las máquinas, registra y autoriza el fin de cada producción.
  const supervisorProfile = await prepare("SELECT id FROM profiles WHERE name = 'Supervisor'").get();
  if (!supervisorProfile) {
    const info = await prepare('INSERT INTO profiles (name, description) VALUES (?, ?) RETURNING id')
      .run('Supervisor', 'Modo operador con todas las máquinas: registra la producción, la verifica y autoriza terminar cada orden.');
    for (const [windowKey, action] of [['modo_operador', 'consultar'], ['modo_operador', 'agregar'], ['supervisor_operador', 'consultar'], ['supervisor_operador', 'modificar']]) {
      await prepare('INSERT INTO profile_permissions (profile_id, window_key, action) VALUES (?, ?, ?)').run(info.lastInsertRowid, windowKey, action);
    }
  }
  // Modo operador: el fin de una producción lo autoriza el supervisor después de verificarla.
  await exec(`
    CREATE TABLE IF NOT EXISTS production_finish_requests (
      id SERIAL PRIMARY KEY,
      production_order_id INTEGER NOT NULL REFERENCES production_orders(id) ON DELETE CASCADE,
      machine_id INTEGER REFERENCES machines(id) ON DELETE SET NULL,
      kind TEXT NOT NULL CHECK (kind IN ('meta', 'anticipado')),   -- meta cumplida o pedido antes de la meta
      reason TEXT,
      status TEXT NOT NULL DEFAULT 'pendiente' CHECK (status IN ('pendiente', 'autorizada', 'rechazada', 'anulada')),
      requested_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      requested_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      reviewed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      reviewed_at TIMESTAMPTZ,
      review_note TEXT
    );
    CREATE UNIQUE INDEX IF NOT EXISTS production_finish_requests_one_pending
      ON production_finish_requests (production_order_id) WHERE status = 'pendiente';

    -- Modo operador sin internet: hora real en que se pesó la pieza y registros ya recibidos (no se duplican al reintentar).
    ALTER TABLE production_records ADD COLUMN IF NOT EXISTS captured_at TIMESTAMPTZ;
    CREATE TABLE IF NOT EXISTS operator_offline_ops (
      client_id TEXT PRIMARY KEY,
      user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      record_id INTEGER REFERENCES production_records(id) ON DELETE SET NULL,
      message TEXT,
      received_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `);

  // Numeración de las órdenes de pedido (OP-2742, sin ceros a la izquierda): prefijo configurable en «Datos de la empresa» y su
  // propia secuencia, aparte del id interno (que sigue en los enlaces). La asigna la base al insertar.
  await exec(`
    ALTER TABLE company_settings ADD COLUMN IF NOT EXISTS order_prefix TEXT NOT NULL DEFAULT 'OP-';
    CREATE SEQUENCE IF NOT EXISTS order_number_seq;
    ALTER TABLE sales_orders ADD COLUMN IF NOT EXISTS number INTEGER;
    ALTER TABLE sales_orders ADD COLUMN IF NOT EXISTS code TEXT;
    CREATE OR REPLACE FUNCTION format_order_code(p_number INTEGER) RETURNS TEXT AS $fn$
      SELECT COALESCE((SELECT order_prefix FROM company_settings WHERE id = 1), 'OP-') || p_number::text;
    $fn$ LANGUAGE sql STABLE;
    CREATE OR REPLACE FUNCTION assign_order_code() RETURNS trigger AS $fn$
    BEGIN
      IF NEW.number IS NULL THEN NEW.number := nextval('order_number_seq'); END IF;
      IF NEW.code IS NULL THEN NEW.code := format_order_code(NEW.number); END IF;
      RETURN NEW;
    END;
    $fn$ LANGUAGE plpgsql;
    DROP TRIGGER IF EXISTS sales_orders_assign_code ON sales_orders;
    CREATE TRIGGER sales_orders_assign_code BEFORE INSERT ON sales_orders
      FOR EACH ROW EXECUTE FUNCTION assign_order_code();
    -- Las órdenes que ya existían conservan su número: el de su id.
    UPDATE sales_orders SET number = id WHERE number IS NULL;
    UPDATE sales_orders SET code = format_order_code(number) WHERE code IS NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS sales_orders_number_key ON sales_orders (number);
    SELECT setval('order_number_seq', m)
      FROM (SELECT max(number) AS m FROM sales_orders) s
     WHERE m IS NOT NULL
       AND m > (SELECT CASE WHEN is_called THEN last_value ELSE last_value - 1 END FROM order_number_seq);
  `);

  // Logística: bultos de cada línea despachada, con sus unidades y su peso de salida.
  await exec(`
    CREATE TABLE IF NOT EXISTS order_dispatch_bundles (
      id SERIAL PRIMARY KEY,
      dispatch_item_id INTEGER NOT NULL REFERENCES order_dispatch_items(id) ON DELETE CASCADE,
      bundle_number INTEGER NOT NULL,
      units DOUBLE PRECISION CHECK (units >= 0),
      weight_kg DOUBLE PRECISION NOT NULL CHECK (weight_kg > 0)
    );
    CREATE INDEX IF NOT EXISTS order_dispatch_bundles_item_idx ON order_dispatch_bundles (dispatch_item_id);
  `);

  const { n: userCount } = await prepare('SELECT COUNT(*) AS n FROM users').get();
  if (Number(userCount) === 0) {
    await prepare(`
      INSERT INTO users (username, password_hash, full_name, profile_id, is_active)
      VALUES (?, ?, ?, ?, 1)
    `).run('admin', hashPassword('admin123'), 'Administrador', adminProfile.id);
  }
}

export const ready = initSchema();

export { pool };
export default db;
