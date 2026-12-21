// Motor de los tableros: calcula cada componente para el rango actual y el de comparación.
// Cada métrica es una consulta SQL agregada (restricción 4 de .claude/DASHBOARD.md).
import { hasPermission } from '../auth.js';
import { bucketKeys, bucketLabel, goalForRange, goalStatus, rangeLabel, variation, addDays } from './dateRanges.js';

const TZ = 'America/Guayaquil';
// Columna de texto con fecha local ('2026-12-21' o '2026-12-21 16:22:05') a date; vacía -> NULL.
export const txt = (col) => `NULLIF(substr(${col}, 1, 10), '')::date`;
// Columna timestamptz al día de Ecuador.
export const tz = (col) => `(${col} AT TIME ZONE '${TZ}')::date`;
// Inicio y fin del rango como instantes (para columnas timestamptz).
export const startOf = (param = '?') => `(${param}::date::timestamp AT TIME ZONE '${TZ}')`;
export const endOf = (param = '?') => `((${param}::date + 1)::timestamp AT TIME ZONE '${TZ}')`;

// Restricción 3: el usuario enlazado a un vendedor ve solo sus ventas.
export function sellerSql(ctx, col) {
  return ctx?.sellerId && col ? ` AND ${col} = ${Number(ctx.sellerId)}` : '';
}

function bucketExpr(dateExpr, bucket) {
  if (bucket === 'semana') return `date_trunc('week', ${dateExpr})::date`;
  if (bucket === 'mes') return `date_trunc('month', ${dateExpr})::date`;
  return `${dateExpr}`;
}

const num = (v) => (v === null || v === undefined ? null : Number(v));
const isAverage = (m) => m.unit === '%' || m.avg;

function sqlParts(m, ctx) {
  const s = m.sql;
  const where = [s.where, `${s.date} BETWEEN ?::date AND ?::date`].filter(Boolean).join(' AND ') + sellerSql(ctx, s.seller);
  return { from: s.from, where, value: s.value, date: s.date };
}

export async function kpiValue(db, m, range, ctx) {
  if (m.snapshot) return num(await m.query(db, null, ctx));
  if (m.query) return num(await m.query(db, range, ctx));
  const p = sqlParts(m, ctx);
  const row = await db.prepare(`SELECT ${p.value} AS v FROM ${p.from} WHERE ${p.where}`).get(range.from, range.to);
  const v = num(row?.v);
  return v === null && !isAverage(m) ? 0 : v;
}

export async function kpiSeries(db, m, range, ctx, bucket) {
  if (!m.sql) return null;
  const p = sqlParts(m, ctx);
  const rows = await db.prepare(`
    SELECT to_char(${bucketExpr(p.date, bucket)}, 'YYYY-MM-DD') AS k, ${p.value} AS v
    FROM ${p.from} WHERE ${p.where} GROUP BY 1
  `).all(range.from, range.to);
  const byKey = new Map(rows.map((r) => [r.k, num(r.v)]));
  return bucketKeys(range, bucket).map((k) => (byKey.has(k) ? byKey.get(k) : (isAverage(m) ? null : 0)));
}

// ¿Puede ver la métrica? Ventana propia (por ejemplo, dinero solo con «facturas») o alguna de una lista.
export function canSeeMetric(user, m) {
  const list = m.permission ? [].concat(m.permission) : null;
  return !list || list.some((w) => hasPermission(user, w, 'consultar'));
}

export function canSeeModule(user, mod) {
  if (!hasPermission(user, mod.window, 'consultar')) return false;
  return !mod.windows?.length || mod.windows.some((w) => hasPermission(user, w, 'consultar'));
}

export function visibleMetrics(user, mod) {
  return mod.metrics.filter((m) => canSeeMetric(user, m));
}

