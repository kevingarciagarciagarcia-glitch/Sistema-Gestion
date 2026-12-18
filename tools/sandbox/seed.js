// Datos de ejemplo de la base de prueba. Solo se cargan una vez, cuando la empresa no tiene RUC.
import db from '../../src/db/index.js';
import { hashPassword } from '../../src/password.js';
import { readP12 } from '../../src/einvoice/signer.js';
import { saveCertificate } from '../../src/einvoice/certificateStore.js';
import { RUC, makeP12 } from '../../test/helpers/einvoice.js';

const PASSWORD = 'clave';

async function certificate(tx) {
  const buffer = makeP12({ password: PASSWORD, to: new Date(Date.now() + 365 * 86400000) });
  await saveCertificate(tx, { buffer, password: PASSWORD, certificate: readP12(buffer, PASSWORD), userId: null });
}

async function company(tx) {
  const account = async (prefix) => (await tx.prepare("SELECT id FROM accounts WHERE code LIKE ? || '%' AND is_movement = 1 AND active = 1 ORDER BY code LIMIT 1").get(prefix)).id;
  const warehouse = await tx.prepare("INSERT INTO warehouses (name, description) VALUES ('Bodega de prueba', 'Datos de ejemplo') RETURNING id").run();
  await tx.prepare(`
    UPDATE company_settings SET ruc = ?, business_name = 'EMPRESA DE PRUEBA S.A.', trade_name = 'BASE DE PRUEBA',
      address = 'Av. Amazonas N1 y Colón, Quito', city = 'Quito', establishments = '001', keeps_accounting = 1, sri_environment = 1,
      dispatch_warehouse_id = ?, einvoice_receivable_account_id = ?, einvoice_sales_account_id = ?, einvoice_iva_account_id = ? WHERE id = 1
  `).run(RUC, warehouse.lastInsertRowid, await account('1010205'), await account('4101'), await account('2010701'));
  await tx.prepare("INSERT INTO emission_points (establishment, point, establishment_address, description) VALUES ('001', '001', 'Av. Amazonas N1 y Colón, Quito', 'Oficina')").run();
  return warehouse.lastInsertRowid;
}

async function catalog(tx, warehouseId) {
  const unit = await tx.prepare("SELECT id FROM units WHERE name = 'Unidad'").get();
  const category = await tx.prepare("SELECT id FROM categories WHERE name ILIKE '%terminado%' AND parent_id IS NULL").get();
  const products = [];
  for (const [sku, name, color, width, length, price] of [
    ['FUN-01', 'Funda kraft', 'Café', 20, 30, 0.045], ['FUN-02', 'Funda camiseta', 'Blanco', 14, 20, 0.032], ['LAM-01', 'Lámina transparente', 'Transparente', 50, 70, 0.18]
  ]) {
    const { lastInsertRowid: id } = await tx.prepare(`
      INSERT INTO products (sku, name, category_id, unit_id, quantity, color, width, length, thickness, product_type)
      VALUES (?, ?, ?, ?, 20000, ?, ?, ?, 1.5, ?) RETURNING id
    `).run(sku, name, category?.id || null, unit.id, color, width, length, sku.startsWith('LAM') ? 'lamina' : 'funda');
    await tx.prepare('INSERT INTO product_warehouse_stock (product_id, warehouse_id, quantity) VALUES (?, ?, 20000)').run(id, warehouseId);
    products.push({ id, sku, name, color, width, length, price, type: sku.startsWith('LAM') ? 'lamina' : 'funda' });
  }
  return products;
}

async function orders(tx, products) {
  const { lastInsertRowid: sellerId } = await tx.prepare("INSERT INTO sellers (name) VALUES ('Vendedor de prueba') RETURNING id").run();
  const people = [
    ['juridico', '1790016919001', null, 'DISTRIBUIDORA EJEMPLO CIA. LTDA.', 'Guayaquil', 'compras@ejemplo.test', '0991234567', 30],
    ['natural', null, '1710034065', 'María Ejemplo', 'Quito', 'maria@ejemplo.test', '0987654321', 0]
  ];
  for (const [index, person] of people.entries()) {
    const { lastInsertRowid: personId } = await tx.prepare(`
      INSERT INTO people (type, ruc, cedula, name, address, email, phone, payment_days) VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id
    `).run(...person);
    await tx.prepare("INSERT INTO person_roles (person_id, role) VALUES (?, 'cliente')").run(personId);
    const { lastInsertRowid: orderId } = await tx.prepare(`
      INSERT INTO sales_orders (client, client_id, seller_id, order_date, city)
      VALUES (?, ?, ?, to_char(now() AT TIME ZONE 'America/Guayaquil', 'YYYY-MM-DD'), ?) RETURNING id
    `).run(person[3], personId, sellerId, person[4]);
    for (const [n, p] of products.slice(index).entries()) {
      const quantity = 1000 * (n + 1);
      await tx.prepare(`
        INSERT INTO sales_order_items (order_id, item_number, source_type, fulfillment, product_id, product_code, type, product, color, width, length, thickness, quantity, unit_price, line_total)
        VALUES (?, ?, 'inventario', 'stock', ?, ?, ?, ?, ?, ?, ?, 1.5, ?, ?, ?)
      `).run(orderId, n + 1, p.id, p.sku, p.type, p.name, p.color, p.width, p.length, quantity, p.price, Math.round(quantity * p.price * 100) / 100);
    }
  }
}

// Segundo usuario: la campana de avisos no cuenta como nuevos los cambios que hace uno mismo.
async function salesUser(tx) {
  const { lastInsertRowid: profileId } = await tx.prepare("INSERT INTO profiles (name, description) VALUES ('Ventas de prueba', 'Datos de ejemplo') RETURNING id").run();
  for (const [windowKey, action] of [['ordenes', 'consultar'], ['ordenes', 'agregar'], ['ordenes', 'modificar'], ['facturas', 'consultar']]) {
    await tx.prepare('INSERT INTO profile_permissions (profile_id, window_key, action) VALUES (?, ?, ?)').run(profileId, windowKey, action);
  }
  await tx.prepare("INSERT INTO users (username, password_hash, full_name, profile_id, is_active) VALUES ('ventas', ?, 'Usuario de Ventas', ?, 1)").run(hashPassword('ventas123'), profileId);
}

export async function seed() {
  if ((await db.prepare('SELECT ruc FROM company_settings WHERE id = 1').get()).ruc) return false;
  const tx = await db.beginTransaction();
  try {
    await certificate(tx);
    await salesUser(tx);
    const warehouseId = await company(tx);
    await orders(tx, await catalog(tx, warehouseId));
    await tx.commit();
  } catch (err) {
    await tx.rollback();
    throw err;
  }
  return true;
}
