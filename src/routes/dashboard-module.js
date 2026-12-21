// Módulo Dashboard: tableros de indicadores por área (.claude/DASHBOARD.md).
// El Dashboard de Inventario anterior sigue en /inventario (routes/dashboard.js).
import express, { Router } from 'express';
import ExcelJS from 'exceljs';
import db from '../db/index.js';
import { hasPermission, requirePermission } from '../auth.js';
import { asyncHandler } from '../asyncHandler.js';
import { logActivity } from '../activityLog.js';
import { brandTheme } from '../brandTheme.js';
import { todayInEcuador } from '../orderDetails.js';
import { DASHBOARDS, findDashboard, goalMetrics } from '../dashboard/modules.js';
import { canSeeModule, visibleMetrics, layoutFor, computeDashboard, clearDashboardCache } from '../dashboard/engine.js';
import {
  PRESETS, COMPARE_MODES, BUCKETS, parseRangeQuery, isValidDate, formatDate, formatNumber
} from '../dashboard/dateRanges.js';

const router = Router();
router.use(express.json({ limit: '50kb' }));

const PERIODS = [
  { key: 'dia', label: 'Por día' }, { key: 'semana', label: 'Por semana' },
  { key: 'mes', label: 'Por mes' }, { key: 'anio', label: 'Por año' }
];

// Restricción 3: un usuario enlazado a un vendedor ve solo sus ventas (el perfil Administrador ve todo).
async function contextFor(user) {
  if (user.profile?.is_fixed) return { sellerId: null };
  const seller = await db.prepare('SELECT id, name FROM sellers WHERE user_id = ?').get(user.id);
  return { sellerId: seller?.id || null, sellerName: seller?.name || null };
}

async function preferencesOf(userId, moduleKey) {
  return db.prepare('SELECT widgets, date_preset, compare_mode FROM dashboard_preferences WHERE user_id = ? AND module_key = ?')
    .get(userId, moduleKey);
}

const visibleDashboards = (user) => DASHBOARDS.filter((d) => canSeeModule(user, d));

function paramsFor(req, prefs) {
  return parseRangeQuery(req.query, todayInEcuador(), { preset: prefs?.date_preset, compare: prefs?.compare_mode });
}

// Claves pedidas (?widgets=a,b) o, si no, las visibles según las preferencias.
function requestedKeys(req, metrics, prefs) {
  const known = new Set(metrics.map((m) => m.key));
  if (typeof req.query.widgets === 'string' && req.query.widgets) {
    return req.query.widgets.split(',').filter((k) => known.has(k));
  }
  return layoutFor(metrics, prefs).filter((w) => w.visible).map((w) => w.key);
}

function loadDashboard(req, res, next) {
  const mod = findDashboard(req.params.module || 'resumen');
  if (!mod) return next('route');
  if (!canSeeModule(req.user, mod)) return res.status(403).render('403', { windowKey: mod.window, action: 'consultar' });
  req.dashboard = mod;
  next();
}

function catalogOf(metrics) {
  return metrics.map((m) => ({ key: m.key, label: m.label, type: m.type, star: Boolean(m.star), snapshot: Boolean(m.snapshot), note: m.note || null }));
}

async function renderDashboard(req, res) {
  const mod = req.dashboard;
  const prefs = await preferencesOf(req.user.id, mod.key);
  const metrics = visibleMetrics(req.user, mod);
  const p = paramsFor(req, prefs);
  const ctx = await contextFor(req.user);
  res.render('dashboard/module', {
    pageTitle: `Dashboard · ${mod.label}`,
    currentPage: mod.key,
    dashboards: visibleDashboards(req.user),
    mod: { key: mod.key, label: mod.label, icon: mod.icon, color: mod.color, url: mod.url },
    catalog: catalogOf(metrics),
    layout: layoutFor(metrics, prefs),
    prefs: { preset: prefs?.date_preset || null, compare: prefs?.compare_mode || null, saved: Boolean(prefs?.widgets) },
    params: { ...p, query: req.query },
    presets: PRESETS,
    compareModes: COMPARE_MODES,
    buckets: BUCKETS,
    sellerName: ctx.sellerName || null,
    hasLogo: Boolean((await db.prepare('SELECT logo_data IS NOT NULL AS has FROM company_settings WHERE id = 1').get())?.has),
    theme: await brandTheme(db),
    formatDate
  });
}

