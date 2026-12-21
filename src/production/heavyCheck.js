// Aviso «¿Seguro?» del registro de producción: el neto pasa de 2 × kg por parada (se reenvía con confirm_heavy).
// Lo usan el Registro de producción y el Modo operador.
import { DispatchError } from './dispatchStore.js';
import { isHeavy, netWeight } from './records.js';
import { orderInfos } from './recordStore.js';

export class HeavyWarning extends DispatchError {
  constructor(net, perStop) {
    super(`El peso neto (${net} kg) es más del doble de los kg por parada (${perStop} kg). ¿Es correcto?`);
    this.net = net;
    this.perStop = perStop;
  }
}

export async function heavyCheck(tx, body, productionOrderId) {
  if (body.confirm_heavy) return;
  const info = (await orderInfos(tx, [productionOrderId]))[productionOrderId];
  if (!info || info.process === 'sellado') return;
  const tare = body.tare_apply ? await tx.prepare(body.tare_id
    ? 'SELECT kg FROM production_tares WHERE id = ?' : `SELECT kg FROM production_tares WHERE area = ? AND active ORDER BY is_default DESC, id LIMIT 1`)
    .get(body.tare_id ? Number(body.tare_id) : info.process) : null;
  const w = netWeight({ gross: body.gross, applyTare: Boolean(tare), tareKg: tare?.kg });
  if (!w.error && isHeavy(w.net, info.kgPerStop)) throw new HeavyWarning(w.net, info.kgPerStop);
}
