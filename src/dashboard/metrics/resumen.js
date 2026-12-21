// Resumen general: lo más importante de cada área. Cada tarjeta lleva a su tablero.
import { ventasFacturadas, kgProducidos, pedidosDespachados, entregasATiempo, productosBajoMinimo, ticketsAbiertos } from './shared.js';

export default {
  key: 'resumen',
  label: 'Resumen general',
  icon: '📊',
  color: '#0b7a3e',
  windows: [],
  metrics: [
    { ...ventasFacturadas, star: true, href: '/dashboard/ventas' },
    { ...kgProducidos, star: true, href: '/dashboard/produccion' },
    { ...pedidosDespachados, star: true, href: '/dashboard/logistica' },
    { ...entregasATiempo, star: true, href: '/dashboard/logistica' },
    { ...productosBajoMinimo, star: true, href: '/dashboard/inventario' },
    { ...ticketsAbiertos, star: true, href: '/dashboard/tickets' },
    {
      key: 'grafico_resumen', type: 'line', label: 'Ventas facturadas y kg producidos', series: ['ventas_facturadas', 'kg_producidos'],
      star: true, wide: true
    }
  ]
};
