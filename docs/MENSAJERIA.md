# Módulo de Mensajería

Chat interno entre los usuarios del Sistema de Gestión: conversaciones 1 a 1, grupos y un chat flotante disponible en todas las pantallas.

- **Dirección:** `/mensajes`
- **Tarjeta en el inicio:** 💬 Mensajería
- **Dependencias nuevas:** ninguna (usa Express, EJS y PostgreSQL, igual que el resto del sistema)

---

## 1. Cómo funciona

### Pantalla de Mensajes (`/mensajes`)

La página tiene dos columnas:

| Columna | Contenido |
|---|---|
| **Izquierda** | **Nuevo chat** (desplegable con los usuarios disponibles), **👥 Nuevo grupo** y la lista de conversaciones. |
| **Derecha** | La conversación abierta: encabezado con el nombre, los mensajes y el cuadro para escribir. |

**Lista de conversaciones**

- Se ordena de la más reciente a la más antigua.
- Cada fila muestra el nombre (con 👥 si es un grupo), la hora del último mensaje, una vista previa del último mensaje y un contador rojo con los **no leídos**.
- En la vista previa, «Tú:» indica que el último mensaje es tuyo. En los grupos aparece el nombre de quien lo envió.
- Un chat 1 a 1 aparece en la lista cuando tiene su primer mensaje. Un grupo aparece desde que se crea.

**Mensajes**

- Los tuyos salen a la derecha en azul y los de los demás a la izquierda en gris.
- En los grupos, cada mensaje de otra persona muestra su nombre arriba de la burbuja.
- **Enter** envía y **Shift + Enter** hace un salto de línea.
- Un mensaje puede tener hasta **2000 caracteres**. No se aceptan mensajes vacíos.
- Los mensajes se envían sin recargar la página. Los nuevos aparecen solos cada **4 segundos** mientras la pestaña está visible.
- La hora se muestra en la zona horaria de Ecuador (America/Guayaquil): «14:05» si es de hoy, «03/12 14:05» si es de otro día del mismo año y «03/12/2025 14:05» si es de otro año.
- El texto se muestra siempre como texto. Si alguien escribe HTML, no se interpreta.

**Mensajes no leídos**

- Al abrir una conversación, todos sus mensajes quedan como leídos.
- El total de no leídos aparece en **💬 Mensajes** del menú lateral (en todos los módulos) y en el botón del chat flotante. Se actualiza solo cada 20 segundos.

### Chats 1 a 1

- Se abren desde **Nuevo chat**, eligiendo al usuario y pulsando **Abrir**, o desde el chat flotante.
- Entre dos usuarios existe una sola conversación. Abrirla de nuevo lleva a la misma.
- Si el otro usuario se desactiva o pierde el acceso a la Mensajería, la conversación queda en **solo lectura**: se ve el historial, pero no se puede escribir.

---

## 2. Grupos

### Crear un grupo

1. En `/mensajes`, abre **👥 Nuevo grupo** (también hay un enlace en el chat flotante).
2. Escribe el nombre (obligatorio, hasta 80 caracteres).
3. Marca a los miembros (al menos uno).
4. Pulsa **Crear grupo**.

Quien crea el grupo queda como **administrador**.

### Panel «Miembros»

En el encabezado de un grupo, **Miembros** muestra la lista de integrantes (con «· admin» o «· inactivo» cuando corresponde) y estas acciones:

| Acción | Quién puede |
|---|---|
| Ver los miembros | Todos los miembros |
| **Agregar** miembro | Administrador del grupo |
| **Quitar** miembro | Administrador del grupo |
| **Renombrar** el grupo | Administrador del grupo |
| **Salir del grupo** | Cualquier miembro |

### Reglas

- Solo se puede agregar a usuarios activos con acceso a la Mensajería.
- Quien entra a un grupo ve el historial, pero los mensajes anteriores a su llegada no le cuentan como no leídos.
- Quien es quitado del grupo, o sale de él, deja de verlo y ya no puede abrirlo ni leer sus mensajes.
- Si sale el último administrador, pasa a serlo el miembro más antiguo.
- Si el grupo se queda sin miembros, se elimina junto con sus mensajes.
- La creación del grupo, los cambios de nombre y los miembros que entran o salen quedan en **Administración › Log de Actividades**. El texto de los mensajes **no** se guarda en ese log.

