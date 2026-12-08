import test from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import {
  BRANCH_COLUMNS,
  CLIENT_COLUMNS,
  buildClientTemplate,
  parseClientWorkbook,
  parseDeliveryDays,
  parseTime
} from '../src/peopleImport.js';

const sellers = [{ id: 7, name: 'Pedro Vendedor' }];
const context = (existing = []) => ({ sellers, existingIds: new Map(existing) });

const goodClient = {
  type: 'Natural', id_number: '0912345678', name: 'Juan Pérez', commercial_name: '', phone: '0991234567',
  email: 'juan@correo.com', province: 'guayas', city: 'GUAYAQUIL', address: 'Av. 1', payment_days: '',
  credit_amount: '1500.5', client_category: 'mayorista', seller: 'pedro vendedor', invoice_cutoff_day: '15',
  delivery_contact: 'María', delivery_phone: '0987654321', delivery_days: 'Lunes a Viernes',
  delivery_time_from: '08:00', delivery_time_to: '17:30', delivery_address: 'Bodega Norte'
};

// Llena la plantilla descargada y la vuelve a leer como si se subiera.
async function upload(clients, branches = []) {
  const workbook = buildClientTemplate(sellers);
  const clientSheet = workbook.getWorksheet('Clientes');
  clients.forEach((c) => clientSheet.addRow(CLIENT_COLUMNS.map((col) => c[col.key] ?? '')));
  const branchSheet = workbook.getWorksheet('Sucursales');
  branches.forEach((b) => branchSheet.addRow(BRANCH_COLUMNS.map((col) => b[col.key] ?? '')));
  const buffer = await workbook.xlsx.writeBuffer();
  return parseClientWorkbook(buffer, context());
}

test('the template has the import sheets, examples and lists', async () => {
  const workbook = buildClientTemplate(sellers);
  assert.deepEqual(workbook.worksheets.map((ws) => ws.name),
    ['Clientes', 'Sucursales', 'Ejemplo clientes', 'Ejemplo sucursales', 'Instrucciones', 'Listas', 'Ciudades']);
  assert.equal(workbook.getWorksheet('Clientes').getCell('A1').value, 'Tipo de persona');
  assert.equal(workbook.getWorksheet('Ejemplo clientes').getCell('M2').value, 'Pedro Vendedor');
});

test('the filled examples import without errors', async () => {
  const workbook = buildClientTemplate(sellers);
  const copy = (from, to) => workbook.getWorksheet(from).eachRow((row, n) => {
    if (n > 1) workbook.getWorksheet(to).addRow(row.values.slice(1));
  });
  copy('Ejemplo clientes', 'Clientes');
  copy('Ejemplo sucursales', 'Sucursales');
  const result = await parseClientWorkbook(await workbook.xlsx.writeBuffer(), context());
  assert.deepEqual(result.errors, []);
  assert.equal(result.people.length, 2);
  assert.equal(result.people[1].branches.length, 2);
});

test('a valid client is normalized like the Personas form', async () => {
  const { errors, people } = await upload([goodClient]);
  assert.deepEqual(errors, []);
  const [{ general, client, branches }] = people;
  assert.equal(general.cedula, '0912345678');
  assert.equal(general.commercial_name, 'Juan Pérez');
  assert.equal(general.province, 'Guayas');
  assert.equal(general.city, 'Guayaquil');
  assert.equal(client.payment_days, 0);
  assert.equal(client.credit_amount, 1500.5);
  assert.equal(client.client_category, 'Mayorista');
  assert.equal(client.seller_id, 7);
  assert.equal(client.delivery_days, 'lun,mar,mie,jue,vie');
  assert.equal(client.has_branches, 0);
  assert.deepEqual(branches, []);
});

