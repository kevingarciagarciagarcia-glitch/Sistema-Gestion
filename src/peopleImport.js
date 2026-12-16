import ExcelJS from 'exceljs';
import { CITIES_BY_PROVINCE, PROVINCES } from './ecuadorCities.js';
import {
  CLIENT_CATEGORIES,
  MAX_BRANCHES,
  PERSON_TYPE_LABELS,
  WEEKDAYS,
  parsePersonForm,
  splitPhones,
  validateEmails
} from './personFields.js';

// Carga masiva de clientes desde Excel. El archivo tiene una hoja «Clientes»
// (una fila por cliente) y una hoja «Sucursales» (una fila por sucursal).
// Si alguna celda está incompleta o tiene un formato no válido no se guarda nada.

export const CLIENTS_SHEET = 'Clientes';
export const BRANCHES_SHEET = 'Sucursales';
export const MAX_IMPORT_ROWS = 2000;

export const CLIENT_COLUMNS = [
  { key: 'type', header: 'Tipo de persona' },
  { key: 'id_number', header: 'Identificación (cédula, RUC o pasaporte)' },
  { key: 'name', header: 'Nombre y apellido' },
  { key: 'commercial_name', header: 'Nombre comercial' },
  { key: 'phone', header: 'Teléfono' },
  { key: 'email', header: 'Correo' },
  { key: 'province', header: 'Provincia' },
  { key: 'city', header: 'Ciudad' },
  { key: 'address', header: 'Dirección matriz' },
  { key: 'payment_days', header: 'Días plazo' },
  { key: 'credit_amount', header: 'Monto de crédito' },
  { key: 'client_category', header: 'Categoría de cliente' },
  { key: 'seller', header: 'Vendedor' },
  { key: 'invoice_cutoff_day', header: 'Fecha límite de factura (día del mes)' },
  { key: 'delivery_contact', header: 'Contacto de entrega' },
  { key: 'delivery_phone', header: 'Teléfono de entrega' },
  { key: 'delivery_days', header: 'Días de entrega' },
  { key: 'delivery_time_from', header: 'Hora de entrega desde' },
  { key: 'delivery_time_to', header: 'Hora de entrega hasta' },
  { key: 'delivery_address', header: 'Dirección de entrega principal' }
];

export const BRANCH_COLUMNS = [
  { key: 'client', header: 'Cliente (identificación, o nombre si es Sin RUC/CI)' },
  { key: 'address', header: 'Dirección de la sucursal' },
  { key: 'manager_name', header: 'Nombre del encargado' },
  { key: 'manager_phone', header: 'Teléfono del encargado' }
];

const EXAMPLE_CLIENTS = [
  ['Natural', '0912345678', 'Juan Pérez', 'Comercial Pérez', '0991234567', 'juan.perez@correo.com', 'Guayas', 'Guayaquil',
    'Av. 9 de Octubre 100', 30, 1500, 'Mayorista', '(nombre de un vendedor)', 15, 'María López', '0987654321',
    'Lunes, Miércoles, Viernes', '08:00', '12:30', 'Bodega Norte, km 5 vía Daule'],
  ['Jurídico', '1790012345001', 'Plásticos Andinos S.A.', '', '022345678', 'compras@andinos.com', 'Pichincha', 'Quito',
    'Av. Amazonas N34-120', 0, 0, 'Industrial', '(nombre de un vendedor)', 28, 'Carlos Ruiz', '0998877665',
    'Lunes a Viernes', '09:00', '17:00', 'Av. Amazonas N34-120']
];

const EXAMPLE_BRANCHES = [
  ['1790012345001', 'Av. Maldonado S10-50, Quito', 'Ana Torres', '0991112233'],
  ['1790012345001', 'Calle Larga 3-45, Cuenca', 'Luis Mora', '0992223344']
];

