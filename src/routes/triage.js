import { Router } from 'express';
import db from '../db/index.js';
import { requirePermission } from '../auth.js';
import { asyncHandler } from '../asyncHandler.js';
import { todayInEcuador } from '../orderDetails.js';
import { logActivity } from '../activityLog.js';
import { PROVINCES } from '../ecuadorCities.js';
import {
  DELIVERED_DAYS, PAGE_SECONDS, STALLED_DAYS, TRIAGE_LEVELS, agoText, cityKey, compareByTriage, countByTriage, groupByProvince, levelsFor, parseLimits, parsePageSeconds, parseProvinceDays, provinceOf, recentlyDelivered, summarize
} from '../orderTriage.js';
import {
  complianceByProvince, complianceBySeller, complianceOf, dueInMonth, monthLabel, parseMonth, shiftMonth, summarizeCompliance
} from '../orderCompliance.js';
import { loadTriageLimits, saveTriageLimits } from '../triageStore.js';
import { getOrdersWithProgress } from './logistics.js';

const router = Router();

// Pedidos con algún despacho de esa fecha; si el despacho no lleva fecha, vale la de su registro.
async function ordersDispatchedOn(date) {
  const rows = await db.prepare(`
    SELECT DISTINCT order_id FROM order_dispatches
    WHERE COALESCE(NULLIF(LEFT(dispatch_date, 10), ''), LEFT(created_at, 10)) = ?
  `).all(date);
  return new Set(rows.map((r) => r.order_id));
}

// Día en que se completó cada pedido (id → «AAAA-MM-DD»): el del despacho con el que su último ítem llegó a la cantidad
// pedida. Un despacho de más, posterior, no lo cambia. Solo sirve para los pedidos completos.
async function completionDates() {
  const rows = await db.prepare(`
    SELECT i.order_id, MAX(done.date) AS date
    FROM sales_order_items i
    JOIN LATERAL (
      SELECT MIN(acc.date) AS date FROM (
        SELECT day.date, SUM(di.quantity) OVER (ORDER BY day.date, d.id, di.id) AS total
        FROM order_dispatch_items di
        JOIN order_dispatches d ON d.id = di.dispatch_id
        CROSS JOIN LATERAL (SELECT COALESCE(NULLIF(LEFT(d.dispatch_date, 10), ''), LEFT(d.created_at, 10)) AS date) day
        WHERE di.order_item_id = i.id
      ) acc WHERE acc.total >= i.quantity - 0.000001
    ) done ON true
    GROUP BY i.order_id
  `).all();
  return new Map(rows.map((r) => [r.order_id, r.date]));
}

// Minutos desde lo último que registró Logística en cualquier pedido (un despacho nuevo o eliminado), o null.
// Los despachos anteriores al historial (order_events) cuentan por su propia fecha de registro.
async function minutesSinceLogistics() {
  const row = await db.prepare(`
    SELECT (EXTRACT(EPOCH FROM now() - GREATEST(
      (SELECT MAX(created_at) FROM order_events WHERE kind = 'despacho'),
      (SELECT MAX(created_at)::timestamp AT TIME ZONE 'America/Guayaquil' FROM order_dispatches)
    )) / 60)::float8 AS minutes
  `).get();
  return row.minutes;
}

