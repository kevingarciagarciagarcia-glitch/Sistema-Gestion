import { Router } from 'express';
import db from '../db/index.js';
import { requirePermission } from '../auth.js';
import { asyncHandler } from '../asyncHandler.js';
import { logActivity } from '../activityLog.js';
import { PROVINCES, CITIES_BY_PROVINCE } from '../ecuadorCities.js';
import { WEEKDAYS } from '../personFields.js';
import { icon } from '../transportIcons.js';
import {
  MAX_DEPARTURE_TIMES,
  MAX_DESTINATIONS,
  MAX_RATES,
  describeDays,
  parseTransportForm
} from '../transportFields.js';

const router = Router();

// Sugerencias para los destinos: todas las ciudades de Ecuador.
const CITY_SUGGESTIONS = [...new Set(PROVINCES.flatMap((p) => CITIES_BY_PROVINCE[p]))].sort((a, b) => a.localeCompare(b, 'es'));

async function getTransport(id) {
  const transport = await db.prepare('SELECT * FROM transports WHERE id = ?').get(id);
  if (!transport) return null;
  transport.destinations = (await db.prepare('SELECT name FROM transport_destinations WHERE transport_id = ? ORDER BY position').all(id)).map((d) => d.name);
  transport.rates = await db.prepare('SELECT unit, price FROM transport_rates WHERE transport_id = ? ORDER BY position').all(id);
  return transport;
}

// Reconstruye lo que se escribió para no perderlo cuando hay un error.
function transportFromBody(body, base = {}) {
  const asList = (v) => (Array.isArray(v) ? v : v && typeof v === 'object' ? Object.values(v) : v ? [v] : []);
  return {
    ...base,
    id_number: body.id_number, name: body.name, contact_name: body.contact_name, contact_phone: body.contact_phone,
    location_url: body.location_url, service_from: body.service_from, service_to: body.service_to,
    departure_days: asList(body.departure_days).join(','),
    reception_from: body.reception_from, reception_to: body.reception_to,
    departure_times: asList(body.departure_times).filter(Boolean).join(','),
    insured: body.insured === '1' ? 1 : 0,
    destinations: asList(body.destinations).filter((d) => String(d).trim()),
    rates: asList(body.rates),
    rate_count: body.rate_count
  };
}

function renderForm(res, transport, formError = null, status = 200) {
  res.status(status).render('people/transport-form', {
    transport, formError, icon, WEEKDAYS, CITY_SUGGESTIONS, MAX_RATES, MAX_DESTINATIONS, MAX_DEPARTURE_TIMES
  });
}

async function saveChildren(tx, transportId, destinations, rates) {
  await tx.prepare('DELETE FROM transport_destinations WHERE transport_id = ?').run(transportId);
  await tx.prepare('DELETE FROM transport_rates WHERE transport_id = ?').run(transportId);
  for (let i = 0; i < destinations.length; i += 1) {
    await tx.prepare('INSERT INTO transport_destinations (transport_id, position, name) VALUES (?, ?, ?)').run(transportId, i + 1, destinations[i]);
  }
  for (let i = 0; i < rates.length; i += 1) {
    await tx.prepare('INSERT INTO transport_rates (transport_id, position, unit, price) VALUES (?, ?, ?, ?)').run(transportId, i + 1, rates[i].unit, rates[i].price);
  }
}

router.get('/', requirePermission('transportes', 'consultar'), asyncHandler(async (req, res) => {
  const search = req.query.q?.trim() || '';
  const transportFilter = Number(req.query.transporte) || null;
  const destinationFilter = req.query.destino?.trim() || '';
  const like = `%${search}%`;
  const transports = await db.prepare(`
    SELECT t.*,
      (SELECT string_agg(d.name, ', ' ORDER BY d.position) FROM transport_destinations d WHERE d.transport_id = t.id) AS destinations
    FROM transports t
    WHERE (t.code ILIKE ? OR t.name ILIKE ? OR COALESCE(t.id_number, '') ILIKE ? OR t.contact_name ILIKE ?
       OR EXISTS (SELECT 1 FROM transport_destinations d WHERE d.transport_id = t.id AND d.name ILIKE ?))
      AND (?::int IS NULL OR t.id = ?::int)
      AND (?::text = '' OR EXISTS (SELECT 1 FROM transport_destinations d WHERE d.transport_id = t.id AND lower(d.name) = lower(?::text)))
    ORDER BY t.name
  `).all(like, like, like, like, like, transportFilter, transportFilter, destinationFilter, destinationFilter);

  // Opciones de los filtros: todos los transportes y todos los destinos registrados.
  const transportOptions = await db.prepare('SELECT id, code, name FROM transports ORDER BY name').all();
  const destinationOptions = (await db.prepare(`
    SELECT MIN(name) AS name FROM transport_destinations GROUP BY lower(name) ORDER BY lower(MIN(name))
  `).all()).map((d) => d.name);

  res.render('people/transports-list', {
    transports, search, describeDays, transportOptions, destinationOptions,
    filters: { transporte: transportFilter, destino: destinationFilter }
  });
}));

