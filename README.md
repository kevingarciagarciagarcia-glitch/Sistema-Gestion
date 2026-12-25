# Sistema de Gestión

Proyecto personal para practicar programación: una aplicación web modular construida con Node.js, organizada por módulos de negocio independientes.

## Estado

✅ Funcional — módulos implementados: **Inventario**, **Pedidos**, **Producción**, **Logística**, **Triage**, **Personas**, **Contabilidad**, **Mensajería**, **Tickets**, **Administración** y el **Modo operador**.

## Descripción

La aplicación requiere **inicio de sesión** (`/login`). Una vez dentro, la pantalla de inicio (`/`) lista los módulos a los que el usuario tiene acceso según su **perfil**. Cada módulo vive bajo su propio prefijo de URL y tiene su propia navegación interna.

### Autenticación y permisos

- Pantalla de bienvenida/login (`/login`) con usuario y contraseña.
- Cada usuario tiene un **perfil** asignado (rol), y cada perfil define a qué **ventanas** de cada **módulo** tiene acceso y con qué **acciones** (Consultar, Agregar, Modificar, Eliminar — según lo que esa ventana realmente soporte).
- El perfil **Administrador** es fijo: siempre tiene acceso total a todo el sistema y no se puede editar ni eliminar. Usuario por defecto creado la primera vez que arranca el servidor: **`admin` / `admin123`** (se recomienda cambiar la contraseña desde "Administración → Usuarios").
- Módulo **Administración** (`/administracion`, visible solo para quien tenga permiso):
  - **Perfiles**: crear/editar perfiles y, para cada uno, asignar permisos mediante una matriz por módulo (checkboxes de Consultar/Agregar/Modificar/Eliminar por cada ventana, con un "Seleccionar Todo" por módulo y secciones colapsables).
  - **Usuarios**: crear/editar usuarios, asignarles un perfil, activarlos/desactivarlos y cambiar su contraseña.
  - **Log de Actividades**: registro de quién creó, editó o eliminó cada registro.
  - **Conf. Notificaciones** (`/administracion/notificaciones`): para cada usuario y cada aviso se elige **Ninguno**, **Solo los míos** (los documentos donde es el vendedor) o **Todos**. Se puede copiar la configuración de otro usuario y ver quién recibe cada aviso. Avisa de los vendedores sin usuario enlazado y de los avisos de módulos que el usuario no puede abrir.
  - **Config. Empresa**: datos tributarios y de contacto de la empresa, logo, firma de proforma, garantía, forma de pago y la **bodega de despacho** de la que salen los egresos de Logística.
- Las pestañas de navegación y las tarjetas de módulos en el inicio se filtran automáticamente según los permisos del usuario conectado (lo que no se tiene acceso, ni se muestra). Un intento de entrar directamente por URL a algo sin permiso muestra una pantalla de "Acceso denegado".

### App del celular

El mismo sistema se instala como aplicación en Android y iPhone (PWA) y trabaja **en línea con la misma base de datos**: no hay copia de datos ni importaciones.

- **Instalar**: abrir la dirección del sistema en el celular. En Android (Chrome), tocar el círculo con la inicial › **Instalar la app**; en iPhone (Safari), **Compartir › Agregar a inicio**. El sistema debe estar publicado con **HTTPS**.
- **Interfaz** (hasta 860 px de ancho; el escritorio no cambia): barra inferior con Inicio, Módulos (con buscador de ventanas), Crear, Avisos y Mensajes, según los permisos del perfil; las ventanas de cada módulo como pestañas; las tablas de 4 columnas o más como líneas plegadas que muestran solo lo principal y, al tocarlas, abren el resto de datos y sus botones; y los filtros plegados. Qué se ve en cada línea se define por los encabezados de la tabla en `js/mobile-cards.js`; una tabla sin regla muestra su primera columna. Una columna con la clase `m-only` solo existe en el celular (por ejemplo, los datos técnicos al abrir una orden de producción, `orderListDetails`). Está en `partials/mobile-head`, `partials/mobile-nav`, `css/mobile.css` y `js/mobile-app.js`; las pantallas nuevas la heredan sin hacer nada.
- **Sincronización** (`js/live-sync.js`): cada 10 segundos la pantalla abierta consulta si cambió algo de su módulo. En el celular se actualiza sola si nadie la está usando; con algo a medio llenar, o en escritorio, muestra «Hay datos nuevos · Actualizar». Los cambios los anotan triggers de la base (`src/db/syncSchema.js`, tabla `sync_changes`, se conserva 7 días). Una tabla nueva se agrega a `SYNC_TABLES`.
- **Sin internet** no se guarda nada: se avisa y lo escrito queda en la pantalla. Solo el Modo operador registra sin conexión.

### Módulo: Dashboard (`/dashboard`)

Tableros de **indicadores y gráficos por área**, calculados con los datos que ya registra el sistema (diseño en `.claude/DASHBOARD.md`).

- **Submenú**: Resumen general, Ventas, Producción, Modo operador, Inventario, Logística, Contabilidad, Personas, Tickets, Mensajería, Administración y Metas. Cada uno tiene su permiso (`dashboard_<tablero>`); además hay que poder consultar alguna ventana del módulo (salvo el Resumen) y cada cifra de dinero pide su propia ventana (por ejemplo, ventas con **Facturas**).
- **Rango y comparación**: Hoy, Ayer, 7 días, Este mes (por defecto), Mes anterior, Trimestre, Año o Personalizado; comparado con el período anterior (este mes contra los mismos días del mes anterior), el mismo período del año pasado (29 de febrero → 28), un rango elegido o sin comparación. Los gráficos se agrupan solos por día (hasta 62 días), semana (hasta un año) o mes. Todo va en la dirección (`?periodo=&desde=&hasta=&comparar=&c_desde=&c_hasta=&agrupar=`) y se conserva al cambiar de tablero.
- **Componentes**: tarjetas con variación (los porcentajes en **puntos**, «Nuevo» si antes era 0; verde o rojo según si el indicador mejora al subir o al bajar), minigráfico y barra de meta; líneas (actual continuo, comparación punteada en el color de acento), barras agrupadas, donas, tablas Top N con «Var.» y listas de alertas. Los indicadores «Ahora» (stock bajo mínimo, pedidos listos sin despachar, borradores…) no dependen del rango. Menú «⋯»: Ver detalle, Exportar a Excel, Ocultar.
- **Personalizar**: cada usuario elige qué ver, el orden (arrastrar ⠿) y el rango y la comparación por defecto de cada tablero; **Restablecer** vuelve a la configuración estándar.
- **Metas** (`/dashboard/metas`): valor, período (día, semana, mes o año) y vigencia; se prorratean al rango (los porcentajes y promedios no). Semáforo: verde ≥ 100 %, ámbar 90–99 %, rojo debajo (al revés si menos es mejor). La meta es del indicador: la misma en el Resumen y en su tablero.
- **Exportar e imprimir**: Excel con una hoja de indicadores y una por gráfico o tabla; impresión A4 horizontal con el logo.
- **Reglas**: ventas **sin IVA** (facturas autorizadas); un usuario enlazado a un **vendedor** ve solo sus ventas (el perfil Administrador ve todo); la **merma de sellado** es estimada y está oculta por defecto. Colores del logo de la empresa; Chart.js se sirve desde `node_modules` (`/vendor/chart.umd.js`), sin CDN. Caché de 60 segundos por usuario y rango.
- El Dashboard de Inventario anterior sigue en `/inventario`.