test('empty and invalid cells are reported with sheet, row, column and cell', async () => {
  const { errors, people } = await upload([
    goodClient,
    { ...goodClient, id_number: '0923456789', email: 'sin-arroba', phone: '' },
    { ...goodClient, id_number: '0934567890', city: 'Quito', delivery_time_from: '18:00', delivery_time_to: '9' }
  ]);
  assert.equal(people.length, 1);
  const byCell = Object.fromEntries(errors.map((e) => [e.cell, e]));
  assert.equal(byCell.E3.column, 'Teléfono');
  assert.match(byCell.E3.message, /Celda vacía/);
  assert.match(byCell.F3.message, /no es un correo válido/);
  assert.match(byCell.H4.message, /no es una ciudad de Guayas/);
  assert.match(byCell.S4.message, /debe ser posterior/);
  assert.ok(errors.every((e) => e.sheet === 'Clientes'));
});

test('duplicate and already registered identifications are rejected', async () => {
  const workbook = buildClientTemplate(sellers);
  const sheet = workbook.getWorksheet('Clientes');
  [goodClient, goodClient, { ...goodClient, id_number: '0999999999' }]
    .forEach((c) => sheet.addRow(CLIENT_COLUMNS.map((col) => c[col.key])));
  const { errors } = await parseClientWorkbook(await workbook.xlsx.writeBuffer(), context([['0999999999', 'Cliente viejo']]));
  assert.match(errors.find((e) => e.cell === 'B3').message, /se repite en la fila 2/);
  assert.match(errors.find((e) => e.cell === 'B4').message, /Ya existe una persona .*Cliente viejo/);
});

test('branches link to their client and invalid ones are reported', async () => {
  const { errors, people } = await upload([goodClient], [
    { client: '0912345678', address: 'Suc. 1', manager_name: 'Ana', manager_phone: '0991112233' },
    { client: '0000000000', address: 'Suc. 2', manager_name: 'Luis', manager_phone: '0992223344' },
    { client: '0912345678', address: '', manager_name: 'Eva', manager_phone: '0993334455' }
  ]);
  assert.equal(errors.length, 2);
  assert.ok(errors.every((e) => e.sheet === 'Sucursales'));
  assert.equal(errors[0].cell, 'A3');
  assert.equal(errors[1].cell, 'B4');
  assert.equal(people[0].branches.length, 1);
});

test('numeric cells that lost the leading zero are restored', async () => {
  const workbook = buildClientTemplate(sellers);
  const row = CLIENT_COLUMNS.map((col) => goodClient[col.key]);
  row[1] = 912345678;
  row[4] = 991234567;
  workbook.getWorksheet('Clientes').addRow(row);
  const { errors, people } = await parseClientWorkbook(await workbook.xlsx.writeBuffer(), context());
  assert.deepEqual(errors, []);
  assert.equal(people[0].general.cedula, '0912345678');
  assert.equal(people[0].general.phone, '0991234567');
});

test('a missing header column stops the import', async () => {
  const workbook = new ExcelJS.Workbook();
  workbook.addWorksheet('Clientes').addRow(['Tipo de persona', 'Nombre y apellido']);
  const { errors, people } = await parseClientWorkbook(await workbook.xlsx.writeBuffer(), context());
  assert.equal(people.length, 0);
  assert.ok(errors.some((e) => /Falta la columna «Correo»/.test(e.message)));
});

test('times and delivery days accept common formats', () => {
  assert.equal(parseTime({ raw: '8:00', text: '8:00' }), '08:00');
  assert.equal(parseTime({ raw: '2:30 pm', text: '2:30 pm' }), '14:30');
  assert.equal(parseTime({ raw: 0.5, text: '0.5' }), '12:00');
  assert.equal(parseTime({ raw: new Date(Date.UTC(1899, 11, 30, 9, 15)), text: 'x' }), '09:15');
  assert.equal(parseTime({ raw: '25:00', text: '25:00' }), null);
  assert.deepEqual(parseDeliveryDays('Lunes, miércoles y Viernes'), ['lun', 'mie', 'vie']);
  assert.deepEqual(parseDeliveryDays('lunes a viernes'), ['lun', 'mar', 'mie', 'jue', 'vie']);
  assert.equal(parseDeliveryDays('Lunes, Feriados'), null);
});
