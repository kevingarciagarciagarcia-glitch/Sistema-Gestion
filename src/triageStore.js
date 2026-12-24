// Configuración del triage en la base: plazo general, días de entrega por provincia y segundos por página. Las reglas están en orderTriage.js.
import db from './db/index.js';
import { limitsForRedDays, provinceOf } from './orderTriage.js';

// { general, pageSeconds, provinceDays: Map(provincia → días para rojo), ofProvince(provincia), of(ciudad, provinciaDelCliente) }:
// ofProvince y of devuelven los plazos de la provincia, o los generales si no tiene días propios o no se sabe cuál es.
export async function loadTriageLimits(executor = db) {
  const row = await executor.prepare('SELECT * FROM triage_settings WHERE id = 1').get();
  const general = { red: row.red_days, orange: row.orange_days, blue: row.blue_days };
  const rows = await executor.prepare('SELECT province, red_days FROM triage_province_days').all();
  const provinceDays = new Map(rows.map((r) => [r.province, r.red_days]));
  const ofProvince = (province) => (provinceDays.has(province) ? limitsForRedDays(provinceDays.get(province), general) : general);
  return {
    general,
    pageSeconds: row.page_seconds,
    provinceDays,
    ofProvince,
    of: (city, clientProvince) => ofProvince(provinceOf(city, clientProvince))
  };
}

// general: { red, orange, blue }; provinces: [{ province, days }] con las que cambiaron (days null = usa el general).
export async function saveTriageLimits(general, pageSeconds, provinces) {
  const tx = await db.beginTransaction();
  try {
    await tx.prepare('UPDATE triage_settings SET red_days = ?, orange_days = ?, blue_days = ?, page_seconds = ? WHERE id = 1')
      .run(general.red, general.orange, general.blue, pageSeconds);
    for (const p of provinces) {
      if (p.days === null) {
        await tx.prepare('DELETE FROM triage_province_days WHERE province = ?').run(p.province);
      } else {
        await tx.prepare(`
          INSERT INTO triage_province_days (province, red_days) VALUES (?, ?)
          ON CONFLICT (province) DO UPDATE SET red_days = EXCLUDED.red_days
        `).run(p.province, p.days);
      }
    }
    await tx.commit();
  } catch (err) {
    await tx.rollback();
    throw err;
  }
}