// Orden y visibilidad: preferencias del usuario o, si no hay, el catálogo (★ = defaultVisible).
export function layoutFor(metrics, prefs) {
  const saved = Array.isArray(prefs?.widgets) ? prefs.widgets : null;
  if (!saved) return metrics.map((m) => ({ key: m.key, visible: Boolean(m.star) }));
  const known = new Map(metrics.map((m) => [m.key, m]));
  const out = [];
  for (const w of saved) {
    if (known.has(w.key) && !out.some((o) => o.key === w.key)) out.push({ key: w.key, visible: Boolean(w.visible) });
  }
  // Métricas nuevas del catálogo que la preferencia guardada no conoce: al final, con su visibilidad estándar.
  for (const m of metrics) if (!out.some((o) => o.key === m.key)) out.push({ key: m.key, visible: Boolean(m.star) });
  return out;
}

// Metas vigentes: la más reciente con vigencia hasta el fin del rango. La meta es del indicador,
// así «Ventas facturadas» tiene la misma meta en el Resumen general y en Ventas.
export async function goalsFor(db, metricKeys, range) {
  const rows = await db.prepare(`
    SELECT DISTINCT ON (metric_key) metric_key, period, target
    FROM dashboard_goals
    WHERE metric_key = ANY(?::text[]) AND valid_from <= ?::date
    ORDER BY metric_key, valid_from DESC, id DESC
  `).all(metricKeys, range.to);
  return new Map(rows.map((r) => [r.metric_key, { period: r.period, target: Number(r.target) }]));
}

function goalTarget(m, goal, range) {
  if (!goal) return null;
  return isAverage(m) ? goal.target : goalForRange(goal.target, goal.period, range);
}

const meta = (m) => ({
  key: m.key, type: m.type, label: m.label, unit: m.unit || '', decimals: m.decimals ?? (m.unit === '$' ? 2 : 0),
  direction: m.direction || 'none', snapshot: Boolean(m.snapshot), href: m.href || null, note: m.note || null,
  wide: Boolean(m.wide), style: m.style || null
});

async function computeKpi(db, m, p, ctx, goals) {
  const out = meta(m);
  out.value = await kpiValue(db, m, p.range, ctx);
  if (!m.snapshot) {
    out.spark = await kpiSeries(db, m, p.range, ctx, p.bucket);
    if (p.compare) {
      out.previous = await kpiValue(db, m, p.compare, ctx);
      out.variation = variation(out.value, out.previous, { unit: m.unit, direction: m.direction });
    }
  }
  const target = goalTarget(m, goals.get(m.key), p.range);
  if (target !== null && out.value !== null) out.goal = goalStatus(out.value, target, m.direction);
  return out;
}

async function computeLine(db, m, p, ctx, mod, user, goals) {
  const out = meta(m);
  const keys = bucketKeys(p.range, p.bucket);
  out.labels = keys.map((k) => bucketLabel(k, p.bucket));
  out.series = [];
  for (const key of m.series) {
    const kpi = mod.metrics.find((x) => x.key === key);
    if (!kpi || !canSeeMetric(user, kpi)) continue;
    const s = { key, label: kpi.label, unit: kpi.unit || '', decimals: kpi.decimals ?? (kpi.unit === '$' ? 2 : 0) };
    s.current = await kpiSeries(db, kpi, p.range, ctx, p.bucket);
    if (p.compare && m.compare !== false) {
      const prev = await kpiSeries(db, kpi, p.compare, ctx, p.bucket);
      s.previous = keys.map((_, i) => (prev && i < prev.length ? prev[i] : null));
    }
    // Meta por punto del gráfico (línea punteada).
    const goal = goals.get(key);
    if (goal && out.series.length === 0) {
      s.goal = keys.map((k, i) => {
        const end = i + 1 < keys.length ? addDays(keys[i + 1], -1) : p.range.to;
        return goalTarget(kpi, goal, { from: k < p.range.from ? p.range.from : k, to: end });
      });
    }
    out.series.push(s);
  }
  if (!out.series.length) out.error = 'Sin permiso para estos datos.';
  return out;
}