// ---------- Metas ----------
router.get('/metas', requirePermission('dashboard_metas', 'consultar'), asyncHandler(async (req, res) => {
  const rows = await db.prepare(`
    SELECT g.*, to_char(g.valid_from, 'YYYY-MM-DD') AS valid_from_text, u.full_name AS created_by_name
    FROM dashboard_goals g LEFT JOIN users u ON u.id = g.created_by
    ORDER BY g.metric_key, g.valid_from DESC, g.id DESC
  `).all();
  const options = goalMetrics();
  const goals = rows.map((g) => {
    const opt = options.find((o) => o.metric.key === g.metric_key);
    return { ...g, dashboardLabel: opt?.dashboard.label || g.module_key, metricLabel: opt?.metric.label || g.metric_key, unit: opt?.metric.unit || '' };
  });
  // La meta vigente de cada indicador es la más reciente con vigencia hasta hoy.
  const today = todayInEcuador();
  const seen = new Set();
  for (const g of goals) {
    const k = g.metric_key;
    if (g.valid_from_text <= today && !seen.has(k)) { g.current = true; seen.add(k); }
  }
  res.render('dashboard/goals', {
    pageTitle: 'Dashboard · Metas',
    currentPage: 'metas',
    dashboards: visibleDashboards(req.user),
    options: options.map((o) => ({ value: `${o.dashboard.key}.${o.metric.key}`, group: o.dashboard.label, label: o.metric.label, unit: o.metric.unit || '', ratio: o.metric.unit === '%' || Boolean(o.metric.avg) })),
    goals,
    periods: PERIODS,
    today,
    canEdit: hasPermission(req.user, 'dashboard_metas', 'modificar'),
    theme: await brandTheme(db),
    formatDate,
    formatNumber
  });
}));

router.post('/metas', requirePermission('dashboard_metas', 'modificar'), asyncHandler(async (req, res) => {
  const [moduleKey, metricKey] = String(req.body.metric || '').split('.');
  const opt = goalMetrics().find((o) => o.dashboard.key === moduleKey && o.metric.key === metricKey);
  const target = Number(String(req.body.target || '').replace(',', '.'));
  const period = PERIODS.some((p) => p.key === req.body.period) ? req.body.period : null;
  const validFrom = isValidDate(req.body.valid_from) ? req.body.valid_from : null;
  let error = null;
  if (!opt) error = 'Elige el indicador.';
  else if (!Number.isFinite(target) || target < 0) error = 'Escribe una meta válida (número mayor o igual a 0).';
  else if (!period) error = 'Elige el período de la meta.';
  else if (!validFrom) error = 'Elige desde qué fecha rige la meta.';
  if (error) return res.redirect(`/dashboard/metas?error=${encodeURIComponent(error)}`);
  await db.prepare(`
    INSERT INTO dashboard_goals (module_key, metric_key, period, target, valid_from, created_by) VALUES (?, ?, ?, ?, ?, ?)
  `).run(moduleKey, metricKey, period, target, validFrom, req.user.id);
  clearDashboardCache();
  await logActivity(req, `Definió la meta de «${opt.metric.label}» (${opt.dashboard.label}): ${target} ${PERIODS.find((p) => p.key === period).label.toLowerCase()} desde ${formatDate(validFrom)}`);
  res.redirect('/dashboard/metas?ok=1');
}));

router.post('/metas/:id(\\d+)/delete', requirePermission('dashboard_metas', 'modificar'), asyncHandler(async (req, res) => {
  const goal = await db.prepare('SELECT * FROM dashboard_goals WHERE id = ?').get(Number(req.params.id));
  if (goal) {
    await db.prepare('DELETE FROM dashboard_goals WHERE id = ?').run(goal.id);
    clearDashboardCache();
    await logActivity(req, `Eliminó una meta del Dashboard (${goal.module_key} · ${goal.metric_key})`);
  }
  res.redirect('/dashboard/metas?deleted=1');
}));

