import db from './db/index.js';

// Transportes con sus destinos, tal como los usa el buscador de la orden de pedido y la
// proforma. También alimenta el catálogo «transportes» que mantiene esa lista al día.
export async function getTransports(executor = db) {
  const rows = await executor.prepare(`
    SELECT t.id, t.code, t.name, string_agg(d.name, ', ' ORDER BY d.position) AS destinations
    FROM transports t
    LEFT JOIN transport_destinations d ON d.transport_id = t.id
    GROUP BY t.id
    ORDER BY t.name
  `).all();
  return rows.map((t) => ({
    id: t.id, code: t.code, name: t.name, destinations: t.destinations || '',
    searchText: [t.code, t.name, t.destinations].filter(Boolean).join(' ').toLowerCase()
  }));
}
