// Producción › Planificar producción: tablero de despacho por máquina.
import express, { Router } from 'express';
import db from '../db/index.js';
import { hasPermission, requirePermission } from '../auth.js';
import { asyncHandler } from '../asyncHandler.js';
import { logActivity } from '../activityLog.js';
import { MACHINE_TYPES, machineCode } from '../production/machineSpecs.js';
import {
  OPERATIONAL_KEYS, OPERATIONAL_STATUSES, PROCESS_BY_MACHINE_TYPE, STATUS_LABELS, cleanIds
} from '../production/dispatch.js';
import { nextShiftsByOrder } from '../production/shiftStore.js';
import { progressByOrders } from '../production/recordStore.js';
import { progressLabel } from '../production/records.js';
import {
  DispatchError, ORDER_SUMMARY_SELECT, autoStopMachines, completeActive, machineHeader, orderCard, orderGates, removeOrder,
  reassignOrder, reorderQueue, scheduleOrders, setOperationalStatus, shutdownPlant, unlockPct
} from '../production/dispatchStore.js';

const router = Router();
router.use(express.json({ limit: '50kb' }));

const PROCESS_LABELS = { extrusion: 'Extrusión', impresion: 'Impresión', sellado: 'Sellado' };

// Máquinas con su OP activa (dentro) y su cola (debajo). ids vacío = todas.
async function boardData(ids) {
  await autoStopMachines(db);
  const machines = await db.prepare(`
    SELECT * FROM machines WHERE (?::int[] IS NULL OR id = ANY(?::int[])) ORDER BY type, number
  `).all(ids.length ? ids : null, ids.length ? ids : null);
  const machineIds = machines.map((m) => m.id);
  const rows = machineIds.length ? await db.prepare(`
    ${ORDER_SUMMARY_SELECT.replace('FROM production_orders po', ', ma.machine_id, ma.queue_position, ma.started_at FROM production_orders po JOIN machine_assignments ma ON ma.production_order_id = po.id')}
    WHERE ma.machine_id = ANY(?)
    ORDER BY ma.machine_id, ma.queue_position
  `).all(machineIds) : [];
  const shiftsByOrder = await nextShiftsByOrder(db, rows.map((r) => r.production_order_id));
  const progress = await progressByOrders(db, rows.filter((r) => r.queue_position === 0).map((r) => r.production_order_id));
  const gates = await orderGates(db, rows.filter((r) => r.queue_position > 0).map((r) => r.production_order_id));
  const typeOrder = Object.fromEntries(MACHINE_TYPES.map((t, i) => [t.key, i]));
  return machines
    .sort((a, b) => (typeOrder[a.type] ?? 99) - (typeOrder[b.type] ?? 99) || a.number - b.number)
    .map((m) => {
      const mine = rows.filter((r) => r.machine_id === m.id).map((r) => {
        const p = progress[r.production_order_id];
        return {
          ...orderCard(r), next_shift: shiftsByOrder[r.production_order_id] || null,
          record: p ? { label: progressLabel(r.process, p), pct: p.pct } : null,
          locked: gates[r.production_order_id]?.enabled === false ? gates[r.production_order_id].reason : null
        };
      });
      return { ...machineHeader(m), active_order: mine.find((o) => o.position === 0) || null, queue: mine.filter((o) => o.position > 0) };
    });
}

async function pendingCounts() {
  const rows = await db.prepare(`
    SELECT process, COUNT(*)::int AS n FROM production_orders WHERE status = 'pendiente' GROUP BY process
  `).all();
  return Object.fromEntries(rows.map((r) => [r.process, r.n]));
}

router.get('/', requirePermission('planificar_produccion', 'consultar'), asyncHandler(async (req, res) => {
  res.render('production/plan-board', {
    machines: await boardData([]),
    pending: await pendingCounts(),
    machineTypes: MACHINE_TYPES,
    operationalStatuses: OPERATIONAL_STATUSES,
    processLabels: PROCESS_LABELS,
    statusLabels: STATUS_LABELS,
    unlockPct: await unlockPct(db),
    canModify: hasPermission(req.user, 'planificar_produccion', 'modificar'),
    canShutdown: hasPermission(req.user, 'apagar_planta', 'modificar'),
    canSeeShifts: hasPermission(req.user, 'planificar_turnos', 'consultar'),
    canRecord: hasPermission(req.user, 'registrar_produccion', 'consultar'),
    canSeeMachines: hasPermission(req.user, 'maquinas', 'consultar'),
    canOpenOrders: hasPermission(req.user, 'ordenes_produccion', 'consultar')
  });
}));

