// Listas (catálogos) que alimentan los desplegables de los formularios y filtros.
// La página los pide a /api/catalogos para refrescar sus <select data-catalog="…"> sin recargar,
// por ejemplo después de crear una categoría en otra pestaña (public/js/catalog-sync.js).
// Cada opción: { value, label, attrs? } con el mismo texto que pinta la plantilla.

import { hasPermission } from './auth.js';
import { getTransports } from './transportsList.js';

const ART_FIELDS = ['reference', 'measure', 'printed_area', 'sealing', 'barcode', 'sides_to_print', 'roller', 'clises', 'machine', 'plate', 'client_name'];
const dataName = (field) => `data-${field.replace(/_/g, '-')}`;

async function children(db, parentName) {
  return db.prepare(`
    SELECT c.id, c.name FROM categories c JOIN categories top ON top.id = c.parent_id
    WHERE top.name = ? AND top.parent_id IS NULL ORDER BY c.name
  `).all(parentName);
}

export const CATALOGS = {
  // Categoría y subcategorías con sangría (formularios de producto y suministro).
  categorias: async (db) => {
    const all = await db.prepare('SELECT id, name, parent_id FROM categories ORDER BY name').all();
    const out = [];
    for (const top of all.filter((c) => !c.parent_id)) {
      const terminado = top.name === 'Producto Terminado';
      const attrs = terminado ? { 'data-terminado': '1' } : {};
      out.push({ value: top.id, label: top.name, attrs });
      for (const sub of all.filter((c) => c.parent_id === top.id)) out.push({ value: sub.id, label: `— ${sub.name}`, attrs });
    }
    return out;
  },
  categorias_principales: async (db) => (await db.prepare('SELECT id, name FROM categories WHERE parent_id IS NULL ORDER BY name').all())
    .map((c) => ({ value: c.id, label: c.name })),
  subcategorias_materia_prima: async (db) => (await children(db, 'Materia Prima')).map((c) => ({ value: c.id, label: c.name })),
  subcategorias_produccion: async (db) => (await children(db, 'Producto en Producción')).map((c) => ({ value: c.id, label: c.name })),
  subcategorias_terminado: async (db) => (await children(db, 'Producto Terminado')).map((c) => ({ value: c.id, label: c.name })),
  // Unidades: «Kilogramo (kg)»; data-name guarda el nombre solo, para el código que lo busca.
  unidades: async (db) => (await db.prepare('SELECT id, name, abbreviation FROM units ORDER BY name').all())
    .map((u) => ({ value: u.id, label: u.abbreviation ? `${u.name} (${u.abbreviation})` : u.name, attrs: { 'data-name': u.name } })),
  bodegas: async (db) => (await db.prepare('SELECT id, name FROM warehouses ORDER BY name').all()).map((w) => ({ value: w.id, label: w.name })),
  // Transportes del buscador de la orden de pedido y la proforma: cada opción lleva
  // en data el transporte completo (código, nombre, destinos y texto de búsqueda).
  transportes: async (db) => (await getTransports(db)).map((t) => ({ value: t.id, label: `${t.code} · ${t.name}`, data: t })),
  vendedores: async (db) => (await db.prepare('SELECT id, name FROM sellers ORDER BY name').all()).map((s) => ({ value: s.id, label: s.name })),
  perfiles: {
    allowed: (user) => hasPermission(user, 'usuarios', 'consultar') || hasPermission(user, 'perfiles', 'consultar'),
    load: async (db) => (await db.prepare('SELECT id, name FROM profiles ORDER BY name').all()).map((p) => ({ value: p.id, label: p.name }))
  },
  // Artes de impresión con sus datos (la ventana «Definir procesos» los muestra al elegir).
  artes: async (db) => (await db.prepare('SELECT * FROM art_codes ORDER BY code').all()).map((a) => ({
    value: a.id,
    label: `${a.code} · ${a.reference}`,
    attrs: Object.fromEntries(ART_FIELDS.map((f) => [dataName(f), a[f] ?? '']))
  })),
  tipos_saco: async (db) => (await db.prepare('SELECT name FROM production_sack_types ORDER BY position, id').all()).map((s) => ({ value: s.name, label: s.name })),
  // Extrusión: aditivos y materiales de la receta (Configuración de Producción).
  aditivos: async (db) => (await db.prepare('SELECT name FROM production_additives ORDER BY position, id').all()).map((a) => ({ value: a.name, label: a.name })),
  materiales_receta: async (db) => (await db.prepare('SELECT key, name FROM production_materials WHERE active ORDER BY position, id').all()).map((m) => ({ value: m.key, label: m.name }))
};

export const CATALOG_NAMES = Object.keys(CATALOGS);

// Rutas de las pantallas que administran cada catálogo: al abrirlas (tras crear o eliminar)
// avisan a las demás pestañas que refresquen esas listas.
export const CATALOG_PAGES = {
  '/inventario/categorias': ['categorias', 'categorias_principales', 'subcategorias_materia_prima', 'subcategorias_produccion', 'subcategorias_terminado'],
  '/inventario/unidades': ['unidades'],
  '/inventario/bodegas': ['bodegas'],
  '/pedidos/vendedores': ['vendedores'],
  '/personas/transportes': ['transportes'],
  '/administracion/perfiles': ['perfiles'],
  '/produccion/codigos-arte': ['artes'],
  '/produccion/configuracion': ['tipos_saco', 'aditivos', 'materiales_receta']
};

export async function loadCatalogs(db, names, user) {
  const out = {};
  for (const name of names) {
    const def = CATALOGS[name];
    if (!def) continue;
    const { allowed = () => true, load = def } = typeof def === 'function' ? { load: def } : def;
    if (!allowed(user)) continue;
    out[name] = await load(db);
  }
  return out;
}