// Pantalla de presentación: solo pedidos con saldo por despachar, lo más urgente primero.
// ?vista=entregados: en su lugar, los despachados por completo en los últimos días · ?vista=cumplimiento&mes=<AAAA-MM>:
// entregas a tiempo del mes · ?vista=provincia: una línea por provincia · ?provincia=<clave>: solo los pedidos de esa provincia ·
// ?color=<nivel>: solo ese color.
router.get('/', requirePermission('triage', 'consultar'), asyncHandler(async (req, res) => {
  const today = todayInEcuador();
  const dates = await completionDates();
  const all = (await getOrdersWithProgress()).map((o) => {
    const order = { ...o, deliveredOn: dates.get(o.id) };
    return { ...order, compliance: complianceOf(order, today) };
  });
  const pending = all.filter((o) => o.triage).sort(compareByTriage);
  const isDelivered = req.query.vista === 'entregados';
  const isCompliance = req.query.vista === 'cumplimiento';
  const isQueue = !isDelivered && !isCompliance;
  const province = (isQueue && groupByProvince(pending).find((p) => p.key === req.query.provincia)) || null;
  const color = (isQueue && TRIAGE_LEVELS.find((l) => l.key === req.query.color)) || null;
  // Los totales y los cuadros de color cuentan todos los pedidos de la vista; el color solo filtra las líneas.
  const inView = province ? province.orders : pending;
  const orders = color ? inView.filter((o) => o.triage.key === color.key) : inView;
  // «ciudad»: direcciones guardadas de cuando la vista era por ciudad.
  const byProvince = !province && ['provincia', 'ciudad'].includes(req.query.vista);
  const allInView = province ? all.filter((o) => (cityKey(provinceOf(o.city, o.client_province)) || 'sin_provincia') === province.key) : all;
  const summary = summarize(allInView, await ordersDispatchedOn(today));
  // Enlace a la pantalla con los filtros actuales, cambiando los que se indiquen ('' lo quita). Desde «Entregados»,
  // el total y los colores llevan a los pedidos por entregar.
  const urlWith = (changes) => {
    const filters = { vista: byProvince ? 'provincia' : '', provincia: province?.key || '', color: color?.key || '', ...changes };
    const params = new URLSearchParams(Object.entries(filters).filter(([, value]) => value));
    return params.size ? `/triage?${params}` : '/triage';
  };
  const limits = await loadTriageLimits();
  const thisMonth = today.slice(0, 7);
  let compliance = null;
  if (isCompliance) {
    const month = parseMonth(req.query.mes, today);
    const due = dueInMonth(all, month);
    const next = shiftMonth(month, 1);
    compliance = {
      label: monthLabel(month), prev: shiftMonth(month, -1),
      // Sin mes en la dirección, la pantalla sigue siempre el mes actual. null: no hay mes siguiente.
      next: month === thisMonth ? null : (next === thisMonth ? '' : next),
      summary: summarizeCompliance(due), provinces: complianceByProvince(due), sellers: complianceBySeller(due)
    };
  }
  res.render('triage/index', {
    lastLogistics: agoText(await minutesSinceLogistics()),
    compliance, monthCompliance: summarizeCompliance(dueInMonth(allInView, thisMonth)), monthName: monthLabel(thisMonth).split(' ')[0].toLowerCase(),
    delivered: isDelivered ? recentlyDelivered(all, today) : null, DELIVERED_DAYS, pageSeconds: limits.pageSeconds,
    summary, orders, provinces: groupByProvince(orders), province, color, byProvince, urlWith, STALLED_DAYS, triageCounts: countByTriage(inView),
    TRIAGE_LEVELS: levelsFor(province ? limits.ofProvince(province.label) : limits.general), ownLimits: !province && limits.provinceDays.size > 0
  });
}));

// ---------------------------------------------------------------- Configuración: días de entrega por provincia y segundos por página

const CONFIG_URL = '/triage/configuracion';
const goConfig = (res, key, text) => res.redirect(`${CONFIG_URL}?${key}=${encodeURIComponent(text)}`);

// Las provincias del Ecuador con sus días propios (null = general) y sus pedidos por entregar.
// unknown: pedidos por entregar de los que no se sabe la provincia; usan el plazo general.
async function listProvinces(provinceDays) {
  const rows = await db.prepare(`
    SELECT o.city, c.province AS client_province
    FROM sales_orders o LEFT JOIN people c ON c.id = o.client_id
    WHERE o.dispatch_stage IS DISTINCT FROM 'completo'
  `).all();
  const pending = new Map();
  let unknown = 0;
  rows.forEach((r) => {
    const province = provinceOf(r.city, r.client_province);
    if (province) pending.set(province, (pending.get(province) || 0) + 1);
    else unknown += 1;
  });
  const provinces = [...PROVINCES].sort((a, b) => a.localeCompare(b, 'es')).map((province) => ({
    key: cityKey(province), province,
    pending: pending.get(province) || 0, days: provinceDays.get(province) ?? null
  }));
  return { provinces, unknown };
}

router.get('/configuracion', requirePermission('triage_config', 'consultar'), asyncHandler(async (req, res) => {
  const { general, pageSeconds, provinceDays } = await loadTriageLimits();
  const { provinces, unknown } = await listProvinces(provinceDays);
  res.render('triage/config', { general, pageSeconds, PAGE_SECONDS, provinces, unknown });
}));

router.post('/configuracion', requirePermission('triage_config', 'modificar'), asyncHandler(async (req, res) => {
  const { limits, error } = parseLimits(req.body);
  if (error) return goConfig(res, 'error', error);
  const page = parsePageSeconds(req.body.page_seconds);
  if (page.error) return goConfig(res, 'error', page.error);
  const { general, pageSeconds, provinceDays } = await loadTriageLimits();
  const provinces = parseProvinceDays(req.body, (await listProvinces(provinceDays)).provinces);
  if (provinces.error) return goConfig(res, 'error', provinces.error);
  await saveTriageLimits(limits, page.pageSeconds, provinces.changes);
  const changes = provinces.changes.map((p) => `${p.province}: ${p.days === null ? 'general' : `rojo hasta ${p.days} días`}`);
  if (['red', 'orange', 'blue'].some((k) => limits[k] !== general[k])) {
    changes.unshift(`general: rojo hasta ${limits.red}, naranja hasta ${limits.orange}, azul hasta ${limits.blue} días`);
  }
  if (page.pageSeconds !== pageSeconds) changes.unshift(`cambio de página cada ${page.pageSeconds} segundos`);
  if (changes.length) await logActivity(req, `Cambió la configuración del triage (${changes.join('; ')})`);
  return goConfig(res, 'ok', changes.length ? 'Cambios guardados.' : 'No había cambios por guardar.');
}));

export default router;