---

## 3. Chat flotante

En **todas las pantallas** del sistema (incluido el inicio) aparece un botón redondo **💬** en la esquina inferior derecha, con el contador de no leídos.

- Al pulsarlo se abre una ventana pequeña con tus conversaciones.
- **Nuevo chat…** (desplegable) abre o crea un chat 1 a 1.
- **👥 Nuevo grupo** lleva a la página de Mensajes con el formulario de grupo abierto.
- Al elegir una conversación se ve el chat y se puede escribir igual que en la página (Enter envía).
- **‹** vuelve a la lista, **↗** abre la conversación en la página de Mensajes y **✕** cierra la ventana.
- La ventana **sigue abierta, en la misma conversación, al cambiar de página** (se recuerda mientras la pestaña esté abierta).
- No aparece en la página `/mensajes`, porque ahí ya está el chat completo.
- Con la ventana abierta se actualiza cada 4 segundos. Cerrada, solo se actualiza el contador cada 20 segundos.
- No se imprime: se oculta al imprimir cualquier página.

---

## 4. Permisos

El módulo agrega la ventana **Mensajes** en **Administración › Perfiles**, dentro de **Mensajería**:

| Acción | Permite |
|---|---|
| **Consultar** | Ver la tarjeta del módulo, el enlace 💬 Mensajes, el chat flotante, las conversaciones y leer los mensajes. También salir de un grupo. |
| **Agregar** | Enviar mensajes, crear grupos y administrar los grupos propios (agregar, quitar, renombrar). |

- El perfil **Administrador** (fijo) tiene acceso siempre.
- **Los demás perfiles no lo tienen hasta que se marque.** Después de instalar el módulo hay que ir a **Administración › Perfiles**, editar cada perfil y marcar **Mensajes › Consultar** y **Agregar**.
- Solo aparecen en «Nuevo chat» y en los grupos los usuarios **activos** cuyo perfil tiene **Consultar**.
- Quien no tiene permiso recibe «Acceso denegado» al entrar a `/mensajes`, y nadie puede escribirle.

---

## 5. Pasos para ejecutarlo

### Requisitos

- Node.js 20.6 o superior.
- Una base de datos PostgreSQL (la misma que ya usa el sistema).

### Puesta en marcha

1. Trae la rama del módulo (o `main`, una vez unido el PR):

   ```bash
   git fetch origin
   git checkout claude/project-thread-1jiyx7
   ```

2. Revisa que el archivo `.env` tenga la conexión a la base:

   ```env
   DATABASE_URL=postgresql://usuario:contraseña@host:5432/basededatos?sslmode=require
   SESSION_SECRET=cambia-esto-en-produccion
   PORT=3000
   ```

3. Instala las dependencias y arranca:

   ```bash
   npm install
   npm start
   ```

   Para desarrollo, con recarga automática: `npm run dev`.

4. Al arrancar se crean solas las tablas de la Mensajería (no hay que correr ningún script).
5. Entra con `admin` y abre la tarjeta **💬 Mensajería** o el botón 💬 de la esquina.
6. En **Administración › Perfiles**, activa **Mensajes › Consultar** y **Agregar** en los perfiles que deban usar el chat.

### Probarlo con dos usuarios

1. Crea un segundo usuario en **Administración › Usuarios** con un perfil que tenga el permiso **Mensajes**.
2. Abre el sistema en dos navegadores (o en una ventana normal y otra de incógnito) y entra con cada usuario.
3. Desde uno, abre **Nuevo chat**, elige al otro y escribe. En unos segundos el mensaje aparece en el otro navegador, junto con el contador de no leídos.
4. Crea un grupo con tres usuarios para probar los mensajes con el nombre de quien envía y el panel **Miembros**.

### Pruebas automáticas

```bash
npm test
```

Las reglas de la Mensajería están cubiertas en `test/messaging.test.js` (texto del mensaje, nombre y miembros de grupo, clave del chat 1 a 1 y formato de la hora).

---

## 6. Detalles técnicos

### Archivos