### Módulo: Inventario (`/inventario`)

- Gestionar **productos** (SKU, nombre, categoría, unidad de medida, cantidad, stock mínimo, descripción, dimensiones, especificaciones y datos de impresión) con hasta **4 conversiones de unidad propias por producto** (ej: 1 Millar equivale a 1000 Unidad).
- Sección **Especificaciones** en el formulario de producto: Código, Marca, Presentación.
- **3 vistas de inventario separadas**, una por cada categoría principal fija, cada una con sus propias columnas:
  - **Materia Prima**: SKU, Nombre, Color, Código, Marca, Familia, Subcategoría, Unidad, Presentación, Stock, Mínimo. Se puede filtrar por nombre o SKU, color, marca, familia y categoría (lista desplegable con las subcategorías de Materia Prima).
  - **Producto Terminado**: SKU, Nombre, Color, Ancho, Largo, Espesor, Fuelle, Referencia (de impresión), Subcategoría, Unidad, Stock, Mínimo.
  - **Producto en Producción**: igual que Producto Terminado, más una columna de Descripción (después de Referencia).
- **Suministros Varios** (`/inventario/suministros`): un inventario **totalmente aislado** del de productos (tabla y formulario propios), pensado para repuestos de maquinaria o suministros de oficina. Columnas: Código, Descripción del Artículo, Categoría, Unidad de medida, Stock mínimo, Stock actual, Máquina asociada, Condición, Proveedor, Contacto de proveedor. Su categoría se restringe únicamente a la categoría fija "Suministros Varios" y sus propias subcategorías (ej: "Repuestos de Maquinaria", "Suministros de Oficina") — no comparte categorías, especificaciones ni dimensiones con los productos de Materia Prima/Producción/Terminado. Sí se integra con el módulo de **Movimientos**: admite Entrada y Salida (bodega incluida) igual que los productos, con su propio stock por bodega; el traspaso entre bodegas queda reservado a productos por ahora.
- Gestionar **categorías** y **subcategorías** de productos. Hay 4 categorías principales **fijas** (Materia Prima, Producto Terminado, Producto en Producción, Suministros Varios) que se crean automáticamente y no se pueden eliminar; las subcategorías dentro de ellas sí son libres de crear y eliminar.
- Gestionar la **lista de unidades de medida** disponibles.
- Gestionar **bodegas** (nombre y descripción).
- Registrar **movimientos de stock** para **productos y suministros por igual**: **Entrada**, **Salida** o **Traspaso entre bodegas** (traspaso solo disponible para productos; los suministros solo manejan Entrada/Salida). El buscador del formulario de movimiento combina productos y suministros en una sola lista (con una etiqueta `[Producto]`/`[Suministro]`), y la unidad se autocompleta según el elemento elegido — con sus conversiones si es producto, o su única unidad fija si es un suministro. Entrada/Salida piden una bodega; Traspaso pide bodega origen y destino (deben ser distintas) y mueve el stock entre ellas sin afectar la cantidad total.
- **Formato imprimible por movimiento**: al registrar un movimiento (o desde "Ver / Imprimir" en la lista), se abre un comprobante con los datos del movimiento (incluye Producto y Categoría) y tres firmas — **Elaborado por** (autocompletado con el usuario que lo registró), **Aprobado por** y **Recibido por** (en blanco, para firma física). Un botón "🖨 Imprimir" oculta el encabezado/navegación al imprimir, dejando solo el comprobante. Según la categoría del producto, el comprobante agrega secciones adicionales: **Dimensiones** (Color, Ancho, Largo, Espesor, Fuelle) e **Impresión** (Tipo, Lado, Referencia, Cantidad de colores) para Producto Terminado/Producción, o **Especificaciones** (Código, Marca, Familia, Presentación) para Materia Prima.
- **Colores**: paleta de colores (nombre y muestra) que usan los productos y los artes de impresión.
- **Kardex**: historial de entradas y salidas por elemento, con filtros por bodega, tipo, código de movimiento y fechas.
- **Stock**: existencias por bodega, con vistas por Materia Prima, Producción y Producto Terminado.
- **Toma Física**: registrar la cantidad contada por bodega y ver la diferencia contra el sistema.
- Ver un **dashboard** con totales del inventario, alertas de bajo stock y los últimos movimientos.
- **Carga masiva por Excel**: en Materia Prima, Producción, Producto Terminado y Suministros Varios hay dos botones — **"Plantilla Excel"** descarga un `.xlsx` con las columnas exactas de esa pestaña (más una hoja "Instrucciones" con los valores válidos para cada campo), e **"Importar"** sube esa plantilla ya llena para crear los elementos en bloque. El resultado se muestra como un resumen (creados vs. filas con error y el motivo de cada una); las filas con error no detienen el resto de la carga. Subcategoría y Unidad de Medida deben coincidir exactamente con un nombre ya existente en el sistema.

### Módulo: Pedidos (`/pedidos`)

- **Órdenes de Pedido**: encabezado con Cliente, N° Proforma, Fecha de Pedido, Fecha de Entrega, Ciudad, Sucursal y Vendedor (seleccionado de un catálogo). El número de orden (N° OP) es autogenerado.
- Cada orden tiene una tabla de **líneas de producto** con filas dinámicas (botón "+ Agregar línea" y "✕" para quitar una): N°, Tipo (Rollo / Funda / Lámina), Producto, Color, A, L, E, Cantidad, Total Kg, Precio Unitario y Precio Total. El Precio Total de cada línea y el **Subtotal** de la orden se calculan automáticamente (Cantidad × Precio Unitario) y se muestran en vivo mientras se llena el formulario.
- **Producto personalizado con impresión**: se puede adjuntar una **imagen de referencia de la impresión** (JPG, PNG, WEBP o GIF, máx. 5 MB). Se ve en la línea, en el detalle de la orden y en la sección Impresión del detalle de planificación de Producción. El tipo de archivo se comprueba por su contenido. Al hacer clic en la imagen se abre una ventana emergente con la vista previa (con botones para abrirla en otra pestaña o descargarla). Si se marca «Guardar este producto en mi inventario», la imagen queda también en la ficha del producto y viaja a las órdenes que lo elijan desde inventario.
- Vista de **detalle** de cada orden (de solo lectura, con botón para imprimir) además del formulario de edición.
- **Estado e historial del pedido**: el detalle muestra la etapa de **producción** (Sin producción, Procesos definidos, Planificado, En producción, Producción terminada) y la de **despacho** (Por despachar, Despacho parcial, Despachado), y un **Historial de estados** con cada proceso de cada ítem que se define, cambia de estado o se quita, cada despacho registrado o eliminado, la fecha y quién lo hizo. Lo registra la base de datos con triggers (`src/db/orderEventsSchema.js`), así que se guarda desde cualquier pantalla (planificar, turnos, registro de producción, reversar, retroceso total, Logística).
- **Avisos** (🔔 en el menú lateral, `/notificaciones`): cada usuario recibe solo los avisos que le tocan, separados por módulo:
  - **Proformas:** el cliente aceptó y firmó, aprobada o sin aprobación, pasada a pedido o reversada, **vencida** sin cerrarse y, si se activa, el cliente abrió el enlace. La revisión de proformas vencidas corre sola cada hora: avisa una vez por proforma en borrador, enviada o aceptada sin aprobar cuya validez pasó (si se amplía la validez y vuelve a vencer, avisa otra vez).
  - **Órdenes de pedido:** registrada, eliminada o con días sin moverse.
  - **Producción:** avance de etapa o retroceso.
  - **Despachos al cliente:** parcial, completo o eliminado. Son solo para el vendedor del pedido.
  - **Facturación:** autorizada, devuelta o no autorizada por el SRI, anulada o descartada, y correo al cliente que falló.

  Por defecto, el vendedor recibe los avisos de sus documentos y el Administrador los de todos. Nadie recibe aviso de lo que hizo él mismo. La campana muestra los no leídos y se actualiza cada 30 segundos. La lista filtra por módulo y por «solo sin leer». Cada módulo tiene su color (Proformas morado, Pedidos azul, Producción naranja, Despachos verde azulado, Facturación verde) en la campana, la lista y la ventana flotante.
