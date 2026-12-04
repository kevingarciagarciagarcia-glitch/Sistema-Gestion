# Módulo Producción · Diagrama C4

Arquitectura propuesta para generar órdenes de producción a partir de las órdenes de pedido de Ventas.

El flujo de trabajo paso a paso, el detalle de la Orden de Extrusión y el modelo de datos están en [flujo-produccion.drawio](flujo-produccion.drawio). Se abre con draw.io o con la extensión "Draw.io Integration" de VS Code.

## Resumen del proceso

1. Ventas registra la orden de pedido con sus ítems.
2. El Jefe de Producción abre la orden y elige qué ítems se van a producir.
3. Por cada ítem marca sus procesos: Extrusión, Impresión, Sellado, Troquelado o Sliter. Los procesos que no marca quedan bloqueados para ese ítem.
4. El sistema crea una orden de producción por cada proceso marcado y precarga los datos de la orden de pedido: N° de orden, ítem, fecha de pedido, cliente, fecha máx. de entrega, producto y total de kg.
5. El Jefe de Producción llena los datos técnicos. En Extrusión eso incluye la receta de material:
   - kg por material = kg a fabricar × % de uso ÷ 100
   - la suma de los % debe ser 100 %. Si no lo es, el sistema avisa cuánto falta o sobra y no deja guardar.

## Nivel 1 · Contexto

Quién usa el sistema y para qué.

```mermaid
C4Context
  title Nivel 1 - Contexto: Sistema de Gestión con módulo Producción

  Person(vendedor, "Vendedor / Ventas", "Registra las órdenes de pedido de los clientes")
  Person(jefe, "Jefe de Producción", "Elige ítems y procesos, y llena los datos técnicos de las órdenes de producción")
  Person(admin, "Administrador", "Asigna permisos de las ventanas de Producción a los perfiles")

  System(sg, "Sistema de Gestión", "Inventario, Ventas, Logística, Personas, Administración y el nuevo módulo Producción")

  Rel(vendedor, sg, "Crea órdenes de pedido")
  Rel(jefe, sg, "Crea y completa órdenes de producción")
  Rel(admin, sg, "Configura perfiles y permisos")
```

## Nivel 2 · Contenedores

Las piezas técnicas del sistema. Producción usa los mismos contenedores que ya existen y no agrega ninguno nuevo.

```mermaid
C4Container
  title Nivel 2 - Contenedores

  Person(vendedor, "Vendedor / Ventas")
  Person(jefe, "Jefe de Producción")

  System_Boundary(sg, "Sistema de Gestión") {
    Container(web, "Páginas web", "HTML + EJS + JavaScript", "Formularios de orden de pedido y de órdenes de producción; cálculo de kg y aviso del 100 % en el navegador")
    Container(app, "Aplicación web", "Node.js + Express", "Rutas, permisos, validaciones y reglas de negocio")
    ContainerDb(db, "Base de datos", "PostgreSQL", "Órdenes de pedido, órdenes de producción, recetas, usuarios y log de actividades")
  }

  Rel(vendedor, web, "Usa", "HTTPS")
  Rel(jefe, web, "Usa", "HTTPS")
  Rel(web, app, "Envía formularios y pide páginas", "HTTP")
  Rel(app, db, "Lee y escribe", "SQL (pg)")
```

## Nivel 3 · Componentes de la aplicación

Qué partes de la aplicación Express participan. Las marcadas como **nuevo** se deben crear.

```mermaid
C4Component
  title Nivel 3 - Componentes de la aplicación Express

  Person(jefe, "Jefe de Producción")
  ContainerDb(db, "PostgreSQL", "Base de datos")

  Container_Boundary(app, "Aplicación web (Express)") {
    Component(orders, "Ventas: órdenes de pedido", "routes/orders.js (existente)", "Crea y consulta sales_orders y sales_order_items")
    Component(prod, "Producción: órdenes de producción", "routes/production.js (nuevo)", "Lista órdenes de pedido, selección de ítems y procesos, bloqueo de procesos no marcados")
    Component(extr, "Producción: orden de Extrusión", "routes/production.js (nuevo)", "Formulario de datos técnicos, aditivos y receta")
    Component(recipe, "Reglas de receta", "src/production/recipe.js (nuevo)", "Calcula kg por material y valida que la suma sea 100 %")
    Component(perm, "Permisos", "permissions.js (existente)", "Nuevo módulo Producción con sus ventanas y acciones")
    Component(log, "Log de actividades", "activityLog.js (existente)", "Registra quién crea o modifica cada orden")
  }

  Rel(jefe, prod, "Elige ítems y procesos")
  Rel(jefe, extr, "Llena datos técnicos y receta")
  Rel(prod, orders, "Lee la orden de pedido y sus ítems")
  Rel(extr, recipe, "Valida y calcula la receta")
  Rel(prod, perm, "Verifica permisos")
  Rel(extr, log, "Registra cambios")
  Rel(prod, db, "production_orders")
  Rel(extr, db, "extrusion_orders, extrusion_recipe_lines")
```

## Modelo de datos propuesto

| Tabla | Tipo | Contenido |
|---|---|---|
| `sales_orders` | Existente | Cabecera de la orden de pedido |
| `sales_order_items` | Existente | Ítems del pedido, incluye `total_kg` |
| `production_orders` | Nueva | Una fila por ítem y proceso marcado: `process` (extrusion, impresion, sellado, troquelado, sliter), `status`. Única por (ítem, proceso). |
| `extrusion_orders` | Nueva | Datos técnicos de Extrusión, 1 a 1 con `production_orders` |
| `extrusion_recipe_lines` | Nueva | Una fila por material: `%`, `kg`, marca y código |

La regla del 100 % se valida en el navegador, para avisar mientras se escribe, y también en el servidor, para que nunca se guarde una receta incompleta.

## Puntos por definir

1. **Datos técnicos de Impresión, Sellado, Troquelado y Sliter.** Solo está definida Extrusión.
2. **Bloqueo de procesos.** Falta definir si un ítem puede agregar un proceso después, por ejemplo con un permiso especial, o si queda fijo para siempre.
3. **Orden de los procesos.** Falta definir si siguen siempre la secuencia Extrusión → Impresión → Sellado / Troquelado / Sliter, o si cada orden es independiente.
4. **Kg a fabricar.** Se propone que tome por defecto el total de kg del pedido y se pueda modificar, por ejemplo para cubrir merma.
5. **Numeración de la Orden de Extrusión.** Falta definir si es automática y consecutiva o la escribe el Jefe de Producción.
6. **Producción parcial.** Falta definir si un mismo ítem puede tener varias órdenes de Extrusión, por ejemplo por lotes.