| Archivo | Qué hace |
|---|---|
| `src/messaging.js` | Reglas sin base de datos: validar el mensaje y el nombre del grupo, leer los miembros elegidos, clave del chat 1 a 1, formato de hora y vista previa. |
| `src/messagingStore.js` | Consultas: usuarios disponibles, abrir chat 1 a 1, crear grupo, agregar y quitar miembros, enviar, listar mensajes, marcar como leído y contar no leídos. |
| `src/routes/messages.js` | Rutas de `/mensajes` (páginas, formularios y API JSON). |
| `src/views/messages/index.ejs` | Página de Mensajes. |
| `src/views/partials/messages-header.ejs` | Menú lateral del módulo. |
| `src/views/partials/userbox.ejs` | Enlace 💬 Mensajes con contador y carga del chat flotante. |
| `public/js/chat-render.js` | Funciones comunes del navegador (dibujar mensajes y lista, peticiones, contador). |
| `public/js/messages.js` | Comportamiento de la página de Mensajes. |
| `public/js/chat-widget.js` | Chat flotante. |
| `public/css/style.css` | Estilos (sección «Mensajería» y «Chat flotante»). |
| `src/permissions.js` | Módulo `mensajeria` con la ventana `mensajes`. |
| `src/db/index.js` | Creación de las tablas y migración. |

### Tablas

| Tabla | Contenido |
|---|---|
| `conversations` | Una fila por chat. `kind` es `directa` o `grupo`; `name` es el nombre del grupo; `direct_key` («idMenor:idMayor») evita que se repita un chat 1 a 1; `last_message_at` ordena la lista. |
| `conversation_members` | Quién está en cada conversación, si es administrador (`is_admin`), cuándo entró y hasta qué mensaje leyó (`last_read_message_id`). |
| `messages` | Los mensajes: conversación, quién lo envió, texto y fecha. |

Si la base ya tenía la primera versión de la Mensajería (solo chats 1 a 1, con las columnas `user_a`/`user_b` y la tabla `conversation_reads`), al arrancar se pasa sola al modelo actual sin perder mensajes.

### Rutas

| Método | Ruta | Permiso | Uso |
|---|---|---|---|
| GET | `/mensajes` | Consultar | Página. Con `?con=<usuario>` abre (o crea) el chat 1 a 1 y con `?nuevo=grupo` abre el formulario de grupo. |
| GET | `/mensajes/c/:id` | Consultar | Página con la conversación abierta. |
| POST | `/mensajes/c/:id` | Agregar | Enviar un mensaje (campo `body`). |
| POST | `/mensajes/grupos` | Agregar | Crear un grupo (`name`, `members`). |
| POST | `/mensajes/c/:id/nombre` | Agregar + admin del grupo | Renombrar. |
| POST | `/mensajes/c/:id/miembros` | Agregar + admin del grupo | Agregar miembros. |
| POST | `/mensajes/c/:id/miembros/:userId/quitar` | Agregar + admin del grupo | Quitar un miembro. |
| POST | `/mensajes/c/:id/salir` | Consultar | Salir del grupo. |
| GET | `/mensajes/api/c/:id?after=<id>` | Consultar | Mensajes nuevos (JSON); los marca como leídos. Con `&info=1` incluye los datos de la conversación. |
| POST | `/mensajes/api/directa` | Consultar | Abre o crea el chat 1 a 1 con `user` y devuelve su `id`. |
| GET | `/mensajes/api/usuarios` | Consultar | Usuarios disponibles para chatear. |
| GET | `/mensajes/api/resumen` | Consultar | Total de no leídos; con `?lista=1`, también las conversaciones. |

Solo los miembros pueden abrir una conversación o leer sus mensajes. Para cualquier otro usuario, la ruta responde que la conversación no existe.

### Actualización en vivo

El sistema no usa WebSockets: el navegador consulta al servidor cada pocos segundos (4 s con un chat abierto y 20 s para el contador) y deja de hacerlo mientras la pestaña está oculta. Esto evita instalar dependencias nuevas y funciona con cualquier hospedaje. Si en el futuro hiciera falta una entrega instantánea, se podría cambiar por WebSockets o Server-Sent Events sin tocar las tablas.