- **Ventana flotante de avisos:** cada aviso nuevo aparece arriba a la derecha con una barra que muestra el tiempo que le queda. Al pasar el mouse se detiene, y al hacer clic abre el aviso. Se ven hasta 3 a la vez; si llegan más, una tarjeta indica cuántos faltan. El tiempo (0 a 120 segundos; 0 la apaga) se configura en **Conf. Notificaciones**, que tiene un botón «Probar».
- **Vendedores**: catálogo simple (nombre) usado por el desplegable de Vendedor en las órdenes; no se puede eliminar un vendedor con órdenes registradas.
- **Factura electrónica** (`/pedidos/facturas`, esquema offline del SRI de Ecuador):
  - Se crea desde una orden de pedido, desde un despacho o en blanco. Toma cliente, productos, precios y descuentos, y no deja facturar más de lo pedido. Una orden o despacho con un borrador o una factura de producción ya no se edita ni se borra.
  - **Guardar y emitir** asigna el número, arma la clave de acceso, firma el XML (XAdES-BES) y lo envía al SRI. Si el SRI no responde, la factura queda en cola y se reintenta sola con la misma clave.
  - Al autorizarse en **producción** se envían el RIDE (PDF) y el XML por correo al cliente y se crea el asiento contable. En **pruebas** no se envía correo ni se contabiliza, y el RIDE sale marcado «SIN VALOR TRIBUTARIO».
  - **Anulación**: primero se hace en SRI en Línea (hasta el día 7 del mes siguiente) y luego se registra aquí. El sistema consulta el estado en el SRI, reversa el asiento y libera el saldo de la orden. Las facturas a consumidor final no se anulan.
  - Listado con filtros, exportación a Excel y descarga de los XML de un mes en ZIP.
  - **Conf. de facturación** (`/pedidos/facturas/configuracion`): ambiente, certificado `.p12` (se guarda cifrado), puntos de emisión y numeración, datos tributarios y cuentas contables.
  - Las notas de crédito todavía no están implementadas.

### Módulo: Producción (`/produccion`)

- **Planificar pedido**: en cada ítem de una orden de pedido se marcan sus procesos (Extrusión, Impresión, Sellado; Impresión y Sellado requieren Extrusión) y se abre una **ventana emergente por proceso, en secuencia**. Cada ventana valida sus datos antes de avanzar, se puede volver atrás, y **todas las órdenes del ítem se guardan juntas** en una sola transacción.
- Después de guardar, los procesos del ítem quedan bloqueados y no se permite editar ni eliminar el pedido de origen. Los datos del pedido se muestran en solo lectura. Ver el detalle de un pedido ya planificado requiere el permiso especial **«Detalle de pedidos planificados»**.
- El menú tiene una lista por proceso (**Extrusión**, **Impresión**, **Sellado**) desde donde se abren y editan las órdenes.
- Extrusión precarga descripción, kg (total del pedido + 5 %), medidas y fuelles; permite ajustar el ancho, definir aditivos y una receta de materiales cuya suma debe ser 100 %.
- Impresión toma la referencia del pedido y los datos de Extrusión; permite elegir un **arte de impresión** del catálogo.
- Sellado precarga los datos del pedido y de Extrusión, y también admite órdenes manuales para rollos comprados o de stock.
- **Códigos automáticos**: cada orden recibe al crearse un código **prefijo + número** (por ejemplo `OE-00012`) que queda fijo.
- **Artes de Impresión** (`/produccion/codigos-arte`): catálogo de artes con código automático (`ART-00001`…), fecha de recepción, referencia, cliente (cuadro de texto con sugerencias mientras se escribe), medida, área de impresión, sellado, código de barras (opcional), lados a imprimir y máquina (listas), rodillo, clisés, plancha, **referencia de colores** (de 1 a 12, sin superar la máquina; cada color con su código, un color de la paleta o ambos) y el **PDF del diseño** (hasta 15 MB). La lista muestra Código, Referencia, Cliente, Medida, Sellado y Rodillo, con un botón **«Ver diseño»** que abre el PDF dentro de la página.
- **Planificar producción › Por máquina** (`/produccion/planificar`): tablero de despacho por máquina. Primero se eligen las máquinas creadas en Conf. de Máquinas; cada una muestra **dentro** la orden en ejecución (En proceso) y **debajo** su cola numerada (Planificado). **Programar** abre una ventana con las órdenes pendientes del proceso de esa máquina (Extrusora → Extrusión, Impresora → Impresión, Selladora → Sellado). Al **Completar** la orden activa entra la siguiente y la cola sube; se puede priorizar, reordenar (arrastrando o ▲▼), reasignar a otra máquina del mismo tipo, quitar de la cola y cambiar el estado de la máquina (En marcha, En preparación, Detenida, Mantenimiento: detenida o en mantenimiento la cola no avanza). El estado **Planificado** se ve en Extrusión, Impresión, Sellado, Planificar pedido, el detalle de planificación y la ficha de la orden (con la máquina y la posición). RP sigue permitido mientras los procesos estén en Pendiente o Planificado.
- **Planificar producción › Por turno** (`/produccion/planificar/turnos`, permiso propio `planificar_turnos`): grilla de máquinas × turnos (vista Día o Semana) que reparte la cola de cada máquina en el tiempo. Cada turno de máquina lleva **operador** (obligatorio, persona con rol Empleado) y **ayudante** (opcional), las órdenes en secuencia con su cantidad (kg o millar) y el tiempo estimado, y una barra de capacidad (verde, ámbar o rojo). **Programar** asigna órdenes de la cola o pendientes del proceso (que entran también a la cola); una orden puede repartirse en varios turnos, moverse (toda o una parte, incluso a otra máquina del mismo tipo) y **Distribuir** llena los turnos libres en el orden de la cola. El tiempo sale de la capacidad en Conf. de Máquinas (kg/h, golpes/min, m/min; en la impresora los kg se pasan a metros con el ancho y el espesor en pulgadas y milésimas), la eficiencia y la preparación. **Iniciar / Cerrar turno** registra lo producido, el tiempo detenido con su motivo y las órdenes terminadas (la cola avanza); el saldo pasa al turno siguiente. Hoja de turno imprimible. Los turnos (2 de 12 h por defecto: Día 07–19 y Noche 19–07, lunes a sábado) y los parámetros se editan en Configuración de Producción.
- **Registro de producción** (`/produccion/registro`): estación de pesaje por área (Extrusión, Impresión, Sellado; una balanza compartida por área). La orden en marcha de cada máquina se registra pieza por pieza: **rollos** en extrusión (meta en kg; previstos = ⌈kg a fabricar ÷ kg por parada⌉) e impresión (un rollo impreso por cada rollo de extrusión, enlazado escaneando su etiqueta), y **bultos** en sellado (meta en bultos = ⌈millar × 1000 ÷ fundas por bulto⌉; el peso queda como dato y cada bulto se enlaza con el rollo montado en la selladora). La lista muestra las piezas registradas, la siguiente «esperando peso» y las previstas. Casilla **«Descontar tara»** con los pesos de **Configuración › Taras**. Al cumplir la meta la orden termina sola y entra la siguiente de la cola (se puede pasar la meta; el último rollo puede ser más pequeño). **Etiqueta** por rollo y por bulto (100 × 60 mm provisional, Code 128). Corregir y anular con motivo, **Finalizar orden** a mano y **➕ Rollo adicional** en órdenes terminadas (permiso propio). **Producción realizada** (`/produccion/registro/realizada`): filtros, resumen, vistas por día y turno (con gráfica), por máquina, por orden y detalle de piezas, trazabilidad extrusión → impresión → bulto y exportación CSV. Permisos: `registrar_produccion`, `registrar_produccion_manual`, `registrar_rollo_adicional`, `produccion_realizada` y `taras`. La conexión directa con la balanza queda para la fase 4 (hoy: modo teclado o peso manual).
- **Conf. de Máquinas** (`/produccion/maquinas`): máquinas de la planta (Extrusoras, Selladoras, Impresoras, Troqueles y Sliter) con numeración automática por tipo (`EXT-01`, `SEL-01`, `IMP-01`, `TRO-01`, `SLI-01`). La vista principal muestra una **etiqueta** por máquina con su ilustración, color según el tipo y el apartado 1 «Capacidad y dimensiones»; arriba, cuadros flotantes con la cantidad por tipo que sirven de filtro. **Nueva máquina** abre una ventana emergente para elegir el tipo y llenar sus 6 apartados (solo el apartado 1 es obligatorio); clic en una etiqueta muestra el detalle completo con Editar y Eliminar (según permisos).
- **Configuración** (`/produccion/configuracion`): prefijo y número inicial de los códigos de Extrusión, Sellado, Impresión, Troquelado, Sliter y Artes (el número inicial solo se aplica si cambia y debe ser mayor que el último usado), y la lista de **tipos de saco** de Sellado.
- Troquelado y Sliter se agregarán cuando se definan sus datos técnicos.