// ---------- Datos (JSON) ----------
router.get('/api/:module', loadDashboard, asyncHandler(async (req, res) => {
  const mod = req.dashboard;
  const prefs = await preferencesOf(req.user.id, mod.key);
  const metrics = visibleMetrics(req.user, mod);
  const p = paramsFor(req, prefs);
  const ctx = await contextFor(req.user);
  const data = await computeDashboard(db, mod, p, { user: req.user, ctx, keys: requestedKeys(req, metrics, prefs) });
  res.set('Cache-Control', 'no-store');
  res.json(data);
}));

// ---------- Preferencias ----------
router.post('/:module/preferencias', loadDashboard, asyncHandler(async (req, res) => {
  const mod = req.dashboard;
  const body = req.body || {};
  if (body.reset) {
    await db.prepare('DELETE FROM dashboard_preferences WHERE user_id = ? AND module_key = ?').run(req.user.id, mod.key);
    return res.json({ ok: true });
  }
  const known = new Set(mod.metrics.map((m) => m.key));
  const widgets = (Array.isArray(body.widgets) ? body.widgets : [])
    .filter((w) => w && known.has(w.key))
    .slice(0, 200)
    .map((w) => ({ key: w.key, visible: Boolean(w.visible) }));
  const preset = PRESETS.some((x) => x.key === body.preset) && body.preset !== 'personalizado' ? body.preset : null;
  const compare = COMPARE_MODES.some((x) => x.key === body.compare) && body.compare !== 'personalizado' ? body.compare : null;
  await db.prepare(`
    INSERT INTO dashboard_preferences (user_id, module_key, widgets, date_preset, compare_mode, updated_at)
    VALUES (?, ?, ?::jsonb, ?, ?, now())
    ON CONFLICT (user_id, module_key) DO UPDATE SET widgets = EXCLUDED.widgets, date_preset = EXCLUDED.date_preset,
      compare_mode = EXCLUDED.compare_mode, updated_at = now()
  `).run(req.user.id, mod.key, JSON.stringify(widgets), preset, compare);
  res.json({ ok: true });
}));