router.get('/datos', requirePermission('planificar_produccion', 'consultar'), asyncHandler(async (req, res) => {
  const ids = cleanIds(String(req.query.maquinas || '').split(',').filter(Boolean));
  res.json({ machines: await boardData(ids), pending: await pendingCounts() });
}));

// OP pendientes del proceso de una máquina (ventana «Programar»).
router.get('/maquinas/:id/pendientes', requirePermission('planificar_produccion', 'consultar'), asyncHandler(async (req, res) => {
  const machine = await db.prepare('SELECT * FROM machines WHERE id = ?').get(Number(req.params.id) || 0);
  if (!machine) return res.status(404).json({ error: 'No se encontró la máquina' });
  const process = PROCESS_BY_MACHINE_TYPE[machine.type];
  if (!process) return res.json({ machine: machineHeader(machine), orders: [], message: 'No hay órdenes de este proceso' });
  const rows = await db.prepare(`
    ${ORDER_SUMMARY_SELECT}
    WHERE po.process = ? AND po.status = 'pendiente'
      AND NOT EXISTS (SELECT 1 FROM machine_assignments ma WHERE ma.production_order_id = po.id)
    ORDER BY so.delivery_date NULLS LAST, po.id
  `).all(process);
  // Las OP apagadas se pueden programar (quedan en cola); van al final con el motivo.
  const gates = await orderGates(db, rows.map((r) => r.production_order_id));
  const orders = rows.map((r) => {
    const g = gates[r.production_order_id];
    return { ...orderCard(r), locked: g?.enabled === false ? g.reason : null };
  });
  orders.sort((a, b) => Number(Boolean(a.locked)) - Number(Boolean(b.locked)));
  res.json({ machine: machineHeader(machine), orders });
}));

// Ejecuta una operación del tablero en una transacción y responde JSON.
function action(handler) {
  return asyncHandler(async (req, res) => {
    const tx = await db.beginTransaction();
    let result;
    try {
      result = await handler(tx, req);
      await tx.commit();
    } catch (error) {
      await tx.rollback();
      if (error instanceof DispatchError) return res.status(400).json({ error: error.message });
      if (error.code === '23505') return res.status(409).json({ error: 'Otra persona cambió esta cola al mismo tiempo. Actualiza la vista e inténtalo de nuevo.' });
      throw error;
    }
    if (result?.log) await logActivity(req, result.log);
    // Avisos de la transacción: OP apagadas que se saltaron, OP que se habilitaron, etc.
    const message = [result?.message, ...(tx.notices || [])].filter(Boolean).join(' ') || null;
    res.json({ ok: true, message, notices: tx.notices || [] });
  });
}

const codeOf = async (tx, id) => (await tx.prepare(`
  SELECT COALESCE(eo.extrusion_code, io.impresion_code, se.sellado_code) AS code FROM production_orders po
  LEFT JOIN extrusion_orders eo ON eo.production_order_id = po.id
  LEFT JOIN impresion_orders io ON io.production_order_id = po.id
  LEFT JOIN sellado_orders se ON se.production_order_id = po.id WHERE po.id = ?
`).get(id))?.code || `OP ${id}`;

const machineLabel = (m) => machineCode(m.type, m.number);
const canModify = requirePermission('planificar_produccion', 'modificar');

router.post('/maquinas/:id/programar', canModify, action(async (tx, req) => {
  const ids = cleanIds(req.body.ids);
  const { machine, entered, prepared, locked } = await scheduleOrders(tx, Number(req.params.id), ids, req.user.id);
  const codes = [];
  for (const id of ids) codes.push(await codeOf(tx, id));
  const label = machineLabel(machine);
  return {
    log: `Programó en ${label}: ${codes.join(', ')}`,
    message: `${ids.length === 1 ? 'Se programó 1 orden' : `Se programaron ${ids.length} órdenes`} en ${label}${entered ? `; ${await codeOf(tx, entered)} entró a la máquina` : ''}.${prepared ? ` ${label} pasó a «En preparación»: pulsa «Iniciar producción» cuando esté lista.` : ''}${locked.length ? ` 🔒 En cola sin subir a producción hasta habilitarse: ${locked.map((l) => `${l.code} (${l.reason})`).join('; ')}.` : ''}`
  };
}));