### Modo operador (`/operador`)

- Pantalla propia para la planta, sin el menú del sistema, con botón 🌙/☀️ de **modo oscuro** (se recuerda en cada equipo). Entran el **Administrador**, los **supervisores** y los **operadores**.
- **Operador**: en **Administración › Usuarios** se elige el perfil **Operador** (Consultar y Agregar del Modo operador) y su ficha en **Empleado (Modo operador)**; cada empleado se enlaza a un solo usuario. Ve **solo las máquinas donde es operador o ayudante en el turno en curso** (Planificar producción › Por turno), que pueden ser **varias** (una pestaña por máquina): la orden en marcha, la **programación del turno** (programado frente a hecho) y sus **próximos turnos**. Registra rollos y bultos con tara, aviso de peso alto, etiqueta e «Iniciar producción». La pieza queda a nombre del operador del turno, también si registra el ayudante.
- **Supervisor**: perfil **Supervisor** (ventana «Modo operador › Supervisor»: Consultar = todas las máquinas, Modificar = autorizar). No necesita ficha de empleado. Ve todas las máquinas (o la pantalla de un operador), registra la producción en cualquiera y tiene arriba la lista **Por autorizar**.
- **Fin de producción autorizado**: en el Modo operador la orden **no termina sola**. Al cumplir la meta queda «esperando autorización»; el operador también puede pedir terminar antes de la meta, con motivo. El supervisor revisa las piezas («Verificar piezas») y **autoriza** (la orden termina y entra la siguiente de la cola) o **rechaza** con un motivo que ve el operador. Todo queda en el Log de actividades (`production_finish_requests`).
- **Sin internet**: la pantalla queda guardada en el equipo (service worker `public/operador-sw.js`) y se abre sin conexión con los últimos datos. Los pesos se siguen registrando: se guardan en el equipo con la hora real en que se pesaron y una franja avisa «Sin conexión · N por subir». Al volver internet se suben solos, en orden; cada registro lleva un identificador, así que un reintento no lo duplica (`operator_offline_ops`), y la pieza queda en el turno de la hora en que se pesó (`production_records.captured_at`, hasta 48 h atrás). Si el servidor rechaza alguno (por ejemplo, la orden ya terminó), la pantalla lo muestra para avisar al supervisor. Iniciar producción, montar rollos, pedir o autorizar el fin y las etiquetas necesitan conexión.
- Un operador puede estar en varias máquinas del mismo turno: Planificar producción › Por turno ya no lo impide.
- Corregir, anular, peso manual y finalizar a mano siguen en el Registro de producción, que mantiene el fin automático al cumplir la meta.

### Módulo: Logística (`/logistica`)

- **Despachos**: lista de órdenes de pedido con su avance (pendiente, parcial, completo) y saldo por despachar. En cada orden se registra un despacho por líneas, eligiendo la unidad de cada una.
- **Triage de pedidos** (inspirado en el triage de Manchester, `src/orderTriage.js`): cada pedido con saldo por despachar lleva un color según los días que faltan para su fecha de entrega: **rojo** (vencido o hasta 1 día), **naranja** (2 a 3), **azul** (4 a 7) y **verde** (más de 7). Cada provincia puede tener otros plazos (módulo Triage). Sin fecha de entrega queda **Sin clasificar**. La lista sale con lo más urgente primero, muestra cuántos hay por color y se filtra por color. Es un dato aparte del estado del despacho y se calcula con la fecha de Ecuador. La lista también muestra la ciudad del pedido y se filtra por provincia (la de su ciudad o, si no alcanza, la de la ficha del cliente).
- **Pedidos sin moverse**: un pedido por despachar se marca cuando pasan 3 días o más (`STALLED_DAYS` en `src/orderTriage.js`) desde su último movimiento: su registro, un cambio en sus procesos de producción, un peso de producción registrado o un despacho. Además se envía el aviso «El pedido lleva días sin moverse» (`src/orderStalled.js`): una revisión cada hora avisa una vez, y otra si el pedido se mueve y vuelve a detenerse.
- Cada despacho genera automáticamente una **hoja de salida (egreso)** de inventario desde la bodega de despacho configurada en Config. Empresa. Si alguna línea no tiene stock suficiente, no se registra el despacho. Los ítems personalizados se despachan sin egreso. Las hojas generadas por un despacho no se pueden editar ni eliminar desde Movimientos.

### Módulo: Triage (`/triage`)