// ---------- Exportar a Excel ----------
const unitText = (u) => (u === '$' ? '$' : u || '');
function sheetName(name, used) {
  let base = name.replace(/[\\/?*[\]:]/g, ' ').slice(0, 28).trim() || 'Hoja';
  let n = base;
  let i = 2;
  while (used.has(n.toLowerCase())) n = `${base.slice(0, 25)} ${i++}`;
  used.add(n.toLowerCase());
  return n;
}
function headerRows(ws, title, data, theme) {
  ws.addRow([title]).font = { bold: true, size: 14, color: { argb: 'FF' + theme.primary.replace('#', '') } };
  ws.addRow([`Rango: ${data.range.label}`]);
  ws.addRow([data.compare ? `Comparado con: ${data.compare.label}` : 'Sin comparación']);
  ws.addRow([]);
}
function styleHeader(row, theme) {
  row.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  row.eachCell((c) => { c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF' + theme.primary.replace('#', '') } }; });
}

router.get('/:module/exportar', loadDashboard, asyncHandler(async (req, res) => {
  const mod = req.dashboard;
  const prefs = await preferencesOf(req.user.id, mod.key);
  const metrics = visibleMetrics(req.user, mod);
  const p = paramsFor(req, prefs);
  const ctx = await contextFor(req.user);
  const data = await computeDashboard(db, mod, p, { user: req.user, ctx, keys: requestedKeys(req, metrics, prefs) });
  const theme = await brandTheme(db);
  const wb = new ExcelJS.Workbook();
  const used = new Set();
  const kpis = data.widgets.filter((w) => w.type === 'kpi');
  if (kpis.length) {
    const ws = wb.addWorksheet(sheetName('Indicadores', used));
    headerRows(ws, `Dashboard · ${mod.label}`, data, theme);
    styleHeader(ws.addRow(['Indicador', 'Unidad', 'Actual', 'Comparación', 'Variación', 'Meta', 'Avance meta']), theme);
    for (const w of kpis) {
      ws.addRow([
        w.label, unitText(w.unit), w.error ? w.error : w.value,
        w.snapshot ? 'Ahora' : (w.previous ?? ''), w.snapshot ? '' : (w.variation?.text || ''),
        w.goal ? w.goal.goal : '', w.goal ? `${formatNumber(w.goal.pct, 1)} %` : ''
      ]);
    }
    ws.columns.forEach((c, i) => { c.width = i === 0 ? 42 : 16; });
  }
  for (const w of data.widgets.filter((x) => x.type !== 'kpi')) {
    const ws = wb.addWorksheet(sheetName(w.label, used));
    headerRows(ws, w.label, data, theme);
    if (w.error) { ws.addRow([w.error]); continue; }
    if (w.type === 'line') {
      const head = ['Período'];
      for (const s of w.series) { head.push(`${s.label} (actual)`); if (s.previous) head.push(`${s.label} (comparación)`); if (s.goal) head.push(`${s.label} (meta)`); }
      styleHeader(ws.addRow(head), theme);
      w.labels.forEach((label, i) => {
        const row = [label];
        for (const s of w.series) { row.push(s.current?.[i] ?? ''); if (s.previous) row.push(s.previous[i] ?? ''); if (s.goal) row.push(s.goal[i] ?? ''); }
        ws.addRow(row);
      });
    } else if (w.type === 'bar') {
      styleHeader(ws.addRow(['Categoría', 'Actual', ...(data.compare && !w.snapshot ? ['Comparación'] : [])]), theme);
      for (const r of w.rows) ws.addRow([r.label, r.current, ...(r.previous !== null && r.previous !== undefined ? [r.previous] : [])]);
    } else if (w.type === 'donut') {
      styleHeader(ws.addRow(['Categoría', 'Cantidad', '%']), theme);
      for (const r of w.rows) ws.addRow([r.label, r.value, w.total ? Math.round((r.value / w.total) * 1000) / 10 : 0]);
    } else if (w.type === 'table') {
      styleHeader(ws.addRow([...w.columns.map((c) => c.label), ...(w.hasVariation ? ['Var.'] : [])]), theme);
      for (const r of w.rows) ws.addRow([...w.columns.map((c) => r[c.key] ?? ''), ...(w.hasVariation ? [r.__var?.text || ''] : [])]);
    } else if (w.type === 'alert') {
      styleHeader(ws.addRow(['Elemento', 'Detalle']), theme);
      for (const r of w.rows) ws.addRow([r.text, r.sub || '']);
      if (!w.rows.length) ws.addRow(['Sin alertas']);
    }
    ws.columns.forEach((c, i) => { c.width = i === 0 ? 40 : 18; });
  }
  if (!wb.worksheets.length) wb.addWorksheet('Dashboard').addRow(['Sin componentes visibles']);
  const file = `dashboard-${mod.key}-${data.range.from}-a-${data.range.to}.xlsx`;
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${file}"`);
  await wb.xlsx.write(res);
  res.end();
}));

// Logo de la empresa para la cabecera del tablero y la impresión.
router.get('/logo', asyncHandler(async (req, res) => {
  const row = await db.prepare('SELECT logo_data, logo_mime FROM company_settings WHERE id = 1').get();
  if (!row?.logo_data) return res.status(404).end();
  res.setHeader('Content-Type', row.logo_mime || 'application/octet-stream');
  res.setHeader('Cache-Control', 'private, max-age=600');
  res.send(row.logo_data);
}));

// ---------- Páginas ----------
router.get('/', (req, res, next) => {
  // Sin permiso al Resumen: abre el primer tablero que pueda ver.
  const mod = findDashboard('resumen');
  if (!canSeeModule(req.user, mod)) {
    const first = visibleDashboards(req.user)[0];
    if (first) return res.redirect(first.url);
    if (hasPermission(req.user, 'dashboard_metas', 'consultar')) return res.redirect('/dashboard/metas');
  }
  req.params.module = 'resumen';
  next();
}, loadDashboard, asyncHandler(renderDashboard));

router.get('/:module', loadDashboard, asyncHandler(renderDashboard));

export default router;
