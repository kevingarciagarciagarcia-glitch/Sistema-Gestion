import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import session from 'express-session';
import createPgSessionStore from 'connect-pg-simple';

import { ready, pool } from './db/index.js';
import { attachUser, hasPermission, requireAuth } from './auth.js';
import db from './db/index.js';
import { CATALOG_NAMES, CATALOG_PAGES, loadCatalogs } from './catalogs.js';
import authRouter from './routes/auth.js';
import homeRouter from './routes/home.js';
import dashboardRouter from './routes/dashboard.js';
import productsRouter from './routes/products.js';
import categoriesRouter from './routes/categories.js';
import unitsRouter from './routes/units.js';
import warehousesRouter from './routes/warehouses.js';
import colorsRouter from './routes/colors.js';
import suppliesRouter from './routes/supplies.js';
import movementsRouter from './routes/movements.js';
import kardexRouter from './routes/kardex.js';
import stockRouter from './routes/stock.js';
import tomaFisicaRouter from './routes/toma-fisica.js';
import adminProfilesRouter from './routes/admin-profiles.js';
import adminUsersRouter from './routes/admin-users.js';
import adminActivityRouter from './routes/admin-activity.js';
import adminCompanyRouter from './routes/admin-company.js';
import adminNotificationsRouter from './routes/admin-notifications.js';
import ordersRouter from './routes/orders.js';
import logisticsRouter from './routes/logistics.js';
import triageRouter from './routes/triage.js';
import transportsRouter from './routes/transports.js';
import sellersRouter from './routes/sellers.js';
import peopleRouter from './routes/people.js';
import departmentsRouter from './routes/departments.js';
import productionRouter from './routes/production.js';
import machinesRouter from './routes/machines.js';
import planBoardRouter from './routes/plan-board.js';
import planShiftsRouter from './routes/plan-shifts.js';
import shiftSettingsRouter from './routes/shift-settings.js';
import productionRecordsRouter from './routes/production-records.js';
import tareSettingsRouter from './routes/tare-settings.js';
import proformasRouter, { publicProformaRouter } from './routes/proformas.js';
import invoicesRouter, { publicInvoiceRouter } from './routes/invoices.js';
import { invoiceAlerts } from './einvoice/invoiceStore.js';
import { daysLeft } from './einvoice/certificateStore.js';
import { startWorker } from './einvoice/worker.js';
import { startProformaExpiryCheck } from './proformaExpiry.js';
import accountsRouter from './routes/accounts.js';
import journalRouter from './routes/journal.js';
import accountingReportsRouter from './routes/accounting-reports.js';
import notificationsRouter from './routes/notifications.js';
import { requestContextMiddleware } from './requestContext.js';
import messagesRouter from './routes/messages.js';
import operatorRouter from './routes/operator.js';
import ticketsRouter from './routes/tickets.js';
import dashboardModuleRouter from './routes/dashboard-module.js';
import { cachedScreenBrand } from './brandTheme.js';
import { THEMES, normalizeTheme } from './screenTheme.js';
import { startTicketReminders } from './ticketReminders.js';
import { startStalledOrdersCheck } from './orderStalled.js';
import { currentModule, quickActions, visibleModules, visibleWindows } from './mobileNav.js';
import { syncToken } from './liveSync.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();

app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));

app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, '..', 'public')));
// Chart.js (MIT) para los gráficos del Dashboard, servido desde node_modules: sin CDN.
app.get('/vendor/chart.umd.js', (req, res) => {
  res.sendFile(path.join(__dirname, '..', 'node_modules', 'chart.js', 'dist', 'chart.umd.min.js'), { maxAge: '7d' });
});

const PgSessionStore = createPgSessionStore(session);

app.use(session({
  store: new PgSessionStore({ pool, createTableIfMissing: true }),
  secret: process.env.SESSION_SECRET || 'dev-secret-cambiar-en-produccion',
  resave: false,
  saveUninitialized: false,
  cookie: { maxAge: 1000 * 60 * 60 * 8 }
}));

app.use((req, res, next) => {
  res.locals.query = req.query;
  next();
});

app.use(attachUser);

// Tema de pantalla (claro, oscuro o automático) y colores del logo para el modo oscuro: los usa partials/theme-head.
app.use(async (req, res, next) => {
  res.locals.screenTheme = req.user ? normalizeTheme(req.user.theme) : null;
  res.locals.themes = THEMES;
  if (req.method !== 'GET') return next();
  try {
    res.locals.screenBrand = await cachedScreenBrand(db);
  } catch {
    res.locals.screenBrand = null;
  }
  next();
});
app.use(requestContextMiddleware);

// Pantallas que administran un catálogo: al abrirse avisan a las demás pestañas (catalog-sync.js).
app.use((req, res, next) => {
  const page = req.method === 'GET' && Object.keys(CATALOG_PAGES).find((p) => req.path === p);
  res.locals.catalogsChanged = page ? CATALOG_PAGES[page] : [];
  next();
});

// Navegación de la app en el celular (partials/mobile-nav): se calcula solo si la página la pinta.
app.use((req, res, next) => {
  const currentPath = req.path;
  res.locals.mobileNav = () => {
    const modules = visibleModules(res.locals.hasPermission);
    return { modules, windows: visibleWindows(modules), actions: quickActions(res.locals.hasPermission), current: currentModule(currentPath), path: req.originalUrl };
  };
  next();
});

// Marca de los datos que muestra una pantalla: si cambia, alguien guardó algo nuevo (live-sync.js).
app.get('/api/sincronizacion', async (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  if (!req.user) return res.status(401).json({ error: 'sesion' });
  try {
    res.json({ token: await syncToken(db, req.query.ruta) });
  } catch (err) {
    next(err);
  }
});