- Pantalla para un televisor o proyector con los pedidos por despachar de Logística: una línea por pedido pintada de su color de urgencia (ver **Triage de pedidos** en Logística), la barra del porcentaje ya despachado y los días que faltan. Se actualiza sola cada minuto y, si no caben todos los pedidos, cambia de página cada 12 segundos (se cambia en Configuración). Los despachados por completo salen de la pantalla.
- Arriba se ve el total de pedidos por entregar (y cuántos ya tienen una entrega parcial) y los entregados hoy, con los completos y los parciales por separado. Un pedido con entrega parcial sigue por entregar hasta despacharse completo; cuenta la fecha del despacho en Logística.
- Al hacer clic en un color se ven solo sus pedidos (`?color=rojo`), y en el total por entregar se vuelve a ver todos. El filtro se combina con la provincia, se mantiene al actualizarse y no sale de la pantalla completa.
- Cada línea muestra la ciudad, el vendedor y los días sin moverse. La vista **Por provincia** (`/triage?vista=provincia`) resume cada provincia en una línea: cuántos pedidos tiene de cada color y la fecha de entrega del más urgente; al hacer clic en la provincia se ven solo sus pedidos (`?provincia=pichincha`). La provincia sale de la ciudad del pedido o, si no alcanza, de la ficha del cliente; si no se sabe, el pedido va en «Sin provincia». La vista **Entregados** (`/triage?vista=entregados`) lista los pedidos despachados por completo en los últimos 7 días (`DELIVERED_DAYS` en `src/orderTriage.js`; no se borra nada), del más reciente al más antiguo.
- **Cumplimiento** (`/triage?vista=cumplimiento`): porcentaje de pedidos entregados a tiempo en el mes, en total, por provincia y por vendedor. Compara la fecha de entrega vigente con el día en que se completó el despacho; no cuentan los pedidos sin fecha ni los pendientes que aún están a tiempo. El porcentaje del mes también sale en la pantalla principal.
- Arriba dice hace cuánto fue la **última actualización de Logística**: el último despacho registrado o eliminado, de todos los pedidos.
- **Configuración** (`/triage/configuracion`, permiso propio): plazo general y, en la lista de las provincias, con cuántos días de anticipación pasa a rojo cada una (vacío = general); naranja y azul se corren igual. La provincia del pedido sale de su ciudad (catálogo de ciudades del Ecuador) y, si la ciudad no se reconoce o está en dos provincias, de la ficha del cliente; si tampoco se sabe, usa el plazo general. También los segundos por página de la pantalla (12 al inicio). Se guarda en `triage_settings` y `triage_province_days` y se usa también en Logística. Los pedidos se ordenan por color y luego por días.
- Tiene su propio permiso (**Triage › Pantalla de triage**, Consultar): un usuario puede ver la pantalla sin tener acceso a Logística.

### Módulo: Personas (`/personas`)

- Registro de personas con uno o varios roles: **Cliente**, **Proveedor**, **Empleado** y **Accionista**.
- Tipos: Natural (cédula), Jurídico (RUC), Sin RUC/CI y Extranjero (pasaporte). Datos generales: nombre, nombre comercial (por defecto, el mismo nombre), teléfono, correo, provincia, ciudad (filtrada por provincia) y dirección matriz.
- Si tiene el rol Cliente: días de plazo y monto de crédito (por defecto 0), categoría de cliente, vendedor, fecha límite de factura (día del mes), detalles de entrega (contacto, teléfono, días, horario y dirección) y sucursales opcionales con su encargado.
- **Carga masiva de clientes**: se descarga una plantilla Excel (con ejemplos, listas desplegables e instrucciones) y se sube llena. Si alguna celda está vacía o tiene un formato no válido no se guarda nada y se indica la hoja, fila, celda y columna por corregir; al guardar se informa cuántos clientes y sucursales se cargaron.
- **Transporte** (`/personas/transportes`): registro de transportistas con código automático (`TR-00001`…), RUC o cédula (opcional), nombre, contacto y teléfono, **enlace de la ubicación** (por ejemplo, Google Maps), horario de atención, frecuencia de salidas (días, horas de recepción y horas de salida), destinos (rutas), precios por tipo de cobro (unidad de medida y valor) y mercadería asegurada. La lista se filtra por transporte, destino y texto. Los transportes se eligen en la orden de pedido (forma de entrega). La dirección anterior `/logistica/transportes` redirige aquí.

### Módulo: Contabilidad (`/contabilidad`)

- **Plan de cuentas** (`/contabilidad/plan-cuentas`): viene precargado con el catálogo NIIF de la Superintendencia de Compañías (304 cuentas, códigos numéricos que crecen por dígitos: `1`, `101`, `10101`, `1010101`). No incluye las líneas que el formulario usa solo como totales (42, 60 a 64, grupos 7, 8 y 9). Se carga una sola vez, cuando la tabla está vacía.
- Árbol plegable por niveles, buscador por código o nombre y exportación a Excel. Columnas: código, nombre, naturaleza (deudora o acreedora), tipo, movimiento y estado.
- **Subcuentas propias** debajo de cualquier cuenta: el código se asigna solo (el de la madre más el número siguiente, por ejemplo `1010301` → `101030101`) y la madre pasa a ser de grupo. Las hijas heredan naturaleza y tipo, que se pueden cambiar en las cuentas de contrapartida.
- Solo las cuentas de **movimiento** recibirán asientos. Una cuenta con movimientos no admite subcuentas ni cambios de naturaleza o tipo, y lo explica en una ventana emergente. El nombre se puede editar siempre; el código, nunca.
- Las cuentas del catálogo no se borran, se **desactivan** (junto con su rama); las propias se pueden borrar si no tienen subcuentas ni movimientos. Altas, cambios, desactivaciones y borrados quedan en el Log de actividades.
- **Libro diario** (`/contabilidad/diario`): asientos de partida doble que siempre saben de qué documento vienen (manual, hoja de movimiento, despacho, registro de producción o factura). Formulario con filas dinámicas, buscador de cuenta por código o nombre, tercero opcional por línea y total debe/haber en vivo. Filtros por fechas, estado, origen y cuenta (incluye sus subcuentas); exportación a Excel e impresión.
  - **Borrador**: se edita y se borra; puede quedar descuadrado.
  - **Contabilizado**: recibe número correlativo y exige debe = haber al centavo, al menos 2 líneas, cuentas de movimiento activas y período abierto. Ya no se edita ni se borra: solo se **reversa**.
  - **Reverso**: asiento nuevo con el debe y el haber invertidos, enlazado al original (que queda «Reversado»). Si el período del original está cerrado, el reverso se fecha el primer día del primer período abierto.
  - Comprobante imprimible con firmas *Elaborado por* y *Aprobado por*. Desde el asiento se abre el documento de origen.
  - Los documentos generan su asiento llamando a `postFromSource` dentro de su propia transacción (y `reverseFromSource` al anularse); la conexión con inventario llega con el costeo.
- **Mayor** (`/contabilidad/mayor`): por cuenta (una de grupo incluye sus subcuentas) y fechas: saldo inicial, saldo acumulado por línea según la naturaleza y saldo final; cada línea enlaza a su asiento y a su documento. Excel.
- **Balance de comprobación** (`/contabilidad/balance`): por mes o año completo y hasta un nivel de cuenta; saldo inicial, movimientos y saldo final en columnas deudor/acreedor. Las cuentas de grupo suman a sus hijas y se indica si cuadra. Excel.
- **Períodos** (`/contabilidad/periodos`): los 12 meses de un año con su estado y cantidad de asientos. Un período cerrado no recibe asientos nuevos ni reversos; no se cierra si tiene borradores. Se puede reabrir.
- Contabilizar, reversar, cerrar y reabrir períodos quedan en el Log de actividades. Ventanas de permisos: Libro diario, Reversar asientos, Mayor, Balance de comprobación y Períodos contables.

