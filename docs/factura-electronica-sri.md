# Ventas › Factura electrónica (SRI Ecuador)

Especificación para implementar el submenú **Factura electrónica** dentro del módulo **Ventas** (`/pedidos`) cumpliendo los requisitos del Servicio de Rentas Internas (SRI) para el **esquema offline** de comprobantes electrónicos.

> Estado: especificación (no hay código todavía). Revisada contra la normativa publicada por el SRI hasta diciembre de 2026. Antes de pasar a producción, vuelve a comprobar la versión de la ficha técnica en la página oficial (sección [Fuentes](#16-fuentes-oficiales)).

---

## Índice

1. [Resumen](#1-resumen)
2. [Marco normativo vigente](#2-marco-normativo-vigente)
3. [Cómo encaja con el sistema actual](#3-cómo-encaja-con-el-sistema-actual)
4. [Flujo de emisión offline](#4-flujo-de-emisión-offline)
5. [Modelo de datos](#5-modelo-de-datos)
6. [Clave de acceso (49 dígitos, módulo 11)](#6-clave-de-acceso-49-dígitos-módulo-11)
7. [XML de la factura](#7-xml-de-la-factura)
8. [Firma electrónica XAdES-BES](#8-firma-electrónica-xades-bes)
9. [Web services del SRI](#9-web-services-del-sri)
10. [Estados del comprobante](#10-estados-del-comprobante)
11. [RIDE (PDF)](#11-ride-pdf)
12. [Envío al cliente por correo](#12-envío-al-cliente-por-correo)
13. [Contingencias, anulación y notas de crédito](#13-contingencias-anulación-y-notas-de-crédito)
14. [Almacenamiento y seguridad](#14-almacenamiento-y-seguridad)
15. [Pantallas, rutas, permisos y plan de trabajo](#15-pantallas-rutas-permisos-y-plan-de-trabajo)
16. [Fuentes oficiales](#16-fuentes-oficiales)

---

## 1. Resumen

| Tema | Decisión |
|---|---|
| Esquema | **Offline** (el único vigente para emisores propios). Tipo de emisión `1` (normal). |
| Documento | Factura, `codDoc = 01`. Formato XML **versión 1.1.0** (admite hasta 6 decimales en cantidad y precio unitario). |
| Clave de acceso | 49 dígitos, último dígito por **módulo 11**. Se genera en el sistema antes de firmar. |
| Firma | **XAdES-BES** v1.3.2, *enveloped*, RSA-SHA1, certificado PKCS#12 (`.p12`) de una entidad acreditada. |
| Envío | SOAP: `RecepcionComprobantesOffline` → `AutorizacionComprobantesOffline`. Ambiente de **pruebas** (`celcer`) y **producción** (`cel`). |
| Transmisión | **Inmediata** al generar el comprobante (desde el 1 de enero de 2026 ya no existe el plazo de 4 días hábiles). |
| Entrega al cliente | Correo con el **XML autorizado** + **RIDE** en PDF; además, informar cualquier cambio de estado. |
| Integraciones internas | Orden de pedido / despacho → factura; asiento automático con `postFromSource('factura', …)`; log de actividades; Config. Empresa. |

## 2. Marco normativo vigente

| Norma | Qué exige al sistema |
|---|---|
| **Resolución NAC-DGERCGC18-00000233** (base del esquema offline) | Emisión electrónica, entrega al receptor, RIDE con validez tributaria, transmisión al SRI. |
| **Resolución NAC-DGERCGC24-00000035** | Reformó el art. 7 de la 233 (transmisión «en el momento mismo» o hasta 4 días hábiles) y permitió, mientras dure la emergencia eléctrica, emitir **preimpresos hasta el 5 %** del total de comprobantes del ejercicio anterior, solo en los casos del art. 8 de la 233. |
| **Resolución NAC-DGERCGC25-00000014** (vigente desde el 1 de agosto de 2025) | Reglas de **anulación**; prohíbe anular facturas a **consumidor final**; obliga al emisor a **informar al receptor cualquier cambio de estado** del comprobante; **elimina** la frase «o hasta dentro de un máximo de cuatro días hábiles» del art. 7 de la 233. |
| **Resolución NAC-DGERCGC25-00000017** | Reforma la 014: anulación en línea hasta el **día 7** del mes siguiente; las notas de crédito solo en los casos del Reglamento de Comprobantes de Venta; la eliminación del plazo de 4 días rige desde el **1 de enero de 2026**. |
| **Ficha Técnica de Comprobantes Electrónicos Esquema Offline v2.34** (julio 2026) | Formato XML, clave de acceso, firma, web services, catálogos (tablas) y códigos de error. |

Consecuencia práctica para el diseño: **la factura se transmite al SRI en el mismo acto de emitirla**. Una cola de reintentos solo cubre fallas técnicas momentáneas, no se puede usar para acumular facturas y enviarlas después.

## 3. Cómo encaja con el sistema actual

Lo que ya existe y se reutiliza:

| Pieza actual | Uso en factura electrónica |
|---|---|
| `src/permissions.js` → módulo `pedidos` (etiqueta **Ventas**) con ventanas `proformas`, `proformas_pasar_pedido`, `ordenes`, `vendedores` | Se agregan ventanas nuevas (ver §15). |
| `src/views/partials/orders-header.ejs` (menú lateral de Ventas) | Se agrega el enlace **Factura electrónica**. |
| `company_settings` (`src/routes/admin-company.js`): `ruc` (13 dígitos validado), `business_name`, `trade_name`, `establishments` (`001,002`), `keeps_accounting`, `special_taxpayer`, `rimpe`, `withholding_agent`, `address`, `iva_rate`, `decimals`, logo y colores PDF | Fuente de `infoTributaria` y de las banderas `obligadoContabilidad`, `contribuyenteEspecial`, `contribuyenteRimpe`, `agenteRetencion`. Faltan campos (ver §5.1). |
| `people` + `person_roles` (rol `cliente`): `type` (`natural`, `juridico`, `sin_ruc`, `extranjero`), `ruc`, `cedula`, `passport`, `name`, `address`, `email`, `payment_days` | Datos del comprador y `tipoIdentificacionComprador` (§7.3). |
| `sales_orders` / `sales_order_items` (`quantity`, `unit_price`, `discount_pct`, `line_total`) | Origen de los ítems de la factura. **No guardan IVA**: la factura calcula sus impuestos con la tarifa de Config. Empresa o del producto. |
| `proformas` (`computeTotals`, `taxBreakdown` en `src/proformas.js`) | Reutilizar el cálculo de subtotal, descuento, base imponible e IVA, pero en **centavos enteros** como en `journalRules.js`. |
| `order_dispatches` (Logística) | Opción de facturar **por despacho** (lo entregado) en vez de por orden completa. |
| `src/accounting/journalStore.js`: `postFromSource` / `reverseFromSource`; `SOURCE_TYPES` ya incluye `'factura'` y `sourceLinks` tiene un marcador `Factura #id` sin URL | Asiento automático al **autorizar** y reverso al **anular**. Completar la URL a `/pedidos/facturas/:id`. |
| `src/mailer.js` (`sendMail` con `attachments`, variables `SMTP_*`) | Envío del XML y RIDE. |
| `pdfkit`, `src/proformaPdf.js`, `src/pdfTheme.js` (`documentLogo`, `documentTheme`) | Base visual del RIDE. |
| `src/production/records.js`: `code128Symbols`/`code128Svg` (Code 128 **B**) | Código de barras de la clave de acceso. Conviene agregar Code 128 **C** (pares de dígitos) para que 49 dígitos quepan en el ancho de una hoja. |
| `src/activityLog.js` (`logActivity`) | Registrar emisión, reenvío, anulación y descarga. |

Lo que **no** existe y hay que construir: catálogo de puntos de emisión y secuenciales, almacenamiento del certificado, generador de XML, firmador XAdES, cliente SOAP, cola de reintentos, RIDE y la pantalla de facturas.

## 4. Flujo de emisión offline

```
Orden de pedido / despacho
        │  «Facturar»
        ▼
[1] Borrador  ── edita ítems, forma de pago, info adicional
        │  «Emitir»   (una transacción)
        ▼
[2] Reserva secuencial (estab-ptoEmi) + genera clave de acceso
[3] Genera XML (v1.1.0) y valida contra el XSD
[4] Firma XAdES-BES con el .p12  → estado FIRMADA
        │  (inmediato, fuera de la transacción)
        ▼
[5] RecepcionComprobantesOffline.validarComprobante(xml)
        ├─ DEVUELTA  → estado DEVUELTA (corregir y volver a firmar con la MISMA clave si el error lo permite)
        └─ RECIBIDA
              ▼
[6] AutorizacionComprobantesOffline.autorizacionComprobante(claveAcceso)
        ├─ AUTORIZADO     → guarda XML autorizado, número y fecha de autorización
        ├─ NO AUTORIZADO  → guarda mensajes; corregir y emitir de nuevo
        └─ EN PROCESO / sin respuesta → reintento programado
              ▼
[7] Asiento contable (postFromSource 'factura')
[8] RIDE PDF + correo al cliente (XML + RIDE)
```

Reglas clave:

- **Una clave de acceso = un comprobante.** Si el SRI responde error 43 (*clave de acceso registrada*) o 45 (*secuencial registrado*), se consulta la autorización de esa clave antes de generar otra; nunca se reutiliza un secuencial para otro documento.
- El secuencial se reserva con `SELECT … FOR UPDATE` sobre el punto de emisión dentro de la transacción del paso 2, para que dos usuarios no tomen el mismo número.
- Los pasos 5 y 6 se hacen **fuera** de la transacción de base de datos (son llamadas de red), pero **inmediatamente** después; la pantalla espera la respuesta (con un límite de unos 20 s) y, si no llega, deja la factura en cola y lo informa.
- La recepción puede tardar en procesar: entre el paso 5 y el 6 se espera ~2–3 s y se reintenta la autorización con espera creciente (3 s, 10 s, 30 s, 2 min, 10 min…).

## 5. Modelo de datos

Siguiendo el estilo de `src/db/index.js` (`CREATE TABLE IF NOT EXISTS`, fechas como `TEXT` en hora de Guayaquil). Los importes se guardan como `NUMERIC(14,2)` (o centavos enteros) y cantidades/precios unitarios como `NUMERIC(18,6)`; **no usar `DOUBLE PRECISION` para valores que van al XML**, para evitar diferencias de redondeo que el SRI rechaza.

### 5.1 Configuración (ampliar `company_settings` o tabla nueva `einvoice_settings`)

```sql
ALTER TABLE company_settings ADD COLUMN IF NOT EXISTS sri_environment SMALLINT NOT NULL DEFAULT 1 CHECK (sri_environment IN (1, 2)); -- 1 pruebas, 2 producción
ALTER TABLE company_settings ADD COLUMN IF NOT EXISTS special_taxpayer_number TEXT;     -- N.º de resolución de contribuyente especial
ALTER TABLE company_settings ADD COLUMN IF NOT EXISTS withholding_agent_number TEXT;    -- N.º de resolución de agente de retención
ALTER TABLE company_settings ADD COLUMN IF NOT EXISTS rimpe_type TEXT CHECK (rimpe_type IN ('emprendedor', 'negocio_popular'));
ALTER TABLE company_settings ADD COLUMN IF NOT EXISTS einvoice_email_bcc TEXT;           -- copia de cada envío

CREATE TABLE IF NOT EXISTS sri_certificates (
  id SERIAL PRIMARY KEY,
  p12_encrypted BYTEA NOT NULL,           -- archivo .p12 cifrado con AES-256-GCM (clave en EINVOICE_KEY)
  password_encrypted BYTEA NOT NULL,      -- contraseña del .p12, cifrada igual
  subject TEXT, issuer TEXT, serial TEXT,
  valid_from TEXT, valid_to TEXT,         -- para avisar 30 días antes del vencimiento
  active BOOLEAN NOT NULL DEFAULT false,
  uploaded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  uploaded_at TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'America/Guayaquil', 'YYYY-MM-DD HH24:MI:SS')
);

-- Establecimiento (001) + punto de emisión (001) = serie de 6 dígitos, con su propio secuencial.
CREATE TABLE IF NOT EXISTS emission_points (
  id SERIAL PRIMARY KEY,
  establishment CHAR(3) NOT NULL CHECK (establishment ~ '^\d{3}$'),
  point CHAR(3) NOT NULL CHECK (point ~ '^\d{3}$'),
  establishment_address TEXT NOT NULL,    -- dirEstablecimiento
  description TEXT,
  next_invoice_seq INTEGER NOT NULL DEFAULT 1 CHECK (next_invoice_seq BETWEEN 1 AND 999999999),
  next_credit_note_seq INTEGER NOT NULL DEFAULT 1,
  active BOOLEAN NOT NULL DEFAULT true,
  UNIQUE (establishment, point)
);
```

`establishments` de Config. Empresa sigue sirviendo como lista de establecimientos permitidos; `emission_points.establishment` debe estar en esa lista.

### 5.2 Factura y sus partes

```sql
CREATE TABLE IF NOT EXISTS invoices (
  id SERIAL PRIMARY KEY,
  emission_point_id INTEGER NOT NULL REFERENCES emission_points(id),
  sequential INTEGER,                       -- se asigna al emitir
  number TEXT,                              -- 001-001-000000123
  access_key CHAR(49) UNIQUE,
  environment SMALLINT NOT NULL,            -- copia del ambiente al emitir
  issue_date TEXT NOT NULL,                 -- dd/mm/aaaa en el XML
  sales_order_id INTEGER REFERENCES sales_orders(id) ON DELETE SET NULL,
  dispatch_id INTEGER REFERENCES order_dispatches(id) ON DELETE SET NULL,
  client_id INTEGER REFERENCES people(id) ON DELETE SET NULL,
  buyer_id_type CHAR(2) NOT NULL,           -- 04 RUC, 05 cédula, 06 pasaporte, 07 consumidor final, 08 exterior
  buyer_id TEXT NOT NULL,
  buyer_name TEXT NOT NULL,
  buyer_address TEXT,
  buyer_email TEXT,
  buyer_phone TEXT,
  remission_guide TEXT,                     -- guiaRemision opcional (001-001-000000001)
  subtotal_without_taxes NUMERIC(14,2) NOT NULL DEFAULT 0,  -- totalSinImpuestos
  total_discount NUMERIC(14,2) NOT NULL DEFAULT 0,
  tip NUMERIC(14,2) NOT NULL DEFAULT 0,                     -- propina
  total NUMERIC(14,2) NOT NULL DEFAULT 0,                   -- importeTotal
  currency TEXT NOT NULL DEFAULT 'DOLAR',
  status TEXT NOT NULL DEFAULT 'borrador' CHECK (status IN
    ('borrador','firmada','recibida','devuelta','en_proceso','autorizada','no_autorizada','anulada')),
  authorization_number TEXT,                -- en offline es igual a la clave de acceso
  authorization_date TEXT,
  signed_xml TEXT,
  authorized_xml TEXT,                      -- <autorizacion> completo devuelto por el SRI
  next_retry_at TEXT,
  retry_count INTEGER NOT NULL DEFAULT 0,
  emailed_at TEXT,
  voided_at TEXT, void_reason TEXT,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'America/Guayaquil', 'YYYY-MM-DD HH24:MI:SS'),
  UNIQUE (emission_point_id, sequential)
);

CREATE TABLE IF NOT EXISTS invoice_items (
  id SERIAL PRIMARY KEY,
  invoice_id INTEGER NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  line_number INTEGER NOT NULL,
  sales_order_item_id INTEGER REFERENCES sales_order_items(id) ON DELETE SET NULL,
  product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
  main_code TEXT NOT NULL,                  -- codigoPrincipal (SKU o product_code; máx. 25)
  aux_code TEXT,                            -- codigoAuxiliar
  description TEXT NOT NULL,                -- máx. 300
  quantity NUMERIC(18,6) NOT NULL,
  unit_price NUMERIC(18,6) NOT NULL,
  discount NUMERIC(14,2) NOT NULL DEFAULT 0,
  subtotal NUMERIC(14,2) NOT NULL,          -- precioTotalSinImpuesto = cantidad × precio − descuento
  details JSONB                             -- detallesAdicionales (color, medidas A×L×E, etc.; máx. 3)
);

CREATE TABLE IF NOT EXISTS invoice_item_taxes (
  id SERIAL PRIMARY KEY,
  invoice_item_id INTEGER NOT NULL REFERENCES invoice_items(id) ON DELETE CASCADE,
  tax_code SMALLINT NOT NULL,               -- 2 IVA, 3 ICE, 5 IRBPNR
  rate_code TEXT NOT NULL,                  -- codigoPorcentaje (Tabla 17)
  rate NUMERIC(5,2) NOT NULL,               -- tarifa
  base NUMERIC(14,2) NOT NULL,              -- baseImponible
  amount NUMERIC(14,2) NOT NULL             -- valor
);

CREATE TABLE IF NOT EXISTS invoice_payments (
  id SERIAL PRIMARY KEY,
  invoice_id INTEGER NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  method CHAR(2) NOT NULL,                  -- formaPago (Tabla 24)
  amount NUMERIC(14,2) NOT NULL,
  term INTEGER, time_unit TEXT              -- plazo / unidadTiempo (ej. 30, 'dias')
);

CREATE TABLE IF NOT EXISTS invoice_additional_info (  -- infoAdicional (máx. 15 campos)
  id SERIAL PRIMARY KEY,
  invoice_id INTEGER NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  name TEXT NOT NULL,                       -- p. ej. «Email», «Teléfono», «Orden de pedido», «Vendedor»
  value TEXT NOT NULL                       -- máx. 300
);

-- Bitácora de cada intercambio con el SRI y de cada envío al cliente.
CREATE TABLE IF NOT EXISTS invoice_events (
  id SERIAL PRIMARY KEY,
  invoice_id INTEGER NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('firma','recepcion','autorizacion','correo','anulacion','error')),
  status TEXT,                              -- RECIBIDA, DEVUELTA, AUTORIZADO, NO AUTORIZADO, ...
  messages JSONB,                           -- [{identificador, mensaje, informacionAdicional, tipo}]
  request_excerpt TEXT, response TEXT,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'America/Guayaquil', 'YYYY-MM-DD HH24:MI:SS')
);
CREATE INDEX IF NOT EXISTS invoices_status_idx ON invoices (status, next_retry_at);
```

Una factura **autorizada** no se modifica ni se elimina (igual que un asiento contabilizado): solo se anula (§13).

### 5.3 Tarifa de IVA por ítem

Hoy la tarifa está solo en Config. Empresa (`iva_rate`, 15 % por defecto) y en la proforma (`iva_pct`). Para cubrir productos con 0 %, 5 %, no objeto o exento, agregar `products.iva_rate_code TEXT` (Tabla 17) con valor por defecto `'4'` (15 %). La factura copia la tarifa en `invoice_item_taxes` para que un cambio posterior no altere facturas emitidas.

## 6. Clave de acceso (49 dígitos, módulo 11)

Estructura (Ficha técnica, Tabla 1):

| Posición | Long. | Campo | Ejemplo |
|---|---|---|---|
| 1–8 | 8 | Fecha de emisión `ddmmaaaa` | `16122026` |
| 9–10 | 2 | Tipo de comprobante (Tabla 3) | `01` factura |
| 11–23 | 13 | RUC del emisor | `1790012345001` |
| 24 | 1 | Ambiente (Tabla 4) | `1` pruebas / `2` producción |
| 25–30 | 6 | Serie = establecimiento + punto de emisión | `001001` |
| 31–39 | 9 | Secuencial | `000000123` |
| 40–47 | 8 | Código numérico (elegido por el emisor) | `12345678` |
| 48 | 1 | Tipo de emisión (Tabla 2) | `1` normal |
| 49 | 1 | Dígito verificador (módulo 11) | |

**Módulo 11** sobre los 48 primeros dígitos: se multiplican de **derecha a izquierda** por los factores 2, 3, 4, 5, 6, 7, 2, 3, … ; se suma; `dígito = 11 − (suma mod 11)`; si el resultado es **11 → 0** y si es **10 → 1**.

Implementación propuesta (`src/einvoice/accessKey.js`, sin acceso a la base, con prueba en `test/access-key.test.js`):

```js
export function mod11(digits) {
  let factor = 2;
  let sum = 0;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    sum += Number(digits[i]) * factor;
    factor = factor === 7 ? 2 : factor + 1;
  }
  const check = 11 - (sum % 11);
  return check === 11 ? 0 : check === 10 ? 1 : check;
}

// date: 'YYYY-MM-DD' (hora de Ecuador). numericCode: 8 dígitos aleatorios (crypto.randomInt).
export function buildAccessKey({ date, docType, ruc, environment, establishment, point, sequential, numericCode, emissionType = '1' }) {
  const [y, m, d] = date.split('-');
  const base = `${d}${m}${y}${docType}${ruc}${environment}${establishment}${point}`
    + `${String(sequential).padStart(9, '0')}${String(numericCode).padStart(8, '0')}${emissionType}`;
  if (!/^\d{48}$/.test(base)) throw new Error('Clave de acceso: datos incompletos o no numéricos.');
  return base + mod11(base);
}
```

El código numérico se genera con `crypto.randomInt(0, 1e8)` y se guarda con la factura (nunca se recalcula). La fecha de la clave debe coincidir con `fechaEmision` del XML.

## 7. XML de la factura

### 7.1 Estructura (versión 1.1.0)

```xml
<?xml version="1.0" encoding="UTF-8"?>
<factura id="comprobante" version="1.1.0">
  <infoTributaria>
    <ambiente>1</ambiente>
    <tipoEmision>1</tipoEmision>
    <razonSocial>EMPRESA S.A.</razonSocial>
    <nombreComercial>EMPRESA</nombreComercial>           <!-- opcional -->
    <ruc>1790012345001</ruc>
    <claveAcceso>1612202601179001234500110010010000001231234567811</claveAcceso>
    <codDoc>01</codDoc>
    <estab>001</estab>
    <ptoEmi>001</ptoEmi>
    <secuencial>000000123</secuencial>
    <dirMatriz>Av. Principal 123, Guayaquil</dirMatriz>
    <!-- Solo si aplica (ver §7.4): <agenteRetencion>1</agenteRetencion> -->
    <!-- Solo si aplica: <contribuyenteRimpe>CONTRIBUYENTE RÉGIMEN RIMPE</contribuyenteRimpe> -->
  </infoTributaria>
  <infoFactura>
    <fechaEmision>16/12/2026</fechaEmision>
    <dirEstablecimiento>Av. Principal 123, Guayaquil</dirEstablecimiento>
    <contribuyenteEspecial>5368</contribuyenteEspecial>  <!-- solo si aplica -->
    <obligadoContabilidad>SI</obligadoContabilidad>
    <tipoIdentificacionComprador>04</tipoIdentificacionComprador>
    <guiaRemision>001-001-000000001</guiaRemision>        <!-- opcional -->
    <razonSocialComprador>CLIENTE CIA. LTDA.</razonSocialComprador>
    <identificacionComprador>0991234567001</identificacionComprador>
    <direccionComprador>Calle 1, Quito</direccionComprador>
    <totalSinImpuestos>100.00</totalSinImpuestos>
    <totalDescuento>0.00</totalDescuento>
    <totalConImpuestos>
      <totalImpuesto>
        <codigo>2</codigo>
        <codigoPorcentaje>4</codigoPorcentaje>
        <baseImponible>100.00</baseImponible>
        <tarifa>15.00</tarifa>
        <valor>15.00</valor>
      </totalImpuesto>
    </totalConImpuestos>
    <propina>0.00</propina>
    <importeTotal>115.00</importeTotal>
    <moneda>DOLAR</moneda>
    <pagos>
      <pago>
        <formaPago>20</formaPago>
        <total>115.00</total>
        <plazo>30</plazo>
        <unidadTiempo>dias</unidadTiempo>
      </pago>
    </pagos>
  </infoFactura>
  <detalles>
    <detalle>
      <codigoPrincipal>FUN-00012</codigoPrincipal>
      <descripcion>Funda Negra 20x30x1.5</descripcion>
      <cantidad>10.000000</cantidad>
      <precioUnitario>10.000000</precioUnitario>
      <descuento>0.00</descuento>
      <precioTotalSinImpuesto>100.00</precioTotalSinImpuesto>
      <detallesAdicionales>
        <detAdicional nombre="Color" valor="Negro"/>
      </detallesAdicionales>
      <impuestos>
        <impuesto>
          <codigo>2</codigo>
          <codigoPorcentaje>4</codigoPorcentaje>
          <tarifa>15.00</tarifa>
          <baseImponible>100.00</baseImponible>
          <valor>15.00</valor>
        </impuesto>
      </impuestos>
    </detalle>
  </detalles>
  <infoAdicional>
    <campoAdicional nombre="Email">cliente@correo.com</campoAdicional>
    <campoAdicional nombre="Orden de pedido">OP-145</campoAdicional>
  </infoAdicional>
</factura>
```

Reglas de construcción:

- El atributo `id="comprobante"` es obligatorio: la firma lo referencia (§8).
- Montos con **2 decimales** y punto decimal; cantidad y precio unitario hasta **6 decimales** (v1.1.0). Las fechas en `dd/mm/aaaa`.
- Escapar `& < > " '` y quitar saltos de línea en textos libres. Mantener el orden de las etiquetas del XSD.
- `totalConImpuestos` agrupa por `codigo` + `codigoPorcentaje`; la suma de los `valor` de los ítems debe cuadrar con el total al centavo. Calcular el IVA por grupo de tarifa sobre la suma de bases, y verificar contra la suma por línea (diferencias de 1 centavo provocan rechazo).
- `importeTotal = totalSinImpuestos + Σ impuestos + propina` (con `totalSinImpuestos` ya neto de descuentos).
- La suma de `pagos/pago/total` debe ser igual a `importeTotal`.
- Validar el XML contra el **XSD oficial** (archivo *XML y XSD Factura*) en las pruebas automáticas.

### 7.2 Catálogos (Ficha técnica v2.34)

**Tipo de comprobante (Tabla 3):** `01` factura · `03` liquidación de compra · `04` nota de crédito · `05` nota de débito · `06` guía de remisión · `07` comprobante de retención.

**Impuestos (Tabla 16):** `2` IVA · `3` ICE · `5` IRBPNR.

**Tarifas de IVA, `codigoPorcentaje` (Tabla 17):**

| Código | Tarifa |
|---|---|
| `0` | 0 % |
| `2` | 12 % (histórica) |
| `3` | 14 % (histórica) |
| `4` | **15 %** (general vigente) |
| `5` | 5 % |
| `6` | No objeto de impuesto |
| `7` | Exento de IVA |
| `8` | IVA diferenciado |
| `10` | 13 % |

El sistema debe mapear `company_settings.iva_rate` (número) al código; si la tarifa configurada no tiene código, bloquear la emisión con un mensaje claro.

**Formas de pago (Tabla 24)** — confirmar contra la tabla de la ficha vigente antes de sembrar el catálogo:

| Código | Forma de pago |
|---|---|
| `01` | Sin utilización del sistema financiero (efectivo) |
| `15` | Compensación de deudas |
| `16` | Tarjeta de débito |
| `17` | Dinero electrónico |
| `18` | Tarjeta prepago |
| `19` | Tarjeta de crédito |
| `20` | Otros con utilización del sistema financiero (transferencia, cheque) |
| `21` | Endoso de títulos |

Por defecto: `20` con `plazo = people.payment_days` cuando el cliente tiene crédito, `01` en contado.

### 7.3 Identificación del comprador (Tabla 6)

| `people.type` | Código | Identificación |
|---|---|---|
| `juridico` (o natural con RUC) | `04` RUC | `ruc` (13 dígitos) |
| `natural` | `05` Cédula | `cedula` (10 dígitos) |
| `extranjero` | `06` Pasaporte (o `08` identificación del exterior) | `passport` |
| `sin_ruc` / venta de mostrador | `07` Consumidor final | `9999999999999` |

- **Consumidor final:** según la ficha, si el valor de la factura supera **USD 50** se deben registrar obligatoriamente los datos del adquirente. Además, desde 2025 una factura a consumidor final **no se puede anular ni corregir con nota de crédito**, así que el sistema debe pedir confirmación explícita antes de emitirla.
- Validar cédula (módulo 10) y RUC (dígito verificador según tipo: persona natural, sociedad privada, pública) antes de emitir. El SRI devuelve advertencias 59/62 si la identificación no existe o es incorrecta.

### 7.4 Banderas del emisor

| Config. Empresa | Etiqueta XML | Valor |
|---|---|---|
| `keeps_accounting` | `infoFactura/obligadoContabilidad` | `SI` / `NO` |
| `special_taxpayer` + `special_taxpayer_number` | `infoFactura/contribuyenteEspecial` | N.º de resolución (3–13 caracteres) |
| `withholding_agent` + `withholding_agent_number` | `infoTributaria/agenteRetencion` | N.º de resolución |
| `rimpe` + `rimpe_type` | `infoTributaria/contribuyenteRimpe` | `CONTRIBUYENTE RÉGIMEN RIMPE` o `CONTRIBUYENTE NEGOCIO POPULAR - RÉGIMEN RIMPE` |

Las etiquetas `agenteRetencion` y `contribuyenteRimpe` se añadieron en versiones recientes de la ficha y del XSD: verificar su nombre exacto, posición y valores en el anexo de la ficha v2.34 antes de implementarlas.

## 8. Firma electrónica XAdES-BES

Requisitos (Ficha técnica, Tabla 7):

| Parámetro | Valor |
|---|---|
| Estándar | XAdES-BES, esquema 1.3.2 |
| Tipo | *Enveloped* (la firma va dentro de `<factura>`, como último hijo) |
| Algoritmo | RSA-SHA1, clave de 2048 bits |
| Codificación | UTF-8 |
| Certificado | Archivo PKCS#12 (`.p12`) emitido por una entidad de certificación acreditada en Ecuador (Banco Central, Security Data, ANF, etc.) a nombre del representante legal o de la empresa |

Estructura que el SRI valida:

- `ds:Signature` con tres referencias en `ds:SignedInfo`:
  1. `#SignedProperties…` (tipo `http://uri.etsi.org/01903#SignedProperties`),
  2. `#Certificate…` (el `ds:KeyInfo`),
  3. `#comprobante` con transformación `enveloped-signature`.
- `ds:KeyInfo` con `X509Data/X509Certificate` y `KeyValue/RSAKeyValue` (módulo y exponente).
- `ds:Object/etsi:QualifyingProperties/etsi:SignedProperties` con `SigningTime`, `SigningCertificate` (digest SHA1 del certificado, emisor y serial) y `SignedDataObjectProperties/DataObjectFormat` (`text/xml`).
- Canonicalización C14N (`http://www.w3.org/TR/2001/REC-xml-c14n-20010315`).

Implementación en Node.js (`src/einvoice/signer.js`):

- Leer el `.p12` con **`node-forge`** (`forge.pkcs12.pkcs12FromAsn1`), tomar la clave privada y el certificado **de firma** (algunos `.p12` del Banco Central traen varios certificados: elegir el que tiene `keyUsage.digitalSignature` y no está vencido).
- Construir y canonicalizar los nodos con `xml-crypto` / `@xmldom/xmldom`, o usar una librería ya probada contra el SRI (por ejemplo `ec-sri-invoice-signer` u `open-factura`); en ambos casos **fijar la versión** y cubrirla con una prueba que valide un XML firmado contra el ambiente de pruebas.
- El firmador es una función pura `signInvoiceXml(xml, { p12Buffer, password })` → XML firmado, sin acceso a la base, para poder probarla con un certificado de prueba.
- Al subir el certificado, verificar contraseña, vigencia y que el RUC del certificado coincida con el de la empresa; avisar en el inicio 30 días antes de que caduque.

## 9. Web services del SRI

| Ambiente | Servicio | WSDL |
|---|---|---|
| Pruebas | Recepción | `https://celcer.sri.gob.ec/comprobantes-electronicos-ws/RecepcionComprobantesOffline?wsdl` |
| Pruebas | Autorización | `https://celcer.sri.gob.ec/comprobantes-electronicos-ws/AutorizacionComprobantesOffline?wsdl` |
| Producción | Recepción | `https://cel.sri.gob.ec/comprobantes-electronicos-ws/RecepcionComprobantesOffline?wsdl` |
| Producción | Autorización | `https://cel.sri.gob.ec/comprobantes-electronicos-ws/AutorizacionComprobantesOffline?wsdl` |

Operaciones (SOAP 1.1, `src/einvoice/sriClient.js`, con `fetch` nativo y el sobre armado a mano para no sumar dependencias):

- **`validarComprobante(xml)`**: el XML firmado en **Base64**. Respuesta `RespuestaRecepcionComprobante` con `estado` = `RECIBIDA` o `DEVUELTA` y, si es devuelta, `comprobantes/comprobante/mensajes/mensaje` (`identificador`, `mensaje`, `informacionAdicional`, `tipo`).
- **`autorizacionComprobante(claveAccesoComprobante)`**: respuesta con `numeroComprobantes` y `autorizaciones/autorizacion` (`estado` = `AUTORIZADO` | `NO AUTORIZADO` | `EN PROCESO`, `numeroAutorizacion`, `fechaAutorizacion`, `ambiente`, `comprobante` (el XML como CDATA) y `mensajes`).

Errores frecuentes (Tabla 11) y qué hace el sistema:

| Código | Significado | Acción |
|---|---|---|
| 2 | RUC del emisor no activo | Bloquear; revisar RUC en Config. Empresa. |
| 10 | Establecimiento clausurado | Bloquear el punto de emisión. |
| 35 | Documento inválido (estructura / XSD) | Corregir el generador; estado DEVUELTA. |
| 39 | Firma inválida | Revisar certificado y firmador. |
| 43 | Clave de acceso registrada | **Consultar autorización** de esa clave (probablemente ya fue recibida). |
| 45 | Secuencial registrado | Consultar; si pertenece a otra factura, ajustar `next_invoice_seq`. |
| 46 | RUC no existe | Bloquear. |
| 58 | Error en la estructura de la clave de acceso | Error de programación: revisar §6. |
| 70 | Clave de acceso en procesamiento | Reintentar autorización más tarde. |
| 59 / 62 | Identificación del comprador no existe / incorrecta | Advertencia: se autoriza igual; mostrarla. |
| 60 | Ambiente de pruebas | Advertencia informativa. |

Tiempo de espera de 20 s por llamada, sin reintentos automáticos en recepción si la respuesta fue DEVUELTA (es un error de datos). Usar `undici` / `fetch` con el proxy del servidor si lo hubiera.

## 10. Estados del comprobante

```
borrador ──Emitir──▶ firmada ──recepción──▶ recibida ──autorización──▶ autorizada ──▶ (anulada)
                         │                     │                          
                         │                     ├──▶ en_proceso ──reintento──▶ autorizada / no_autorizada
                         │                     └──▶ no_autorizada ──corregir──▶ nueva factura
                         ├──▶ devuelta ──corregir y volver a firmar──▶ firmada
                         └── sin conexión ──cola──▶ firmada (reintento)
```

| Estado interno | Estado SRI | ¿Editable? | ¿Tiene validez? |
|---|---|---|---|
| `borrador` | — | Sí (o eliminar) | No |
| `firmada` | — (pendiente de envío) | No | No |
| `recibida` | RECIBIDA | No | No, falta autorización |
| `devuelta` | DEVUELTA | Sí, se corrige y se reenvía con la misma clave si el error no es de clave/secuencial | No |
| `en_proceso` | EN PROCESO / PPR | No | No |
| `no_autorizada` | NO AUTORIZADO | No; se emite otra con nuevo secuencial | No |
| `autorizada` | AUTORIZADO | No | **Sí** |
| `anulada` | ANULADO (en línea en SRI en Línea) | No | No |

Un **proceso de reintentos** (`src/einvoice/worker.js`, iniciado con `setInterval` al arrancar el servidor) toma cada minuto las facturas en `firmada`, `recibida` o `en_proceso` con `next_retry_at <= now()`, usando `SELECT … FOR UPDATE SKIP LOCKED`, y avanza su estado. Si una factura sigue sin autorizar tras 1 hora, se muestra una alerta en la pantalla de facturas y en el inicio de Ventas.

Cada cambio de estado se registra en `invoice_events` y en `logActivity`, y **se notifica al cliente** cuando afecta un comprobante que ya recibió (Res. NAC-DGERCGC25-00000014).

## 11. RIDE (PDF)

El RIDE (Representación Impresa del Documento Electrónico) tiene validez tributaria (Res. 233). Se genera con `pdfkit` en `src/einvoice/ridePdf.js`, reutilizando `documentLogo` y `documentTheme` de `src/pdfTheme.js` para que coincida con la proforma.

Contenido mínimo (seguir el formato del Anexo de la ficha):

- **Emisor:** logo, razón social, nombre comercial, RUC, dirección matriz y del establecimiento, contribuyente especial N.º, obligado a llevar contabilidad SI/NO, leyendas de agente de retención y RIMPE si aplican.
- **Documento:** «FACTURA», N.º `001-001-000000123`, número de autorización, fecha y hora de autorización, ambiente (PRUEBAS / PRODUCCIÓN), emisión NORMAL, **clave de acceso** en texto y en **código de barras** (Code 128).
- **Comprador:** razón social, identificación, fecha de emisión, dirección, guía de remisión si existe.
- **Detalle:** código principal, código auxiliar, cantidad, descripción, detalles adicionales, precio unitario, descuento, precio total.
- **Totales:** subtotal por cada tarifa de IVA (15 %, 5 %, 0 %, no objeto, exento), subtotal sin impuestos, descuento, ICE, IVA por tarifa, propina, **valor total**.
- **Forma de pago** con valor y plazo, e **información adicional**.
- En ambiente de pruebas, marca de agua «SIN VALOR TRIBUTARIO».

El RIDE solo se ofrece cuando la factura está **autorizada**; antes, la vista muestra un «borrador» sin número de autorización.

## 12. Envío al cliente por correo

- Al autorizar, se envía automáticamente (si `buyer_email` es válido y `mailConfigured()`):
  - **Adjuntos:** `FAC-001-001-000000123.xml` (el XML **autorizado**, es decir el `<autorizacion>` con el comprobante) y `FAC-001-001-000000123.pdf` (RIDE).
  - **Asunto:** «Factura electrónica 001-001-000000123 – {razón social}».
  - **Cuerpo:** número, fecha, total, clave de acceso y el enlace de consulta del SRI ([Validez de comprobantes](https://srienlinea.sri.gob.ec/comprobantes-electronicos-internet/publico/validezComprobantes.jsf)).
  - **Copia oculta** a `einvoice_email_bcc` si está configurado.
- Botón **Reenviar** con destinatarios editables (reutilizar `parseRecipients` e `isEmail`), con el mismo historial que `proforma_sends`.
- Opción de **enlace público** con token (como `/documentos/proforma/:token`) para descargar XML y RIDE, útil para WhatsApp.
- Si falla el correo, la factura sigue autorizada; se registra el error en `invoice_events` y se avisa al usuario. El envío no bloquea la autorización.
- Al **anular** una factura enviada, se notifica al cliente por correo.

## 13. Contingencias, anulación y notas de crédito

### 13.1 Si el SRI no responde

- En el esquema offline **no existe clave de contingencia**: el comprobante se genera y firma en el sistema; lo que falla es la transmisión.
- La norma exige transmitir en el momento de la emisión. El sistema intenta de inmediato y, si hay caída del SRI o de internet, deja la factura en `firmada`, la reintenta con la cola (§10) y registra cada intento como evidencia del intento oportuno.
- Al cliente se le puede entregar el comprobante firmado indicando que está pendiente de autorización, pero **no** se envía el correo definitivo hasta tener AUTORIZADO.
- **Preimpresos:** la Res. NAC-DGERCGC24-00000035 permite, mientras dure la emergencia del sector eléctrico y solo para los casos del art. 8 de la Res. 233, emitir comprobantes preimpresos hasta el **5 %** del total del ejercicio anterior. Esto queda **fuera del sistema** (talonario físico autorizado); a lo sumo se registra la factura física para la contabilidad.

### 13.2 Anulación

- Se anula **en línea en SRI en Línea** (no hay web service de anulación en el esquema offline). El sistema solo registra la anulación: botón «Marcar como anulada» con motivo, que pasa a `anulada`, reversa el asiento con `reverseFromSource('factura', id)`, devuelve el saldo a la orden y notifica al cliente.
- **Plazo:** hasta el **día 7 del mes siguiente** a la emisión (Res. NAC-DGERCGC25-00000017; antes era el día 10). Pasado ese plazo, solo con **nota de crédito**.
- Las facturas a **consumidor final no se pueden anular** ni corregir con nota de crédito: el botón se deshabilita y se explica.
- Las notas de crédito y débito requieren la **aceptación del receptor** en 5 días hábiles para anularse.
- El sistema muestra en cada factura la fecha límite de anulación en línea.

### 13.3 Nota de crédito (fase posterior)

Mismo flujo con `codDoc = 04`, XML `notaCredito` v1.1.0, documento sustento (`codDocModificado = 01`, número y fecha de la factura) y motivo. Solo en los casos que permite el Reglamento de Comprobantes de Venta. Se deja preparado el modelo (`emission_points.next_credit_note_seq`).

## 14. Almacenamiento y seguridad

- **Conservación:** guardar el XML firmado, el XML autorizado y los mensajes del SRI en la base (`invoices`, `invoice_events`) por al menos **7 años** (plazo de conservación de documentos tributarios). No borrar facturas autorizadas ni anuladas; no hay botón eliminar fuera de `borrador`.
- El RIDE se regenera desde el XML autorizado cuando se pide; opcionalmente se guarda en caché.
- **Respaldo:** la base PostgreSQL administrada (Neon, Supabase…) debe tener copias automáticas; exportación mensual de XML autorizados a un ZIP descargable desde la pantalla de facturas.
- **Certificado:** el `.p12` y su contraseña se cifran con AES-256-GCM (`node:crypto`) con una clave de la variable de entorno `EINVOICE_KEY` (32 bytes en base64), que se documenta en `.env.example`. Nunca se devuelven al navegador ni se escriben en logs. Solo el permiso `config_factura_electronica` puede subir o reemplazar el certificado.
- **Integridad:** una factura autorizada es inmutable; cualquier corrección es anulación o nota de crédito.
- **Auditoría:** `logActivity` para emitir, reintentar, reenviar, anular, subir certificado y cambiar de ambiente. Pasar de pruebas a producción requiere confirmación y queda registrado.
- **Fechas:** todo en `America/Guayaquil` (usar `todayInEcuador` de `src/orderDetails.js`).

## 15. Pantallas, rutas, permisos y plan de trabajo

### 15.1 Permisos (`src/permissions.js`, módulo `pedidos`)

```js
{ key: 'facturas', label: 'Factura electrónica', url: '/pedidos/facturas', actions: ['consultar', 'agregar', 'modificar', 'eliminar'] },
// Agregar: crear borradores y emitir · Modificar: corregir devueltas, reintentar, reenviar · Eliminar: borrar borradores.
{ key: 'facturas_anular', label: 'Factura electrónica › Registrar anulación', url: '/pedidos/facturas', actions: ['modificar'] },
{ key: 'config_factura_electronica', label: 'Factura electrónica › Configuración (certificado, puntos de emisión, ambiente)', url: '/pedidos/facturas/configuracion', actions: ['consultar', 'modificar'] },
```

### 15.2 Rutas (`src/routes/invoices.js`, montado en `app.js` **antes** de `/pedidos`)

```js
app.use('/pedidos/facturas', requireAuth, invoicesRouter);
app.use('/documentos/factura', publicInvoiceRouter); // enlace público con token
```

| Método y ruta | Permiso | Acción |
|---|---|---|
| `GET /pedidos/facturas` | facturas · consultar | Lista con filtros: fechas, cliente, estado, punto de emisión, número. Totales y exportación a Excel. |
| `GET /pedidos/facturas/new?order=:id` / `?dispatch=:id` | facturas · agregar | Formulario precargado desde la orden o el despacho (saldo por facturar). |
| `POST /pedidos/facturas` | facturas · agregar | Guarda borrador. |
| `GET/POST /pedidos/facturas/:id/edit` | facturas · modificar | Edita borrador o devuelta. |
| `POST /pedidos/facturas/:id/emitir` | facturas · agregar | Secuencial, clave, XML, firma, recepción y autorización. |
| `POST /pedidos/facturas/:id/reintentar` | facturas · modificar | Reenvía o consulta autorización. |
| `GET /pedidos/facturas/:id` | facturas · consultar | Detalle con estado, mensajes del SRI e historial. |
| `GET /pedidos/facturas/:id/ride` | facturas · consultar | RIDE PDF. |
| `GET /pedidos/facturas/:id/xml` | facturas · consultar | XML autorizado. |
| `POST /pedidos/facturas/:id/correo` | facturas · modificar | Reenvío por correo. |
| `POST /pedidos/facturas/:id/anular` | facturas_anular · modificar | Registra anulación hecha en SRI en Línea. |
| `POST /pedidos/facturas/:id/delete` | facturas · eliminar | Solo borradores. |
| `GET/POST /pedidos/facturas/configuracion` | config_factura_electronica | Ambiente, certificado, puntos de emisión, banderas tributarias. |

### 15.3 Vistas (`src/views/invoices/`)

- `list.ejs`: tabla con N.º, fecha, cliente, identificación, total, estado (insignia de color) y acciones (ver, RIDE, XML, reenviar). Alerta arriba si hay facturas pendientes de autorización.
- `form.ejs`: cabecera (punto de emisión, fecha, cliente con buscador, tipo de identificación calculado, dirección, correo), ítems con filas dinámicas (como `orders/form.ejs`) con tarifa de IVA por ítem, totales en vivo por tarifa, formas de pago (deben sumar el total) e información adicional.
- `view.ejs`: datos del comprobante, clave de acceso con código de barras, cronología de `invoice_events`, mensajes del SRI y botones según estado.
- `settings.ejs`: ambiente (con confirmación al pasar a producción), subir `.p12` (muestra titular y vencimiento), puntos de emisión con su próximo secuencial, números de resolución de contribuyente especial y agente de retención, tipo RIMPE.
- En `orders/view.ejs` y `logistics/order.ejs`: botón **Facturar** y lista de facturas de la orden con su saldo por facturar.
- En `orders-header.ejs`: enlace **Factura electrónica** después de Órdenes de Pedido.

### 15.4 Módulos nuevos

```
src/einvoice/
  accessKey.js     # clave de acceso y módulo 11 (puro)
  identification.js# validación de cédula/RUC y tipo de identificación (puro)
  totals.js        # cálculo de impuestos por tarifa en centavos (puro)
  xmlBuilder.js    # objeto factura → XML v1.1.0 (puro)
  signer.js        # XAdES-BES con .p12 (puro)
  sriClient.js     # SOAP recepción / autorización
  ridePdf.js       # RIDE con pdfkit
  certificateStore.js # cifrado y lectura del .p12
  invoiceStore.js  # transacciones: emitir, avanzar estado, anular, postFromSource
  worker.js        # cola de reintentos
```

Pruebas (`test/`, con `node --test`): `access-key.test.js` (ejemplos con dígito 0 y 1), `identification.test.js`, `invoice-totals.test.js` (redondeos por tarifa), `invoice-xml.test.js` (validación contra el XSD oficial), `invoice-signer.test.js` (firma verificable con un certificado de prueba autogenerado).

### 15.5 Asiento contable

Al pasar a `autorizada`, dentro de la misma transacción que guarda la autorización:

```js
// Importes en centavos, como espera journalStore (createEntry → insertLines).
await postFromSource(client, 'factura', invoice.id, {
  date: invoice.issue_date,
  description: `Factura ${invoice.number} · ${invoice.buyer_name}`,
  lines: [
    { account_id: cuentas.cxcClientes, debit: totalCents, person_id: invoice.client_id },
    { account_id: cuentas.ventaBienes, credit: baseCents },
    { account_id: cuentas.ivaPorPagar, credit: ivaCents },
  ],
  userId
});
```

Las cuentas se eligen en la configuración (se proponen subcuentas de movimiento bajo las del catálogo Supercias: 1010205 *Documentos y cuentas por cobrar clientes no relacionados*, 4101 *Venta de bienes* y 2010701 *Otras obligaciones corrientes › Con la administración tributaria*). Si el período contable está cerrado, la emisión no se bloquea ante el SRI: se registra la factura y se avisa que el asiento quedó pendiente. Completar en `sourceLinks` la URL `/pedidos/facturas/:id`.

### 15.6 Plan por fases

| Fase | Entregable | Listo cuando |
|---|---|---|
| 1 | Configuración: puntos de emisión, certificado cifrado, ambiente, banderas | Se sube un `.p12` y se ve titular y vencimiento. |
| 2 | Funciones puras: clave de acceso, identificación, totales, XML | Pruebas verdes y XML válido contra el XSD. |
| 3 | Firma XAdES-BES + cliente SOAP en **pruebas** | El SRI de pruebas devuelve AUTORIZADO para una factura de ejemplo. |
| 4 | Pantallas de borrador, emisión, detalle, cola de reintentos | Factura desde una orden de pedido, autorizada en pruebas. |
| 5 | RIDE y correo | El cliente recibe XML + PDF; el RIDE pasa la validación visual. |
| 6 | Asiento contable, anulación, exportación de XML | Asiento enlazado y reverso al anular. |
| 7 | Paso a **producción** | Solicitud de ambiente de producción en SRI en Línea aprobada; primera factura real autorizada. |
| 8 | Nota de crédito | Flujo `04` autorizado en pruebas. |

### 15.7 Trámites previos de la empresa (fuera del código)

1. Comprar la **firma electrónica** en archivo (`.p12`) de una entidad acreditada.
2. En **SRI en Línea → Facturación electrónica**, solicitar el **ambiente de pruebas** ([trámite](https://www.gob.ec/sri/tramites/autorizacion-ambientes-pruebas-comprobantes-electronicos)) y emitir comprobantes de prueba.
3. Solicitar el **ambiente de producción** ([trámite](https://www.gob.ec/sri/tramites/autorizacion-ambientes-produccion-comprobantes-electronicos)).
4. Dar de baja o dejar de usar talonarios físicos según corresponda.

## 16. Fuentes oficiales

- SRI – [Facturación electrónica](https://www.sri.gob.ec/facturacion-electronica) (página con la ficha técnica, XSD y normativa vigente).
- [Ficha Técnica de Comprobantes Electrónicos Esquema Offline v2.34](https://www.sri.gob.ec/o/sri-portlet-biblioteca-alfresco-internet/descargar/f8d9bb36-5632-4f96-b463-b9265b55338c/FICHA%20TE%cc%81CNICA%20COMPROBANTES%20ELECTRO%cc%81NICOS%20ESQUEMA%20OFFLINE%20Versio%cc%81n%202.34.pdf) (julio 2026).
- [XML y XSD Factura](https://www.sri.gob.ec/o/sri-portlet-biblioteca-alfresco-internet/descargar/05546998-6f29-4870-be3b-62650f312a6c/XML%20y%20XSD%20Factura.zip) · [XML y XSD Nota de Crédito](https://www.sri.gob.ec/o/sri-portlet-biblioteca-alfresco-internet/descargar/dfc944cd-5f18-4433-a626-3cc64cfc4549/XML%20y%20XSD%20Nota%20de%20Cr%c3%a9dito.zip).
- [Resolución NAC-DGERCGC18-00000233](https://www.sri.gob.ec/o/sri-portlet-biblioteca-alfresco-internet/descargar/32be159b-8d66-47ad-86da-4d674321da7a/NAC-DGERCGC18-00000233.pdf) (esquema offline).
- [Resolución NAC-DGERCGC24-00000035](https://www.sri.gob.ec/o/sri-portlet-biblioteca-alfresco-internet/descargar?id=cc5462d4-45df-494e-97f4-00aa3eda851b&nombre=NAC-DGERCGC24-00000035.pdf) (plazo de transmisión y preimpresos al 5 %).
- [Resolución NAC-DGERCGC25-00000014](https://www.sri.gob.ec/o/sri-portlet-biblioteca-alfresco-internet/descargar?id=137046a6-787c-47fb-a2d7-176595d292dc&nombre=NAC-DGERCGC25-00000014.pdf) (anulación, consumidor final, deber de informar).
- [Resolución NAC-DGERCGC25-00000017](https://www.sri.gob.ec/o/sri-portlet-biblioteca-alfresco-internet/descargar?id=e98fc8a6-299e-4ea9-8de7-2f6c70dbb4f5&nombre=NAC-DGERCGC25-00000017.pdf) (anulación hasta el día 7; transmisión inmediata desde 2026).
- [Guía para contribuyentes de anulación de comprobantes electrónicos](https://www.sri.gob.ec/o/sri-portlet-biblioteca-alfresco-internet/descargar/c97242e6-c271-4eb8-8f6a-f687313118ba/Guia%20para%20contribuyentes%20de%20anulaci%c3%b3n%20de%20comprobantes%20electr%c3%b3nicos.pdf).
- Consulta pública: [Validez de comprobantes](https://srienlinea.sri.gob.ec/comprobantes-electronicos-internet/publico/validezComprobantes.jsf).

### Puntos pendientes de confirmar con la ficha v2.34 completa

- Códigos exactos de la Tabla 24 (formas de pago) y del nombre/posición de `agenteRetencion` y `contribuyenteRimpe`.
- Monto actual a partir del cual una factura a consumidor final exige datos del comprador (la ficha indica USD 50).
- Diseño exacto del RIDE según su anexo.
