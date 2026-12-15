# Cómo ejecutar el Sistema de Gestión

Esta guía reúne todo lo necesario para poner en marcha el proyecto en tu computadora, paso a paso. Para conocer los módulos y funciones, consulta el [README](README.md).

## 1. Requisitos

| Herramienta | Versión | Para qué |
|---|---|---|
| [Node.js](https://nodejs.org) | **20.6 o superior** (recomendado 22 LTS) | Ejecuta el servidor. Desde la 20.6 Node lee el archivo `.env` por sí solo. |
| npm | La que viene con Node.js | Instala las dependencias. |
| PostgreSQL | 14 o superior | Base de datos. Puede ser en la nube (Neon, Supabase, Railway, Render…) o instalado en tu equipo. |
| Git | Cualquiera reciente | Descargar el repositorio. |

Comprueba las versiones con:

```bash
node -v
npm -v
```

## 2. Descargar el proyecto

```bash
git clone https://github.com/kevingarciagarciagarcia-glitch/Sistema-Gestion.git
cd Sistema-Gestion
```

## 3. Preparar la base de datos

Elige **una** de estas dos opciones.

### Opción A: PostgreSQL en la nube (la más sencilla)

1. Crea un proyecto gratuito en [Neon](https://neon.tech) o [Supabase](https://supabase.com).
2. Copia la **cadena de conexión** que te dan. Se ve así:
   `postgresql://usuario:contraseña@host:5432/basededatos?sslmode=require`

Estas bases usan SSL, que es lo que el sistema hace por defecto: no hay que configurar nada más.

### Opción B: PostgreSQL instalado en tu computadora

1. Instala PostgreSQL ([descargas oficiales](https://www.postgresql.org/download/)).
2. Crea un usuario y una base vacía para el sistema:

   ```bash
   psql -U postgres -c "CREATE USER sg WITH PASSWORD 'sg';"
   psql -U postgres -c "CREATE DATABASE sistema_gestion OWNER sg;"
   ```

3. Tu cadena de conexión será:
   `postgresql://sg:sg@localhost:5432/sistema_gestion`
4. **Importante:** un PostgreSQL local normalmente no tiene SSL, así que en el `.env` debes poner `PGSSL=false` (ver el paso 4).

No hace falta crear tablas: el sistema las crea solo al arrancar.

## 4. Configurar las variables de entorno

Copia el archivo de ejemplo:

```bash
cp .env.example .env        # macOS / Linux
copy .env.example .env      # Windows (cmd)
```

Abre `.env` y completa los valores. El archivo `.env` no se sube a GitHub.

| Variable | ¿Obligatoria? | Descripción |
|---|---|---|
| `DATABASE_URL` | **Sí** | Cadena de conexión a PostgreSQL del paso 3. Sin ella el servidor no arranca. |
| `SESSION_SECRET` | Recomendada | Texto secreto y largo para firmar las sesiones. Cámbialo siempre en producción. |
| `PORT` | No | Puerto del servidor. Por defecto `3000`. |
| `PGSSL` | Solo con Postgres local | Pon `false` si tu base no usa SSL (opción B). Con bases en la nube déjala sin poner. |
| `APP_URL` | No | Dirección pública del sistema (por ejemplo `https://midominio.com`). Se usa en los enlaces de las proformas que se envían por correo o WhatsApp. |
| `SMTP_HOST` | Solo para enviar correos | Servidor de correo, por ejemplo `smtp.gmail.com`. |
| `SMTP_PORT` | No | Puerto SMTP. Por defecto `587`; Gmail usa `465`. |
| `SMTP_SECURE` | No | `true` para el puerto 465. Si no se pone, se deduce del puerto. |
| `SMTP_USER` | Solo para enviar correos | Usuario o correo de la cuenta que envía. |
| `SMTP_PASS` | Solo para enviar correos | Contraseña. En Gmail usa una **contraseña de aplicación**, no la normal. |
| `SMTP_FROM` | No | Remitente, por ejemplo `Ventas <ventas@empresa.com>`. Por defecto `SMTP_USER`. |

Ejemplo para una base local:

```env
DATABASE_URL=postgresql://sg:sg@localhost:5432/sistema_gestion
PGSSL=false
SESSION_SECRET=pon-aqui-un-texto-largo-y-secreto
PORT=3000
```

Sin las variables `SMTP_*` el sistema funciona igual; solo queda desactivado el envío de proformas por correo.

## 5. Instalar las dependencias

```bash
npm install
```

## 6. Arrancar el servidor

```bash
npm start
```

Cuando veas `Sistema escuchando en http://localhost:3000`, abre esa dirección en el navegador.

Para trabajar en el código con **reinicio automático** al guardar cambios:

```bash
npm run dev
```

## 7. Entrar por primera vez

La primera vez que arranca, el sistema crea las tablas y los datos iniciales (categorías fijas, unidades básicas, el perfil Administrador y un usuario administrador).

- **Usuario:** `admin`
- **Contraseña:** `admin123`

Cambia esa contraseña enseguida en **Administración → Usuarios**. Después completa **Administración → Config. Empresa** (datos de la empresa, logo y bodega de despacho).

## 8. Ejecutar las pruebas

```bash
npm test
```

Las pruebas usan el ejecutor integrado de Node (`node --test`) y no necesitan base de datos.

## 9. Problemas frecuentes

| Mensaje o síntoma | Causa y solución |
|---|---|
| `Falta la variable de entorno DATABASE_URL…` | No existe el archivo `.env` o no tiene `DATABASE_URL`. Revisa el paso 4. |
| `The server does not support SSL connections` | Usas un PostgreSQL local sin SSL. Agrega `PGSSL=false` al `.env`. |
| `password authentication failed` | El usuario o la contraseña de `DATABASE_URL` no son correctos. |
| `ECONNREFUSED 127.0.0.1:5432` | PostgreSQL no está encendido. Inícialo (por ejemplo, desde Servicios en Windows o con `brew services start postgresql` en macOS). |
| `EADDRINUSE: address already in use :::3000` | Otro programa usa el puerto 3000. Cierra ese programa o cambia `PORT` en el `.env`. |
| `process.loadEnvFile is not a function` | Tu Node.js es anterior a 20.6. Actualízalo. |
| «El envío de correos no está configurado en el servidor» | Faltan las variables `SMTP_HOST`, `SMTP_USER` o `SMTP_PASS`. |

## 10. Resumen rápido

```bash
git clone https://github.com/kevingarciagarciagarcia-glitch/Sistema-Gestion.git
cd Sistema-Gestion
cp .env.example .env     # y completa DATABASE_URL (y PGSSL=false si es local)
npm install
npm start                # abre http://localhost:3000 → admin / admin123
```