### Módulo: Mensajería (`/mensajes`)

> Documentación completa (funcionamiento, grupos, chat flotante, permisos y pasos para ejecutarlo): [docs/MENSAJERIA.md](docs/MENSAJERIA.md).

- **Chats 1 a 1 y grupos** entre usuarios: a la izquierda, la lista de conversaciones (la más reciente primero, con la vista previa del último mensaje y los no leídos); a la derecha, la conversación abierta. **Nuevo chat** permite elegir a cualquier usuario activo con acceso a la Mensajería.
- **Grupos** (👥): se crean con un nombre y sus miembros; quien lo crea queda como administrador. En **Miembros**, el administrador puede agregar y quitar miembros y renombrar el grupo, y cualquiera puede **salir del grupo** (si sale el último administrador, pasa a serlo el miembro más antiguo; si el grupo queda vacío, se elimina). En los grupos cada mensaje muestra quién lo envió. Quien entra a un grupo no ve como no leídos los mensajes anteriores.
- Los mensajes se envían sin recargar la página (Enter envía, Shift+Enter hace un salto de línea; máximo 2000 caracteres) y los nuevos aparecen solos cada pocos segundos. La hora se muestra en la zona de Ecuador.
- **Chat flotante**: en todas las pantallas aparece un botón 💬 en la esquina inferior derecha (con el contador de no leídos) que abre una ventana pequeña con las conversaciones y el chat, sin salir de lo que se está haciendo. Sigue abierta al cambiar de página. ↗ abre la conversación en la página de Mensajes.
- En el menú lateral aparece **💬 Mensajes** con el contador de no leídos.
- Permisos: ventana **Mensajes** con **Consultar** (ver y leer) y **Agregar** (enviar, crear y administrar grupos). El Administrador tiene acceso siempre; para los demás perfiles hay que marcarla en Administración › Perfiles. Un chat 1 a 1 con un usuario desactivado o sin acceso queda en solo lectura.

### Módulo: Tickets (`/tickets`)

Registro de **requerimientos, observaciones y errores** del propio sistema, y **valoración de los módulos**.

- **Reportar**: con **+ Nuevo ticket** o con el botón flotante **🎫 Reportar** de cualquier pantalla (junto al 💬), que guarda la página de origen y elige solos el módulo y la ventana. Campos: tipo (Requerimiento, Observación, Error), título (5 a 120), módulo y ventana, descripción (hasta 5000; para un error se guía «Qué hiciste · Qué esperabas · Qué pasó»), impacto (Me molesta / Me retrasa / Me impide trabajar) y hasta 3 capturas (JPG, PNG, WEBP o GIF, 5 MB; el tipo se comprueba por el contenido). Mientras se escribe el título se muestran **tickets parecidos** con «Es el mismo, votar». El código se genera solo: TK-0001.
- **Lista**: una fila por ticket con su contador de **votos** (▲, uno por usuario, sin recargar), tipo, módulo › ventana, autor, responsable, fecha objetivo (en rojo si venció), comentarios, prioridad y estado. Orden por más votados, recientes, prioridad o fecha objetivo; filtros por estado (por defecto, abiertos), tipo, módulo, responsable, «Creados por mí», «Votados por mí» y «Resueltos por valorar»; búsqueda; **exportar a Excel** con los filtros.
- **Estados**: Nuevo → En revisión → Planificado → En desarrollo → Resuelto → Cerrado, más Rechazado (motivo obligatorio) y Duplicado (ticket original obligatorio; sus votos pasan al original). Solo un **gestor** cambia estado, prioridad (se propone según el impacto), responsable y fecha objetivo; todo queda en el historial, intercalado con los comentarios. Los gestores escriben **notas internas** (fondo ámbar) que los demás no ven, ni en el detalle ni en la exportación. El autor edita o elimina su ticket solo mientras está en Nuevo, y puede **reabrirlo** desde Resuelto con un comentario.
- **Valoración del ticket**: al pasar a Resuelto, su autor ve «¿Quedó resuelto como esperabas?» (1 a 5 estrellas; observación obligatoria con 1 o 2). **Solo se cierra con esa valoración**; no hay cierre automático. Desde el día siguiente el autor recibe cada día el aviso «Tienes un ticket resuelto por valorar» (no se puede apagar). Con 1 o 2 estrellas se avisa a los gestores y pueden reabrirlo. Si el autor está **inactivo**, un gestor puede cerrarlo sin valoración, con motivo.
- **Valorar módulos** (`/tickets/valoracion/valorar`): cada usuario puntúa de 1 a 5 los módulos a los que tiene acceso, con una observación; una valoración por módulo y periodo, que se puede corregir dentro del periodo.
- **Tabla de valoración** (`/tickets/valoracion`): por periodo, promedio con estrellas y barra, opiniones, variación contra el periodo anterior, distribución de 1 a 5, última observación (y todas debajo), tickets abiertos y satisfacción de los tickets cerrados del módulo; fila «Sistema completo»; exportar a Excel.
- **Configuración** (`/tickets/configuracion`): frecuencia de la valoración (mensual, bimestral, trimestral, semestral o anual; un cambio rige desde el próximo periodo), mostrar u ocultar el autor de las observaciones («Anónimo») y recordatorio al inicio de cada periodo. Los cambios quedan en el Log de Actividades.
- **Avisos** (módulo 🎫 Tickets en Conf. Notificaciones): ticket creado (gestores), cambio de estado y comentario (autor, votantes y responsable), asignación, valoración baja (gestores), ticket por valorar y recordatorio de periodo (fijos). Una tarea horaria envía los dos últimos, en hora de Ecuador.
- Permisos: **Tickets** (Consultar, Agregar, Modificar, Eliminar), **Tickets › Gestionar** (Modificar), **Valoración › Valorar módulos**, **Valoración › Tabla de valoración** y **Configuración**. El Administrador tiene todo; para los demás perfiles hay que marcarlos en Administración › Perfiles (se recomienda dar Tickets › Consultar y Agregar y Valorar módulos a todos).

Futuros módulos (compras, etc.) se agregarán como tarjetas nuevas en la pantalla de inicio, cada uno bajo su propio prefijo de URL. Si un perfil no tiene acceso a la página principal de un módulo, su tarjeta abre la primera ventana permitida.

### Modo oscuro

Cada usuario elige su tema de pantalla con el botón de tema junto a su nombre (☀️ Claro → 🌙 Oscuro → 🖥️ Automático, que sigue la configuración del equipo). La elección se guarda en su usuario (`users.theme`) y se aplica en todas las pantallas, incluido el Modo operador, antes de que la página se dibuje, sin parpadeo.

- El modo claro no cambia: los colores de las vistas usan variables (`var(--token, #color-original)`) que solo se redefinen en modo oscuro (`html[data-theme="dark"]` en `public/css/style.css`).
- Los colores del logo se aclaran automáticamente para que se lean sobre el fondo oscuro (`src/brandTheme.js`); los gráficos del Dashboard se repintan al cambiar de tema.
- Lo que se imprime (proformas, facturas, etiquetas, hojas de turno) siempre sale en modo claro.

### Tecnologías