router.get('/new', requirePermission('transportes', 'agregar'), (req, res) => {
  renderForm(res, null);
});

router.post('/', requirePermission('transportes', 'agregar'), asyncHandler(async (req, res) => {
  const { transport: t, destinations, rates, error } = parseTransportForm(req.body);
  if (error) return renderForm(res, transportFromBody(req.body), error, 400);

  const tx = await db.beginTransaction();
  let created;
  try {
    created = await tx.prepare(`
      INSERT INTO transports (id_number, name, contact_name, contact_phone, location_url, service_from, service_to,
        departure_days, reception_from, reception_to, departure_times, insured)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      RETURNING id, code
    `).get(
      t.id_number, t.name, t.contact_name, t.contact_phone, t.location_url, t.service_from, t.service_to,
      t.departure_days, t.reception_from, t.reception_to, t.departure_times, t.insured
    );
    await saveChildren(tx, created.id, destinations, rates);
    await tx.commit();
  } catch (err) {
    await tx.rollback();
    throw err;
  }

  await logActivity(req, `Creó el transporte ${created.code} "${t.name}"`);
  res.redirect(`/personas/transportes/${created.id}?ok=${encodeURIComponent(`Transporte ${created.code} guardado`)}`);
}));

router.get('/:id', requirePermission('transportes', 'consultar'), asyncHandler(async (req, res) => {
  const transport = await getTransport(req.params.id);
  if (!transport) return res.redirect('/personas/transportes');
  res.render('people/transport-detail', { transport, describeDays, icon, WEEKDAYS });
}));

router.get('/:id/edit', requirePermission('transportes', 'modificar'), asyncHandler(async (req, res) => {
  const transport = await getTransport(req.params.id);
  if (!transport) return res.redirect('/personas/transportes');
  transport.rate_count = transport.rates.length;
  renderForm(res, transport);
}));

router.post('/:id', requirePermission('transportes', 'modificar'), asyncHandler(async (req, res) => {
  const existing = await db.prepare('SELECT id, code FROM transports WHERE id = ?').get(req.params.id);
  if (!existing) return res.redirect('/personas/transportes');

  const { transport: t, destinations, rates, error } = parseTransportForm(req.body);
  if (error) return renderForm(res, transportFromBody(req.body, existing), error, 400);

  const tx = await db.beginTransaction();
  try {
    await tx.prepare(`
      UPDATE transports
      SET id_number = ?, name = ?, contact_name = ?, contact_phone = ?, location_url = ?, service_from = ?, service_to = ?,
          departure_days = ?, reception_from = ?, reception_to = ?, departure_times = ?, insured = ?
      WHERE id = ?
    `).run(
      t.id_number, t.name, t.contact_name, t.contact_phone, t.location_url, t.service_from, t.service_to,
      t.departure_days, t.reception_from, t.reception_to, t.departure_times, t.insured, existing.id
    );
    await saveChildren(tx, existing.id, destinations, rates);
    await tx.commit();
  } catch (err) {
    await tx.rollback();
    throw err;
  }

  await logActivity(req, `Editó el transporte ${existing.code} "${t.name}"`);
  res.redirect(`/personas/transportes/${existing.id}?ok=${encodeURIComponent('Cambios guardados')}`);
}));

router.post('/:id/delete', requirePermission('transportes', 'eliminar'), asyncHandler(async (req, res) => {
  const transport = await db.prepare('SELECT code, name FROM transports WHERE id = ?').get(req.params.id);
  if (transport) {
    await db.prepare('DELETE FROM transports WHERE id = ?').run(req.params.id);
    await logActivity(req, `Eliminó el transporte ${transport.code} "${transport.name}"`);
  }
  res.redirect('/personas/transportes');
}));

export default router;