router.post('/maquinas/:id/completar', canModify, action(async (tx, req) => {
  const { machine, finished, entered } = await completeActive(tx, Number(req.params.id), req.user.id);
  const label = machineLabel(machine);
  const done = await codeOf(tx, finished);
  return {
    log: `Completó ${done} en ${label}`,
    message: `${done} terminada en ${label}.${entered ? ` Entró ${await codeOf(tx, entered)}.` : ''}`
  };
}));

router.post('/maquinas/:id/cola', canModify, action(async (tx, req) => {
  const orden = req.body.orden !== undefined ? cleanIds(req.body.orden) : null;
  const productionOrderId = Number(req.body.production_order_id) || null;
  const { machine } = await reorderQueue(tx, Number(req.params.id), { orden, productionOrderId, position: req.body.position });
  return { log: `Reordenó la cola de ${machineLabel(machine)}` };
}));

router.post('/maquinas/:id/quitar', canModify, action(async (tx, req) => {
  const productionOrderId = Number(req.body.production_order_id) || 0;
  const assignment = await tx.prepare('SELECT machine_id, queue_position FROM machine_assignments WHERE production_order_id = ?').get(productionOrderId);
  if (!assignment || assignment.machine_id !== Number(req.params.id)) throw new DispatchError('La orden no está en esta máquina');
  if (assignment.queue_position === 0) throw new DispatchError('La orden ya está en ejecución; usa Completar o cambia su estado en la ficha.');
  const { machine } = await removeOrder(tx, productionOrderId, 'pendiente');
  const code = await codeOf(tx, productionOrderId);
  return { log: `Quitó ${code} de la cola de ${machineLabel(machine)}`, message: `${code} volvió a Pendiente.` };
}));

router.post('/reasignar', canModify, action(async (tx, req) => {
  const productionOrderId = Number(req.body.production_order_id) || 0;
  const { origin, target } = await reassignOrder(tx, productionOrderId, Number(req.body.machine_id) || 0, Number(req.body.position) || null, req.user.id);
  const code = await codeOf(tx, productionOrderId);
  return { log: `Reasignó ${code} de ${machineLabel(origin)} a ${machineLabel(target)}`, message: `${code} pasó a ${machineLabel(target)}.` };
}));

router.post('/maquinas/:id/estado', canModify, action(async (tx, req) => {
  const status = String(req.body.operational_status || '');
  if (!OPERATIONAL_KEYS.includes(status)) throw new DispatchError('Estado de máquina no válido');
  const { machine, entered } = await setOperationalStatus(tx, Number(req.params.id), status);
  const label = OPERATIONAL_STATUSES.find((s) => s.key === status).label;
  const start = req.body.iniciar && status === 'en_marcha';
  return {
    log: start ? `Inició producción en ${machineLabel(machine)}` : `Cambió ${machineLabel(machine)} a «${label}»`,
    message: `${machineLabel(machine)}: ${label}.${entered ? ` Entró ${await codeOf(tx, entered)}.` : ''}`
  };
}));

// «Apagar planta»: todas las máquinas de todas las áreas quedan detenidas (solo el encargado).
router.post('/apagar-planta', requirePermission('apagar_planta', 'modificar'), action(async (tx) => {
  const { stopped, maintenance } = await shutdownPlant(tx);
  const codes = stopped.map(machineLabel);
  const kept = maintenance.length ? ` ${maintenance.map(machineLabel).join(', ')} ${maintenance.length === 1 ? 'sigue' : 'siguen'} en mantenimiento.` : '';
  return {
    log: `Apagó la planta: ${codes.length ? codes.join(', ') : 'ninguna máquina'} detenidas`,
    message: `Planta apagada: ${codes.length === 1 ? '1 máquina detenida' : `${codes.length} máquinas detenidas`}.${kept} Las órdenes siguen en sus máquinas y colas.`
  };
}));

export default router;
