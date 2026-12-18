// Cola de reintentos: avanza las facturas firmadas que el SRI no respondió y los correos que faltan.
// No consulta la base a intervalos cortos: duerme hasta el próximo intento programado (como máximo
// 30 minutos) y la emisión lo despierta con wakeWorker().
import db from '../db/index.js';
import { logActivity } from '../activityLog.js';
import { PENDING_STATUSES } from './catalogs.js';
import { deliverInvoice } from './delivery.js';
import { processInvoice } from './invoiceStore.js';
import { createSriClient } from './sriClient.js';

const PENDING_SQL = PENDING_STATUSES.map((s) => `'${s}'`).join(', ');
const MAX_SLEEP_MS = 30 * 60000;
const MIN_SLEEP_MS = 5000;

export const sriClient = createSriClient();
let timer = null;
let running = false;
let started = false;

// Una pasada por lo que ya toca. Exportada para las pruebas.
export async function runQueue(client = sriClient, options = {}) {
  const due = await db.prepare(`
    SELECT id, number FROM invoices WHERE status IN (${PENDING_SQL}) AND next_retry_at <= now() AND (locked_until IS NULL OR locked_until < now())
    ORDER BY next_retry_at LIMIT 20
  `).all();
  for (const { id, number } of due) {
    try {
      const { status, busy } = await processInvoice(id, { client, ...options });
      if (!busy && !PENDING_STATUSES.includes(status)) await logActivity({}, `Factura ${number}: el SRI respondió en un reintento automático (${status})`);
    } catch (err) {
      console.error(`Factura ${number}: falló el reintento.`, err);
    }
  }
  // Correos que quedaron pendientes porque el servidor se detuvo justo después de la autorización.
  for (const { id } of await db.prepare('SELECT id FROM invoices WHERE email_pending ORDER BY id LIMIT 20').all()) {
    try {
      await deliverInvoice(id);
    } catch (err) {
      console.error(`Factura #${id}: falló el correo.`, err);
    }
  }
}

async function tick() {
  timer = null;
  if (running) return;
  running = true;
  let wait = MAX_SLEEP_MS;
  try {
    await runQueue();
    const { ms } = await db.prepare(`
      SELECT EXTRACT(EPOCH FROM MIN(GREATEST(next_retry_at, COALESCE(locked_until, next_retry_at))) - now()) * 1000 AS ms
      FROM invoices WHERE status IN (${PENDING_SQL})
    `).get();
    if (ms !== null) wait = Math.min(MAX_SLEEP_MS, Math.max(MIN_SLEEP_MS, Number(ms)));
  } catch (err) {
    console.error('Cola de facturación electrónica:', err);
    wait = 60000;
  } finally {
    running = false;
    schedule(wait);
  }
}

function schedule(ms) {
  if (!started) return;
  clearTimeout(timer);
  timer = setTimeout(tick, ms);
  timer.unref();
}

export function startWorker() {
  if (started) return;
  started = true;
  schedule(MIN_SLEEP_MS);
}

// Hay una factura nueva en la cola: se revisa pronto en lugar de esperar el próximo turno.
export const wakeWorker = () => schedule(MIN_SLEEP_MS);
