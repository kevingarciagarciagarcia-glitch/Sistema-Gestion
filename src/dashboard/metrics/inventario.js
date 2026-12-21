// Tablero de Inventario: stock bajo mínimo, entradas, salidas y rotación.
import { txt } from '../engine.js';
import { daysBetween } from '../dateRanges.js';
import { productosBajoMinimo, alertaBajoMinimo, INVENTORY_WINDOWS } from './shared.js';

const FINISHED = `
  JOIN categories c ON c.id = p.category_id
  JOIN categories top ON top.id = COALESCE(c.parent_id, c.id) AND top.name = 'Producto Terminado'`;

async function finishedOut(db, range) {
  const { v } = await db.prepare(`
    SELECT COALESCE(SUM(mv.quantity), 0) AS v FROM movements mv JOIN products p ON p.id = mv.product_id ${FINISHED}
    WHERE mv.item_type = 'product' AND mv.type = 'out' AND ${txt('mv.created_at')} BETWEEN ?::date AND ?::date
  `).get(range.from, range.to);
  return Number(v);
}
async function finishedStock(db) {
  const { v } = await db.prepare(`SELECT COALESCE(SUM(GREATEST(p.quantity, 0)), 0) AS v FROM products p ${FINISHED}`).get();
  return Number(v);
}

const movementKpi = (key, label, type) => ({
  key, type: 'kpi', label, direction: 'none', decimals: 1, star: true, href: '/inventario/movimientos',
  note: 'Cantidad de producto en su unidad base, sin traspasos entre bodegas.',
  sql: { from: 'movements mv', where: `mv.item_type = 'product' AND mv.type = '${type}'`, date: txt('mv.created_at'), value: 'COALESCE(SUM(mv.quantity), 0)' }
});

export default {
  key: 'inventario',
  label: 'Inventario',
  icon: '📦',
  color: '#0f766e',
  windows: INVENTORY_WINDOWS,
  metrics: [
    { ...productosBajoMinimo, star: true },
    movementKpi('entradas', 'Entradas de producto', 'in'),
    movementKpi('salidas', 'Salidas de producto', 'out'),
    {
      key: 'rotacion', type: 'kpi', label: 'Rotación de producto terminado', unit: 'veces', decimals: 2, direction: 'up', avg: true, star: true,
      note: 'Salidas del rango ÷ stock actual de producto terminado (aproximación del stock promedio).', href: '/inventario',
      query: async (db, range) => {
        const stock = await finishedStock(db);
        return stock > 0 ? (await finishedOut(db, range)) / stock : null;
      }
    },
    {
      key: 'dias_cobertura', type: 'kpi', label: 'Días de cobertura', unit: 'días', decimals: 0, direction: 'none', avg: true,
      note: 'Stock actual de producto terminado ÷ salida diaria promedio del rango.', href: '/inventario/stock',
      query: async (db, range) => {
        const out = await finishedOut(db, range);
        if (out <= 0) return null;
        return (await finishedStock(db)) / (out / daysBetween(range.from, range.to));
      }
    },
    {
      key: 'diferencias_toma', type: 'kpi', label: 'Ajustes por toma física', direction: 'down', href: '/inventario/toma-fisica',
      sql: { from: 'movements mv', where: "mv.reason LIKE 'Toma f%sica%'", date: txt('mv.created_at'), value: 'COUNT(*)' }
    },
    { key: 'grafico_movimientos', type: 'line', label: 'Entradas frente a salidas', series: ['entradas', 'salidas'], wide: true, compare: false, star: true },
    {
      key: 'stock_bodega', type: 'bar', label: 'Stock de producto por bodega', snapshot: true, decimals: 1, href: '/inventario/stock',
      query: (db) => db.prepare(`
        SELECT w.name AS label, COALESCE(SUM(s.quantity), 0) AS value
        FROM warehouses w LEFT JOIN product_warehouse_stock s ON s.warehouse_id = w.id
        GROUP BY w.id, w.name
      `).all()
    },
    {
      key: 'mayor_salida', type: 'table', label: 'Productos de mayor salida', star: true, href: '/inventario/kardex',
      columns: [{ key: 'name', label: 'Producto' }, { key: 'unit', label: 'Unidad' }, { key: 'qty', label: 'Salidas', decimals: 1 }],
      compare: { id: 'id', value: 'qty' },
      query: (db, range) => db.prepare(`
        SELECT p.id, CONCAT_WS(' · ', NULLIF(p.sku, ''), p.name) AS name, u.name AS unit, COALESCE(SUM(mv.quantity), 0) AS qty
        FROM movements mv JOIN products p ON p.id = mv.product_id LEFT JOIN units u ON u.id = p.unit_id
        WHERE mv.item_type = 'product' AND mv.type = 'out' AND ${txt('mv.created_at')} BETWEEN ?::date AND ?::date
        GROUP BY p.id, p.sku, p.name, u.name ORDER BY qty DESC LIMIT 10
      `).all(range.from, range.to)
    },
    { ...alertaBajoMinimo, star: true }
  ]
};
