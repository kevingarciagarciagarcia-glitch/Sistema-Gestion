# Notificaciones de pedidos: avisos e historial de estados

Este documento resume lo trabajado en el proyecto **Notificaciones**, cuyo objetivo es avisar de los procesos y estados de los pedidos. Explica qué se construyó, cómo funciona por dentro, cómo se probó y qué queda pendiente.

> **Estado:** desarrollado en el [PR #2](https://github.com/kevingarciagarciagarcia-glitch/Sistema-Gestion/pull/2) (rama `claude/project-thread-m7kwfj`), todavía sin fusionar en `main`. El PR tiene conflictos con `main` (ver la sección 6.1), así que hay que resolverlos antes de fusionarlo.

## 1. Cómo se eligió el trabajo

El 14 de diciembre de 2026 se revisó el repositorio (commits recientes, PR, issues y pendientes) y se propusieron tres tareas:

| Opción | Descripción | Decisión |
|---|---|---|
| Correos al cliente por estado | Enviar un correo a los correos del cliente y al *Email Notificación* de la empresa cuando el pedido entra a producción, termina o se despacha. | Descartada a los clientes; solo personal (ver 6.2) |
| **Avisos e historial en el sistema** | Campana de avisos y línea de tiempo de estados por pedido, sin configurar correo. | **Elegida** |
| Actualizar el README | Documentar las funciones de los últimos días. | Pendiente |

## 2. Qué ve el usuario

### 2.1 Estado e historial en la ficha del pedido

En el detalle de cada orden de pedido (`/pedidos/:id`) aparecen:

- **Etapa de producción** del pedido, como etiqueta de color.
- **Etapa de despacho**, también como etiqueta.
- Sección **Historial de estados** (`/pedidos/:id#historial`) con cada cambio, la fecha y hora (Ecuador) y quién lo hizo.

Etapas de **producción** (en el orden en que avanza):

| Clave | Texto en pantalla | Cuándo |
|---|---|---|
| `sin_procesos` | Sin producción | El pedido no tiene procesos definidos. |
| `pendiente` | Procesos definidos | Tiene procesos, todos en Pendiente. |
| `planificado` | Planificado | Algún proceso está programado en una máquina. |
| `en_proceso` | En producción | Algún proceso está En proceso o Terminado. |
| `terminada` | Producción terminada | Todos los procesos están terminados. |

Etapas de **despacho** (misma regla que Logística):

| Clave | Texto en pantalla | Cuándo |
|---|---|---|
| `pendiente` | Por despachar | No se ha despachado nada. |
| `parcial` | Despacho parcial | Se despachó una parte. |
| `completo` | Despachado | Todas las líneas se despacharon por completo. |

Qué registra el historial:

- 🧾 Se registró la orden de pedido.
- 🏭 *Ítem N · Proceso*: proceso definido, cambio de estado (por ejemplo «Pendiente → Planificado») o proceso quitado.
- 🚚 Despacho registrado o eliminado.
- Cambios de etapa general de producción o despacho.

Los avances finales se muestran en verde (✅), los retrocesos en ámbar (↩️, por ejemplo «Producción volvió a "Planificado"» o «Se reversó la producción del pedido») y el resto en azul.

### 2.2 Campana de avisos 🔔

- Está en el menú lateral, junto al usuario.
- Muestra un **contador de avisos nuevos** (hasta «99+») y, al abrirla, los últimos 15 avisos con el pedido, el cliente, el texto, la hora y quién hizo el cambio. Cada aviso abre el historial del pedido.
- Al abrirla, los avisos se marcan como vistos.
- Se actualiza sola **cada minuto** y al volver a la pestaña.
- **Qué genera un aviso:** un pedido nuevo y cada cambio de etapa de producción o despacho. Los cambios finos (cada proceso de cada ítem) quedan solo en el historial, para no llenar la campana.
- **Lo que hizo el propio usuario no cuenta como nuevo.**
- `/notificaciones` lista todos los avisos, de 50 en 50, con un enlace para ver los anteriores.
- **Permiso:** la ve quien tiene **Órdenes de Pedido › Consultar**. Sin ese permiso no aparece la campana y `/notificaciones` responde «Acceso denegado».

## 3. Cómo funciona por dentro

### 3.1 Por qué triggers en la base de datos

Los estados de las órdenes de producción cambian en más de 10 lugares del código: planificar pedido, despacho por máquina, planificación por turno, registro de producción, reversar, retroceso total, Logística, editar o eliminar un pedido… En lugar de agregar un aviso en cada uno (y arriesgar olvidar alguno), **PostgreSQL registra los cambios con triggers**. Así, cualquier pantalla nueva que cambie un estado queda registrada sin tocar nada.

### 3.2 Tabla `order_events`

Creada en `src/db/orderEventsSchema.js`:

| Columna | Descripción |
|---|---|
| `order_id` | Orden de pedido (se borra en cascada con el pedido). |
| `kind` | `pedido`, `proceso`, `despacho`, `produccion` o `estado_despacho`. |
| `item_number`, `process` | Ítem y proceso (`extrusion`, `impresion`, `sellado`) en los eventos de proceso. |
| `ref_id` | Número del despacho en los eventos de despacho. |
| `from_status`, `to_status` | Estado anterior y nuevo. |
| `notify` | `true` si el evento aparece en la campana. |
| `user_id`, `username` | Quién hizo el cambio. |
| `created_at` | Fecha y hora. |

Además se agregan columnas:

- `sales_orders.production_stage` y `sales_orders.dispatch_stage`: etapa actual del pedido.
- `users.notifications_seen_id`: último aviso que vio cada usuario. Los posteriores cuentan como nuevos.

### 3.3 Dos tipos de triggers

1. **Eventos finos, al instante** (`AFTER … FOR EACH ROW`):
   - `production_orders`: al crear, cambiar de estado o eliminar un proceso → evento `proceso`.
   - `order_dispatches`: al registrar o eliminar un despacho → evento `despacho`.
2. **Etapa general, al confirmar la transacción** (triggers de restricción `DEFERRABLE INITIALLY DEFERRED` en `production_orders`, `order_dispatch_items` y `sales_order_items`): llaman a `sync_order_stage()`, que recalcula la etapa con `order_production_stage()` y `order_dispatch_stage()`. Si cambió, guarda un evento `produccion` o `estado_despacho` con `notify = true`.

Como el recálculo ocurre al final de la transacción, una operación que pasa por varios estados a la vez genera **un solo aviso con el resultado final**.

El evento «pedido creado» no viene de un trigger: lo guarda `recordOrderCreated()` en `src/routes/orders.js` al crear la orden.

### 3.4 Quién hizo el cambio

- `src/requestContext.js` guarda el usuario de cada petición con `AsyncLocalStorage`.
- `db.beginTransaction()` (`src/db/index.js`) lo pasa a PostgreSQL con `set_config('app.user_id', …, true)` y `set_config('app.username', …, true)`, solo para esa transacción.
- Los triggers lo leen con `order_event_user_id()` y `order_event_username()`.
- Los cambios hechos **fuera de una transacción** quedan sin usuario.

### 3.5 Migración de datos existentes

Al arrancar, el esquema se aplica de nuevo sin problema (se puede repetir). Los pedidos que ya existían reciben su etapa actual **sin generar avisos**, y los usuarios existentes empiezan **sin avisos pendientes**.

### 3.6 Archivos

| Archivo | Qué hace |
|---|---|
| `src/db/orderEventsSchema.js` | Tabla `order_events`, columnas nuevas, funciones y triggers. |
| `src/db/index.js` | Aplica el esquema y pasa el usuario a cada transacción. |
| `src/requestContext.js` | Usuario de la petición en curso. |
| `src/orderEvents.js` | Registrar pedido creado, listar historial, avisos y marcarlos como vistos. |
| `src/orderStatus.js` | Textos, colores e íconos de etapas y eventos; fecha en hora de Ecuador. |
| `src/routes/notifications.js` | `GET /notificaciones`, `GET /notificaciones/resumen`, `POST /notificaciones/vistas`. |
| `src/routes/orders.js` | Registra el pedido creado y carga el historial en la ficha. |
| `src/views/orders/view.ejs` | Etapas e historial en la ficha del pedido. |
| `src/views/notifications/list.ejs` | Página con todos los avisos. |
| `src/views/partials/userbox.ejs` | Campana en el menú lateral. |
| `public/js/notifications.js` | Contador, panel y actualización cada minuto. |
| `public/css/style.css` | Estilos de la campana y del historial. |
| `test/order-status.test.js` | Pruebas de los textos de eventos. |

### 3.7 Rutas

| Método y ruta | Respuesta |
|---|---|
| `GET /notificaciones` | Página con todos los avisos, de 50 en 50 (`?antes=<id>` para los anteriores). |
| `GET /notificaciones/resumen` | JSON con `unread` (número de nuevos) e `items` (últimos 15). Lo usa la campana. |
| `POST /notificaciones/vistas` | Marca todos los avisos como vistos para el usuario. |

## 4. Pruebas realizadas

- `npm test`: 114 de 114 pruebas (5 nuevas en `test/order-status.test.js`).
- Prueba completa con PostgreSQL 16 local: crear pedido, definir procesos, planificar, poner en proceso, terminar, quitar un proceso, despacho parcial y completo, eliminar un despacho, editar y eliminar un pedido, reiniciar el servidor (la migración se repite sin errores) y la campana con un usuario con permiso y otro sin permiso.
- Capturas de la campana abierta y del historial en la carpeta del proyecto (`avisos/bell-open.png` y `avisos/history.png`).

## 5. Cosas a tener en cuenta

- **Editar un pedido borra sus despachos.** Al editar, la orden borra y vuelve a crear sus ítems, y eso elimina en cascada los despachos que ya tenía. Esto ya pasaba antes; ahora el historial lo deja ver como «Despacho volvió a "Por despachar"».
- Los cambios hechos fuera de una transacción no registran quién los hizo.
- Para probar localmente con PostgreSQL sin SSL hay que poner `PGSSL=false` en el `.env`.

## 6. Pendientes y decisiones

Decisiones tomadas el 17 de diciembre de 2026.

### 6.1 Conflictos del PR #2 con `main`

Desde que se creó el PR #2 (sobre el commit `152309d`), `main` avanzó 15 commits: proformas en Ventas, aditivos y materiales de Extrusión, el módulo de **Contabilidad** (plan de cuentas y libro diario), roles de vendedores, búsquedas por varias referencias y otros. Git une solo casi todo, pero hay **3 archivos en conflicto**. En los tres, ambos lados agregaron líneas en el mismo lugar, así que la solución es **conservar las dos partes**:

| Archivo | Qué agregó `main` | Qué agregó el PR #2 | Cómo se resuelve |
|---|---|---|---|
| `src/app.js` (imports) | Rutas de proformas y de Contabilidad (`accounts`, `journal`, `accounting-reports`). | Ruta de notificaciones y `requestContextMiddleware`. | Dejar todos los `import`. |
| `src/app.js` (rutas) | `/contabilidad/plan-cuentas`, `/contabilidad/diario`, `/contabilidad`. | `/notificaciones`. | Dejar todas las rutas. |
| `src/db/index.js` (imports) | Catálogo de cuentas de la Supercias y `buildChart`. | `currentRequestUser` y `ORDER_EVENTS_SQL`. | Dejar los cuatro `import`. |
| `src/db/index.js` (`initSchema`) | Tabla `accounts` y siembra del plan de cuentas. | Aplicación del esquema de avisos (`ORDER_EVENTS_SQL`). | Dejar los dos bloques, uno después del otro. |
| `public/css/style.css` (final del archivo) | Estilos del desplegable de selección múltiple y de otras pantallas nuevas. | Estilos de la campana y del historial. | Dejar los dos bloques. |

No hay cambios que se contradigan: es solo que los dos lados escribieron al final de las mismas listas. Después de resolverlos hay que correr `npm test` y probar de nuevo la campana y el historial con la base local.

### 6.2 Avisos por correo: solo para el personal

**Decisión:** no se avisará a los clientes. Los avisos, también los de correo si se agregan, son solo para el **personal que usa el sistema**.

- Hoy los avisos ya llegan al personal con la campana 🔔, según el permiso **Órdenes de Pedido › Consultar**.
- Si más adelante se envían por correo, irían a los usuarios del sistema (o al *Email Notificación* de Config. Empresa), nunca a los correos de los clientes registrados en Personas. Se puede reutilizar `src/mailer.js` (nodemailer y variables `SMTP_*`) y disparar el correo desde los eventos con `notify = true` de `order_events`.

### 6.3 Otros pendientes del sistema

**Siguen pendientes**, sin fecha: los procesos de **Troquelado** y **Sliter**, y la **conexión con la balanza** (fase 4). Quedan fuera de este proyecto.
