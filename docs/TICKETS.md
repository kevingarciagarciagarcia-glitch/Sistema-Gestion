# Módulo de Tickets y Valoración

Especificación para implementar en el Sistema de Gestión un registro de **requerimientos, observaciones y errores** del propio sistema, y una **tabla de valoración** con puntuación y observación.

- **Dirección:** `/tickets` (tickets), `/tickets/valoracion` (tabla de valoración) y `/tickets/configuracion`
- **Tarjeta en el inicio:** 🎫 Tickets
- **Dependencias nuevas:** ninguna
- **Estado:** especificación aprobada, pendiente de implementar.

## Índice

1. [Objetivo](#1-objetivo)
2. [Especificaciones](#2-especificaciones)
3. [Restricciones](#3-restricciones)
4. [Pasos para la implementación](#4-pasos-para-la-implementación)
5. [Conclusiones](#5-conclusiones)
6. [Observaciones](#6-observaciones)

---

## 1. Objetivo

### Objetivo general

Tener dentro del sistema un lugar único donde los usuarios **registren lo que hay que ajustar, mejorar o cambiar**, y donde se pueda **medir qué tan conformes están** con cada módulo, para decidir con datos qué trabajar primero.

### Objetivos específicos

1. Registrar cada requerimiento, observación o error con su módulo, pantalla de origen, impacto y evidencia (capturas).
2. Evitar duplicados y saber qué es lo más pedido, mediante **votos**.
3. Dar seguimiento a cada ticket con **estados, prioridad, responsable e historial**, y avisar a los interesados de cada cambio.
4. Confirmar con quien lo pidió que lo resuelto quedó bien, con una **valoración obligatoria de 1 a 5** antes de cerrar.
5. Llevar una **tabla de valoración por módulo** (puntuación y observación) con la frecuencia que se configure, para ver la evolución en el tiempo.

### Alcance

| Incluye | No incluye |
|---|---|
| Tickets internos de los usuarios del sistema. | Tickets de clientes externos, por correo o desde un portal público. |
| Votos, comentarios, notas internas, adjuntos de imagen. | Chat en vivo (para eso está Mensajería). |
| Valoración del ticket resuelto y valoración periódica por módulo. | Encuestas de otro tipo (NPS, formularios libres). |
| Avisos dentro del sistema (campana). | Avisos por correo o WhatsApp. |
| Exportar a Excel. | Integración con GitHub u otras herramientas de desarrollo. |

---

## 2. Especificaciones

### Funcionamiento de los tickets

### 2.1 Tipos de ticket

| Tipo | Para qué | Ejemplo |
|---|---|---|
| **Requerimiento** | Algo que el sistema no hace y debería hacer. | «Exportar el Kardex a Excel con los filtros aplicados». |
| **Observación** | Algo que funciona pero se puede ajustar o mejorar (uso, textos, orden, velocidad). | «Los botones de imprimir quedan muy abajo en pantallas pequeñas». |
| **Error** | Algo que no funciona como debería. | «El Total Kg no se recalcula al quitar una línea del pedido». |

### 2.2 Crear un ticket

Se puede crear desde dos lugares:

1. **`/tickets/nuevo`**, con el botón **+ Nuevo ticket** de la lista.
2. **Botón flotante «🎫 Reportar»** presente en todas las pantallas (junto al 💬 del chat). Abre un formulario corto y **guarda sola la página desde donde se abrió** (`source_url`) y, a partir de ella, el **módulo** y la **ventana** (se buscan en `MODULES` de `src/permissions.js` por prefijo de URL). El usuario puede corregirlos.

Campos del formulario:

| Campo | Obligatorio | Reglas |
|---|---|---|
| Tipo | Sí | Requerimiento / Observación / Error. |
| Título | Sí | 5 a 120 caracteres. |
| Módulo | Sí | Uno de `MODULES` (más «General / Todo el sistema»). |
| Ventana | No | Una de las ventanas del módulo elegido. |
| Descripción | Sí | Hasta 5000 caracteres. Para **Error** el formulario muestra una guía: «Qué hiciste · Qué esperabas · Qué pasó». |
| Impacto (lo marca quien reporta) | Sí | **Me molesta** / **Me retrasa** / **Me impide trabajar**. |
| Adjuntos | No | Hasta 3 imágenes (JPG, PNG, WEBP o GIF, máx. 5 MB cada una). Se valida el contenido con `parseImageUpload()` de `src/orderImages.js`. |

Antes de guardar se muestran **tickets parecidos** (búsqueda por palabras del título en tickets abiertos del mismo módulo) con un botón **«Es el mismo, votar»**, para evitar duplicados.

El código se genera solo: **TK-0001**, TK-0002…

### 2.3 Estados

```
Nuevo → En revisión → Planificado → En desarrollo → Resuelto → Cerrado
                 ↘ Rechazado         ↘ Duplicado (enlaza al ticket original)
```

| Estado | Color | Significa |
|---|---|---|
| Nuevo | gris | Recién creado, nadie lo ha visto. |
| En revisión | ámbar | Un gestor lo está analizando o pidió más información. |
| Planificado | azul | Se aceptó y se hará. Opcionalmente con **fecha objetivo**. |
| En desarrollo | morado | Se está trabajando. |
| Resuelto | verde | Se hizo. Se pide la valoración a quien lo creó (ver 2.8). |
| Cerrado | verde oscuro | Quien lo creó lo valoró. Un ticket **solo se cierra con la valoración**: no hay cierre automático. |
| Rechazado | rojo | No se hará. **Motivo obligatorio.** |
| Duplicado | gris | Igual a otro ticket. **Ticket original obligatorio**; sus votos pasan al original. |

- Solo un **gestor** (permiso de 2.11) cambia el estado, la prioridad o el responsable.
- Quien creó el ticket puede **reabrirlo** desde Resuelto (vuelve a En revisión) si no quedó bien, con un comentario obligatorio.
- Cada cambio queda en el **historial** del ticket (quién, cuándo, de qué estado a cuál).

### 2.4 Prioridad y responsable

- **Prioridad** (la define el gestor): Baja, Media, Alta, Crítica. Al crear, se propone según el impacto: «Me impide trabajar» → Alta, «Me retrasa» → Media, «Me molesta» → Baja.
- **Responsable:** un usuario activo con permiso de gestor.
- **Fecha objetivo** (opcional): para Planificado y En desarrollo. La lista marca en rojo los vencidos.

### 2.5 Lista de tickets (`/tickets`)

Inspirada en Fider/Astuto: una fila por ticket con **contador de votos**, tipo, título, código, módulo › ventana, autor, número de comentarios y estado con color.

- **Orden:** Más votados (por defecto), Recientes, Prioridad, Fecha objetivo.
- **Filtros:** estado (por defecto «abiertos» = todos menos Cerrado, Rechazado y Duplicado), tipo, módulo, responsable, «Creados por mí», «Votados por mí», «Resueltos por valorar».
- **Búsqueda** por código o palabras del título y la descripción.
- **Votar** (▲): un voto por usuario y ticket; se puede quitar. El autor vota su propio ticket al crearlo.
- **Exportar a Excel** con los filtros aplicados (usa `exceljs`, igual que la carga masiva).

### 2.6 Detalle del ticket (`/tickets/:codigo`)

Inspirado en Frappe Helpdesk:

- **Columna principal:** descripción original con adjuntos y página de origen, luego la conversación en orden.
  - **Comentarios** visibles para todos los que pueden ver el ticket.
  - **Notas internas** (fondo ámbar) que **solo ven los gestores**. Sirven para apuntes técnicos.
  - Historial de estados intercalado en la conversación («admin cambió el estado a En desarrollo · 20/12 10:42»).
- **Panel lateral:** tipo, módulo, ventana, impacto, prioridad, responsable, fecha objetivo, creado, votos y la lista de quienes votaron.
- Quien creó el ticket puede **editar título y descripción** mientras esté en **Nuevo**.

### 2.7 Avisos

Se agrega el módulo de avisos **Tickets** (🎫, color `#0891b2`) en `src/notificationTypes.js`:

| Clave | Aviso | Lo recibe por defecto |
|---|---|---|
| `ticket_creado` | Se creó un ticket | Gestores |
| `ticket_estado` | Cambió el estado de un ticket que creaste o votaste | Autor y votantes |
| `ticket_comentario` | Comentaron en un ticket que creaste, votaste o tienes asignado | Autor, votantes y responsable |
| `ticket_asignado` | Te asignaron un ticket | Responsable |
| `ticket_valoracion_baja` | Un ticket resuelto recibió 1 o 2 estrellas | Gestores |
| `ticket_valorar_pendiente` | Tienes un ticket resuelto por valorar (desde el día siguiente, una vez al día) | Solo el autor; no se puede desactivar |

Los alcances (Ninguno / Solo los míos / Todos) se configuran en **Administración › Conf. Notificaciones**, como el resto. Aquí «Solo los míos» significa «tickets que creé, voté o tengo asignados».

---

### Valoración

Dos valoraciones con la **misma escala de 1 a 5 estrellas** y una observación:

### 2.8 Valoración del ticket resuelto (tipo CSAT)

- Cuando un ticket pasa a **Resuelto**, su autor ve un aviso y, en el detalle, un recuadro: **«¿Quedó resuelto como esperabas?»** con 1 a 5 estrellas y una observación.
- La observación es **opcional con 3 a 5 estrellas** y **obligatoria con 1 o 2** (como el motivo de Zendesk en notas bajas).
- Se puede valorar **una sola vez**. Al valorar, el ticket pasa a **Cerrado**. Solo **quien creó el ticket** puede valorarlo y, con eso, cerrarlo.
- **Única excepción: autor desactivado.** Si el usuario que creó el ticket está **inactivo**, un gestor puede cerrarlo sin valoración desde el detalle, con un **motivo obligatorio**. Queda como Cerrado con la marca «Cerrado sin valoración (usuario inactivo)», el cierre se registra en el historial y en el Log de Actividades, y el ticket no cuenta en el promedio de «Satisfacción de tickets». Si el usuario se reactiva, el ticket no se reabre.
- **No hay cierre automático.** Mientras no haya valoración, el ticket queda en Resuelto y su autor recibe el aviso `ticket_valorar_pendiente` («Tienes un ticket resuelto por valorar: TK-0015»):
  - El **primer aviso sale al día siguiente** de pasar a Resuelto (no el mismo día).
  - Se **repite una vez al día** hasta que lo valore.
  - Lo envía una tarea horaria (igual que `src/proformaExpiry.js`), que guarda en `tickets.rating_reminded_on` la fecha del último aviso para no repetirlo el mismo día. Las fechas se cuentan en la zona horaria de Ecuador.
  - Este aviso **no se puede desactivar** en Conf. Notificaciones: es la única forma de cerrar el ticket.
- Con 1 o 2 estrellas se envía el aviso `ticket_valoracion_baja` y el gestor puede **reabrirlo**.

### 2.9 Tabla de valoración por módulo (`/tickets/valoracion`)

Cada usuario puntúa **los módulos a los que tiene acceso** con 1 a 5 estrellas y una observación (hasta 1000 caracteres). Responde a: «¿Qué tan útil y cómodo te resulta este módulo?».

- **Periodo:** lo define la **frecuencia** elegida en **Configuración** (ver 2.10): mensual, bimestral, trimestral, semestral o anual. Un usuario tiene **una valoración por módulo y periodo**; si vuelve a valorar dentro del mismo periodo, se **actualiza**.
- Pantalla **«Valorar módulos»**: una fila por módulo con las estrellas y el cuadro de observación, y un solo botón **Guardar**.
- Pantalla **«Tabla de valoración»** (solo con permiso de reporte), para el periodo elegido:

| Columna | Cálculo |
|---|---|
| Módulo | Ícono y nombre de `MODULES`. |
| Promedio | Promedio de las puntuaciones del periodo, con un decimal y estrellas. |
| Barra | Promedio / 5 en porcentaje. |
| Opiniones | Cuántos usuarios valoraron. |
| Variación | Diferencia con el promedio del periodo anterior (▲ / ▼). |
| Distribución | Cantidad de 1, 2, 3, 4 y 5 estrellas. |
| Última observación | La más reciente (al hacer clic se ven todas, con fecha y, si la configuración lo permite, con su autor). |
| Tickets abiertos | Tickets abiertos de ese módulo, con enlace a la lista filtrada. |
| Satisfacción de tickets | Promedio de las valoraciones 2.8 de los tickets cerrados del módulo en el periodo. |

- Una fila **«Sistema completo»** al final con el promedio general.
- **Exportar a Excel** la tabla y las observaciones.
- Un **recordatorio** opcional el primer día de cada periodo («Valora los módulos de este periodo») a quien todavía no valoró.

### 2.10 Configuración (`/tickets/configuracion`)

Pantalla con los ajustes del módulo, para quien tenga **Tickets › Configuración**:

| Ajuste | Opciones | Valor inicial |
|---|---|---|
| **Frecuencia de la valoración por módulo** | Mensual · Bimestral · Trimestral · Semestral · Anual | Mensual |
| **Mostrar quién escribió cada observación** | Interruptor Sí / No | Sí |
| **Recordatorio al inicio de cada periodo** | Interruptor Sí / No | Sí |

- **Frecuencia:** los periodos empiezan siempre el 1 de enero y se dividen en partes iguales (por ejemplo, trimestral = ene-mar, abr-jun, jul-sep, oct-dic). Un cambio de frecuencia **rige desde el próximo periodo**; las valoraciones ya guardadas no se tocan y la tabla las sigue mostrando con su periodo original.
- **Mostrar autor:** con **No**, la tabla de valoración, el detalle de observaciones y el Excel muestran «Anónimo» en lugar del usuario. La base **siempre guarda** el autor (hace falta para que cada usuario tenga una sola valoración por periodo); el interruptor solo cambia lo que se muestra. Se aplica también a las valoraciones de tickets (2.8) que aparecen en la tabla.
- Cada cambio de configuración queda en el **Log de Actividades**.

---

### 2.11 Permisos

Nuevo módulo `tickets` en `src/permissions.js`:

```js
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
}
```

- El perfil **Administrador** tiene todo siempre.
- **Recomendado:** dar **Tickets › Consultar y Agregar** y **Valorar módulos** a **todos los perfiles**, para que cualquiera pueda reportar.
- **Visibilidad (confirmado):** todos los que tienen Consultar ven **todos** los tickets (para poder votar y evitar duplicados). Las **notas internas** solo las ven los gestores.
- El botón flotante 🎫 solo aparece a quien tiene **Tickets › Agregar**.

---

### Detalles técnicos

### 2.12 Archivos nuevos

| Archivo | Qué hace |
|---|---|
| `src/tickets.js` | Reglas sin base de datos: catálogos (tipos, estados, impacto, prioridad, colores), validar ticket, comentario y valoración, transiciones de estado permitidas, prioridad sugerida por impacto, código `TK-0001`, módulo y ventana a partir de una URL, periodo según la frecuencia (inicio, fin y nombre: «Diciembre 2026», «4.º trimestre 2026»…). |
| `src/ticketsStore.js` | Consultas: listar con filtros y orden, detalle, crear, editar, votar, comentar, cambiar estado, adjuntos, tickets parecidos, valorar ticket. |
| `src/ratingsStore.js` | Consultas de la valoración por módulo: guardar las del usuario, tabla del periodo, variación, distribución y observaciones. |
| `src/ticketReminders.js` | Tarea horaria: avisa una vez al día al autor de cada ticket Resuelto sin valorar (desde el día siguiente) y envía el recordatorio de inicio de periodo. |
| `src/views/tickets/settings.ejs` | Configuración del módulo. |
| `src/routes/tickets.js` | Rutas de `/tickets` y `/tickets/valoracion`. |
| `src/views/tickets/list.ejs`, `form.ejs`, `view.ejs` | Lista, formulario y detalle. |
| `src/views/tickets/rate.ejs`, `ratings.ejs` | Valorar módulos y tabla de valoración. |
| `src/views/partials/tickets-header.ejs` | Menú lateral del módulo: Tickets, Nuevo ticket, Valorar módulos, Tabla de valoración, Configuración. |
| `public/js/ticket-widget.js` | Botón flotante 🎫 Reportar (toma `location.pathname`). |
| `public/js/tickets.js` | Votar sin recargar, tickets parecidos al escribir el título, estrellas. |
| `test/tickets.test.js` | Pruebas de `src/tickets.js`. |

Cambios en archivos existentes: `src/permissions.js` (módulo nuevo), `src/app.js` (montar el router), `src/db/index.js` (tablas), `src/notificationTypes.js` (módulo y tipos de aviso), `src/views/partials/userbox.ejs` (cargar el botón flotante), `public/css/style.css` (sección «Tickets»), `README.md` (resumen del módulo).

### 2.13 Tablas

```sql
CREATE TABLE IF NOT EXISTS tickets (
  id SERIAL PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,                         -- TK-0001
  kind TEXT NOT NULL CHECK (kind IN ('requerimiento','observacion','error')),
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  module_key TEXT NOT NULL,                          -- clave de MODULES o 'general'
  window_key TEXT,
  source_url TEXT,
  impact TEXT NOT NULL CHECK (impact IN ('molesta','retrasa','impide')),
  priority TEXT NOT NULL DEFAULT 'media' CHECK (priority IN ('baja','media','alta','critica')),
  status TEXT NOT NULL DEFAULT 'nuevo' CHECK (status IN
    ('nuevo','revision','planificado','desarrollo','resuelto','cerrado','rechazado','duplicado')),
  status_reason TEXT,                                -- motivo de rechazo o de cierre sin valoración
  closed_without_rating BOOLEAN NOT NULL DEFAULT false, -- cerrado por un gestor porque el autor está inactivo
  duplicate_of INTEGER REFERENCES tickets(id) ON DELETE SET NULL,
  assignee_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  due_date DATE,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  resolved_at TIMESTAMPTZ,
  closed_at TIMESTAMPTZ,
  vote_count INTEGER NOT NULL DEFAULT 0,             -- copia para ordenar rápido
  rating_score SMALLINT CHECK (rating_score BETWEEN 1 AND 5),
  rating_comment TEXT,
  rated_at TIMESTAMPTZ,
  rating_reminded_on DATE                            -- último aviso «por valorar»
);
CREATE INDEX IF NOT EXISTS tickets_status_idx ON tickets (status, module_key);

CREATE TABLE IF NOT EXISTS ticket_votes (
  ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (ticket_id, user_id)
);

CREATE TABLE IF NOT EXISTS ticket_comments (
  id SERIAL PRIMARY KEY,
  ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  body TEXT NOT NULL,
  is_internal BOOLEAN NOT NULL DEFAULT false,        -- nota interna: solo gestores
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS ticket_attachments (
  id SERIAL PRIMARY KEY,
  ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  comment_id INTEGER REFERENCES ticket_comments(id) ON DELETE CASCADE,
  filename TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  data BYTEA NOT NULL,
  uploaded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS ticket_events (            -- historial
  id SERIAL PRIMARY KEY,
  ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  field TEXT NOT NULL,                               -- status, priority, assignee, due_date
  old_value TEXT,
  new_value TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS module_ratings (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  module_key TEXT NOT NULL,
  period_start DATE NOT NULL,                        -- primer día del periodo
  period_end DATE NOT NULL,                          -- último día del periodo
  score SMALLINT NOT NULL CHECK (score BETWEEN 1 AND 5),
  comment TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, module_key, period_start)
);

CREATE TABLE IF NOT EXISTS ticket_settings (          -- una sola fila
  id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  rating_frequency TEXT NOT NULL DEFAULT 'mensual'
    CHECK (rating_frequency IN ('mensual','bimestral','trimestral','semestral','anual')),
  pending_frequency TEXT,                            -- cambio que rige desde el próximo periodo
  pending_from DATE,
  show_rating_author BOOLEAN NOT NULL DEFAULT true,
  period_reminder BOOLEAN NOT NULL DEFAULT true,
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
```

- El código `TK-0001` se arma con el `id` (`'TK-' || lpad(id::text, 4, '0')`) dentro de la misma transacción.
- `vote_count` se actualiza en la misma transacción que inserta o borra en `ticket_votes`.
- Las tablas se crean solas al arrancar, en `src/db/index.js`, como el resto.

### 2.14 Rutas

| Método | Ruta | Permiso | Uso |
|---|---|---|---|
| GET | `/tickets` | tickets · Consultar | Lista con filtros (`estado`, `tipo`, `modulo`, `responsable`, `mios`, `votados`, `q`, `orden`). |
| GET | `/tickets/nuevo` | tickets · Agregar | Formulario. Acepta `?desde=<url>` (lo usa el botón flotante). |
| POST | `/tickets` | tickets · Agregar | Crear (multipart, campo `adjuntos`). |
| GET | `/tickets/:code` | tickets · Consultar | Detalle. |
| POST | `/tickets/:code/editar` | tickets · Modificar + autor + estado Nuevo | Editar título y descripción. |
| POST | `/tickets/:code/eliminar` | tickets · Eliminar + autor + estado Nuevo | Borrar. |
| POST | `/tickets/:code/votar` | tickets · Agregar | Votar o quitar el voto (JSON). |
| POST | `/tickets/:code/comentarios` | tickets · Agregar | Comentar (`interna=1` exige ser gestor). |
| POST | `/tickets/:code/gestion` | tickets_gestionar · Modificar | Estado, motivo, duplicado de, prioridad, responsable, fecha objetivo. |
| POST | `/tickets/:code/reabrir` | autor | Reabrir desde Resuelto con comentario. |
| POST | `/tickets/:code/valorar` | autor | Valoración 1 a 5 + observación. |
| POST | `/tickets/:code/cerrar-sin-valoracion` | tickets_gestionar · Modificar + autor inactivo | Cerrar con motivo cuando el autor está desactivado. |
| GET | `/tickets/adjuntos/:id` | puede ver el ticket | Descargar o mostrar un adjunto. |
| GET | `/tickets/api/parecidos?titulo=&modulo=` | tickets · Agregar | Tickets abiertos parecidos (JSON). |
| GET | `/tickets/exportar` | tickets · Consultar | Excel con los filtros aplicados. |
| GET | `/tickets/valoracion/valorar` | valoracion · Consultar | Formulario de valoración del periodo actual. |
| POST | `/tickets/valoracion/valorar` | valoracion · Agregar | Guardar las valoraciones del usuario. |
| GET | `/tickets/valoracion` | valoracion_reporte · Consultar | Tabla de valoración (`?periodo=AAAA-MM-DD`, inicio del periodo). |
| GET | `/tickets/valoracion/exportar` | valoracion_reporte · Consultar | Excel de la tabla y observaciones. |
| GET | `/tickets/configuracion` | tickets_config · Consultar | Pantalla de configuración. |
| POST | `/tickets/configuracion` | tickets_config · Modificar | Guardar frecuencia, mostrar autor y recordatorio. |

---

## 3. Restricciones

### 3.1 Técnicas

- **Sin dependencias nuevas.** Solo Express, EJS, PostgreSQL, `multer` y `exceljs`, que ya están en el proyecto.
- **Node.js 20.6 o superior** y la misma base PostgreSQL del sistema. Las tablas se crean solas al arrancar; no hay scripts de migración aparte.
- **Sin WebSockets.** Como en Mensajería, la lista y los contadores se actualizan al recargar o con consultas periódicas.
- **Zona horaria de Ecuador** (America/Guayaquil) para fechas, periodos y el aviso diario.
- Todo el texto de pantallas, avisos y Excel en **español**.
- Las reglas sin base de datos van en `src/tickets.js`, separadas de las consultas, para poder probarlas con `npm test` igual que el resto de módulos.

### 3.2 De negocio

| Regla | Valor |
|---|---|
| Título | 5 a 120 caracteres. |
| Descripción | Hasta 5000 caracteres. |
| Adjuntos | Hasta 3 imágenes por ticket o comentario, JPG, PNG, WEBP o GIF, máx. 5 MB cada una. El tipo se comprueba por el contenido. |
| Observación de valoración por módulo | Hasta 1000 caracteres. |
| Escala de valoración | Entero de 1 a 5. Observación obligatoria con 1 o 2. |
| Votos | Uno por usuario y ticket. |
| Valoración del ticket | Una sola vez, solo quien creó el ticket. |
| Cierre | **Solo con valoración.** No hay cierre automático. Única excepción: si el autor está desactivado, un gestor lo cierra con motivo. |
| Aviso «por valorar» | Desde el día siguiente al Resuelto, una vez al día, hasta que se valore. No se puede desactivar. |
| Valoración por módulo | Una por usuario, módulo y periodo; se puede corregir dentro del periodo. Solo los módulos a los que el usuario tiene acceso. |
| Cambio de frecuencia | Rige desde el próximo periodo. |
| Editar o eliminar un ticket | Solo su autor y solo en estado Nuevo. |
| Rechazado / Duplicado | Exigen motivo / ticket original. |

### 3.3 Seguridad

- Todo texto se muestra escapado (`<%= %>` en EJS), nunca como HTML.
- Las notas internas se filtran **en la consulta** (no solo en la vista) para quien no es gestor, también en la API JSON y en la exportación.
- Los adjuntos se sirven con su `Content-Type` guardado, `Content-Disposition: inline` y `X-Content-Type-Options: nosniff`.
- Crear, cambiar de estado, eliminar y valorar quedan en **Administración › Log de Actividades** (`logActivity`). El texto de los comentarios no.
- Cada ruta comprueba el permiso en el servidor; ocultar un botón no basta.
- El autor de una valoración se guarda siempre; el interruptor «Mostrar autor» solo cambia lo que se ve.

---

## 4. Pasos para la implementación

Cada fase termina con `npm test` en verde y una prueba manual con dos usuarios (un gestor y uno normal) en `npm run prueba`. Cada fase es un PR aparte.

### Fase 1. Base: reportar, votar y dar seguimiento

1. Agregar el módulo `tickets` y sus ventanas en `src/permissions.js` (2.11).
2. Crear las tablas `tickets`, `ticket_votes`, `ticket_comments` y `ticket_events` en `src/db/index.js` (2.13).
3. Escribir `src/tickets.js` con los catálogos, validaciones, transiciones de estado y código `TK-0001`, y sus pruebas en `test/tickets.test.js`.
4. Escribir `src/ticketsStore.js`: crear, listar con filtros y orden, detalle, votar, comentar y cambiar estado con historial.
5. Crear `src/routes/tickets.js` y montarlo en `src/app.js`.
6. Crear las vistas `list.ejs`, `form.ejs`, `view.ejs` y `partials/tickets-header.ejs`, y la sección «Tickets» en `public/css/style.css`.
7. `public/js/tickets.js`: votar sin recargar.
8. Registrar en el Log de Actividades crear, cambiar estado y eliminar.
9. Probar: crear un ticket, votarlo con otro usuario, pasarlo por todos los estados, rechazar sin motivo (debe fallar).

### Fase 2. Gestión

1. Notas internas (`is_internal`) filtradas en la consulta para quien no es gestor.
2. Prioridad sugerida por impacto, responsable y fecha objetivo, con historial.
3. Tabla `ticket_attachments` y subida de imágenes con `parseImageUpload()`; ruta para mostrarlas.
4. Botón flotante `public/js/ticket-widget.js`, cargado desde `partials/userbox.ejs`, que abre `/tickets/nuevo?desde=<pantalla>` y deduce módulo y ventana.
5. API de tickets parecidos y aviso «Es el mismo, votar» en el formulario.
6. Módulo de avisos «Tickets» y sus tipos en `src/notificationTypes.js`; emitirlos al crear, cambiar estado, comentar y asignar.
7. Exportar la lista a Excel.
8. Probar: un usuario normal no ve notas internas ni en el detalle ni en el Excel.

### Fase 3. Valoración

1. Tablas `module_ratings` y `ticket_settings`, y la pantalla **Configuración** (frecuencia, mostrar autor, recordatorio).
2. Cálculo de periodos según la frecuencia en `src/tickets.js`, con pruebas para cada frecuencia y para el cambio que rige desde el próximo periodo.
3. Valoración del ticket resuelto: recuadro en el detalle, cierre al valorar, aviso `ticket_valoracion_baja` con 1 o 2, y botón del gestor «Cerrar sin valoración» que solo aparece si el autor está inactivo.
4. `src/ticketReminders.js`: tarea horaria que envía `ticket_valorar_pendiente` desde el día siguiente, una vez al día, y el recordatorio de inicio de periodo. Arrancarla como la de proformas vencidas.
5. Pantalla **Valorar módulos** y `src/ratingsStore.js`.
6. **Tabla de valoración** con promedio, variación, distribución, observaciones, tickets abiertos y satisfacción de tickets; fila «Sistema completo»; exportar a Excel.
7. Probar: resolver un ticket y comprobar que el aviso no sale el mismo día y sí al siguiente; valorar y ver que se cierra; apagar «Mostrar autor» y ver «Anónimo».

### Fase 4. Extras (opcional)

1. Página «Novedades» con los tickets resueltos del periodo.
2. Gráfico de evolución del promedio por módulo.

### Al terminar cada fase

1. Actualizar este archivo y el `README.md` con lo que quedó implementado.
2. En **Administración › Perfiles**, marcar los permisos nuevos en los perfiles que correspondan.

### Pruebas automáticas (`test/tickets.test.js`)

- Título de 5 a 120 caracteres, descripción hasta 5000, tipo, impacto y módulo válidos.
- Prioridad sugerida según impacto.
- Transiciones permitidas: no se puede pasar de Nuevo a Cerrado, Rechazado exige motivo, Duplicado exige ticket original distinto del propio.
- Módulo y ventana a partir de una URL (`/pedidos/31/editar` → Ventas › Órdenes de Pedido).
- Valoración: entero de 1 a 5; observación obligatoria con 1 o 2; una sola vez por ticket.
- Cerrar sin valoración: solo si el ticket está Resuelto y su autor inactivo, con motivo; con el autor activo debe fallar.
- Periodo según la frecuencia (mensual, bimestral, trimestral, semestral, anual) para una fecha dada, en zona horaria de Ecuador (America/Guayaquil), y el periodo anterior.
- Cambio de frecuencia: rige desde el inicio del próximo periodo.
- Aviso «por valorar»: no sale el mismo día del Resuelto, sale al día siguiente y luego una vez al día hasta valorar.
- Con «Mostrar autor» en No, la tabla y el Excel dicen «Anónimo».
- Promedio con un decimal y variación contra el periodo anterior.

---

## 5. Conclusiones

1. **Conviene construirlo dentro del sistema** y no contratar una herramienta externa. Las herramientas revisadas (Fider, Astuto, Frappe Helpdesk, Canny, Featurebase, Jira Service Management y Zendesk) resuelven partes del problema, pero ninguna sabe qué usuario, módulo y pantalla del sistema originó el pedido, y las comerciales cobran por usuario o agente.
2. **De los tableros de sugerencias (Fider, Astuto, Canny)** se toma el voto, el orden «más pedidos» y los estados con color: es lo que evita duplicados y muestra qué importa más.
3. **De los helpdesk (Frappe, Jira, Zendesk)** se toma el detalle del ticket con notas internas, responsable, prioridad e historial, y la encuesta de satisfacción de 1 a 5 al resolver.
4. **La valoración tiene dos usos distintos:** la del ticket confirma que lo resuelto quedó bien; la tabla por módulo mide la conformidad general y su evolución. Por eso son dos pantallas, con la misma escala.
5. El sistema ya tiene casi todas las piezas que el módulo necesita (permisos por ventana, avisos con alcance por usuario, Log de Actividades, validación de imágenes, Excel, tarea horaria), así que el trabajo es principalmente nuevo código sobre patrones existentes, sin dependencias nuevas.

---

## 6. Observaciones

### 6.1 Decisiones confirmadas (Kenny, 21/12/2026)

1. **Visibilidad:** todos ven todos los tickets.
2. **Frecuencia de la valoración por módulo:** configurable desde **Tickets › Configuración** (2.10).
3. **Sin cierre automático:** un ticket resuelto debe tener al menos una valoración para cerrarse. Solo quien lo ingresó lo valora y así lo cierra. El aviso para valorar sale desde el día siguiente y se repite hasta que valore (2.8).
4. **Mostrar el autor de las observaciones:** interruptor en **Tickets › Configuración** para habilitarlo o no (2.10).
5. **Autor desactivado:** si quien creó el ticket se desactiva antes de valorar, el gestor puede cerrarlo con un motivo (2.8). Confirmado el 21/12/2026.

### 6.2 Puntos a vigilar

- **Tickets resueltos acumulados.** Como no hay cierre automático, si un autor no valora, su ticket queda en Resuelto indefinidamente. La lista tendrá el filtro «Resueltos por valorar» para que el gestor los vea y le recuerde a la persona.
- **Aviso diario.** Un usuario con varios tickets por valorar recibirá un aviso por ticket cada día. Si resulta molesto, se puede agrupar en uno solo («Tienes 3 tickets por valorar»).
- **Tamaño de la base.** Los adjuntos se guardan en PostgreSQL (`BYTEA`), como las imágenes de pedidos. Con el límite de 3 × 5 MB por ticket no debería ser un problema, pero conviene revisarlo si el uso crece.
- **Valoraciones con pocas opiniones.** Un promedio con 1 o 2 opiniones no es representativo; la tabla mostrará siempre el número de opiniones junto al promedio.
- **Permisos después de instalar.** Como en Mensajería, los perfiles que no son Administrador no tendrán acceso hasta marcar los permisos nuevos.

### 6.3 Referencias

La reseña con capturas de las herramientas revisadas está en el artefacto «Reseña: módulo de tickets y valoración».