async function computeBar(db, m, p, ctx) {
  const out = meta(m);
  const cur = await m.query(db, p.range, ctx);
  const prev = p.compare && !m.snapshot ? await m.query(db, p.compare, ctx) : null;
  const prevMap = new Map((prev || []).map((r) => [r.label, num(r.value)]));
  out.rows = cur
    .map((r) => ({ label: r.label, current: num(r.value), previous: prev ? (prevMap.get(r.label) ?? 0) : null, color: r.color || null }))
    .sort((a, b) => (m.keepOrder ? 0 : b.current - a.current))
    .slice(0, m.limit || 10);
  return out;
}

async function computeDonut(db, m, p, ctx) {
  const out = meta(m);
  out.rows = (await m.query(db, m.snapshot ? null : p.range, ctx)).map((r) => ({ label: r.label, value: num(r.value) || 0, color: r.color || null }))
    .filter((r) => r.value > 0);
  out.total = out.rows.reduce((s, r) => s + r.value, 0);
  return out;
}

async function computeTable(db, m, p, ctx) {
  const out = meta(m);
  out.columns = m.columns;
  const rows = await m.query(db, m.snapshot ? null : p.range, ctx);
  if (m.compare && p.compare && !m.snapshot) {
    const prev = await m.query(db, p.compare, ctx);
    const prevMap = new Map(prev.map((r) => [String(r[m.compare.id]), r[m.compare.value]]));
    const col = m.columns.find((c) => c.key === m.compare.value) || {};
    for (const r of rows) {
      r.__var = variation(Number(r[m.compare.value]) || 0, Number(prevMap.get(String(r[m.compare.id])) || 0), { unit: col.unit, direction: m.direction || 'up' });
    }
    out.hasVariation = true;
  }
  out.rows = rows.slice(0, m.limit || 10);
  return out;
}

async function computeAlert(db, m, p, ctx) {
  const out = meta(m);
  out.rows = (await m.query(db, m.snapshot ? null : p.range, ctx)).slice(0, m.limit || 10);
  return out;
}

const COMPUTE = { kpi: computeKpi, bar: computeBar, donut: computeDonut, table: computeTable, alert: computeAlert };

export async function computeWidget(db, m, p, ctx, mod, user, goals) {
  try {
    if (m.type === 'line') return await computeLine(db, m, p, ctx, mod, user, goals);
    return await COMPUTE[m.type](db, m, p, ctx, goals);
  } catch (err) {
    console.error(`[dashboard] ${mod.key}.${m.key}:`, err.message);
    return { ...meta(m), error: 'No se pudo calcular' };
  }
}

// Caché en memoria de 60 segundos por tablero, rango y usuario.
const CACHE_MS = 60 * 1000;
const cache = new Map();
export function clearDashboardCache() {
  cache.clear();
}

export async function computeDashboard(db, mod, p, { user, ctx, keys }) {
  const metrics = visibleMetrics(user, mod).filter((m) => !keys || keys.includes(m.key));
  const cacheKey = JSON.stringify([user.id, mod.key, p.range, p.compare, p.bucket, metrics.map((m) => m.key)]);
  const hit = cache.get(cacheKey);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.data;
  const goals = await goalsFor(db, mod.metrics.filter((m) => m.goal).map((m) => m.key), p.range);
  const widgets = await Promise.all(metrics.map((m) => computeWidget(db, m, p, ctx, mod, user, goals)));
  const data = {
    module: mod.key,
    range: { ...p.range, label: rangeLabel(p.range) },
    compare: p.compare ? { ...p.compare, label: rangeLabel(p.compare), mode: p.compareMode } : null,
    bucket: p.bucket,
    widgets
  };
  cache.set(cacheKey, { at: Date.now(), data });
  if (cache.size > 500) cache.delete(cache.keys().next().value);
  return data;
}