const INSTRUCTIONS = [
  ['Tema', 'Cómo llenarlo'],
  ['Hojas', 'Llena la hoja «Clientes» (una fila por cliente) y, si algún cliente tiene sucursales, la hoja «Sucursales» (una fila por sucursal). Las hojas «Ejemplo …» solo muestran cómo se llenan y no se cargan.'],
  ['Todo o nada', 'Si una celda está vacía o tiene un formato no válido, no se guarda ningún cliente: el sistema indica la hoja, la fila, la columna y la celda que debes corregir.'],
  ['Rol', 'Todas las personas cargadas quedan con el rol Cliente.'],
  ['Tipo de persona', 'Natural, Jurídico, Sin RUC/CI o Extranjero.'],
  ['Identificación', 'Natural: cédula. Jurídico: RUC. Extranjero: pasaporte o identificación. Sin RUC/CI: déjala vacía. No puede repetirse en el archivo ni existir ya en Personas.'],
  ['Nombre comercial', 'Opcional: si lo dejas vacío se usa el nombre y apellido.'],
  ['Provincia y Ciudad', 'Deben ser una provincia de Ecuador y una ciudad de esa provincia (ver hoja «Ciudades»).'],
  ['Días plazo / Monto de crédito', 'Números iguales o mayores que 0. Si los dejas vacíos se guardan en 0.'],
  ['Categoría de cliente', CLIENT_CATEGORIES.join(', ') + '.'],
  ['Vendedor', 'Nombre exacto de un vendedor registrado en Ventas › Vendedores (ver hoja «Listas»).'],
  ['Fecha límite de factura', 'Día del mes, de 1 a 31.'],
  ['Días de entrega', 'Separados por coma (ej.: «Lunes, Miércoles, Viernes») o un rango (ej.: «Lunes a Viernes»).'],
  ['Horas de entrega', 'Formato 24 horas HH:MM (ej.: 08:00 y 17:30). La hora «desde» debe ser anterior a la hora «hasta».'],
  ['Sucursales', `En la columna Cliente escribe la identificación del cliente tal como está en la hoja «Clientes» (o su nombre si es Sin RUC/CI). Máximo ${MAX_BRANCHES} sucursales por cliente.`],
  ['Teléfonos e identificaciones', 'Escríbelos como texto para conservar el 0 inicial. Si Excel los guardó como número, el sistema completa el 0 de las cédulas (10 dígitos), RUC (13) y teléfonos.'],
  ['Filas vacías', 'Se ignoran.'],
  ['Límite', `Hasta ${MAX_IMPORT_ROWS} clientes por archivo.`]
];

const TEXT_FORMAT = '@';

