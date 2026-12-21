// Tableros del módulo Dashboard, en el orden del submenú.
import resumen from './metrics/resumen.js';
import ventas from './metrics/ventas.js';
import produccion from './metrics/produccion.js';
import operador from './metrics/operador.js';
import inventario from './metrics/inventario.js';
import logistica from './metrics/logistica.js';
import contabilidad from './metrics/contabilidad.js';
import personas from './metrics/personas.js';
import tickets from './metrics/tickets.js';
import mensajeria from './metrics/mensajeria.js';
import administracion from './metrics/administracion.js';

export const DASHBOARDS = [resumen, ventas, produccion, operador, inventario, logistica, contabilidad, personas, tickets, mensajeria, administracion]
  .map((d) => ({ ...d, window: `dashboard_${d.key}`, url: d.key === 'resumen' ? '/dashboard' : `/dashboard/${d.key}` }));

export const findDashboard = (key) => DASHBOARDS.find((d) => d.key === key) || null;

// Indicadores que admiten meta, una vez cada uno, en el tablero de su área (el Resumen general repite los de otras áreas).
export function goalMetrics() {
  const seen = new Set();
  const out = [];
  for (const d of [...DASHBOARDS.filter((x) => x.key !== 'resumen'), ...DASHBOARDS.filter((x) => x.key === 'resumen')]) {
    for (const m of d.metrics) {
      if (m.type !== 'kpi' || !m.goal || seen.has(m.key)) continue;
      seen.add(m.key);
      out.push({ dashboard: d, metric: m });
    }
  }
  return out;
}
