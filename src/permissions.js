export const ACTION_LABELS = {
  consultar: 'Consultar',
  agregar: 'Agregar',
  modificar: 'Modificar',
  eliminar: 'Eliminar'
};

export const MODULES = [
  {
    key: 'dashboard',
    label: 'Dashboard',
    icon: '📊',
    description: 'Indicadores y gráficos de cada área, con comparación de períodos y metas.',
    homeUrl: '/dashboard',
    windows: [
      // Para ver un tablero también hace falta consultar alguna ventana de su módulo (salvo el Resumen general).
      { key: 'dashboard_resumen', label: 'Resumen general', url: '/dashboard', actions: ['consultar'] },
      { key: 'dashboard_ventas', label: 'Ventas', url: '/dashboard/ventas', actions: ['consultar'] },
      { key: 'dashboard_produccion', label: 'Producción', url: '/dashboard/produccion', actions: ['consultar'] },
      { key: 'dashboard_operador', label: 'Modo operador', url: '/dashboard/operador', actions: ['consultar'] },
      { key: 'dashboard_inventario', label: 'Inventario', url: '/dashboard/inventario', actions: ['consultar'] },
      { key: 'dashboard_logistica', label: 'Logística', url: '/dashboard/logistica', actions: ['consultar'] },
      { key: 'dashboard_contabilidad', label: 'Contabilidad', url: '/dashboard/contabilidad', actions: ['consultar'] },
      { key: 'dashboard_personas', label: 'Personas', url: '/dashboard/personas', actions: ['consultar'] },
      { key: 'dashboard_tickets', label: 'Tickets', url: '/dashboard/tickets', actions: ['consultar'] },
      { key: 'dashboard_mensajeria', label: 'Mensajería', url: '/dashboard/mensajeria', actions: ['consultar'] },
      { key: 'dashboard_administracion', label: 'Administración', url: '/dashboard/administracion', actions: ['consultar'] },
      // Consultar: ver las metas · Modificar: crearlas y borrarlas.
      { key: 'dashboard_metas', label: 'Metas', url: '/dashboard/metas', actions: ['consultar', 'modificar'] }
    ]
  },
  {
    key: 'inventario',
    label: 'Inventario',
    icon: '📦',
    description: 'Productos, categorías, unidades, bodegas y movimientos de stock.',
    homeUrl: '/inventario',
    windows: [
      { key: 'dashboard', label: 'Dashboard', url: '/inventario', actions: ['consultar'] },
      { key: 'materia_prima', label: 'Materia Prima', url: '/inventario/productos/materia-prima', actions: ['consultar', 'agregar', 'modificar', 'eliminar'] },
      // Servicios: se venden sin mover el inventario (reemplaza la pestaña Productos › Producción).
      { key: 'servicios', label: 'Servicios', url: '/inventario/servicios', actions: ['consultar', 'agregar', 'modificar', 'eliminar'] },
      { key: 'terminado', label: 'Producto Terminado', url: '/inventario/productos/terminado', actions: ['consultar', 'agregar', 'modificar', 'eliminar'] },
      { key: 'categorias', label: 'Categorías', url: '/inventario/categorias', actions: ['consultar', 'agregar', 'eliminar'] },
      { key: 'unidades', label: 'Unidades', url: '/inventario/unidades', actions: ['consultar', 'agregar', 'modificar', 'eliminar'] },
      { key: 'bodegas', label: 'Bodegas', url: '/inventario/bodegas', actions: ['consultar', 'agregar', 'eliminar'] },
      { key: 'colores', label: 'Colores', url: '/inventario/colores', actions: ['consultar', 'agregar', 'eliminar'] },
      { key: 'movimientos', label: 'Movimientos', url: '/inventario/movimientos', actions: ['consultar', 'agregar', 'modificar', 'eliminar'] },
      { key: 'kardex', label: 'Kardex', url: '/inventario/kardex', actions: ['consultar'] },
      { key: 'stock', label: 'Stock', url: '/inventario/stock', actions: ['consultar'] },
      { key: 'stock_materia_prima', label: 'Stock - Materia Prima', url: '/inventario/stock', actions: ['consultar'] },
      { key: 'stock_produccion', label: 'Stock - Producción', url: '/inventario/stock', actions: ['consultar'] },
      { key: 'stock_terminado', label: 'Stock - Producto Terminado', url: '/inventario/stock', actions: ['consultar'] },
      { key: 'toma_fisica', label: 'Toma Física', url: '/inventario/toma-fisica', actions: ['consultar', 'agregar'] },
      { key: 'suministros', label: 'Suministros Varios', url: '/inventario/suministros', actions: ['consultar', 'agregar', 'modificar', 'eliminar'] }
    ]
  },
  {
    key: 'pedidos',
    label: 'Ventas',
    icon: '🛒',
    description: 'Proformas, órdenes de pedido, factura electrónica (SRI) y catálogo de vendedores.',
    homeUrl: '/pedidos',
    windows: [
      { key: 'proformas', label: 'Proformas', url: '/pedidos/proformas', actions: ['consultar', 'agregar', 'modificar', 'eliminar'] },
      // Asistente de ventas: pasa a orden de pedido las proformas que el vendedor aprobó.
      { key: 'proformas_pasar_pedido', label: 'Proformas › Pasar aprobadas a orden de pedido', url: '/pedidos/proformas', actions: ['agregar'] },
      { key: 'ordenes', label: 'Órdenes de Pedido', url: '/pedidos', actions: ['consultar', 'agregar', 'modificar', 'eliminar'] },
      // Agregar: crear borradores y emitir · Modificar: corregir devueltas, reintentar, enviar por correo · Eliminar: borrar borradores.
      { key: 'facturas', label: 'Factura electrónica', url: '/pedidos/facturas', actions: ['consultar', 'agregar', 'modificar', 'eliminar'] },
      { key: 'facturas_anular', label: 'Factura electrónica › Registrar anulación', url: '/pedidos/facturas', actions: ['modificar'] },
      { key: 'config_factura_electronica', label: 'Factura electrónica › Configuración (certificado, puntos de emisión, ambiente)', url: '/pedidos/facturas/configuracion', actions: ['consultar', 'modificar'] },
      { key: 'vendedores', label: 'Vendedores', url: '/pedidos/vendedores', actions: ['consultar', 'agregar', 'modificar', 'eliminar'] }
    ]
  },
  {
    key: 'produccion',
    label: 'Producción',
    icon: '🏭',
    description: 'Órdenes de Extrusión, Impresión y Sellado vinculadas a pedidos.',
    homeUrl: '/produccion',
    windows: [
      { key: 'ordenes_produccion', label: 'Órdenes de Producción', url: '/produccion', actions: ['consultar', 'agregar', 'modificar'] },
      { key: 'detalle_planificacion', label: 'Detalle de pedidos planificados', url: '/produccion/pedidos', actions: ['consultar'] },
      { key: 'reversar_planificacion', label: 'Reversar planificación', url: '/produccion/pedidos', actions: ['eliminar'] },
      { key: 'eliminar_historial_produccion', label: 'Eliminar historial de producción (retroceso total)', url: '/produccion/pedidos', actions: ['eliminar'] },
      { key: 'codigos_arte', label: 'Artes de Impresión', url: '/produccion/codigos-arte', actions: ['consultar', 'agregar', 'modificar', 'eliminar'] },
      { key: 'planificar_produccion', label: 'Planificar producción › Por máquina', url: '/produccion/planificar', actions: ['consultar', 'modificar'] },
      { key: 'apagar_planta', label: 'Planificar producción › Apagar planta', url: '/produccion/planificar', actions: ['modificar'] },
      { key: 'planificar_turnos', label: 'Planificar producción › Por turno', url: '/produccion/planificar/turnos', actions: ['consultar', 'modificar'] },
      { key: 'registrar_produccion', label: 'Registro de producción › Registrar', url: '/produccion/registro', actions: ['consultar', 'agregar', 'modificar', 'eliminar'] },
      { key: 'registrar_produccion_manual', label: 'Registro de producción › Ingresar peso manual', url: '/produccion/registro', actions: ['agregar'] },
      { key: 'registrar_rollo_adicional', label: 'Registro de producción › Rollo adicional', url: '/produccion/registro', actions: ['agregar'] },
      { key: 'eliminar_registro_produccion', label: 'Órdenes de Producción › Eliminar registros (rollos y bultos)', url: '/produccion', actions: ['eliminar'] },
      { key: 'produccion_realizada', label: 'Registro de producción › Producción realizada', url: '/produccion/registro/realizada', actions: ['consultar'] },
      { key: 'taras', label: 'Configuración › Taras', url: '/produccion/configuracion#taras', actions: ['consultar', 'modificar'] },
      { key: 'maquinas', label: 'Conf. de Máquinas', url: '/produccion/maquinas', actions: ['consultar', 'agregar', 'modificar', 'eliminar'] },
      { key: 'config_produccion', label: 'Configuración de Producción', url: '/produccion/configuracion', actions: ['consultar', 'modificar'] }
    ]
  },
  {
    key: 'operador',
    label: 'Modo operador',
    icon: '👷',
    description: 'Pantalla del operador: sus máquinas, la programación de su turno y el registro de la producción.',
    homeUrl: '/operador',
    windows: [
      // Consultar: ver sus máquinas y la programación · Agregar: registrar rollos y bultos, montar rollos e iniciar producción.
      { key: 'modo_operador', label: 'Modo operador', url: '/operador', actions: ['consultar', 'agregar'] },
      // Consultar: ver todas las máquinas sin estar asignado · Modificar: autorizar o rechazar el fin de una producción.
      { key: 'supervisor_operador', label: 'Modo operador › Supervisor (todas las máquinas y autorizar fin de producción)', url: '/operador', actions: ['consultar', 'modificar'] }
    ]
  },
  {
    key: 'logistica',
    label: 'Logística',
    icon: '🚚',
    description: 'Despacho y seguimiento del estado de entrega de las órdenes de pedido.',
    homeUrl: '/logistica',
    windows: [
      { key: 'logistica', label: 'Despachos', url: '/logistica', actions: ['consultar', 'agregar', 'eliminar'] }
    ]
  },
  {
    key: 'triage',
    label: 'Triage',
    icon: '🚦',
    description: 'Pantalla de pedidos por despachar, con el color de su urgencia y su porcentaje de avance.',
    homeUrl: '/triage',
    windows: [
      { key: 'triage', label: 'Pantalla de triage', url: '/triage', actions: ['consultar'] },
      { key: 'triage_config', label: 'Configuración (días de entrega por ciudad)', url: '/triage/configuracion', actions: ['consultar', 'modificar'] }
    ]
  },
  {
    key: 'personas',
    label: 'Personas',
    icon: '👤',
    description: 'Registro de clientes, proveedores, empleados (con departamentos y cargos), accionistas y transportes.',
    homeUrl: '/personas',
    windows: [
      { key: 'personas', label: 'Personas', url: '/personas', actions: ['consultar', 'agregar', 'modificar', 'eliminar'] },
      { key: 'departamentos_cargos', label: 'Departamentos y cargos', url: '/personas/departamentos', actions: ['consultar', 'agregar', 'modificar', 'eliminar'] },
      { key: 'transportes', label: 'Transporte', url: '/personas/transportes', actions: ['consultar', 'agregar', 'modificar', 'eliminar'] }
    ]
  },
  {
    key: 'contabilidad',
    label: 'Contabilidad',
    icon: '📒',
    description: 'Plan de cuentas NIIF, libro diario con trazabilidad al documento, mayor, balance de comprobación y períodos.',
    homeUrl: '/contabilidad/plan-cuentas',
    windows: [
      { key: 'plan_cuentas', label: 'Plan de cuentas', url: '/contabilidad/plan-cuentas', actions: ['consultar', 'agregar', 'modificar', 'eliminar'] },
      // Agregar: crear borradores · Modificar: editarlos y contabilizarlos · Eliminar: borrar borradores.
      { key: 'libro_diario', label: 'Libro diario', url: '/contabilidad/diario', actions: ['consultar', 'agregar', 'modificar', 'eliminar'] },
      { key: 'reversar_asientos', label: 'Libro diario › Reversar asientos contabilizados', url: '/contabilidad/diario', actions: ['eliminar'] },
      { key: 'mayor', label: 'Mayor por cuenta', url: '/contabilidad/mayor', actions: ['consultar'] },
      { key: 'balance_comprobacion', label: 'Balance de comprobación', url: '/contabilidad/balance', actions: ['consultar'] },
      { key: 'periodos_contables', label: 'Períodos contables', url: '/contabilidad/periodos', actions: ['consultar', 'modificar'] }
    ]
  },
  {
    key: 'mensajeria',
    label: 'Mensajería',
    icon: '💬',
    description: 'Chat entre los usuarios del sistema.',
    homeUrl: '/mensajes',
    windows: [
      { key: 'mensajes', label: 'Mensajes', url: '/mensajes', actions: ['consultar', 'agregar'] }
    ]
  },
  {
    key: 'tickets',
    label: 'Tickets',
    icon: '🎫',
    description: 'Requerimientos, observaciones y errores del sistema, y valoración de los módulos.',
    homeUrl: '/tickets',
    windows: [
      // Consultar: ver la lista y el detalle · Agregar: crear, comentar, votar y valorar sus tickets
      // Modificar: editar sus tickets en estado Nuevo · Eliminar: borrar sus tickets en estado Nuevo
      { key: 'tickets', label: 'Tickets', url: '/tickets', actions: ['consultar', 'agregar', 'modificar', 'eliminar'] },
      // Gestor: cambiar estado, prioridad, responsable y fecha objetivo; ver y escribir notas internas.
      { key: 'tickets_gestionar', label: 'Tickets › Gestionar (estados, responsable, notas internas)', url: '/tickets', actions: ['modificar'] },
      { key: 'valoracion', label: 'Valoración › Valorar módulos', url: '/tickets/valoracion/valorar', actions: ['consultar', 'agregar'] },
      { key: 'valoracion_reporte', label: 'Valoración › Tabla de valoración', url: '/tickets/valoracion', actions: ['consultar'] },
      // Frecuencia de la valoración, mostrar u ocultar el autor de las observaciones, recordatorio.
      { key: 'tickets_config', label: 'Configuración', url: '/tickets/configuracion', actions: ['consultar', 'modificar'] }
    ]
  },
  {
    key: 'administracion',
    label: 'Administración',
    icon: '🛡️',
    description: 'Perfiles de usuario, permisos de acceso y configuración de la empresa.',
    homeUrl: '/administracion/perfiles',
    windows: [
      { key: 'perfiles', label: 'Perfiles', url: '/administracion/perfiles', actions: ['consultar', 'agregar', 'modificar', 'eliminar'] },
      { key: 'usuarios', label: 'Usuarios', url: '/administracion/usuarios', actions: ['consultar', 'agregar', 'modificar', 'eliminar'] },
      { key: 'actividad', label: 'Log de Actividades', url: '/administracion/actividad', actions: ['consultar'] },
      { key: 'config_empresa', label: 'Config. Empresa', url: '/administracion/empresa', actions: ['consultar', 'modificar'] },
      { key: 'config_notificaciones', label: 'Conf. Notificaciones', url: '/administracion/notificaciones', actions: ['consultar', 'modificar'] }
    ]
  }
];

export function findWindow(windowKey) {
  for (const mod of MODULES) {
    const win = mod.windows.find((w) => w.key === windowKey);
    if (win) return { module: mod, window: win };
  }
  return null;
}

export function allWindowKeys() {
  return MODULES.flatMap((m) => m.windows.map((w) => w.key));
}
