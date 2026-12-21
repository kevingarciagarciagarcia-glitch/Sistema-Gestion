// Tarea horaria de Tickets (igual que proformaExpiry.js):
// - «Tienes un ticket resuelto por valorar»: al autor, desde el día siguiente al Resuelto, una vez al día.
// - «Valora los módulos de este periodo»: al inicio de cada periodo, si la configuración lo pide.
// Las fechas se cuentan en la zona horaria de Ecuador.
import { todayInEcuador } from './orderDetails.js';
import { remindPendingRatings } from './ticketsStore.js';
import { remindPeriodStart } from './ratingsStore.js';

const CHECK_EVERY_MS = 60 * 60000;
const FIRST_CHECK_MS = 20000;

export async function runTicketReminders(today = todayInEcuador()) {
  const pending = await remindPendingRatings(today);
  const period = await remindPeriodStart(today);
  return { pending, period };
}

let timer = null;

async function tick() {
  try {
    const { pending, period } = await runTicketReminders();
    if (pending || period) console.log(`Avisos de tickets: ${pending} por valorar, ${period} recordatorios de valoración`);
  } catch (err) {
    console.error('Recordatorios de tickets:', err);
  }
  timer = setTimeout(tick, CHECK_EVERY_MS);
  timer.unref();
}

export function startTicketReminders() {
  if (timer) return;
  timer = setTimeout(tick, FIRST_CHECK_MS);
  timer.unref();
}