function columnLetter(index) {
  let n = index;
  let letters = '';
  while (n > 0) {
    const rest = (n - 1) % 26;
    letters = String.fromCharCode(65 + rest) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return letters;
}

function addTableSheet(workbook, name, columns, rows = []) {
  const sheet = workbook.addWorksheet(name);
  sheet.addRow(columns.map((c) => c.header));
  sheet.getRow(1).font = { bold: true };
  sheet.views = [{ state: 'frozen', ySplit: 1 }];
  columns.forEach((_, i) => {
    const col = sheet.getColumn(i + 1);
    col.width = Math.max(16, Math.min(40, columns[i].header.length + 4));
    col.numFmt = TEXT_FORMAT;
  });
  rows.forEach((row) => sheet.addRow(row));
  return sheet;
}

function addListValidation(sheet, columnIndex, formula, lastRow = MAX_IMPORT_ROWS + 1) {
  const letter = columnLetter(columnIndex);
  sheet.dataValidations.add(`${letter}2:${letter}${lastRow}`, {
    type: 'list',
    allowBlank: true,
    formulae: [formula],
    showErrorMessage: true,
    errorStyle: 'warning',
    errorTitle: 'Valor no reconocido',
    error: 'Elige un valor de la lista.'
  });
}

// Plantilla para descargar. `sellers` son los vendedores registrados.
export function buildClientTemplate(sellers) {
  const workbook = new ExcelJS.Workbook();
  const clients = addTableSheet(workbook, CLIENTS_SHEET, CLIENT_COLUMNS);
  addTableSheet(workbook, BRANCHES_SHEET, BRANCH_COLUMNS);

  const exampleSellers = sellers.length ? sellers[0].name : '(nombre de un vendedor)';
  addTableSheet(workbook, 'Ejemplo clientes', CLIENT_COLUMNS,
    EXAMPLE_CLIENTS.map((row) => row.map((value) => (value === '(nombre de un vendedor)' ? exampleSellers : value))));
  addTableSheet(workbook, 'Ejemplo sucursales', BRANCH_COLUMNS, EXAMPLE_BRANCHES);

  const instructions = workbook.addWorksheet('Instrucciones');
  INSTRUCTIONS.forEach((row) => instructions.addRow(row));
  instructions.getRow(1).font = { bold: true };
  instructions.columns = [{ width: 30 }, { width: 110 }];
  instructions.getColumn(2).alignment = { wrapText: true, vertical: 'top' };

  // Listas para las celdas desplegables.
  const lists = workbook.addWorksheet('Listas');
  const listColumns = [
    ['Tipo de persona', Object.values(PERSON_TYPE_LABELS)],
    ['Provincia', PROVINCES],
    ['Categoría de cliente', CLIENT_CATEGORIES],
    ['Vendedor', sellers.map((s) => s.name)],
    ['Día de entrega', WEEKDAYS.map((w) => w.label)]
  ];
  listColumns.forEach(([title, values], i) => {
    const col = lists.getColumn(i + 1);
    col.width = 26;
    lists.getCell(1, i + 1).value = title;
    values.forEach((value, j) => { lists.getCell(j + 2, i + 1).value = value; });
  });
  lists.getRow(1).font = { bold: true };

  const cities = workbook.addWorksheet('Ciudades');
  cities.addRow(['Provincia', 'Ciudad']);
  cities.getRow(1).font = { bold: true };
  cities.columns = [{ width: 32 }, { width: 40 }];
  PROVINCES.forEach((province) => CITIES_BY_PROVINCE[province].forEach((city) => cities.addRow([province, city])));

  const indexOf = (key) => CLIENT_COLUMNS.findIndex((c) => c.key === key) + 1;
  const range = (colLetter, count) => `Listas!$${colLetter}$2:$${colLetter}$${count + 1}`;
  addListValidation(clients, indexOf('type'), range('A', listColumns[0][1].length));
  addListValidation(clients, indexOf('province'), range('B', listColumns[1][1].length));
  addListValidation(clients, indexOf('client_category'), range('C', listColumns[2][1].length));
  if (sellers.length) addListValidation(clients, indexOf('seller'), range('D', sellers.length));

  return workbook;
}

// ---------------------------------------------------------------------------
// Lectura del archivo

function normalize(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

// Valor de una celda: deja números y fechas tal cual y convierte el resto a texto
// (incluye hipervínculos, texto enriquecido y fórmulas).
function cellRaw(value) {
  if (value === null || value === undefined) return null;
  if (value instanceof Date || typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'object') {
    if (Array.isArray(value.richText)) return value.richText.map((part) => part.text).join('');
    if ('result' in value) return cellRaw(value.result);
    if ('text' in value) return cellRaw(value.text);
    if ('error' in value) return null;
    return null;
  }
  return String(value);
}

function rawText(raw) {
  if (raw === null || raw === undefined) return '';
  if (raw instanceof Date) return raw.toISOString();
  return String(raw).trim();
}

// Lee una hoja con encabezados en la fila 1. Devuelve las filas con datos y las
// columnas que faltan.
export function readSheet(worksheet, columns) {
  const headerIndex = {};
  worksheet.getRow(1).eachCell({ includeEmpty: false }, (cell, colNumber) => {
    const header = normalize(cellRaw(cell.value));
    const column = columns.find((c) => normalize(c.header) === header);
    if (column && !headerIndex[column.key]) headerIndex[column.key] = colNumber;
  });
  const missing = columns.filter((c) => !headerIndex[c.key]).map((c) => c.header);

  const rows = [];
  if (missing.length) return { rows, missing };
  for (let rowNumber = 2; rowNumber <= worksheet.rowCount; rowNumber += 1) {
    const row = worksheet.getRow(rowNumber);
    const values = {};
    let hasData = false;
    for (const column of columns) {
      const colNumber = headerIndex[column.key];
      const raw = cellRaw(row.getCell(colNumber).value);
      const text = rawText(raw);
      if (text) hasData = true;
      values[column.key] = { raw, text, cell: `${columnLetter(colNumber)}${rowNumber}`, header: column.header };
    }
    if (hasData) rows.push({ rowNumber, values });
  }
  return { rows, missing };
}

// ---------------------------------------------------------------------------
// Conversión de valores

const TYPE_BY_NAME = {
  natural: 'natural',
  juridico: 'juridico',
  'sin ruc/ci': 'sin_ruc',
  'sin ruc': 'sin_ruc',
  'sin ruc / ci': 'sin_ruc',
  extranjero: 'extranjero'
};

const DAY_BY_NAME = {};
WEEKDAYS.forEach((day) => {
  DAY_BY_NAME[normalize(day.label)] = day.key;
  DAY_BY_NAME[day.key] = day.key;
});

// Si Excel guardó el valor como número, se pierde el 0 inicial: se completa
// cuando la longitud lo deja claro.
function idFromCell(field, type) {
  if (typeof field.raw !== 'number') return field.text;
  const digits = String(Math.trunc(field.raw));
  if (type === 'natural' && digits.length === 9) return `0${digits}`;
  if (type === 'juridico' && digits.length === 12) return `0${digits}`;
  return digits;
}

function phoneFromCell(field) {
  if (typeof field.raw !== 'number') return field.text;
  const digits = String(Math.trunc(field.raw));
  return digits.length === 8 || digits.length === 9 ? `0${digits}` : digits;
}

export function parseNumber(field) {
  if (typeof field.raw === 'number') return field.raw;
  const text = field.text.replace(/\s/g, '').replace(/^\$/, '');
  if (!text) return null;
  let normalized = text;
  if (/^\d{1,3}(\.\d{3})+(,\d+)?$/.test(text)) normalized = text.replace(/\./g, '').replace(',', '.');
  else if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(text)) normalized = text.replace(/,/g, '');
  else if (/^\d+,\d+$/.test(text)) normalized = text.replace(',', '.');
  if (!/^-?\d+(\.\d+)?$/.test(normalized)) return NaN;
  return Number(normalized);
}

export function parseTime(field) {
  const pad = (n) => String(n).padStart(2, '0');
  const { raw } = field;
  if (raw instanceof Date) return `${pad(raw.getUTCHours())}:${pad(raw.getUTCMinutes())}`;
  if (typeof raw === 'number') {
    if (raw < 0 || raw >= 1) return null;
    const minutes = Math.round(raw * 24 * 60);
    return `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
  }
  const match = normalize(field.text).match(/^(\d{1,2})(?:[:.h](\d{2}))?(?::\d{2})?\s*(a\.?\s?m\.?|p\.?\s?m\.?)?$/);
  if (!match) return null;
  let hours = Number(match[1]);
  const minutes = Number(match[2] || 0);
  const suffix = match[3]?.replace(/[.\s]/g, '');
  if (suffix) {
    if (hours < 1 || hours > 12) return null;
    if (suffix === 'pm' && hours !== 12) hours += 12;
    if (suffix === 'am' && hours === 12) hours = 0;
  }
  if (hours > 23 || minutes > 59) return null;
  return `${pad(hours)}:${pad(minutes)}`;
}

export function parseDeliveryDays(text) {
  const value = normalize(text);
  if (!value) return null;
  const keys = WEEKDAYS.map((w) => w.key);
  const range = value.match(/^([a-z]+)\s*(?:a|-|hasta)\s*([a-z]+)$/);
  if (range && DAY_BY_NAME[range[1]] && DAY_BY_NAME[range[2]]) {
    const from = keys.indexOf(DAY_BY_NAME[range[1]]);
    const to = keys.indexOf(DAY_BY_NAME[range[2]]);
    if (from > to) return null;
    return keys.slice(from, to + 1);
  }
  const parts = value.split(/\s*(?:,|;|\/|\by\b)\s*/).filter(Boolean);
  const days = [];
  for (const part of parts) {
    const key = DAY_BY_NAME[part];
    if (!key) return null;
    if (!days.includes(key)) days.push(key);
  }
  return days.length ? days : null;
}

// ---------------------------------------------------------------------------
// Validación

// `context.sellers`: [{ id, name }]. `context.existingIds`: Map de identificación
// normalizada → nombre de la persona que ya la tiene.
export function validateClientRows(clientRows, branchRows, context) {
  const errors = [];
  const people = [];
  const sellersByName = new Map(context.sellers.map((s) => [normalize(s.name), s]));
  const provincesByName = new Map(PROVINCES.map((p) => [normalize(p), p]));
  const idsInFile = new Map();

  const fail = (sheet, rowNumber, field, message) => {
    errors.push({ sheet, row: rowNumber, column: field?.header || '', cell: field?.cell || '', message });
  };

  for (const { rowNumber, values: v } of clientRows) {
    const errorCount = errors.length;
    const add = (field, message) => fail(CLIENTS_SHEET, rowNumber, field, message);
    const required = (key, label = 'Celda vacía: este dato es obligatorio') => {
      if (!v[key].text) { add(v[key], label); return false; }
      return true;
    };

    // Datos generales
    let type = null;
    if (required('type')) {
      type = TYPE_BY_NAME[normalize(v.type.text)] || null;
      if (!type) add(v.type, `«${v.type.text}» no es un tipo válido. Usa: ${Object.values(PERSON_TYPE_LABELS).join(', ')}`);
    }

    let idNumber = '';
    if (type && type !== 'sin_ruc') {
      if (required('id_number', `Celda vacía: la ${type === 'natural' ? 'cédula' : type === 'juridico' ? 'RUC' : 'identificación'} es obligatoria para el tipo ${PERSON_TYPE_LABELS[type]}`)) {
        idNumber = idFromCell(v.id_number, type);
        if (/\s/.test(idNumber)) add(v.id_number, 'La identificación no puede tener espacios');
        else if (type === 'natural' && !/^\d{10}$/.test(idNumber)) add(v.id_number, `La cédula «${idNumber}» debe tener 10 dígitos`);
        else if (type === 'juridico' && !/^\d{13}$/.test(idNumber)) add(v.id_number, `El RUC «${idNumber}» debe tener 13 dígitos`);
        else {
          const key = normalize(idNumber);
          if (idsInFile.has(key)) add(v.id_number, `La identificación ${idNumber} se repite en la fila ${idsInFile.get(key)}`);
          else idsInFile.set(key, rowNumber);
          if (context.existingIds.has(key)) add(v.id_number, `Ya existe una persona con la identificación ${idNumber} (${context.existingIds.get(key)})`);
        }
      }
    } else if (type === 'sin_ruc' && v.id_number.text) {
      add(v.id_number, 'Un cliente Sin RUC/CI no lleva identificación: deja la celda vacía');
    }

    required('name');
    // La celda puede traer varios teléfonos separados por coma, punto y coma o «/».
    const phone = required('phone') ? splitPhones(phoneFromCell(v.phone)).join(', ') : '';
    // La celda puede traer varios correos separados por coma o punto y coma.
    let email = '';
    if (required('email')) {
      const emailCheck = validateEmails(v.email.text);
      if (emailCheck.error) add(v.email, emailCheck.error.replace(/^El correo «(.*)» no es válido$/, '«$1» no es un correo válido'));
      else email = emailCheck.emails.join(', ');
    }

    let province = '';
    if (required('province')) {
      province = provincesByName.get(normalize(v.province.text)) || '';
      if (!province) add(v.province, `«${v.province.text}» no es una provincia de Ecuador`);
    }
    let city = '';
    if (required('city') && province) {
      city = CITIES_BY_PROVINCE[province].find((c) => normalize(c) === normalize(v.city.text)) || '';
      if (!city) add(v.city, `«${v.city.text}» no es una ciudad de ${province}`);
    }
    required('address');

    // Datos comerciales
    const paymentDays = v.payment_days.text ? parseNumber(v.payment_days) : 0;
    if (!Number.isInteger(paymentDays) || paymentDays < 0) add(v.payment_days, `«${v.payment_days.text}» no es válido: debe ser un número entero igual o mayor que 0`);
    const creditAmount = v.credit_amount.text ? parseNumber(v.credit_amount) : 0;
    if (!Number.isFinite(creditAmount) || creditAmount < 0) add(v.credit_amount, `«${v.credit_amount.text}» no es válido: debe ser un valor igual o mayor que 0`);

    let category = '';
    if (required('client_category')) {
      category = CLIENT_CATEGORIES.find((c) => normalize(c) === normalize(v.client_category.text)) || '';
      if (!category) add(v.client_category, `«${v.client_category.text}» no es una categoría válida. Usa: ${CLIENT_CATEGORIES.join(', ')}`);
    }
    let seller = null;
    if (required('seller')) {
      seller = sellersByName.get(normalize(v.seller.text)) || null;
      if (!seller) add(v.seller, `El vendedor «${v.seller.text}» no está registrado`);
    }
    let cutoffDay = null;
    if (required('invoice_cutoff_day')) {
      cutoffDay = parseNumber(v.invoice_cutoff_day);
      if (!Number.isInteger(cutoffDay) || cutoffDay < 1 || cutoffDay > 31) add(v.invoice_cutoff_day, `«${v.invoice_cutoff_day.text}» no es válido: debe ser un día del mes entre 1 y 31`);
    }

    // Detalles de entrega
    required('delivery_contact');
    const deliveryPhone = required('delivery_phone') ? phoneFromCell(v.delivery_phone) : '';
    let deliveryDays = null;
    if (required('delivery_days')) {
      deliveryDays = parseDeliveryDays(v.delivery_days.text);
      if (!deliveryDays) add(v.delivery_days, `«${v.delivery_days.text}» no es válido: escribe días como «Lunes, Miércoles» o «Lunes a Viernes»`);
    }
    let timeFrom = null;
    let timeTo = null;
    if (required('delivery_time_from')) {
      timeFrom = parseTime(v.delivery_time_from);
      if (!timeFrom) add(v.delivery_time_from, `«${v.delivery_time_from.text}» no es una hora válida (formato HH:MM, ej.: 08:00)`);
    }
    if (required('delivery_time_to')) {
      timeTo = parseTime(v.delivery_time_to);
      if (!timeTo) add(v.delivery_time_to, `«${v.delivery_time_to.text}» no es una hora válida (formato HH:MM, ej.: 17:30)`);
    }
    if (timeFrom && timeTo && timeFrom >= timeTo) add(v.delivery_time_to, `La hora «hasta» (${timeTo}) debe ser posterior a la hora «desde» (${timeFrom})`);
    required('delivery_address');

    if (errors.length > errorCount) continue;

    people.push({
      rowNumber,
      lookupKeys: type === 'sin_ruc' ? [normalize(v.name.text)] : [normalize(idNumber)],
      body: {
        type,
        cedula: type === 'natural' ? idNumber : '',
        ruc: type === 'juridico' ? idNumber : '',
        passport: type === 'extranjero' ? idNumber : '',
        name: v.name.text,
        commercial_name: v.commercial_name.text,
        phone,
        email,
        province,
        city,
        address: v.address.text,
        payment_days: String(paymentDays),
        credit_amount: String(creditAmount),
        client_category: category,
        seller_id: String(seller.id),
        invoice_cutoff_day: String(cutoffDay),
        delivery_contact: v.delivery_contact.text,
        delivery_phone: deliveryPhone,
        delivery_days: deliveryDays,
        delivery_time_from: timeFrom,
        delivery_time_to: timeTo,
        delivery_address: v.delivery_address.text,
        branches: []
      }
    });
  }

  // Sucursales: se enlazan con el cliente por identificación (o nombre si es Sin RUC/CI).
  // Un nombre repetido entre clientes Sin RUC/CI es ambiguo.
  const peopleByKey = new Map();
  const ambiguous = new Set();
  people.forEach((person) => person.lookupKeys.forEach((key) => {
    if (peopleByKey.has(key)) ambiguous.add(key);
    peopleByKey.set(key, person);
  }));
  const clientKeysInFile = new Set();
  clientRows.forEach(({ values: v }) => {
    if (v.id_number.text) clientKeysInFile.add(normalize(v.id_number.text));
    if (typeof v.id_number.raw === 'number') clientKeysInFile.add(normalize(idFromCell(v.id_number, TYPE_BY_NAME[normalize(v.type.text)])));
    clientKeysInFile.add(normalize(v.name.text));
  });

  for (const { rowNumber, values: v } of branchRows) {
    const errorCount = errors.length;
    const add = (field, message) => fail(BRANCHES_SHEET, rowNumber, field, message);
    for (const key of ['client', 'address', 'manager_name', 'manager_phone']) {
      if (!v[key].text) add(v[key], 'Celda vacía: este dato es obligatorio');
    }
    let person = null;
    if (v.client.text) {
      const candidates = [normalize(v.client.text)];
      if (typeof v.client.raw === 'number') {
        const digits = String(Math.trunc(v.client.raw));
        candidates.push(`0${digits}`);
      }
      const key = candidates.find((k) => peopleByKey.has(k));
      if (key && ambiguous.has(key)) add(v.client, `Hay varios clientes Sin RUC/CI con el nombre «${v.client.text}»: usa nombres distintos`);
      else if (key) person = peopleByKey.get(key);
      else if (!candidates.some((k) => clientKeysInFile.has(k))) add(v.client, `«${v.client.text}» no corresponde a ningún cliente de la hoja «${CLIENTS_SHEET}»`);
      // Si el cliente existe pero su fila tiene errores, ya se reportaron en esa hoja.
    }
    if (errors.length > errorCount || !person) continue;
    if (person.body.branches.length >= MAX_BRANCHES) {
      add(v.client, `El cliente de la fila ${person.rowNumber} supera el máximo de ${MAX_BRANCHES} sucursales`);
      continue;
    }
    person.body.branches.push({
      address: v.address.text,
      manager_name: v.manager_name.text,
      manager_phone: phoneFromCell(v.manager_phone)
    });
  }

  // Comprobación final con las mismas reglas del formulario de Personas.
  const sellerIds = context.sellers.map((s) => s.id);
  const parsed = [];
  for (const person of people) {
    const { branches, ...rest } = person.body;
    const body = {
      ...rest,
      has_branches: branches.length ? '1' : '0',
      branch_count: String(branches.length),
      branches: Object.fromEntries(branches.map((b, i) => [`b${i}`, b]))
    };
    const result = parsePersonForm(body, { isClient: true, sellerIds });
    if (result.error) {
      fail(CLIENTS_SHEET, person.rowNumber, null, result.error);
      continue;
    }
    parsed.push({ rowNumber: person.rowNumber, ...result });
  }

  errors.sort((a, b) => (a.sheet === b.sheet ? a.row - b.row : a.sheet === CLIENTS_SHEET ? -1 : 1));
  return { errors, people: parsed };
}

// Lee el archivo subido y valida todas las filas.
export async function parseClientWorkbook(buffer, context) {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer);

  const clientsSheet = workbook.worksheets.find((ws) => normalize(ws.name) === normalize(CLIENTS_SHEET));
  if (!clientsSheet) {
    return { errors: [{ sheet: CLIENTS_SHEET, row: '', column: '', cell: '', message: `El archivo no tiene la hoja «${CLIENTS_SHEET}». Usa la plantilla descargada.` }], people: [] };
  }
  const branchesSheet = workbook.worksheets.find((ws) => normalize(ws.name) === normalize(BRANCHES_SHEET));

  const clients = readSheet(clientsSheet, CLIENT_COLUMNS);
  const branches = branchesSheet ? readSheet(branchesSheet, BRANCH_COLUMNS) : { rows: [], missing: [] };

  const headerErrors = [
    ...clients.missing.map((header) => ({ sheet: CLIENTS_SHEET, row: 1, column: header, cell: '', message: `Falta la columna «${header}» en la fila de encabezados` })),
    ...branches.missing.map((header) => ({ sheet: BRANCHES_SHEET, row: 1, column: header, cell: '', message: `Falta la columna «${header}» en la fila de encabezados` }))
  ];
  if (headerErrors.length) return { errors: headerErrors, people: [] };

  if (clients.rows.length === 0) {
    return { errors: [{ sheet: CLIENTS_SHEET, row: '', column: '', cell: '', message: `La hoja «${CLIENTS_SHEET}» no tiene clientes: llena al menos una fila debajo de los encabezados.` }], people: [] };
  }
  if (clients.rows.length > MAX_IMPORT_ROWS) {
    return { errors: [{ sheet: CLIENTS_SHEET, row: '', column: '', cell: '', message: `El archivo tiene ${clients.rows.length} clientes; el máximo por carga es ${MAX_IMPORT_ROWS}.` }], people: [] };
  }

  return validateClientRows(clients.rows, branches.rows, context);
}

// Clave para comparar identificaciones (sin mayúsculas, tildes ni espacios extra).
export function normalizeId(value) {
  return normalize(value);
}
