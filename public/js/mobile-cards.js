// Qué se ve en cada cuadro del celular antes de tocarlo. Al tocarlo se abren los demás datos y los botones.
// Los nombres son los títulos de las columnas de la tabla (basta el comienzo). Se usa la primera regla
// cuyas columnas de «si» estén en la tabla; lo que falte en una tabla simplemente no sale.
//   titulo: en negrita, a la izquierda     derecha: a la derecha del título
//   abajo:  segunda línea                  abajoDerecha: a la derecha de la segunda línea
//   color:  círculos de color a la derecha
//   antes:  texto corto delante del dato de la derecha
//   estado: punto con el color del estado, junto al dato de la derecha
//   campo:  columna para escribir que queda siempre a la vista
//   abierto: el cuadro empieza abierto si todavía no tiene título (una línea nueva por llenar)
// Una columna «A × L × E» une varias. Una tabla con campos y sin regla no se pliega.
window.MobileCards = [
  // ---- Producción
  { si: ['Proceso', 'N° Orden', 'N° Pedido'], titulo: ['N° Orden', 'N° Pedido'], derecha: ['Entrega máx.'], abajo: ['Ítem / Cliente'], estado: 'Estado' },
  { si: ['N° OP', 'Por planificar'], titulo: ['N° OP'], derecha: ['Entrega máx.'], abajo: ['Cliente'] },
  { si: ['Ítem', 'Kg pedido', 'Procesos'], titulo: ['Ítem', 'Producto'], derecha: ['Avance'], abajo: ['Medidas'], abajoDerecha: ['Kg pedido'] },
  { si: ['Proceso', 'Prefijo', 'Próximo código'], titulo: ['Proceso'], derecha: ['Próximo código'] },
  { si: ['Código', 'Referencia', 'Rodillo'], titulo: ['Código', 'Referencia'], abajo: ['Cliente'] },
  { si: ['Código', 'Operador', 'Neto'], titulo: ['Código'], derecha: ['Neto'], abajo: ['Fecha'], abajoDerecha: ['Máquina'] },
  { si: ['Pieza', 'Neto'], titulo: ['Pieza'], derecha: ['Neto'], abajo: ['Hora'] },
  { si: ['Orden', 'Cliente / producto', 'Meta'], titulo: ['Orden'], derecha: ['%'], abajo: ['Cliente / producto'] },
  { si: ['Máquina', 'Kg neto'], titulo: ['Máquina'], derecha: ['Kg neto'], abajo: ['Área'] },
  { si: ['Fecha', 'Turno', 'Planificado', 'Producido'], titulo: ['Fecha', 'Turno'], derecha: ['Producido'], abajo: ['Máquina'] },
  { si: ['Material', '% de uso', 'Marca'], titulo: ['Material'], derecha: ['Kg'], abajo: ['Materia prima'] },
  { si: ['Día', 'Turno', 'Total kg'], titulo: ['Día', 'Turno'], derecha: ['Total kg'] },
  // ---- Inventario
  { si: ['SKU', 'Producto', 'Déficit'], titulo: ['SKU', 'Producto'], derecha: ['Stock actual'], abajo: ['Medida'], color: ['Color'] },
  { si: ['SKU', 'Nombre', 'A', 'L', 'E'], titulo: ['SKU', 'Nombre'], abajo: ['A × L × E'], color: ['Color'] },
  { si: ['SKU', 'Nombre', 'Cantidad'], titulo: ['SKU', 'Nombre'], derecha: ['Cantidad'], color: ['Color'] },
  { si: ['SKU', 'Nombre', 'Color'], titulo: ['SKU', 'Nombre'], color: ['Color'] },
  { si: ['Código', 'Nombre', 'Dimensiones', 'Cantidad Contada'], titulo: ['Código', 'Nombre'], abajo: ['Dimensiones'], color: ['Color'], campo: ['Cantidad Contada'] },
  { si: ['Código', 'Nombre', 'Dimensiones', 'Stock Disponible'], titulo: ['Código', 'Nombre'], derecha: ['Stock Disponible'], antes: 'Disp. ', abajo: ['Dimensiones'], color: ['Color'] },
  { si: ['Código', 'Nombre', 'Dimensiones'], titulo: ['Código', 'Nombre'], abajo: ['Dimensiones'], color: ['Color'] },
  { si: ['Código', 'Descripción del Artículo'], titulo: ['Código', 'Descripción del Artículo'], abajo: ['Categoría'] },
  { si: ['Fecha', 'Elemento', 'Entradas', 'Salidas'], titulo: ['Elemento'], derecha: ['+Entradas', '−Salidas'], abajo: ['Fecha', 'Código'] },
  { si: ['Código', 'Elemento', 'Cantidad'], titulo: ['Código', 'Elemento'], derecha: ['Cantidad'], abajo: ['Medidas'], color: ['Color'] },
  { si: ['Fecha', 'Ítems', 'Tipo de Carga'], titulo: ['Tipo'], derecha: ['Fecha'], abajo: ['Bodega'], abajoDerecha: ['Ítems'] },
  { si: ['Fecha', 'Producto', 'Motivo'], titulo: ['Producto'], derecha: ['Cantidad'], abajo: ['Fecha'], abajoDerecha: ['Tipo'] },
  { si: ['Producto o suministro', 'Cantidad'], titulo: ['N°', 'Producto o suministro'], derecha: ['Cantidad'], abierto: true },
  // ---- Ventas
  { si: ['N° OP', 'N° Proforma', 'Total con IVA'], titulo: ['N° OP'], derecha: ['Total con IVA'], abajo: ['Cliente'], abajoDerecha: ['Fecha Pedido'] },
  { si: ['N°', 'Producto', 'Producir / Stock'], titulo: ['N°', 'Producto'], derecha: ['Precio Total'], abajo: ['Cantidad'], abierto: true },
  { si: ['N°', 'Producto', 'Precio Total'], titulo: ['N°', 'Producto'], derecha: ['Precio Total'], abajo: ['Cantidad', 'Unidad'] },
  { si: ['N°', 'Cliente', 'Válida hasta'], titulo: ['N°'], derecha: ['Total'], abajo: ['Cliente'], abajoDerecha: ['Estado'] },
  { si: ['N°', 'Descripción', 'P. unitario'], titulo: ['N°', 'Descripción'], derecha: ['Total'], abajo: ['Cantidad', 'Unidad'] },
  { si: ['Número', 'Cliente', 'Identificación'], titulo: ['Número'], derecha: ['Total'], abajo: ['Cliente'], abajoDerecha: ['Estado'] },
  { si: ['N°', 'Descripción', 'Precio U.', 'Subtotal'], titulo: ['N°', 'Descripción'], derecha: ['Subtotal'], abajo: ['Cantidad'], abierto: true },
  { si: ['N°', 'Producto', 'Por facturar'], titulo: ['N°', 'Producto'], derecha: ['Por facturar'] },
  { si: ['Factura', 'Origen', 'Total'], titulo: ['Factura'], derecha: ['Total'], abajo: ['Fecha'], abajoDerecha: ['Estado'] },
  { si: ['Fecha', 'Evento', 'Resultado'], titulo: ['Evento'], derecha: ['Resultado'], abajo: ['Fecha'] },
  { si: ['Nombre', 'Firma en el PDF'], titulo: ['Nombre'] },
  // ---- Logística
  { si: ['N° OP', 'Urgencia', 'Despachado'], titulo: ['N° OP'], derecha: ['Fecha Entrega'], abajo: ['Cliente'], abajoDerecha: ['Estado'] },
  { si: ['N°', 'Producto', 'Despachar ahora'], titulo: ['N°', 'Producto'], derecha: ['Medida'], campo: ['Despachar ahora'] },
  // ---- Personas
  { si: ['RUC/Cédula', 'Nombre'], titulo: ['Nombre'], abajo: ['RUC/Cédula'] },
  { si: ['Código', 'Transporte', 'Contacto'], titulo: ['Transporte'], abajo: ['Días de salida'] },
  // ---- Contabilidad
  { si: ['Código', 'Nombre', 'Naturaleza'], titulo: ['Código', 'Nombre'] },
  { si: ['Código', 'Cuenta', 'Tercero', 'Debe'], titulo: ['Código', 'Cuenta'], derecha: ['Debe', 'Haber'] },
  { si: ['Cuenta', 'Tercero', 'Debe'], titulo: ['N°', 'Cuenta'], derecha: ['Debe', 'Haber'], abierto: true },
  { si: ['Fecha', 'Asiento', 'Saldo'], titulo: ['Asiento'], derecha: ['Saldo'], abajo: ['Glosa'], abajoDerecha: ['Fecha'] },
  { si: ['Mes', 'Asientos contabilizados'], titulo: ['Mes'], derecha: ['Estado'] },
  // ---- Administración y Dashboard
  { si: ['Usuario', 'Nombre', 'Perfil'], titulo: ['Nombre'], abajo: ['Usuario'] },
  { si: ['Fecha', 'Hora', 'Descripción'], titulo: ['Descripción'], abajo: ['Nombre'], abajoDerecha: ['Fecha', 'Hora'] },
  { si: ['Nombre', 'Descripción', 'Usuarios'], titulo: ['Nombre'] },
  { si: ['Módulo', 'Promedio'], titulo: ['Módulo'], derecha: ['Promedio'] },
  { si: ['Tablero', 'Indicador', 'Meta'], titulo: ['Indicador'], derecha: ['Meta'], abajo: ['Tablero'] }
];