// Listas actuales para refrescar los desplegables sin recargar la página: ?c=categorias,unidades
app.get('/api/catalogos', requireAuth, async (req, res, next) => {
  try {
    const names = String(req.query.c || '').split(',').map((n) => n.trim()).filter((n) => CATALOG_NAMES.includes(n));
    res.set('Cache-Control', 'no-store');
    res.json(await loadCatalogs(db, [...new Set(names)], req.user));
  } catch (err) {
    next(err);
  }
});

// PDF de la proforma que abre el cliente desde WhatsApp o el correo (sin sesión, con enlace secreto).
app.use('/documentos/proforma', publicProformaRouter);
// RIDE y XML de la factura electrónica, con el mismo tipo de enlace.
app.use('/documentos/factura', publicInvoiceRouter);
app.use('/', authRouter);
app.use('/', homeRouter);
app.use('/inventario', requireAuth, dashboardRouter);
app.use('/inventario/productos', requireAuth, productsRouter);
app.use('/inventario/categorias', requireAuth, categoriesRouter);
app.use('/inventario/unidades', requireAuth, unitsRouter);
app.use('/inventario/bodegas', requireAuth, warehousesRouter);
app.use('/inventario/colores', requireAuth, colorsRouter);
app.use('/inventario/suministros', requireAuth, suppliesRouter);
app.use('/inventario/movimientos', requireAuth, movementsRouter);
app.use('/inventario/kardex', requireAuth, kardexRouter);
app.use('/inventario/stock', requireAuth, stockRouter);
app.use('/inventario/toma-fisica', requireAuth, tomaFisicaRouter);
app.use('/administracion/perfiles', requireAuth, adminProfilesRouter);
app.use('/administracion/usuarios', requireAuth, adminUsersRouter);
app.use('/administracion/actividad', requireAuth, adminActivityRouter);
app.use('/administracion/empresa', requireAuth, adminCompanyRouter);
app.use('/administracion/notificaciones', requireAuth, adminNotificationsRouter);
// Avisos de facturación electrónica en el menú de Ventas: facturas sin respuesta del SRI y certificado por vencer.
app.use('/pedidos', async (req, res, next) => {
  if (req.method !== 'GET' || !req.accepts('html') || !hasPermission(req.user, 'facturas', 'consultar')) return next();
  try {
    const alerts = await invoiceAlerts();
    res.locals.invoiceAlerts = { ...alerts, certificateDays: alerts.valid_to ? daysLeft(alerts.valid_to) : null };
    next();
  } catch (err) {
    next(err);
  }
});
app.use('/pedidos/vendedores', requireAuth, sellersRouter);
app.use('/pedidos/proformas', requireAuth, proformasRouter);
app.use('/pedidos/facturas', requireAuth, invoicesRouter);
app.use('/pedidos', requireAuth, ordersRouter);
app.use('/produccion/maquinas', requireAuth, machinesRouter);
app.use('/produccion/planificar/turnos', requireAuth, planShiftsRouter);
app.use('/produccion/planificar', requireAuth, planBoardRouter);
app.use('/produccion/configuracion/turnos', requireAuth, shiftSettingsRouter);
app.use('/produccion/configuracion/taras', requireAuth, tareSettingsRouter);
app.use('/produccion/registro', requireAuth, productionRecordsRouter);
app.use('/produccion', requireAuth, productionRouter);
// Transporte se movió de Logística a Personas; la dirección anterior redirige a la nueva.
app.use('/logistica/transportes', (req, res) => {
  // 308 conserva el método (un formulario abierto antes del cambio sigue guardando).
  res.redirect(req.method === 'GET' ? 301 : 308, '/personas/transportes' + req.url.replace(/^\/(?=\?|$)/, ''));
});
app.use('/logistica', requireAuth, logisticsRouter);
app.use('/triage', requireAuth, triageRouter);
app.use('/personas/transportes', requireAuth, transportsRouter);
app.use('/personas/departamentos', requireAuth, departmentsRouter);
app.use('/personas', requireAuth, peopleRouter);
app.use('/contabilidad/plan-cuentas', requireAuth, accountsRouter);
app.use('/contabilidad/diario', requireAuth, journalRouter);
app.use('/contabilidad', requireAuth, accountingReportsRouter);
app.get('/contabilidad', requireAuth, (req, res) => res.redirect('/contabilidad/plan-cuentas'));
app.use('/notificaciones', requireAuth, notificationsRouter);
app.use('/mensajes', requireAuth, messagesRouter);
app.use('/operador', requireAuth, operatorRouter);
app.use('/tickets', requireAuth, ticketsRouter);
app.use('/dashboard', requireAuth, dashboardModuleRouter);
// Preferencia del tema de pantalla del usuario (botón ☀️ / 🌙 / 🖥️ del menú).
app.post('/preferencias/tema', requireAuth, express.json({ limit: '2kb' }), async (req, res, next) => {
  try {
    const theme = normalizeTheme(req.body?.theme);
    await db.prepare('UPDATE users SET theme = ? WHERE id = ?').run(theme, req.user.id);
    res.json({ ok: true, theme });
  } catch (err) {
    next(err);
  }
});

app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).send('Ocurrió un error inesperado. Intenta nuevamente.');
});

const PORT = process.env.PORT || 3000;

ready
  .then(() => {
    startWorker();
    startProformaExpiryCheck();
    startTicketReminders();
    startStalledOrdersCheck();
    app.listen(PORT, () => {
      console.log(`Sistema escuchando en http://localhost:${PORT}`);
    });
  })
  .catch((err) => {
    console.error('No se pudo inicializar la base de datos:', err);
    process.exit(1);
  });