- **Node.js** + **Express** como servidor web.
- **EJS** para las vistas renderizadas en el servidor.
- **PostgreSQL** (vía el paquete `pg`) como base de datos — pensado para desplegarse contra un proveedor administrado (Neon, Supabase, Railway, Render, etc.).
- **`express-session`** para las sesiones de usuario; contraseñas con hash `scrypt` del módulo nativo `node:crypto` (sin dependencias extra de criptografía).
- **`exceljs`** para generar y leer los archivos `.xlsx` de la carga masiva; **`multer`** para recibir archivos subidos (Excel, imágenes de la empresa y PDF de los diseños).
- **`node-forge`** para leer el certificado `.p12`, **`@xmldom/xmldom`** para el XML del SRI, **`pdfkit`** para los PDF, **`nodemailer`** para el correo y **`jszip`** para la descarga de XML.

## Cómo empezar

1. Crea una base de datos PostgreSQL (por ejemplo, un proyecto gratuito en [Neon](https://neon.tech) o [Supabase](https://supabase.com)) y copia su cadena de conexión.
2. Copia `.env.example` a `.env` y completa `DATABASE_URL` con esa cadena de conexión (y opcionalmente `SESSION_SECRET` y `PORT`).
   - Para la factura electrónica hace falta `EINVOICE_KEY` (32 bytes en base64; `.env.example` trae el comando que la genera). Guárdala aparte: si se pierde o cambia, hay que volver a subir el certificado. El envío por correo usa las variables `SMTP_*`.
3. Instala dependencias y arranca:

```bash
npm install
npm start
```

Luego abre [http://localhost:3000](http://localhost:3000) en el navegador.

Para desarrollo con recarga automática al guardar cambios:

```bash
npm run dev
```

Las tablas y los datos iniciales (categorías fijas, unidades básicas, perfil Administrador y usuario `admin`/`admin123`) se crean automáticamente contra la base indicada en `DATABASE_URL` la primera vez que arranca el servidor. Como se usa la misma base Postgres tanto en desarrollo como en producción, no se necesita Docker ni una instalación local de PostgreSQL.

### Terminal de prueba

```bash
npm run prueba           # abre http://127.0.0.1:3001 (admin / admin123, o ventas / ventas123)
npm run prueba:limpiar   # borra la base de prueba y la crea de nuevo
```

Levanta la aplicación contra un PostgreSQL local con datos de ejemplo. No lee `.env`, así que no toca la base real; el SRI y el correo son simulados y no sale nada hacia afuera. Los datos se guardan en `.prueba/` (ignorada por git). En la misma terminal se pueden escribir comandos: `sri caido`, `sri devuelve`, `sri ok`…, `correos`, `sql SELECT …`, `ayuda` y `salir`.

## Estructura del proyecto

```
src/
  server.js          # Carga el archivo .env (si existe) y luego arranca app.js
  app.js              # Construye la app Express: sesión, middlewares de auth y montaje de módulos
  auth.js             # attachUser, requireAuth, hasPermission, requirePermission
  asyncHandler.js       # Envuelve handlers async para que Express 4 reenvíe sus errores
  password.js          # Hash y verificación de contraseñas (scrypt)
  permissions.js         # Catálogo de módulos/ventanas/acciones del sistema
  bulkImport.js          # Plantillas e importación Excel de productos y suministros
  peopleImport.js        # Plantilla e importación Excel de clientes (todo o nada, errores por celda)
  personFields.js        # Validación del formulario de Personas
  transportFields.js     # Validación del formulario de Transporte
  accounting/
    superciasCatalog.js  # Catálogo de cuentas NIIF de la Supercias (código y nombre), transcrito del instructivo
    accountRules.js      # Reglas del plan de cuentas: naturaleza, código siguiente, subcuentas, editar y borrar
    accountStore.js      # Lecturas del plan de cuentas en la base (accountUsage cuenta las líneas de asiento)
    journalRules.js      # Reglas del libro diario: importes en centavos, cuadre, estados, reverso, períodos, mayor y balance
    journalStore.js      # Asientos en la base: crear, contabilizar, reversar, postFromSource y enlaces al documento
  requestContext.js      # Usuario de la petición en curso, para que los triggers sepan quién hizo el cambio
  orderEvents.js, orderStatus.js # Historial de estados de los pedidos: consultas y textos
  orderCompliance.js     # Cumplimiento de entregas: a tiempo, tarde o vencido, por mes
  triageStore.js         # Configuración del triage en la base: plazo general y días por provincia
  orderStalled.js        # Aviso de pedidos que llevan días sin moverse (revisión cada hora)
  orderTriage.js         # Triage de pedidos: color de urgencia según los días para la entrega
  notifications.js, notificationTypes.js # Avisos por usuario: emitir, listar, configuración; tipos por módulo y textos
  einvoice/              # Factura electrónica del SRI
    catalogs.js          # Tablas del SRI: tarifas de IVA, formas de pago, identificación y estados
    accessKey.js, identification.js, totals.js, xmlBuilder.js # Funciones puras: clave de acceso, cédula/RUC, totales y XML
    signer.js            # Lectura del .p12 y firma XAdES-BES
    certificateStore.js  # Certificado cifrado en la base (AES-256-GCM)
    sriClient.js         # Web services de recepción, autorización y consulta
    invoiceForm.js       # Validación del formulario
    invoiceStore.js      # Facturas en la base: borrador, emisión, saldo de la orden, asiento y anulación
    ridePdf.js, delivery.js # RIDE en PDF y envío por correo
    worker.js            # Cola de reintentos
  messaging.js           # Reglas de la Mensajería (texto del mensaje, nombre y miembros de grupo, hora local)
  messagingStore.js      # Mensajería en la base (chats, grupos, miembros, mensajes, no leídos)
  dashboard/
    dateRanges.js        # Rangos, comparación, agrupación, variación y metas del Dashboard (sin base)
    engine.js            # Motor: calcula cada componente para el rango y la comparación, permisos y caché
    modules.js           # Lista de tableros y de indicadores con meta
    metrics/*.js         # Indicadores de cada tablero (una consulta SQL agregada por indicador)
  tickets.js             # Reglas de Tickets: catálogos, validaciones, estados, TK-0001, módulo desde la URL, periodos
  ticketsStore.js        # Tickets en la base (lista, detalle, votos, comentarios, gestión, valoración, avisos)
  ratingsStore.js        # Valoración por módulo (configuración, valoraciones, tabla del periodo)
  ticketReminders.js     # Tarea horaria: «ticket por valorar» y recordatorio de inicio de periodo
  production/
    rules.js             # Reglas de producción: receta al 100 %, kg × 1.05, descripción «Rollo», medida del rollo
    settings.js          # Códigos automáticos (prefijo + número) y tipos de saco
    artFields.js         # Validación de los artes de impresión (lados, máquinas, colores, PDF)
    machineSpecs.js      # Tipos de máquina, campos por apartado, validación y numeración (Conf. de Máquinas)
    dispatch.js          # Reglas del despacho por máquina: estados, avance de la cola, proceso ↔ tipo de máquina
    dispatchStore.js     # Operaciones del despacho en la base (programar, completar, reordenar, reasignar, quitar)
    shiftPlan.js         # Reglas de la planificación por turno (horarios, capacidad, estimación, distribuir)
    shiftStore.js        # Operaciones por turno en la base (asignar, mover, personal, iniciar, cerrar)
    records.js           # Reglas del registro de producción (piezas previstas, avance, tara, código de barras, CSV)
    recordStore.js       # Registro de producción en la base (pesar, montar rollo, corregir, anular, adicional, trazabilidad)
  db/
    index.js         # Pool de PostgreSQL, esquema de tablas y siembra (incluye perfil Administrador + usuario admin)
  routes/
    auth.js            # Login / logout ("/login", "/logout")
    home.js              # Pantalla de inicio / selector de módulos ("/"), filtrada por permisos
    admin-profiles.js      # Administración → Perfiles y su matriz de permisos ("/administracion/perfiles")
    admin-users.js           # Administración → Usuarios ("/administracion/usuarios")
    dashboard.js                # Módulo Inventario → Dashboard ("/inventario")
    products.js                   # Módulo Inventario → Productos y las 3 vistas por categoría ("/inventario/productos", ".../materia-prima", ".../produccion", ".../terminado")
    categories.js                   # Módulo Inventario → Categorías y subcategorías ("/inventario/categorias")
    units.js                          # Módulo Inventario → Unidades de medida ("/inventario/unidades")
    warehouses.js                       # Módulo Inventario → Bodegas ("/inventario/bodegas")
    supplies.js                           # Módulo Inventario → Suministros Varios, inventario aislado ("/inventario/suministros")
    movements.js                            # Módulo Inventario → Movimientos de stock, incl. traspasos ("/inventario/movimientos")
    colors.js, kardex.js, stock.js, toma-fisica.js # Inventario → Colores, Kardex, Stock y Toma Física
    orders.js                                 # Módulo Pedidos → Órdenes de pedido ("/pedidos")
    invoices.js                                 # Módulo Pedidos → Factura electrónica y enlace público ("/pedidos/facturas")
    sellers.js                                  # Módulo Pedidos → Vendedores ("/pedidos/vendedores")
    production.js                               # Módulo Producción: planificación, órdenes, Artes de Impresión y Configuración ("/produccion")
    machines.js                                 # Producción › Conf. de Máquinas ("/produccion/maquinas")
    plan-board.js                               # Producción › Planificar producción › Por máquina ("/produccion/planificar")
    plan-shifts.js                              # Producción › Planificar producción › Por turno ("/produccion/planificar/turnos")
    shift-settings.js                           # Configuración › Turnos de trabajo y parámetros ("/produccion/configuracion/turnos")
    production-records.js                       # Producción › Registro de producción y Producción realizada ("/produccion/registro")
    tare-settings.js                            # Configuración › Taras ("/produccion/configuracion/taras")
    logistics.js                                # Módulo Logística → Despachos con egreso automático ("/logistica")
    triage.js                                   # Módulo Triage: pantalla de presentación ("/triage")
    transports.js                               # Módulo Personas → Transporte ("/personas/transportes")
    people.js                                   # Módulo Personas, incluida la carga masiva de clientes ("/personas")
    accounts.js                                 # Módulo Contabilidad → Plan de cuentas ("/contabilidad/plan-cuentas")
    journal.js                                  # Contabilidad → Libro diario y comprobante ("/contabilidad/diario")
    accounting-reports.js                       # Contabilidad → Mayor, Balance de comprobación y Períodos
    notifications.js                            # Avisos: campana y listado ("/notificaciones")
    messages.js                                 # Módulo Mensajería ("/mensajes")
    dashboard-module.js                         # Módulo Dashboard: tableros, datos JSON, preferencias, metas y Excel ("/dashboard")
    tickets.js                                  # Módulo Tickets y valoración de módulos ("/tickets")
    admin-activity.js, admin-company.js         # Administración → Log de actividades y Config. Empresa
    admin-notifications.js                      # Administración → Conf. Notificaciones
  views/              # Plantillas EJS por módulo (login, home, 403, admin/, inventario, pedidos, producción, logística, personas y contabilidad)
tools/sandbox/        # Terminal de prueba: PostgreSQL local, SRI y correo simulados, datos de ejemplo
test/                 # Pruebas unitarias (npm test, con node --test)
public/
  css/style.css       # Estilos
.env                  # DATABASE_URL, SESSION_SECRET, PORT, EINVOICE_KEY, SMTP_* (ignorado por git; ver .env.example)
```

## Notas

- Al registrar un movimiento de "salida" se valida que haya stock suficiente antes de descontarlo.
- Los productos con `cantidad <= stock mínimo` aparecen resaltados y listados en el dashboard.
- Las unidades de medida básicas (Unidad, Caja, Kilogramo, Gramo, Litro, Metro) se crean automáticamente la primera vez; se pueden editar o ampliar desde la sección "Unidades".
- Cada producto define sus propias equivalencias en su formulario (sección "Conversiones", hasta 4 filas): cuántas unidades de otro tipo equivalen a una cantidad de su unidad base (ej: 1 Millar equivalen a 1000 Unidad). No existe una tabla de conversión global; cada producto es independiente.
- Al registrar un movimiento se puede elegir **la unidad base del producto o cualquiera de sus conversiones definidas**; el sistema convierte la cantidad automáticamente a la unidad base antes de actualizar el stock. Si se elige una unidad sin conversión definida para ese producto, se rechaza el movimiento.
- En el formulario de movimiento, el producto se elige con un **buscador** (SKU o nombre, con sugerencias en vivo) en vez de un desplegable con todos los productos. La búsqueda también incluye campos adicionales según la categoría del producto: **dimensiones** (color, ancho, largo, espesor) para Producto Terminado y Producto en Producción, y **especificaciones** (código, marca, familia) para Materia Prima.
- Cada producto puede registrar **ancho, largo, espesor y color**, y opcionalmente datos de **impresión**: al marcar "Lleva impresión" se habilitan y se vuelven obligatorios el tipo (Serigrafía/Flexografía) y el lado (Anverso, Reverso o Anverso y reverso), además de una referencia de texto libre (ej: "Supermaxi") y la cantidad de colores.
- También puede llevar **fuelle**: al marcar "Lleva fuelle" se habilita y se vuelve obligatorio el tipo (Fuelle Lateral, Fuelle Fondo, o Fuelle Superior y Fondo), que a su vez controla cuántos campos de medida aparecen (uno para Lateral o Fondo, dos para Superior y Fondo).
- La lista de productos muestra Color, Ancho, Largo, Espesor y Fuelle con encabezados abreviados (C, A, L, E, F) a modo de referencia rápida.
- No se puede eliminar una **categoría** (ni sus subcategorías) ni una **unidad de medida** mientras algún producto las tenga asignadas (como categoría o como unidad base), ni una unidad usada en alguna conversión de un producto; en esos casos el botón "Eliminar" se reemplaza por la etiqueta "En uso". Lo mismo aplica a una **bodega** con movimientos registrados.
- El botón "+ Nuevo producto" en cada una de las 3 vistas de inventario preselecciona automáticamente la categoría principal correspondiente en el formulario.
- El stock se registra por producto (cantidad total) y, a partir de los movimientos, también por bodega: una Entrada suma al total y a la bodega elegida; una Salida resta del total (se valida contra el total); un Traspaso solo mueve cantidad entre la bodega origen y destino (se valida contra el stock que esa bodega tiene registrado) sin alterar el total del producto.
- Las ventanas de este sistema solo exponen las acciones que realmente implementan: Categorías, Unidades, Bodegas y Colores no tienen "Modificar" (no hay edición, solo alta y baja); Dashboard, Kardex y Stock solo tienen "Consultar". Las hojas de movimiento generadas por un despacho de Logística no se pueden editar ni eliminar.
- Próximas ideas: exportar reportes a CSV, un reporte de stock por bodega.
